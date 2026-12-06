import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { action, writeCommand } from '../core/cli';
import { ActionableError } from '../core/errors';
import { isJson, type OutputOptions } from '../core/output';

/**
 * `2oolkit connect`: registers this CLI's MCP server (`2oolkit mcp`) with the AI command-line tools installed on this
 * machine, through each tool's own command, so nobody edits a config file by hand.
 *
 * What is registered is this very installation by absolute path — the Node that runs it and its entry file — because
 * the tool starts the server later, in its own environment, where `2oolkit` may not be on the PATH. Registering again
 * replaces the earlier entry: that is how orders are turned on (`--allow-write`) or off.
 */
export const SERVER_NAME = '2oolkit';

export interface AgentTool {
  id: 'claude' | 'codex';
  title: string;
  bin: string;
  /** Arguments that register `command` as the server, for every project of this user. */
  add(command: string[]): string[];
  remove: string[];
  /** Where to get the tool, for the message shown when none is installed. */
  install: string;
}

export const AGENT_TOOLS: AgentTool[] = [
  {
    id: 'claude',
    title: 'Claude Code',
    bin: 'claude',
    add: (command) => ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', ...command],
    remove: ['mcp', 'remove', '--scope', 'user', SERVER_NAME],
    install: 'https://claude.com/claude-code',
  },
  {
    id: 'codex',
    title: 'Codex',
    bin: 'codex',
    add: (command) => ['mcp', 'add', SERVER_NAME, '--', ...command],
    remove: ['mcp', 'remove', SERVER_NAME],
    install: 'https://developers.openai.com/codex/cli',
  },
];

export type ToolRunner = (bin: string, args: string[]) => { status: number | null; stdout: string; stderr: string; missing: boolean };

/**
 * Where a program is, looking at the PATH only. Windows would look in the current folder first, and a folder someone
 * else prepared (a cloned project) must not be able to supply `claude` or `codex`: relative PATH entries are skipped
 * and the program is then started by its absolute path.
 */
const isFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

export function findOnPath(bin: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (file: string) => boolean = isFile): string | undefined {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const dirs = (env.PATH ?? env.Path ?? '').split(windows ? ';' : ':').filter((d) => d !== '' && p.isAbsolute(d));
  const extensions = windows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = p.join(dir, bin + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/** What cmd.exe would give another meaning to, inside quotes or not: such an argument is refused rather than escaped. */
const UNSAFE_FOR_CMD = /["%^!\r\n]/;

const defaultRunner: ToolRunner = (bin, args) => {
  const file = findOnPath(bin);
  if (!file) return { status: null, stdout: '', stderr: '', missing: true };
  const windows = process.platform === 'win32';
  let r;
  if (windows && /\.(cmd|bat)$/i.test(file)) {
    // A .cmd shim can only be started through cmd.exe. Everything is quoted, and nothing cmd would reinterpret is let through.
    const unsafe = [file, ...args].find((a) => UNSAFE_FOR_CMD.test(a));
    if (unsafe !== undefined) return { status: 1, stdout: '', stderr: `cannot pass this through the Windows shell safely: ${unsafe}`, missing: false };
    r = spawnSync(`"${file}"`, args.map((a) => `"${a}"`), { encoding: 'utf8', shell: true, windowsHide: true, timeout: 60_000, env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' } });
  } else {
    r = spawnSync(file, args, { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', missing: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' };
};

/**
 * The command a tool has to run to start this installation's server: this Node and this entry file, by absolute path.
 * Options this process happened to be started with (`-r`, `--inspect`) are not carried over — they would be resolved
 * later, in whatever folder the tool starts in — except when running from TypeScript source, which needs its loader.
 * A copy in a temporary folder is refused: the registration would point at a file that goes away, in a folder others
 * may be able to write to.
 */
export function serverCommand(access: { allowWrite: boolean; trustClientApproval?: boolean }, execPath = process.execPath, execArgv = process.execArgv, entry = process.argv[1]): string[] {
  let file = path.resolve(entry);
  try {
    file = fs.realpathSync(entry);
  } catch {
    // keep what was given
  }
  const temps = [os.tmpdir()];
  try {
    temps.push(fs.realpathSync(os.tmpdir()));
  } catch {
    // the plain name is enough
  }
  if (temps.some((tmp) => file.startsWith(tmp + path.sep))) {
    throw new ActionableError(`this copy of 2oolkit runs from a temporary folder (${file}): it cannot be registered with an AI tool`, 'install 2oolkit first (see the README), then run: 2oolkit connect --yes');
  }
  const loader = /\.[cm]?ts$/.test(file) ? execArgv : [];
  return [execPath, ...loader, file, 'mcp', ...(access.allowWrite ? ['--allow-write'] : []), ...(access.allowWrite && access.trustClientApproval ? ['--trust-client-approval'] : [])];
}

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? '';

export interface ConnectDeps {
  run?: ToolRunner;
  command?: (access: { allowWrite: boolean; trustClientApproval: boolean }) => string[];
}

export function registerConnectCommand(program: Command, deps: ConnectDeps = {}): void {
  const run = deps.run ?? defaultRunner;
  const commandFor = deps.command ?? ((access: { allowWrite: boolean; trustClientApproval: boolean }) => serverCommand(access));

  writeCommand(program, 'connect [tool]', `Connect 2oolkit to the AI command-line tools on this machine (${AGENT_TOOLS.map((t) => t.title).join(', ')}): registers "2oolkit mcp" with each one found`)
    .option('--allow-write', 'let the AI place and cancel orders, change positions and control bots; every change is previewed and sent only after you approve it in a dialog. Without it the AI can only read')
    .option('--trust-client-approval', 'with --allow-write, for an AI tool that cannot show that dialog: rely on the tool’s own approval prompt for each call instead (keep that prompt on — nothing else asks you)')
    .option('--remove', 'disconnect instead')
    .action(
      action(async (tool: string | undefined, opts: OutputOptions & { allowWrite?: boolean; trustClientApproval?: boolean; remove?: boolean; yes?: boolean }) => {
        if (tool && !AGENT_TOOLS.some((t) => t.id === tool)) throw new ActionableError(`unknown tool "${tool}"`, `one of: ${AGENT_TOOLS.map((t) => t.id).join(', ')} (or none, for every tool that is installed)`);
        const wanted = AGENT_TOOLS.filter((t) => !tool || t.id === tool);
        const found = wanted.filter((t) => {
          const r = run(t.bin, ['--version']);
          return !r.missing && r.status === 0;
        });
        if (found.length === 0) {
          throw new ActionableError(
            tool ? `${wanted[0].title} is not installed on this machine (no "${wanted[0].bin}" command)` : 'no AI command-line tool was found on this machine',
            `install one, then run this again: ${wanted.map((t) => `${t.title} ${t.install}`).join('  /  ')}`,
          );
        }
        const allowWrite = !!opts.allowWrite;
        const trustClientApproval = allowWrite && !!opts.trustClientApproval;
        if (opts.trustClientApproval && !allowWrite) throw new ActionableError('--trust-client-approval only applies together with --allow-write');
        const command = commandFor({ allowWrite, trustClientApproval });
        const access = !allowWrite
          ? 'read-only'
          : trustClientApproval
            ? 'orders, positions and bots; approved in a dialog where the tool can show one, otherwise only by the tool’s own prompt for each call'
            : 'orders, positions and bots; each change is sent only after you approve it in a dialog';
        if (!opts.yes) {
          return {
            dryRun: true,
            [opts.remove ? 'disconnect' : 'connect']: found.map((t) => t.title),
            ...(opts.remove ? {} : { access, server: command }),
            hint: 'add --yes to do it',
          };
        }

        const results = found.map((t) => {
          // A tool refuses a name it already has: take the old entry out first (a missing one is not an error worth showing).
          const removed = run(t.bin, t.remove);
          if (opts.remove) return { tool: t.title, connected: false, ...(removed.status === 0 ? {} : { note: firstLine(removed.stderr || removed.stdout) }) };
          const added = run(t.bin, t.add(command));
          if (added.status !== 0) return { tool: t.title, connected: false, error: firstLine(added.stderr || added.stdout) || `exit ${added.status}` };
          return { tool: t.title, connected: true, access };
        });
        if (!opts.remove && results.every((r) => !r.connected)) {
          throw new ActionableError(`could not connect: ${results.map((r) => `${r.tool}: ${'error' in r ? r.error : 'failed'}`).join('; ')}`, `try the tool's own command: ${found[0].bin} ${found[0].add(command).join(' ')}`);
        }
        const next = opts.remove
          ? []
          : [
              'register your exchange keys: 2oolkit setup',
              `start ${results.filter((r) => r.connected).map((r) => r.tool).join(' or ')} and ask, for example: "show my balances"`,
              allowWrite ? 'to go back to read-only: 2oolkit connect --yes' : 'to let the AI trade as well: 2oolkit connect --allow-write --yes',
            ];
        if (isJson(opts)) return { results, ...(next.length ? { next } : {}) };
        // For a person: one line per tool, then the one thing they may want to change.
        for (const r of results) {
          const state = opts.remove ? 'disconnected' : r.connected ? `connected (${access})` : `not connected: ${'error' in r ? r.error : 'failed'}`;
          console.log(`${r.tool}: ${state}`);
        }
        if (next.length) console.log(next[2][0].toUpperCase() + next[2].slice(1));
        return undefined;
      }),
    );
}
