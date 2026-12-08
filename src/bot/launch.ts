import { createHash, randomBytes } from 'crypto';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { isSensitiveSpec, parseSwitch, resolveCredentials } from '../core/config';
import { ActionableError } from '../core/errors';
import { systemProgram, windowsProcessPath } from '../core/windows';
import type { ExchangeModule } from '../core/types';
import { credentialDestinationProblem, environmentNotDelivered, isReservedVariable, selectsEnvironment, type StrategyInfo } from './catalog';
import { DAY_FILE, localDay, LOG_WRITER, START_FILE, tidyLogFolder } from './log-writer';
import { botDir, botsRoot, ensurePrivateDir, instancesRoot, readJsonFile, writePrivateFile } from './paths';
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
  /**
   * A salted fingerprint of each sensitive value the bot was started with (never the value). The log reader masks
   * with what the profiles hold now; when a fingerprint no longer matches, the log may contain a key it cannot mask.
   */
  keyChecks?: { salt: string; sums: Record<string, string> };
  /** The output goes through a log writer of its own (`log-writer.ts`), which ends it with a line when the bot is gone. */
  logWriter?: boolean;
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
  /** The same values with the setting each one is (`okx:main.secretKey`), for the fingerprints kept in the run record. */
  checked: Array<{ id: string; value: string }>;
}

/** The environment of one start: each slot's profile resolved now, mapped to the variables the strategy reads. */
export function buildLaunch(def: BotDefinition, strategy: StrategyInfo, modules: ExchangeModule[], opts: { port: number; base?: Record<string, string> }): Launch {
  const env: Record<string, string> = { ...(opts.base ?? baseEnvironment()) };
  const sensitive: string[] = [];
  const checked: Array<{ id: string; value: string }> = [];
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
    // checked when the bot was planned, and again here: the account may have been changed since
    const envSpecs = ex.credentials.filter((c) => selectsEnvironment(c.key));
    const lost = environmentNotDelivered(envSpecs, slot, Object.fromEntries(envSpecs.map((c) => [c.key, creds[c.key]])));
    if (lost) {
      throw new ActionableError(`${ex.id}:${bound.profile} is set to ${lost}, but the bot program is not told that setting for ${ex.id} accounts: it would use the real environment with this account`, 'use an account for the real environment');
    }
    for (const [key, variable] of Object.entries(slot.env)) {
      const spec = ex.credentials.find((c) => c.key === key);
      const given = creds[key];
      if (!spec || given === undefined || given === '') continue;
      const value = selectsEnvironment(key) ? deliveredEnvironment(ex, key, creds, `${ex.id}:${bound.profile}`) : given;
      // checked when the bot was planned, and again here, where the key is actually handed over
      const problem = credentialDestinationProblem(ex.id, spec, variable, ex.credentials);
      if (problem) throw new ActionableError(`the strategy catalog is not usable for ${strategy.id}: ${problem}`, 'install the runtime again with the catalog of its own release (2oolkit bot install)');
      if (isReservedVariable(variable)) throw new ActionableError(`the strategy catalog delivers ${ex.id}.${key} in ${variable}, a name that changes how a program runs`);
      if (value.includes('\0')) throw new ActionableError(`${ex.id}:${bound.profile}.${key} contains a character that cannot be passed to a program`);
      const earlier = setBy.get(variable);
      if (earlier !== undefined && env[variable] !== value) {
        throw new ActionableError(`accounts ${earlier} and ${slot.slot} need different values for ${variable} (${key}), but the strategy reads only one`, 'use two accounts with the same setting there, e.g. both on the same environment');
      }
      env[variable] = value;
      setBy.set(variable, slot.slot);
      if (isSensitiveSpec(spec)) {
        sensitive.push(value);
        checked.push({ id: `${ex.id}:${bound.profile}.${key}`, value });
      }
    }
  }
  env.TRADING_TYPE = strategy.id;
  env.AUTO_UPDATE = 'false'; // the version that runs is the one this CLI verified, not one the runtime fetches itself
  env.PORT = String(opts.port);
  return { env, sensitive, checked };
}

/**
 * An environment setting as the bot program reads it: a switch as `true` / `false`, a name as the exchange module
 * names the environment. A program compares with one word — `ARCUS_TESTNET=1`, which this program reads as testnet,
 * is "not true" to it, and a wallet key is valid on the real network too. What cannot be read is refused.
 */
function deliveredEnvironment(ex: ExchangeModule, key: string, creds: Record<string, string | undefined>, account: string): string {
  if (/^(testnet|demo)$/i.test(key)) return parseSwitch(creds[key], `${account}.${key}`) ? 'true' : 'false';
  if (!ex.environment) return (creds[key] ?? '').trim().toLowerCase();
  try {
    return ex.environment(creds, {});
  } catch (err) {
    throw new ActionableError(`${account}.${key}: ${err instanceof Error ? err.message : String(err)}`, `2oolkit config set ${ex.id} ${key} --profile ${account.split(':')[1]}`);
  }
}

/** Replace every occurrence of a sensitive value (8 characters or more) in text that is about to be shown. */
export function redact(text: string, sensitive: string[]): string {
  let out = text;
  const forms = new Set<string>();
  for (const value of sensitive) {
    forms.add(value);
    // the ways a careless program prints a value: in a URL, in JSON, as base64 or hex of its bytes
    const bytes = Buffer.from(value, 'utf8');
    forms.add(encodeURIComponent(value));
    forms.add(JSON.stringify(value).slice(1, -1));
    forms.add(bytes.toString('base64'));
    forms.add(bytes.toString('base64').replace(/=+$/, ''));
    forms.add(bytes.toString('base64url'));
    forms.add(bytes.toString('hex'));
    if (/^0x[0-9a-fA-F]+$/.test(value)) forms.add(value.slice(2));
    else if (/^[0-9a-fA-F]{16,}$/.test(value)) forms.add(`0x${value}`);
    // the bytes as Node prints a Buffer (`<Buffer 6a 3f …>`: the first 50 of them), and of a hex key the bytes it
    // stands for
    const spaced = (b: Buffer) => [Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' '), Array.from(b.subarray(0, 50), (x) => x.toString(16).padStart(2, '0')).join(' ')];
    for (const form of spaced(bytes)) forms.add(form);
    const hex = value.replace(/^0x/i, '');
    if (/^([0-9a-fA-F]{2}){8,}$/.test(hex)) for (const form of spaced(Buffer.from(hex, 'hex'))) forms.add(form);
  }
  // hex is hex in either case
  for (const form of [...forms]) {
    if (/^[0-9a-fA-F ]+$/.test(form) && /[a-fA-F]/.test(form)) {
      forms.add(form.toLowerCase());
      forms.add(form.toUpperCase());
    }
  }
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    if (form.length >= 8) out = out.split(form).join('[redacted]');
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
  if (/^Z/.test(line)) return false; // a zombie has ended
  // The executable has to be what runs (alone, or as the script of an interpreter), and the process has to sit in the
  // bot's own folder, where the launcher started it. A program that merely has the path among its arguments — or a
  // later process that got the same pid — does neither.
  const command = line.replace(/^\S+\s+/, '');
  const runsIt = command === run.executable || command.startsWith(`${run.executable} `) || command.endsWith(` ${run.executable}`);
  if (!runsIt) return false;
  const cwd = workingDirectoryOf(run.pid);
  return cwd === undefined || samePath(cwd, path.dirname(run.executable));
}

const samePath = (a: string, b: string): boolean => {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
};

/** The folder a process is running in; `undefined` when this system gives no way to ask. */
function workingDirectoryOf(pid: number): string | undefined {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`); // Linux
  } catch {
    // not Linux, or not ours to look at
  }
  const lsof = ['/usr/sbin/lsof', '/usr/bin/lsof'].find((f) => fs.existsSync(f));
  if (!lsof) return undefined;
  const r = spawnSync(lsof, ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5_000 });
  const line = r.status === 0 ? r.stdout.split('\n').find((l) => l.startsWith('n')) : undefined;
  return line ? line.slice(1) : undefined;
}

/**
 * The record of the last start. It is trusted only as far as it describes a process of this bot: a whole process
 * group is signalled from it, so a pid that is not a plain process id, or an executable outside the bot's own folder,
 * makes the record void.
 */
export function readRun(name: string): RunState | undefined {
  const run = readJsonFile<RunState>(runFile(name));
  if (!run || !Number.isInteger(run.pid) || run.pid <= 1 || typeof run.executable !== 'string') return undefined;
  if (path.dirname(run.executable) !== workDir(name)) return undefined;
  // The log it names is read back and shown: it has to be a file of this bot's own log folder.
  if (typeof run.log !== 'string' || path.dirname(run.log) !== logsDir(name)) return undefined;
  return run;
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
  const common = { startedAt: run.startedAt, version: run.version, log: logFileOf(name) ?? run.log };
  if (run.stoppedAt) return { state: 'stopped', ...common, stoppedAt: run.stoppedAt };
  if (isOurs(run)) return { state: 'running', pid: run.pid, ...common, port: run.port, uptimeSeconds: Math.max(0, Math.round((now() - Date.parse(run.startedAt)) / 1000)) };
  return { state: 'exited', ...common };
}

/**
 * The addresses of this machine, other than the loopback one, on which `port` accepts a connection — that is, where
 * other machines on the same network can reach it. The bot program serves an HTTP port of its own for each bot and
 * has no login on it; whether it answers only to this machine is up to that program, so it is looked at rather than
 * assumed. A plain connect that is closed at once; nothing is sent.
 */
export async function reachableFromNetwork(port: number, addresses: string[] = networkAddresses(), timeoutMs = 300): Promise<string[]> {
  const tries = addresses.map(
    (host) =>
      new Promise<string | undefined>((resolve) => {
        const socket = net.connect({ host, port });
        const done = (value: string | undefined) => {
          socket.destroy();
          resolve(value);
        };
        socket.setTimeout(timeoutMs, () => done(undefined));
        socket.once('connect', () => done(host));
        socket.once('error', () => done(undefined));
      }),
  );
  return (await Promise.all(tries)).filter((host): host is string => host !== undefined);
}

/** This machine's IPv4 addresses on its networks (not 127.0.0.1). */
export function networkAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

/** What to tell the person when a bot's port answers beyond this machine. */
export function networkWarning(port: number, addresses: string[]): string {
  return `the bot program's own port ${port} answers to other machines on this network (at ${addresses.join(', ')}). It has no login: anyone who can reach this computer there can call it. Keep this computer behind a firewall or on a network you trust`;
}

/** A port nothing listens on at this moment, as the system hands it out. */
function systemPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * The port for a bot: free now, and not the port of any other bot. "Free now" is not enough — the bot program opens
 * its port seconds after it starts, so a port handed to one bot still looks free when the next bot asks.
 */
export async function freePort(taken: Set<number> = new Set(), ask: () => Promise<number> = systemPort): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const port = await ask();
    if (!taken.has(port)) return port;
  }
  throw new ActionableError('no free port was found for the bot (every port the system offered belongs to another bot)');
}

/** The ports other bots were started with and have not been stopped since: theirs, whether or not they are open yet. */
export function portsOfOtherBots(name: string): Set<number> {
  const taken = new Set<number>();
  let entries: string[];
  try {
    entries = fs.readdirSync(instancesRoot());
  } catch {
    return taken;
  }
  for (const other of entries) {
    if (other === name) continue;
    const run = readJsonFile<{ port?: unknown; stoppedAt?: unknown }>(path.join(instancesRoot(), other, 'run.json'));
    if (run && typeof run.port === 'number' && !run.stoppedAt) taken.add(run.port);
  }
  return taken;
}

/** One port assignment at a time across all bots of this folder (a lock file; a start that died leaves one, which expires). */
async function withPortLock<T>(fn: () => Promise<T>): Promise<T> {
  const file = path.join(ensurePrivateDir(botsRoot()), 'ports.lock');
  const giveUp = Date.now() + 15_000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let age = 0;
      try {
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch {
        continue; // released in between
      }
      if (age > 30_000) fs.rmSync(file, { force: true });
      else if (Date.now() > giveUp) throw new ActionableError('another bot is being started right now', 'try again in a moment');
      else await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** The runtime looks for its settings (and writes its files) next to its own executable: give each bot its own copy of the name. */
export function placeExecutable(runtime: InstalledRuntime, dir: string): string {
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

interface LogSink {
  /** What the bot's output goes to: the writer's input, or (where no writer could be started) the day's file. */
  stdio: number | NodeJS.WritableStream;
  /** The day's file at the start. */
  file: string;
  /** Settled when everything the bot printed is in the file (at once for a file the bot writes itself). */
  written: Promise<void>;
  /** Whether a writer of its own takes the output (it then ends the output with a line of its own). */
  writer: boolean;
  /** Hands the writer's input over to the bot: this process keeps no end of it open. */
  release: () => void;
}

/**
 * Where a start's output goes: the day files of the bot's log folder, through `LOG_WRITER` (see `log-writer.ts`). A
 * Node.js that cannot be started for it leaves the bot writing into the day's file itself, as one file per day.
 */
function openLog(name: string, label: string, at: Date): LogSink {
  const dir = ensurePrivateDir(logsDir(name));
  tidyLogFolder(dir, at);
  const file = path.join(dir, `${localDay(at)}.log`);
  const writer = spawn(process.execPath, ['-e', LOG_WRITER, dir, label], {
    // no folder of ours: Windows does not let a folder go while a program runs in it, and the writer ends a moment
    // after the bot does
    cwd: path.parse(dir).root,
    env: baseEnvironment(),
    stdio: ['pipe', 'ignore', 'ignore'],
    detached: true,
    windowsHide: true,
  });
  writer.on('error', () => undefined); // a writer that did not start: the stream below reports nothing either
  if (writer.pid !== undefined && writer.stdin) {
    const input = writer.stdin;
    input.on('error', () => undefined);
    const written = new Promise<void>((resolve) => writer.once('exit', () => resolve()));
    writer.unref();
    return {
      stdio: input,
      file,
      written,
      writer: true,
      release: () => {
        input.destroy();
        (input as unknown as { unref?: () => void }).unref?.();
      },
    };
  }
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  const two = (n: number) => String(n).padStart(2, '0');
  // after a line that was cut off (a writer that was killed), the start line starts a line of its own
  const size = fs.fstatSync(fd).size;
  let partial = false;
  if (size > 0) {
    const last = Buffer.alloc(1);
    const r = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      fs.readSync(r, last, 0, 1, size - 1);
    } finally {
      fs.closeSync(r);
    }
    partial = last[0] !== 0x0a;
  }
  fs.writeSync(fd, `${partial ? '\n' : ''}${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ---- 2oolkit: ${label} ----\n`);
  return { stdio: fd, file, written: Promise.resolve(), writer: false, release: () => fs.closeSync(fd) };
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
  /** Ask the system for a port nothing listens on right now (default: `systemPort`). */
  askPort?: () => Promise<number>;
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
  // One start of a bot at a time. Without this, two starts at the same moment both see "not running", both launch, and
  // the record keeps one pid: the other process runs on with the account's keys where no command can see or stop it.
  const release = lockStart(def.name);
  try {
    return await startLocked(def, opts, now);
  } finally {
    release();
  }
}

// A start that waits for a newer bot version (a detached run of this CLI downloads it, then starts the bot) is
// cancelled by \`bot stop\` through a file the run looks for right before it would start the bot.
const cancelFile = (name: string) => path.join(botDir(name), 'start.cancel');

/** Tell a start that is waiting for a download not to start the bot. */
export function requestStartCancel(name: string): void {
  writePrivateFile(cancelFile(name), `${new Date().toISOString()}\n`);
}

/** Whether the start under way was cancelled (and the cancel is used up). */
export function takeStartCancel(name: string): boolean {
  if (!fs.existsSync(cancelFile(name))) return false;
  fs.rmSync(cancelFile(name), { force: true });
  return true;
}

/** A cancel that was meant for an earlier start. */
export function clearStartCancel(name: string): void {
  fs.rmSync(cancelFile(name), { force: true });
}

function lockStart(name: string): () => void {
  const file = path.join(ensurePrivateDir(botDir(name)), 'start.lock');
  for (let attempt = 0; ; attempt += 1) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return () => fs.rmSync(file, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      // Held by a start that is still going on — or left behind by one that died.
      let holder = 0;
      let age = Infinity;
      try {
        holder = Number(fs.readFileSync(file, 'utf8').trim());
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch {
        // went away in between: try again
      }
      if (attempt === 0 && (!Number.isInteger(holder) || holder <= 0 || !alive(holder) || age > 2 * 60_000)) {
        // Move it aside rather than delete it: of several commands that find the same leftover, one rename succeeds.
        // If what was moved is not the leftover that was seen (someone took the lock in between), it is put back.
        const aside = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`;
        try {
          fs.renameSync(file, aside);
          const moved = Number(fs.readFileSync(aside, 'utf8').trim());
          if (moved !== holder) {
            try {
              fs.linkSync(aside, file);
            } catch {
              // taken again meanwhile: that command holds it
            }
            fs.rmSync(aside, { force: true });
            throw new ActionableError(`bot ${name} is being started by another command right now`, `check it in a moment: 2oolkit bot status ${name}`);
          }
          fs.rmSync(aside, { force: true });
        } catch (moveErr) {
          if (moveErr instanceof ActionableError) throw moveErr;
          // gone already: another command cleared it
        }
        continue;
      }
      throw new ActionableError(`bot ${name} is being started by another command right now`, `check it in a moment: 2oolkit bot status ${name}`);
    }
  }
}

async function startLocked(def: BotDefinition, opts: StartOptions, now: () => Date): Promise<StartResult> {
  if (botStatus(def.name).state === 'running') throw new ActionableError(`bot ${def.name} is already running`, `2oolkit bot stop ${def.name} --yes`);
  // From choosing the port to recording it, one bot at a time: two bots started at the same moment must not be
  // given the same port. (The wait that follows — has it stayed up? — is each bot's own.)
  const begun = await withPortLock(() => begin(def, opts, now));
  let timer: NodeJS.Timeout | undefined;
  const exit = await Promise.race([begun.ended, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), opts.settleMs ?? DEFAULT_SETTLE_MS)))]);
  if (timer) clearTimeout(timer);
  if (exit) {
    // what it printed last is what says why: wait for it to be in the file (a moment; never long)
    await Promise.race([begun.written, sleep(2_000)]);
    return { started: false, version: begun.run.version, log: begun.run.log, exit };
  }
  begun.child.unref(); // from here on it is on its own
  return { started: true, pid: begun.run.pid, port: begun.run.port, version: begun.run.version, log: begun.run.log };
}

/** Choose a port no other bot has, start the process and record it. */
async function begin(def: BotDefinition, opts: StartOptions, now: () => Date): Promise<{ child: ChildProcess; run: RunState; ended: Promise<StartResult['exit']>; written: Promise<void> }> {
  const port = await freePort(portsOfOtherBots(def.name), opts.askPort);
  const launch = buildLaunch(def, opts.strategy, opts.modules, { port, base: opts.base });

  const dir = ensurePrivateDir(workDir(def.name));
  const executable = placeExecutable(opts.runtime, dir);
  writeSettingsFile(def);
  const sink = openLog(def.name, `bot ${def.name} started (bot program ${opts.runtime.version})`, now());
  const log = sink.file;
  let child: ChildProcess;
  try {
    child = spawn(executable, [], { cwd: dir, env: launch.env, detached: true, stdio: ['ignore', sink.stdio as never, sink.stdio as never], windowsHide: true });
  } finally {
    sink.release();
  }
  const ended = new Promise<StartResult['exit']>((resolve) => {
    child.once('error', (err) => resolve({ code: null, signal: null, error: err.message }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const salt = randomBytes(16).toString('hex');
  const sums = Object.fromEntries(launch.checked.map((c) => [c.id, fingerprintOf(salt, c.value)]));
  const run: RunState = {
    pid: child.pid ?? -1,
    startedAt: now().toISOString(),
    version: opts.runtime.version,
    port,
    executable,
    log,
    accounts: def.accounts,
    keyChecks: { salt, sums },
    ...(sink.writer ? { logWriter: true } : {}),
  };
  writePrivateFile(runFile(def.name), `${JSON.stringify(run, null, 2)}\n`);
  return { child, run, ended, written: sink.written };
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
  if (stopped) {
    writePrivateFile(runFile(name), `${JSON.stringify({ ...run, stoppedAt: (opts.now?.() ?? new Date()).toISOString() }, null, 2)}\n`);
    // its writer ends the output a moment later; a stop returns once it has (or after 3 s): what is read next has
    // the end in it, and on Windows the folder can be removed right after
    if (run.logWriter) await outputClosed(name, 3_000);
  }
  return { was, stopped };
}

const END_LINE = '---- 2oolkit: the output of the bot ended ----\n';

/** Wait until the newest log file ends with the writer's last line. */
async function outputClosed(name: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    const file = logFileOf(name);
    if (file) {
      try {
        const fd = fs.openSync(file, 'r');
        try {
          const size = fs.fstatSync(fd).size;
          const tail = Buffer.alloc(Math.min(size, END_LINE.length));
          fs.readSync(fd, tail, 0, tail.length, size - tail.length);
          if (tail.toString('utf8') === END_LINE) return true;
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // gone meanwhile
      }
    }
    if (Date.now() >= until) return false;
    await sleep(50);
  }
}

// ─── logs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const TAIL_BYTES = 512 * 1024;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** What is left of terminal control after colours are removed: it must not reach a terminal or a model as is. */
// eslint-disable-next-line no-control-regex
/** What a terminal (or a reader) would act on rather than show: C0 and C1 controls, line and paragraph separators, direction overrides. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const fingerprintOf = (salt: string, value: string) => createHash('sha256').update(`${salt}\u0000${value}`).digest('hex').slice(0, 32);

/**
 * The last lines a bot printed, for showing — or the reason they cannot be shown. A line is shown only when every
 * key the bot ran with can still be masked in it: the accounts it was started with and the ones it has now must all
 * resolve, and resolve to the keys it was started with. Otherwise nothing is shown rather than a line with a key.
 */
export function showableLog(def: BotDefinition, modules: ExchangeModule[], lines: number): { file?: string; lines: string[]; withheld?: string } {
  const mask = maskValues(def, modules);
  return 'withheld' in mask ? { lines: [], withheld: mask.withheld } : readLog(def.name, lines, mask.values);
}

/**
 * Every key a bot ran with and has now, to be masked in what it printed — or why that cannot be done: an account
 * that does not resolve, or keys that are not the ones the bot was started with (the earlier ones are not known).
 */
export function maskValues(def: BotDefinition, modules: ExchangeModule[]): { values: string[] } | { withheld: string } {
  const run = readRun(def.name);
  const bindings = new Map<string, { exchange: string; profile: string }>();
  for (const b of [...Object.values(def.accounts), ...Object.values(run?.accounts ?? {})]) bindings.set(`${b.exchange}:${b.profile}`, b);
  const values: string[] = [];
  const current = new Map<string, string>();
  for (const [id, bound] of bindings) {
    const ex = modules.find((m) => m.id === bound.exchange);
    if (!ex) return { withheld: `the output is not shown: ${id} belongs to an exchange this version does not know, so its keys cannot be masked` };
    try {
      const specs = ex.credentials.filter(isSensitiveSpec);
      const creds = resolveCredentials(ex.id, specs, bound.profile);
      for (const spec of specs) {
        const v = creds[spec.key];
        if (!v) continue;
        values.push(v);
        current.set(`${id}.${spec.key}`, v);
      }
    } catch {
      return { withheld: `the output is not shown: the keys of ${id}, which this bot ran with, cannot be read right now, so they could not be masked` };
    }
  }
  for (const [id, sum] of Object.entries(run?.keyChecks?.sums ?? {})) {
    const now = current.get(id);
    if (now === undefined || fingerprintOf(run!.keyChecks!.salt, now) !== sum) {
      return { withheld: `the output is not shown: ${id.split('.')[0]} has different keys now than when this bot was started, so the earlier ones could not be masked. Restart the bot to see its output again` };
    }
  }
  return { values };
}

/**
 * The files of a bot's output, oldest first: a file per day (and one per start from versions before that), by when
 * each was last written. Only plain files of its own log folder count: a link put there is not read.
 */
function logFiles(name: string): string[] {
  const dir = logsDir(name);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const found: Array<{ file: string; at: number }> = [];
  for (const f of names) {
    if (!DAY_FILE.test(f) && !START_FILE.test(f)) continue;
    const file = path.join(dir, f);
    try {
      const st = fs.lstatSync(file);
      if (st.isFile()) found.push({ file, at: st.mtimeMs });
    } catch {
      // gone meanwhile
    }
  }
  return found.sort((a, b) => a.at - b.at || (a.file < b.file ? -1 : 1)).map((x) => x.file);
}

/** The days of output that are kept (`YYYY-MM-DD`), newest first. */
export function logDays(name: string): string[] {
  return logFiles(name)
    .map((f) => path.basename(f))
    .filter((f) => DAY_FILE.test(f))
    .map((f) => f.slice(0, 10))
    .sort()
    .reverse();
}

/** Remove a bot's output that is older than the days kept (`KEEP_DAYS`). A running bot's writer does it as well, each day. */
export function tidyLogs(name: string, now: Date = new Date()): void {
  tidyLogFolder(logsDir(name), now);
}

/** The file a bot's output is in now: the newest of its log folder. */
export function logFileOf(name: string): string | undefined {
  const all = logFiles(name);
  return all[all.length - 1];
}

function tailOf(file: string): { text: string; cut: boolean } {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return { text: buf.toString('utf8'), cut: start > 0 };
  } finally {
    fs.closeSync(fd);
  }
}

/** The line the log writer starts each start's output with (after the time). */
const START_LINE = /^\d\d:\d\d:\d\d ---- 2oolkit: bot \S+ started /;

/**
 * The last lines the bot printed since its last start, with every sensitive value of its accounts replaced. Only the
 * last start's: an earlier one may have run with other keys, which can no longer be masked. A day file holds the
 * starts of that day one after another, each from the line `bot <name> started`; a start may run over several days.
 */
export function readLog(name: string, lines: number, sensitive: string[]): { file?: string; lines: string[] } {
  const files = logFiles(name);
  if (!files.length) return { lines: [] };
  let shown: string[] = [];
  // the newest file first, then the one before while there are not enough lines (a new day has few)
  for (let i = files.length - 1; i >= 0 && i >= files.length - 8 && shown.length < lines; i -= 1) {
    const { text, cut } = tailOf(files[i]);
    const part = redact(text.replace(ANSI, '').replace(CONTROL, ''), sensitive).split(/\r?\n/);
    if (cut) part.shift(); // the first line of a cut is partial
    while (part.length && part[part.length - 1] === '') part.pop();
    let from = -1;
    for (let j = part.length - 1; j >= 0; j -= 1) {
      if (START_LINE.test(part[j])) {
        from = j;
        break;
      }
    }
    shown = [...part.slice(Math.max(0, from)), ...shown];
    // where this start began; a file of one start (as earlier versions wrote them); more than is ever asked for
    if (from >= 0 || START_FILE.test(path.basename(files[i])) || cut) break;
  }
  return { file: files[files.length - 1], lines: shown.slice(-lines) };
}
