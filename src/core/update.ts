import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config';
import { writePrivateFile } from './files';

/**
 * "A newer version is out": a note in the terminal after every command, for as long as that is so, with the line
 * that updates this installation.
 *
 * Whether there is a newer version is asked of the release list of this program's own repository — one request to
 * GitHub, with nothing of this machine in it — and the answer is used for ten minutes, so a row of commands asks
 * once. Only when a person is at the terminal: never from a script, a pipe, an AI tool's child process, CI or a
 * test, and not at all with `TOOLKIT_NO_UPDATE_CHECK`. The request runs beside the command; a command that ends
 * first waits for it a moment (`UPDATE_GRACE_MS`) and then drops it. What comes back is used only if it is a plain
 * version number. Nothing is downloaded and nothing is run by the note: updating is `2oolkit update` (or the install
 * line), which checks what it downloads.
 */
export const RELEASE_REPO = 'haeminmoon/2oolkit-cli';
/** How long an answer of the release list is used; also how long an attempt without an answer is left alone. */
export const UPDATE_CHECK_EVERY_MS = 10 * 60 * 1000;
export const UPDATE_CHECK_TIMEOUT_MS = 3_000;
/** How long a command that has ended waits for an answer that is still under way. */
export const UPDATE_GRACE_MS = 700;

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

function writeCache(file: string, cache: Cache): void {
  try {
    writePrivateFile(file, `${JSON.stringify(cache)}\n`);
  } catch {
    // a note about a new version is never worth an error
  }
}

/** `2oolkit update` has just asked the release list itself: the note uses that answer. */
export function rememberLatest(latest: string, cacheDir?: string, now: () => number = Date.now): void {
  if (!parts(latest)) return;
  try {
    writeCache(cacheFile(cacheDir), { checkedAt: now(), latest: plain(latest) });
  } catch {
    // only a note depends on it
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
  fetchImpl?: FetchLike;
  now?: () => number;
  /** Where the cache file is kept (default: `<config dir>/cache`). */
  cacheDir?: string;
}

export interface UpdateCheck {
  /** Called when the command has ended: drops a request that is still under way and returns the lines to print — none when this version is the latest known. */
  notice(): string[];
  /** Settles when the request has ended, one way or the other. */
  settled: Promise<void>;
}

/** What the entry does when the command has ended: a moment for an answer that is under way, then the note, if any. */
export async function updateNote(check: UpdateCheck, graceMs: number = UPDATE_GRACE_MS): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([check.settled, new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
  clearTimeout(timer);
  return check.notice();
}

const NOTHING: UpdateCheck = { notice: () => [], settled: Promise.resolve() };

/** Whether a person is there to read a note: both ends are a terminal, and nothing says this is a machine's run. */
export function wantsUpdateNote(env: NodeJS.ProcessEnv, stdout: { isTTY?: boolean }, stderr: { isTTY?: boolean }): boolean {
  return !!stdout.isTTY && !!stderr.isTTY && !env.CI && !env.VITEST && !env.TOOLKIT_NO_UPDATE_CHECK && !env.TOOLKIT_NO_FILE_INPUT;
}

export function startUpdateCheck(options: UpdateCheckOptions): UpdateCheck {
  const env = options.env ?? process.env;
  const command = updateCommandFor(options.entry);
  if (!command || !parts(options.version) || !wantsUpdateNote(env, options.stdout ?? process.stdout, options.stderr ?? process.stderr)) return NOTHING;

  const now = options.now ?? Date.now;
  let file: string;
  try {
    file = cacheFile(options.cacheDir);
  } catch {
    return NOTHING;
  }
  let cache = readCache(file);
  const abort = new AbortController();
  let settled = Promise.resolve();

  if (!cache || now() - cache.checkedAt >= UPDATE_CHECK_EVERY_MS || now() < cache.checkedAt) {
    // Recorded before the request: whatever becomes of it, the next one is ten minutes away, not the next command.
    cache = { latest: cache?.latest ?? plain(options.version), checkedAt: now() };
    writeCache(file, cache);
    const timer = setTimeout(() => abort.abort(), UPDATE_CHECK_TIMEOUT_MS);
    timer.unref?.();
    const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);
    settled = (async () => {
      const res = await fetchImpl(`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': '2oolkit-cli' },
        signal: abort.signal,
      });
      if (!res.ok) return;
      const tag = ((await res.json()) as { tag_name?: unknown } | null)?.tag_name;
      if (typeof tag !== 'string' || !parts(tag) || abort.signal.aborted) return;
      cache = { checkedAt: now(), latest: plain(tag) };
      writeCache(file, cache);
    })()
      .catch(() => undefined) // no network, a refusal, an answer that is not JSON, or dropped below: asked again later
      .finally(() => clearTimeout(timer));
  }

  return {
    settled,
    notice(): string[] {
      abort.abort();
      if (!cache || !newerVersion(options.version, cache.latest)) return [];
      return [`2oolkit ${cache.latest} is out — this is ${options.version} (새 버전이 나왔습니다). To update:`, `  ${command}`];
    },
  };
}
