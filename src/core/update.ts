import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config';
import { writePrivateFile } from './files';

/**
 * "A newer version is out": a note in the terminal with the line that updates this installation.
 *
 * Once a day the release list of this program's own repository is asked for the latest version — one request to
 * GitHub, with nothing of this machine in it — and only when a person is at the terminal: never from a script, a
 * pipe, an AI tool's child process, CI or a test, and not at all with `TOOLKIT_NO_UPDATE_CHECK`. The request runs
 * beside the command; a command that ends first waits for it a moment (`UPDATE_GRACE_MS`) and then drops it, and an
 * attempt that got no answer is repeated an hour later, not at the next command. What comes back is used only if it
 * is a plain version number. Nothing is downloaded and nothing is run: updating stays the install line, which checks
 * what it downloads.
 */
export const RELEASE_REPO = 'haeminmoon/2oolkit-cli';
export const UPDATE_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** After an attempt without an answer (no network, a refusal, a command that ended first). */
export const UPDATE_RETRY_MS = 60 * 60 * 1000;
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

/** Whether `latest` is a later release than `installed`. Anything that is not `x.y.z` is never "newer". */
export function newerVersion(installed: string, latest: string): boolean {
  const a = parts(installed);
  const b = parts(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

/**
 * The line that updates the installation this program runs from: the install line for the one-file program the
 * install scripts set up, the npm line for the package. `undefined` when run from source — nothing to update.
 */
export function updateCommandFor(entry: string | undefined, platform: NodeJS.Platform = process.platform): string | undefined {
  if (!entry) return undefined;
  const file = entry.replace(/\\/g, '/');
  if (/\/2oolkit\.cjs$/.test(file)) {
    return platform === 'win32'
      ? `irm https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.ps1 | iex`
      : `curl -fsSL https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.sh | sh`;
  }
  if (/\/node_modules\/.*\/dist\/index\.js$/.test(file)) return `npm i -g https://github.com/${RELEASE_REPO}/releases/latest/download/2oolkit-cli.tgz`;
  return undefined;
}

interface Cache {
  /** When the release list last answered — or, after an attempt without an answer, a time that makes the next one due in an hour. */
  checkedAt: number;
  /** The latest version it named, without a leading `v`. */
  latest: string;
  /** When the note was last printed: once a day is enough. */
  shownAt?: number;
}

function readCache(file: string): Cache | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Cache> | null;
    if (!raw || typeof raw.checkedAt !== 'number' || typeof raw.latest !== 'string' || !parts(raw.latest)) return undefined;
    return { checkedAt: raw.checkedAt, latest: raw.latest.replace(/^v/, ''), ...(typeof raw.shownAt === 'number' ? { shownAt: raw.shownAt } : {}) };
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

export interface UpdateCheckOptions {
  /** The version of this program. */
  version: string;
  /** The file this program was started from (`process.argv[1]`). */
  entry?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: { isTTY?: boolean };
  stderr?: { isTTY?: boolean };
  platform?: NodeJS.Platform;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** Where the cache file is kept (default: `<config dir>/cache`). */
  cacheDir?: string;
}

export interface UpdateCheck {
  /**
   * Called when the command has ended: drops a request that is still under way and returns the lines to print —
   * none when this version is the latest known, or when the note was already shown today (`always` shows it anyway,
   * for `2oolkit --version`).
   */
  notice(always?: boolean): string[];
  /** Settles when the request has ended, one way or the other. */
  settled: Promise<void>;
}

/** What the entry does when the command has ended: a moment for an answer that is under way, then the note, if any. */
export async function updateNote(check: UpdateCheck, always = false, graceMs: number = UPDATE_GRACE_MS): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([check.settled, new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
  clearTimeout(timer);
  return check.notice(always);
}

const NOTHING: UpdateCheck = { notice: () => [], settled: Promise.resolve() };

/** Whether a person is there to read a note: both ends are a terminal, and nothing says this is a machine's run. */
export function wantsUpdateNote(env: NodeJS.ProcessEnv, stdout: { isTTY?: boolean }, stderr: { isTTY?: boolean }): boolean {
  return !!stdout.isTTY && !!stderr.isTTY && !env.CI && !env.VITEST && !env.TOOLKIT_NO_UPDATE_CHECK && !env.TOOLKIT_NO_FILE_INPUT;
}

export function startUpdateCheck(options: UpdateCheckOptions): UpdateCheck {
  const env = options.env ?? process.env;
  const command = updateCommandFor(options.entry, options.platform);
  if (!command || !parts(options.version) || !wantsUpdateNote(env, options.stdout ?? process.stdout, options.stderr ?? process.stderr)) return NOTHING;

  const now = options.now ?? Date.now;
  let file: string;
  try {
    file = path.join(options.cacheDir ?? path.join(getConfigDir(), 'cache'), CACHE_FILE);
  } catch {
    return NOTHING;
  }
  let cache = readCache(file);
  const abort = new AbortController();
  let settled = Promise.resolve();

  if (!cache || now() - cache.checkedAt >= UPDATE_CHECK_EVERY_MS || now() < cache.checkedAt) {
    // Recorded before the request: whatever becomes of it, the next attempt is an hour away, not the next command.
    cache = { latest: options.version.trim().replace(/^v/, ''), ...cache, checkedAt: now() - (UPDATE_CHECK_EVERY_MS - UPDATE_RETRY_MS) };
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
      cache = { checkedAt: now(), latest: tag.trim().replace(/^v/, ''), ...(cache?.shownAt !== undefined && cache.latest === tag.trim().replace(/^v/, '') ? { shownAt: cache.shownAt } : {}) };
      writeCache(file, cache);
    })()
      .catch(() => undefined) // no network, a refusal, an answer that is not JSON, or dropped below: try again another time
      .finally(() => clearTimeout(timer));
  }

  return {
    settled,
    notice(always = false): string[] {
      abort.abort();
      if (!cache || !newerVersion(options.version, cache.latest)) return [];
      if (!always && cache.shownAt !== undefined && now() >= cache.shownAt && now() - cache.shownAt < UPDATE_CHECK_EVERY_MS) return [];
      cache = { ...cache, shownAt: now() };
      writeCache(file, cache);
      return [`2oolkit ${cache.latest} is out — this is ${options.version} (새 버전이 나왔습니다). To update:`, `  ${command}`];
    },
  };
}
