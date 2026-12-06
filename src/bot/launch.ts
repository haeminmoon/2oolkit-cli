import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { isSensitiveSpec, resolveCredentials } from '../core/config';
import { ActionableError } from '../core/errors';
import { systemProgram, windowsProcessPath } from '../core/windows';
import type { ExchangeModule } from '../core/types';
import type { StrategyInfo } from './catalog';
import { botDir, ensurePrivateDir, readJsonFile, writePrivateFile } from './paths';
import { runtimeExecutable, type InstalledRuntime } from './runtime';
import type { BotDefinition } from './store';

/**
 * Running a bot. The runtime is started detached in the bot's own folder, so it keeps running after this command (or
 * the MCP server that ran it) exits. What it gets:
 *
 *   - settings: `work/setting.env`, which the runtime reads at start and re-reads at its own checkpoints;
 *   - credentials: environment variables of that one process, taken from the profile at this moment. They are never
 *     written to the settings file, the definition or a log line of ours.
 */

export interface RunState {
  pid: number;
  startedAt: string;
  version: string;
  port: number;
  /** The path the process was started from, inside the bot's folder: tells it apart from a recycled pid. */
  executable: string;
  log: string;
  accounts: Record<string, { exchange: string; profile: string }>;
  stoppedAt?: string;
}

/** `new`: never started · `running` · `stopped`: stopped by `bot stop` · `exited`: the process ended on its own. */
export type BotState = 'new' | 'running' | 'stopped' | 'exited';

const workDir = (name: string) => path.join(botDir(name), 'work');
const logsDir = (name: string) => path.join(botDir(name), 'logs');
const runFile = (name: string) => path.join(botDir(name), 'run.json');
export const settingsFile = (name: string) => path.join(workDir(name), 'setting.env');

// ─── settings file ──────────────────────────────────────────────────────────────────────────────────────────────────

function quote(value: string): string {
  if (/^[A-Za-z0-9_.,:/@%+=~^*!?()[\]{}|<>&$;-]*$/.test(value)) return value;
  return value.includes("'") ? `"${value}"` : `'${value}'`;
}

/** The runtime's settings file: one `NAME=value` per line. Holds settings only — never a credential. */
export function formatSettingsFile(settings: Record<string, string>): string {
  const lines = Object.keys(settings)
    .sort()
    .map((name) => `${name}=${quote(settings[name])}`);
  return ['# Written by 2oolkit. Change settings with `2oolkit bot set <name>`; keys are not stored in this file.', ...lines, ''].join('\n');
}

export function writeSettingsFile(def: BotDefinition): void {
  writePrivateFile(settingsFile(def.name), formatSettingsFile(def.settings));
}

// ─── environment ────────────────────────────────────────────────────────────────────────────────────────────────────

const PASS_THROUGH =
  process.platform === 'win32'
    ? ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'ComSpec', 'HOMEDRIVE', 'HOMEPATH', 'Path', 'PATH', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME']
    : ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TZ'];
const PROXY = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy'];

/** What a bot inherits from this process: the few variables a program needs to run at all, never this shell's keys. */
export function baseEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...PASS_THROUGH, ...PROXY]) {
    const v = source[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}

export interface Launch {
  /** Variables of the bot process: base environment, launcher switches and the credentials of each account. */
  env: Record<string, string>;
  /** Values that must never appear in anything shown to a person or a model. */
  sensitive: string[];
}

/** The environment of one start: each slot's profile resolved now, mapped to the variables the strategy reads. */
export function buildLaunch(def: BotDefinition, strategy: StrategyInfo, modules: ExchangeModule[], opts: { port: number; base?: Record<string, string> }): Launch {
  const env: Record<string, string> = { ...(opts.base ?? baseEnvironment()) };
  const sensitive: string[] = [];
  const setBy = new Map<string, string>();
  for (const slot of strategy.accounts) {
    const bound = def.accounts[slot.slot];
    if (!bound) {
      if (slot.optional) continue;
      throw new ActionableError(`bot ${def.name}: no account is chosen for ${slot.slot}`, `2oolkit bot set ${def.name} --account ${slot.slot}=<profile>`);
    }
    const ex = modules.find((m) => m.id === slot.exchange);
    if (!ex || bound.exchange !== ex.id) throw new ActionableError(`bot ${def.name}: account ${slot.slot} does not fit strategy ${strategy.id} any more`, `2oolkit bot set ${def.name} --account ${slot.slot}=<profile>`);
    const creds = resolveCredentials(ex.id, ex.credentials, bound.profile);
    const missing = ex.credentials.filter((c) => c.required && !creds[c.key]).map((c) => c.key);
    if (missing.length) throw new ActionableError(`${ex.id}:${bound.profile} is missing ${missing.join(', ')}`, `register the keys: 2oolkit setup ${ex.id} --profile ${bound.profile}`);
    for (const [key, variable] of Object.entries(slot.env)) {
      const spec = ex.credentials.find((c) => c.key === key);
      const value = creds[key];
      if (!spec || value === undefined || value === '') continue;
      if (value.includes('\0')) throw new ActionableError(`${ex.id}:${bound.profile}.${key} contains a character that cannot be passed to a program`);
      const earlier = setBy.get(variable);
      if (earlier !== undefined && env[variable] !== value) {
        throw new ActionableError(`accounts ${earlier} and ${slot.slot} need different values for ${variable} (${key}), but the strategy reads only one`, 'use two accounts with the same setting there, e.g. both on the same environment');
      }
      env[variable] = value;
      setBy.set(variable, slot.slot);
      if (isSensitiveSpec(spec)) sensitive.push(value);
    }
  }
  env.TRADING_TYPE = strategy.id;
  env.AUTO_UPDATE = 'false'; // the version that runs is the one this CLI verified, not one the runtime fetches itself
  env.PORT = String(opts.port);
  return { env, sensitive };
}

/** Sensitive values of a bot's accounts, for redaction. Best effort: an account that no longer resolves is reported. */
export function sensitiveValues(def: BotDefinition, modules: ExchangeModule[]): { values: string[]; complete: boolean } {
  const values: string[] = [];
  let complete = true;
  for (const bound of Object.values(def.accounts)) {
    const ex = modules.find((m) => m.id === bound.exchange);
    if (!ex) continue;
    try {
      const specs = ex.credentials.filter(isSensitiveSpec);
      const creds = resolveCredentials(ex.id, specs, bound.profile);
      for (const spec of specs) {
        const v = creds[spec.key];
        if (v) values.push(v);
      }
    } catch {
      complete = false;
    }
  }
  return { values, complete };
}

/** Replace every occurrence of a sensitive value (8 characters or more) in text that is about to be shown. */
export function redact(text: string, sensitive: string[]): string {
  let out = text;
  for (const value of [...new Set(sensitive)].sort((a, b) => b.length - a.length)) {
    if (value.length >= 8) out = out.split(value).join('[redacted]');
  }
  return out;
}

// ─── process state ──────────────────────────────────────────────────────────────────────────────────────────────────

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether `pid` is still the process we started: a pid alone can have been reused by something else. */
function isOurs(run: RunState): boolean {
  if (!alive(run.pid)) return false;
  if (process.platform === 'win32') {
    // The image name is the same for every bot: only the full path says it is this bot's own executable.
    const running = windowsProcessPath(run.pid);
    return running !== undefined && path.win32.normalize(running).toLowerCase() === path.win32.normalize(run.executable).toLowerCase();
  }
  const r = spawnSync(fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps', ['-ww', '-p', String(run.pid), '-o', 'stat=,command='], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  const line = r.stdout.trim();
  return !/^Z/.test(line) && line.includes(run.executable); // a zombie has ended
}

/**
 * The record of the last start. It is trusted only as far as it describes a process of this bot: a whole process
 * group is signalled from it, so a pid that is not a plain process id, or an executable outside the bot's own folder,
 * makes the record void.
 */
export function readRun(name: string): RunState | undefined {
  const run = readJsonFile<RunState>(runFile(name));
  if (!run || !Number.isInteger(run.pid) || run.pid <= 1 || typeof run.executable !== 'string') return undefined;
  return path.dirname(run.executable) === workDir(name) ? run : undefined;
}

export interface BotStatus {
  state: BotState;
  pid?: number;
  startedAt?: string;
  stoppedAt?: string;
  uptimeSeconds?: number;
  version?: string;
  port?: number;
  log?: string;
}

export function botStatus(name: string, now: () => number = Date.now): BotStatus {
  const run = readRun(name);
  if (!run) return { state: 'new' };
  const common = { startedAt: run.startedAt, version: run.version, log: run.log };
  if (run.stoppedAt) return { state: 'stopped', ...common, stoppedAt: run.stoppedAt };
  if (isOurs(run)) return { state: 'running', pid: run.pid, ...common, port: run.port, uptimeSeconds: Math.max(0, Math.round((now() - Date.parse(run.startedAt)) / 1000)) };
  return { state: 'exited', ...common };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** The runtime looks for its settings (and writes its files) next to its own executable: give each bot its own copy of the name. */
function placeExecutable(runtime: InstalledRuntime, dir: string): string {
  const source = runtimeExecutable(runtime);
  const target = path.join(dir, runtime.asset);
  fs.rmSync(target, { force: true });
  try {
    fs.linkSync(source, target); // same volume: no extra disk space
  } catch {
    fs.copyFileSync(source, target);
    fs.chmodSync(target, 0o755);
  }
  return target;
}

const MAX_LOGS = 10;

function newLogFile(name: string, at: Date): string {
  const dir = ensurePrivateDir(logsDir(name));
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.log'))
    .sort();
  for (const f of old.slice(0, Math.max(0, old.length - (MAX_LOGS - 1)))) fs.rmSync(path.join(dir, f), { force: true });
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  return path.join(dir, `${stamp}.log`);
}

/** A strategy that rejects its settings or keys usually ends within a few seconds: wait that long before reporting success. */
export const DEFAULT_SETTLE_MS = 5_000;

export interface StartOptions {
  runtime: InstalledRuntime;
  strategy: StrategyInfo;
  modules: ExchangeModule[];
  /** How long the process must stay up before the start counts as successful. */
  settleMs?: number;
  now?: () => Date;
  base?: Record<string, string>;
}

export interface StartResult {
  started: boolean;
  pid?: number;
  port?: number;
  version: string;
  log: string;
  /** When the process ended during the settle time: how. */
  exit?: { code: number | null; signal: string | null; error?: string };
}

/** Start the bot detached. Resolves once it has stayed up for the settle time, or with how it ended before that. */
export async function startBot(def: BotDefinition, opts: StartOptions): Promise<StartResult> {
  const now = opts.now ?? (() => new Date());
  if (botStatus(def.name).state === 'running') throw new ActionableError(`bot ${def.name} is already running`, `2oolkit bot stop ${def.name} --yes`);
  const port = await freePort();
  const launch = buildLaunch(def, opts.strategy, opts.modules, { port, base: opts.base });

  const dir = ensurePrivateDir(workDir(def.name));
  const executable = placeExecutable(opts.runtime, dir);
  writeSettingsFile(def);
  const log = newLogFile(def.name, now());
  const fd = fs.openSync(log, 'a', 0o600);
  let child: ChildProcess;
  try {
    child = spawn(executable, [], { cwd: dir, env: launch.env, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
  } finally {
    fs.closeSync(fd);
  }
  const ended = new Promise<StartResult['exit']>((resolve) => {
    child.once('error', (err) => resolve({ code: null, signal: null, error: err.message }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const run: RunState = { pid: child.pid ?? -1, startedAt: now().toISOString(), version: opts.runtime.version, port, executable, log, accounts: def.accounts };
  writePrivateFile(runFile(def.name), `${JSON.stringify(run, null, 2)}\n`);

  let timer: NodeJS.Timeout | undefined;
  const exit = await Promise.race([ended, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), opts.settleMs ?? DEFAULT_SETTLE_MS)))]);
  if (timer) clearTimeout(timer);
  if (exit) return { started: false, version: run.version, log, exit };
  child.unref(); // from here on it is on its own
  return { started: true, pid: run.pid, port, version: run.version, log };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitGone(run: RunState, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!isOurs(run)) return true;
    await sleep(100);
  }
  return !isOurs(run);
}

/**
 * Stop the bot's process (and what it started). The runtime has no shutdown step of its own: open orders and
 * positions stay as they are — the caller is told to check them.
 */
export async function stopBot(name: string, opts: { graceMs?: number; now?: () => Date } = {}): Promise<{ was: BotState; stopped: boolean }> {
  const run = readRun(name);
  const was = botStatus(name).state;
  if (!run || was !== 'running') return { was, stopped: false };
  if (process.platform === 'win32') {
    spawnSync(systemProgram('taskkill'), ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true });
  } else {
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-run.pid, sig); // the whole group: it was started as a group leader
      } catch {
        try {
          process.kill(run.pid, sig);
        } catch {
          // already gone
        }
      }
    };
    signal('SIGTERM');
    if (!(await waitGone(run, opts.graceMs ?? 5_000))) signal('SIGKILL');
  }
  const stopped = await waitGone(run, 3_000);
  if (stopped) writePrivateFile(runFile(name), `${JSON.stringify({ ...run, stoppedAt: (opts.now?.() ?? new Date()).toISOString() }, null, 2)}\n`);
  return { was, stopped };
}

// ─── logs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const TAIL_BYTES = 512 * 1024;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** What is left of terminal control after colours are removed: it must not reach a terminal or a model as is. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** The last lines the bot printed, with every sensitive value of its accounts replaced. */
export function readLog(name: string, lines: number, sensitive: string[]): { file?: string; lines: string[] } {
  const run = readRun(name);
  let file = run?.log;
  if (!file || !fs.existsSync(file)) {
    const dir = logsDir(name);
    const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort() : [];
    file = all.length ? path.join(dir, all[all.length - 1]) : undefined;
  }
  if (!file) return { lines: [] };
  const size = fs.statSync(file).size;
  const start = Math.max(0, size - TAIL_BYTES);
  const fd = fs.openSync(file, 'r');
  let text: string;
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    text = buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  const all = redact(text.replace(ANSI, '').replace(CONTROL, ''), sensitive).split(/\r?\n/);
  if (start > 0) all.shift(); // the first line of a cut is partial
  while (all.length && all[all.length - 1] === '') all.pop();
  return { file, lines: all.slice(-lines) };
}
