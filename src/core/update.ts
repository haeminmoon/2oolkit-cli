import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config';
import { writePrivateFile } from './files';

/**
 * "A newer version is out": a note in the terminal after every command, for as long as that is so, with the line
 * that updates this installation.
 *
 * The command itself never talks to the network for it. It reads what is known from a small file; when that is
 * older than ten minutes it starts a copy of this program in the background (`2oolkit update --remember`), which
 * asks the release list of this program's own repository — one request to GitHub, with nothing of this machine in
 * it — and writes the answer down for the commands that follow. A command that has ended looks once more, for at
 * most `UPDATE_GRACE_MS`, whether the answer has come; it never waits for the network, so a network that does not
 * answer cannot hold it.
 *
 * Only when a person is at the terminal: never from a script, a pipe, an AI tool's child process, CI or a test, and
 * not at all with `TOOLKIT_NO_UPDATE_CHECK`. Only a plain version number is believed, kept or printed. Nothing is
 * downloaded and nothing is run by the note: updating is `2oolkit update` (or the install line), which checks what
 * it downloads.
 */
export const RELEASE_REPO = 'haeminmoon/2oolkit-cli';
/** How long an answer of the release list is used; also how long an attempt without an answer is left alone. */
export const UPDATE_CHECK_EVERY_MS = 10 * 60 * 1000;
/** How long the background copy waits for the release list. */
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;
/** How long a command that has ended looks for the answer of the background copy it started. */
export const UPDATE_GRACE_MS = 500;

const VERSION = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
const CACHE_FILE = 'update.json';

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

function parts(version: string): [number, number, number] | undefined {
  const m = VERSION.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

const plain = (version: string): string => version.trim().replace(/^v/, '');

/** Whether `latest` is a later release than `installed`. Anything that is not `x.y.z` is never "newer". */
export function newerVersion(installed: string, latest: string): boolean {
  const a = parts(installed);
  const b = parts(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

/**
 * Where this program runs from: the one file the install scripts set up (`<folder>/app/2oolkit.cjs`), the npm package,
 * or neither (the source, a build folder) — where there is nothing to update.
 */
export type Installation = { kind: 'script'; file: string } | { kind: 'npm' } | { kind: 'none' };

export function installationOf(entry: string | undefined): Installation {
  if (!entry) return { kind: 'none' };
  const file = entry.replace(/\\/g, '/');
  if (/\/app\/2oolkit\.cjs$/.test(file)) return { kind: 'script', file: entry };
  if (/\/node_modules\/.*\/dist\/index\.js$/.test(file)) return { kind: 'npm' };
  return { kind: 'none' };
}

/** The line that updates the installation this program runs from; `undefined` where there is nothing to update. */
export function updateCommandFor(entry: string | undefined): string | undefined {
  const installation = installationOf(entry);
  if (installation.kind === 'script') return '2oolkit update';
  if (installation.kind === 'npm') return `npm i -g https://github.com/${RELEASE_REPO}/releases/latest/download/2oolkit-cli.tgz`;
  return undefined;
}

interface Cache {
  /** When the release list was last asked (answered or not). */
  checkedAt: number;
  /** The latest version it named, without a leading `v`; this program's own version until it has answered. */
  latest: string;
}

function cacheFile(cacheDir?: string): string {
  return path.join(cacheDir ?? path.join(getConfigDir(), 'cache'), CACHE_FILE);
}

function readCache(file: string): Cache | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Cache> | null;
    if (!raw || typeof raw.checkedAt !== 'number' || typeof raw.latest !== 'string' || !parts(raw.latest)) return undefined;
    return { checkedAt: raw.checkedAt, latest: plain(raw.latest) };
  } catch {
    return undefined; // no file yet, or one that is not ours: start over
  }
}

/** Whether it was written: a note about a new version is never worth an error, but what could not be written down is not asked for either. */
function writeCache(file: string, cache: Cache): boolean {
  try {
    writePrivateFile(file, `${JSON.stringify(cache)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** The release list has answered (to `2oolkit update`, or to the background copy): the note uses that answer. */
export function rememberLatest(latest: string, cacheDir?: string, now: () => number = Date.now): void {
  if (!parts(latest)) return;
  try {
    writeCache(cacheFile(cacheDir), { checkedAt: now(), latest: plain(latest) });
  } catch {
    // only a note depends on it
  }
}

/** The latest released version as the release list names it; `undefined` for no answer or one that is not a version number. */
export async function fetchLatestVersion(fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs: number = UPDATE_CHECK_TIMEOUT_MS): Promise<string | undefined> {
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': '2oolkit-cli' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    const tag = ((await res.json()) as { tag_name?: unknown } | null)?.tag_name;
    return typeof tag === 'string' && parts(tag) ? plain(tag) : undefined;
  } catch {
    return undefined; // no network, a refusal, an answer that is not JSON: asked again later
  }
}

/** Start this program again in the background to ask the release list. Nothing of it is waited for. */
function refreshInBackground(entry: string): void {
  try {
    const child = spawn(process.execPath, [...process.execArgv, entry, 'update', '--remember'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, TOOLKIT_NO_UPDATE_CHECK: '1' } });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // it is asked again another time
  }
}

export interface UpdateCheckOptions {
  /** The version of this program. */
  version: string;
  /** The file this program was started from. */
  entry?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: { isTTY?: boolean };
  stderr?: { isTTY?: boolean };
  /** Ask the release list in the background and write the answer down (default: a detached copy of this program). */
  refresh?: (entry: string) => void;
  now?: () => number;
  /** Where the cache file is kept (default: `<config dir>/cache`). */
  cacheDir?: string;
}

export interface UpdateCheck {
  /** The lines to print when the command has ended — none when this version is the latest known. */
  notice(): string[];
  /** Whether the background copy this run started has written its answer down (true as well when none was started). */
  answered(): boolean;
}

/** What the entry does when the command has ended: a moment for the answer of the background copy, then the note, if any. */
export async function updateNote(check: UpdateCheck, graceMs: number = UPDATE_GRACE_MS): Promise<string[]> {
  for (const until = Date.now() + graceMs; !check.answered() && Date.now() < until; ) await new Promise((resolve) => setTimeout(resolve, 50));
  return check.notice();
}

const NOTHING: UpdateCheck = { notice: () => [], answered: () => true };

/** Whether a person is there to read a note: both ends are a terminal, and nothing says this is a machine's run. */
export function wantsUpdateNote(env: NodeJS.ProcessEnv, stdout: { isTTY?: boolean }, stderr: { isTTY?: boolean }): boolean {
  return !!stdout.isTTY && !!stderr.isTTY && !env.CI && !env.VITEST && !env.TOOLKIT_NO_UPDATE_CHECK && !env.TOOLKIT_NO_FILE_INPUT;
}

export function startUpdateCheck(options: UpdateCheckOptions): UpdateCheck {
  const env = options.env ?? process.env;
  const entry = options.entry;
  const command = updateCommandFor(entry);
  if (!entry || !command || !parts(options.version) || !wantsUpdateNote(env, options.stdout ?? process.stdout, options.stderr ?? process.stderr)) return NOTHING;

  const now = options.now ?? Date.now;
  let file: string;
  try {
    file = cacheFile(options.cacheDir);
  } catch {
    return NOTHING;
  }
  const known = readCache(file);
  let asked: number | undefined;
  if (!known || now() - known.checkedAt >= UPDATE_CHECK_EVERY_MS || now() < known.checkedAt) {
    // Written down before anything is asked: whatever becomes of the request, the next one is ten minutes away — and
    // where nothing can be written down (a folder that is not writable), nothing is asked at every command either.
    const mark = { latest: known?.latest ?? plain(options.version), checkedAt: now() };
    if (writeCache(file, mark)) {
      asked = mark.checkedAt;
      (options.refresh ?? refreshInBackground)(entry);
    }
  }

  return {
    answered: () => asked === undefined || readCache(file)?.checkedAt !== asked,
    notice(): string[] {
      const latest = readCache(file)?.latest;
      if (!latest || !newerVersion(options.version, latest)) return [];
      return [`2oolkit ${latest} is out — this is ${options.version} (새 버전이 나왔습니다). To update:`, `  ${command}`];
    },
  };
}
