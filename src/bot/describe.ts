import { spawn, spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { systemProgram } from '../core/windows';
import { absentCatalog, CATALOG_FORMAT, parseCatalog, type BotCatalog, type StrategyInfo } from './catalog';
import { baseEnvironment, placeExecutable } from './launch';
import { ensurePrivateDir, readJsonFile, runtimeRoot, writePrivateFile } from './paths';
import { loadCatalog, runtimeDir, type InstalledRuntime } from './runtime';

/**
 * What a bot program says of itself: its strategies, the exchange accounts each one takes and in which variables,
 * and its settings with what they mean and a value to start from. The program makes that list from its own setting
 * samples when it is built, and prints it when started with `--describe-strategies` — before it reads a setting
 * file, updates itself or opens a connection. So the CLI knows nothing of a bot version of its own: it asks the
 * program it installed and keeps the answer next to it.
 *
 * Asked the way a bot is started, and with less: the installed (verified) program, from a folder of its own that
 * holds nothing else, with the few variables a program needs and no key, its updating switched off, for
 * `DESCRIBE_TIMEOUT_MS` at most — and without holding up the process that asks (the MCP server serves the bot page).
 * What it printed is kept as it was (`described.json`) and read through `parseCatalog` each time, strategy by
 * strategy: a strategy this version of the CLI cannot use is offered as not runnable, the others as they are, and a
 * newer CLI reads the same answer with its own rules. A program that ran and ended without a list (a version from
 * before this) is remembered for this program file and this CLI version; one that could not be asked (no answer in
 * time, a folder that could not be made) is asked again next time.
 */
export const DESCRIBE_FLAG = '--describe-strategies';
export const DESCRIBE_TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
const ANSWER_FILE = 'described.json';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CLI_VERSION = (require('../../package.json') as { version: string }).version;

interface Asked {
  /** The program file that was asked. */
  sha256: string;
  /** The CLI that asked: a program that said nothing is asked again by another version. */
  cli: string;
  /** What it printed, as it printed it; `null`: it ran and ended without a list. */
  answer: Record<string, unknown> | null;
}

const answerFile = (runtime: InstalledRuntime) => path.join(runtimeDir(runtime.version), ANSWER_FILE);

/** The strategy list of an installed bot program, from what is kept: a list given at install, else its own answer. */
export function catalogOf(runtime: InstalledRuntime): BotCatalog {
  if (fs.existsSync(path.join(runtimeDir(runtime.version), 'catalog.json'))) return loadCatalog(runtime);
  const asked = readJsonFile<Asked>(answerFile(runtime));
  if (asked?.sha256 === runtime.sha256 && asked.answer) return listFrom(asked.answer, runtime);
  return absentCatalog(runtime.version);
}

/** Ask the program what it has, unless that is known already for this file. Never throws: a list is a help, not a need. */
export async function ensureDescribed(runtime: InstalledRuntime, timeoutMs: number = DESCRIBE_TIMEOUT_MS): Promise<void> {
  try {
    if (fs.existsSync(path.join(runtimeDir(runtime.version), 'catalog.json'))) return;
    const asked = readJsonFile<Asked>(answerFile(runtime));
    if (asked?.sha256 === runtime.sha256 && (asked.answer || asked.cli === CLI_VERSION)) return;
    const said = await askProgram(runtime, timeoutMs);
    if (said.kind === 'failed') return; // asked again next time
    // the program's folder is what an install makes; a folder that went away meanwhile is not made again here
    if (!fs.existsSync(path.join(runtimeDir(runtime.version), 'runtime.json'))) return;
    const record: Asked = { sha256: runtime.sha256, cli: CLI_VERSION, answer: said.kind === 'answer' ? said.value : null };
    writePrivateFile(answerFile(runtime), `${JSON.stringify(record)}\n`);
  } catch {
    // nothing kept: asked again next time
  }
}

/**
 * The program's answer as a list for this version of the CLI. Each strategy is held to `parseCatalog` on its own: one
 * it refuses is offered as not runnable, with the reason — the rest of the list stays usable.
 */
export function listFrom(answer: Record<string, unknown>, runtime: InstalledRuntime): BotCatalog {
  if (answer.format !== CATALOG_FORMAT || !Array.isArray(answer.strategies)) return absentCatalog(runtime.version);
  const source = `${runtime.asset} ${DESCRIBE_FLAG}`;
  const strategies: StrategyInfo[] = [];
  const seen = new Set<string>();
  for (const raw of answer.strategies.slice(0, 2_000)) {
    let strategy: StrategyInfo;
    try {
      strategy = parseCatalog({ format: CATALOG_FORMAT, version: runtime.version, strategies: [raw] }, source).strategies[0];
    } catch (err) {
      const id = (raw as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(id)) continue;
      const why = (err instanceof Error ? err.message : String(err)).replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
      strategy = { id, kind: 'trading', exchanges: [], accounts: [], settings: [], unmanagedSecrets: [], openSettings: false, unsupported: `its description is not one this version of 2oolkit can use (${why}); update 2oolkit` };
    }
    if (seen.has(strategy.id)) continue;
    seen.add(strategy.id);
    strategies.push(strategy);
  }
  return { format: CATALOG_FORMAT, version: runtime.version, strategies };
}

type Said = { kind: 'answer'; value: Record<string, unknown> } | { kind: 'silent' } | { kind: 'failed'; why: string };

/** Ask the program and wait for it (without blocking this process). Exported for tests: the stand-in's answer says what it was given. */
export function askProgram(runtime: InstalledRuntime, timeoutMs: number = DESCRIBE_TIMEOUT_MS): Promise<Said> {
  return new Promise((resolve) => {
    let work: string;
    let exe: string;
    try {
      const root = ensurePrivateDir(runtimeRoot());
      // what an ask that was cut off left behind
      for (const entry of fs.readdirSync(root)) {
        if (!/\.describe-/.test(entry)) continue;
        try {
          if (Date.now() - fs.statSync(path.join(root, entry)).mtimeMs > 60 * 60_000) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        } catch {
          // another's, or held
        }
      }
      work = path.join(root, `${runtime.version}.describe-${process.pid}-${randomBytes(4).toString('hex')}`);
      ensurePrivateDir(work);
      exe = placeExecutable(runtime, work);
    } catch (err) {
      return resolve({ kind: 'failed', why: err instanceof Error ? err.message : String(err) });
    }
    const cleanUp = () => {
      try {
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // still held (a virus scanner): cleared by a later ask
      }
    };
    let out = '';
    let size = 0;
    let done = false;
    let cut: string | undefined;
    const child = spawn(exe, [DESCRIBE_FLAG], {
      cwd: work,
      env: { ...baseEnvironment(), AUTO_UPDATE: 'false' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      // a group of its own, so that what it started ends with it
      detached: process.platform !== 'win32',
    });
    const end = () => {
      if (child.pid === undefined) return;
      try {
        if (process.platform === 'win32') spawnSync(systemProgram('taskkill'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      cut = `no answer within ${Math.round(timeoutMs / 1000)} s`;
      end();
      // a program it started in a session of its own may still hold the output open: do not wait for that
      setTimeout(() => {
        child.stdout?.destroy();
        finish({ kind: 'failed', why: cut ?? 'no answer' });
      }, 2_000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_ANSWER_BYTES) {
        cut = 'an answer larger than a list can be';
        end();
        child.stdout?.destroy();
        finish({ kind: 'failed', why: cut });
        return;
      }
      out += d.toString('utf8');
    });
    const finish = (said: Said) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanUp();
      resolve(said);
    };
    child.once('error', (err) => finish({ kind: 'failed', why: err.message }));
    child.once('close', (code, signal) => {
      if (cut) return finish({ kind: 'failed', why: cut });
      if (signal) return finish({ kind: 'failed', why: `ended by ${signal}` });
      if (code === 0) {
        try {
          const value: unknown = JSON.parse(out.trim());
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) return finish({ kind: 'answer', value: value as Record<string, unknown> });
        } catch {
          // not a list
        }
      }
      // it ran and ended without a list: a program from before it (they say no strategy is set, or nothing)
      finish({ kind: 'silent' });
    });
  });
}
