import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { ActionableError } from '../core/errors';
import { absentCatalog, type BotCatalog, parseCatalog, RUNTIME_VERSION } from './catalog';
import { ensurePrivateDir, readJsonFile, runtimeRoot, writePrivateFile } from './paths';
import { readInputFile } from '../core/cli';

/**
 * The bot runtime is one executable per platform, published as release files of a GitHub repository. Installing it
 * means: look the release up, download the file for this platform, and keep it only if its size and SHA-256 are the
 * ones the release lists. The digest comes from the same place as the file, so this proves the download is the
 * published file — not who published it.
 */
export const DEFAULT_RELEASE_REPO = 'haeminmoon/2oolkit-bot-release';
/** Release file with the strategy catalog of that version. */
export const CATALOG_ASSET = '2oolkit-bot-catalog.json';
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
/** No release file comes near this (the bot program is about 460 MB). */
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

/** `owner/name` of the release repository (`TOOLKIT_BOT_REPO` overrides the default). */
export function releaseRepo(env: NodeJS.ProcessEnv = process.env): string {
  const repo = env.TOOLKIT_BOT_REPO?.trim() || DEFAULT_RELEASE_REPO;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new ActionableError(`TOOLKIT_BOT_REPO must be "<owner>/<repository>", got "${repo}"`);
  return repo;
}

/** Name of the release file for a platform. */
export function runtimeAssetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if (platform === 'darwin' && arch === 'arm64') return '2oolkit-bot-macos-arm64';
  if (platform === 'darwin' && arch === 'x64') return '2oolkit-bot-macos-x64';
  if (platform === 'win32' && arch === 'x64') return '2oolkit-bot-win-x64.exe';
  if (platform === 'linux' && arch === 'x64') return '2oolkit-bot-linux-x64';
  if (platform === 'linux' && arch === 'arm64') return '2oolkit-bot-linux-arm64';
  throw new ActionableError(`the bot runtime is not built for ${platform}/${arch}`, 'supported: macOS (Apple Silicon, Intel), Windows x64, Linux x64 and arm64');
}

export interface ReleaseAsset {
  name: string;
  size: number;
  /** Lower-case hex, when the release lists one. */
  sha256?: string;
  url: string;
}

export interface ReleaseInfo {
  repo: string;
  tag: string;
  version: string;
  assets: ReleaseAsset[];
}

/**
 * The oldest runtime this CLI starts. Earlier ones do not honour AUTO_UPDATE=false: they would replace themselves
 * with whatever is newest, unverified, and carry on outside this CLI's sight.
 */
export const MIN_RUNTIME_VERSION = '1.0.7';

const versionParts = (v: string) => v.split('.').map(Number);
export function isOlderVersion(a: string, b: string): boolean {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

function assertSupportedVersion(version: string): void {
  if (isOlderVersion(version, MIN_RUNTIME_VERSION)) {
    throw new ActionableError(`bot runtime ${version} is older than ${MIN_RUNTIME_VERSION}, the first that leaves updating to 2oolkit`, 'install a current one: 2oolkit bot install');
  }
}

/**
 * The latest release, or the one of `version`, with its files and their digests. `what` names the program in what
 * is said when there is none (the bot runtime; `2oolkit update` asks the same way for this program's own releases).
 */
export async function fetchRelease(opts: { repo?: string; version?: string; fetchImpl?: FetchLike; timeoutMs?: number; what?: string } = {}): Promise<ReleaseInfo> {
  const repo = opts.repo ?? releaseRepo();
  const what = opts.what ?? 'bot runtime';
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  if (opts.version !== undefined && !RUNTIME_VERSION.test(opts.version)) throw new ActionableError(`not a runtime version: "${opts.version}"`, 'versions look like 1.2.3');
  const url = `https://api.github.com/repos/${repo}/releases/${opts.version ? `tags/v${opts.version}` : 'latest'}`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': '2oolkit-cli' },
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    });
  } catch (err) {
    throw new ActionableError(`could not reach the release server: ${(err as Error).message}`, 'check the network connection and try again');
  }
  if (res.status === 404) throw new ActionableError(opts.version ? `there is no ${what} release ${opts.version}` : `no ${what} release was found`, `releases: https://github.com/${repo}/releases`);
  if (res.status === 403 || res.status === 429) throw new ActionableError('the release server is rate-limiting this network address', 'wait a few minutes and try again');
  if (!res.ok) throw new ActionableError(`the release server answered ${res.status}`);
  const body = (await res.json()) as { tag_name?: unknown; assets?: unknown };
  const tag = typeof body.tag_name === 'string' ? body.tag_name : '';
  const version = tag.replace(/^v/, '');
  // The tag is text from the network: what is repeated of it is its plain characters, cut short.
  if (!RUNTIME_VERSION.test(version)) throw new ActionableError(`unexpected release tag "${tag.replace(/[^A-Za-z0-9._-]/g, '?').slice(0, 40)}"`);
  if (opts.version !== undefined && version !== opts.version) throw new ActionableError(`asked for runtime ${opts.version}, but the release server answered with ${version}`);
  const prefix = `/${repo}/releases/download/`;
  /** A download address of this repository's own releases — as a parsed address, so `../` cannot lead elsewhere. */
  const ownFile = (address: string): boolean => {
    try {
      const u = new URL(address);
      return u.protocol === 'https:' && u.hostname === 'github.com' && !u.username && !u.password && u.pathname.startsWith(prefix) && address === `https://github.com${u.pathname}`;
    } catch {
      return false;
    }
  };
  const assets: ReleaseAsset[] = [];
  for (const raw of Array.isArray(body.assets) ? body.assets : []) {
    const a = raw as { name?: unknown; size?: unknown; digest?: unknown; browser_download_url?: unknown };
    if (typeof a.name !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(a.name)) continue;
    if (typeof a.size !== 'number' || !Number.isSafeInteger(a.size) || a.size < 0) continue;
    if (typeof a.browser_download_url !== 'string' || !ownFile(a.browser_download_url)) continue; // only this repository's own files
    const digest = typeof a.digest === 'string' ? a.digest.match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase() : undefined;
    assets.push({ name: a.name, size: a.size, ...(digest ? { sha256: digest } : {}), url: a.browser_download_url });
  }
  return { repo, tag, version, assets };
}

export interface InstalledRuntime {
  version: string;
  /** File name of the executable inside the version folder. */
  asset: string;
  sha256: string;
  sizeBytes: number;
  repo: string;
  installedAt: string;
}

export function runtimeDir(version: string): string {
  if (!RUNTIME_VERSION.test(version)) throw new ActionableError(`not a runtime version: "${version}"`);
  return path.join(runtimeRoot(), version);
}

export function runtimeExecutable(runtime: InstalledRuntime): string {
  return path.join(runtimeDir(runtime.version), runtime.asset);
}

function readRuntime(version: string): InstalledRuntime | undefined {
  const info = readJsonFile<InstalledRuntime>(path.join(runtimeDir(version), 'runtime.json'));
  if (!info || info.version !== version || typeof info.asset !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(info.asset)) return undefined;
  return fs.existsSync(path.join(runtimeDir(version), info.asset)) ? info : undefined;
}

const byVersion = (a: string, b: string) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** Installed versions, oldest first. */
export function installedRuntimes(): InstalledRuntime[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(runtimeRoot());
  } catch {
    return [];
  }
  return entries
    .filter((e) => RUNTIME_VERSION.test(e))
    .sort(byVersion)
    .map(readRuntime)
    .filter((r): r is InstalledRuntime => !!r);
}

/** The version new starts use: the one selected at the last install, else the newest installed. */
export function currentRuntime(): InstalledRuntime | undefined {
  const pointer = readJsonFile<{ version?: unknown }>(path.join(runtimeRoot(), 'current.json'));
  if (typeof pointer?.version === 'string' && RUNTIME_VERSION.test(pointer.version)) {
    const hit = readRuntime(pointer.version);
    if (hit) return hit;
  }
  return installedRuntimes().pop();
}

/**
 * Whether the selected version was asked for by number (`bot install --version <x>`). Bots then stay on it: a start does
 * not move them to a newer release until `bot install` is run without a version.
 */
export function runtimePinned(): boolean {
  return readJsonFile<{ pinned?: unknown }>(path.join(runtimeRoot(), 'current.json'))?.pinned === true;
}

export function requireRuntime(): InstalledRuntime {
  const runtime = currentRuntime();
  if (!runtime) throw new ActionableError('the bot runtime is not installed on this computer', '2oolkit bot install');
  assertSupportedVersion(runtime.version);
  return runtime;
}

export function loadCatalog(runtime: InstalledRuntime): BotCatalog {
  const file = path.join(runtimeDir(runtime.version), 'catalog.json');
  const data = readJsonFile<unknown>(file);
  // A runtime may be installed as the program alone: its strategies are then named by whoever runs a bot.
  if (data === undefined) return absentCatalog(runtime.version);
  return parseCatalog(data, file);
}

// ─── download ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Progress of the install that is running (or that ran last), for a caller that does not wait for it. */
export interface DownloadState {
  state: 'downloading' | 'done' | 'failed';
  version: string;
  asset: string;
  receivedBytes: number;
  totalBytes: number;
  pid: number;
  updatedAt: string;
  error?: string;
  /** The bot that starts when this download is done (a start that found a newer release). */
  startsBot?: string;
}

const downloadStateFile = () => path.join(runtimeRoot(), 'download.json');

export function writeDownloadState(state: DownloadState): void {
  writePrivateFile(downloadStateFile(), `${JSON.stringify(state)}\n`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How long a download may go without reporting progress before it counts as stopped (it reports twice a second). */
export const DOWNLOAD_SILENCE_MS = 90_000;

/**
 * A download that did not finish and is no longer going on is reported as failed, not as still running: its process
 * is gone — or it has reported nothing for a while, which also covers a process id that something else has since
 * taken, and a process that ended without ever starting the download.
 */
export function readDownloadState(now: () => number = Date.now): DownloadState | undefined {
  const s = readJsonFile<DownloadState>(downloadStateFile());
  if (!s || typeof s.pid !== 'number') return undefined;
  if (s.state !== 'downloading') return s;
  if (!alive(s.pid)) return { ...s, state: 'failed', error: 'the download was interrupted' };
  const silent = now() - Date.parse(s.updatedAt);
  if (!(silent < DOWNLOAD_SILENCE_MS)) return { ...s, state: 'failed', error: `the download stopped reporting progress ${Math.round(silent / 1000)} seconds ago; start it again` };
  return s;
}

/** Resolves once the stream has let go of its file. On Windows a file that is still open cannot be removed, nor its folder. */
function released(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.closed) return resolve();
    stream.once('close', () => resolve());
    stream.destroy();
  });
}

/**
 * Rename, giving a file that was just written a moment on Windows: a virus scanner opens new executables, and while it
 * does the rename is refused (EPERM / EBUSY). Any other failure, and the same one after the wait, is thrown as it is.
 */
export async function renameSettled(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (process.platform !== 'win32' || attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/** Stream a release file to disk while hashing it; the file is kept only when size and SHA-256 match the release. */
export async function downloadVerified(asset: ReleaseAsset, to: string, fetchImpl: FetchLike, onProgress?: (received: number) => void, how: { exclusive?: boolean } = {}): Promise<void> {
  if (!asset.sha256) throw new ActionableError(`the release lists no checksum for ${asset.name}; it will not be installed unverified`);
  // the size a release list names is downloaded before the checksum can say anything: a list that names any size
  // would fill the disk first
  if (asset.size > MAX_DOWNLOAD_BYTES) throw new ActionableError(`${asset.name} is listed with ${Math.round(asset.size / 1024 / 1024)} MB, more than any release file of this program is; not downloaded`);
  let res: Response;
  try {
    res = await fetchImpl(asset.url, { headers: { 'User-Agent': '2oolkit-cli', Accept: 'application/octet-stream' } });
  } catch (err) {
    throw new ActionableError(`download failed: ${(err as Error).message}`, 'check the network connection and try again');
  }
  if (!res.ok || !res.body) throw new ActionableError(`download failed: the server answered ${res.status} for ${asset.name}`);
  const hash = createHash('sha256');
  let received = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      received += chunk.length;
      if (received > asset.size) return done(new ActionableError(`${asset.name} is larger than the ${asset.size} bytes the release lists; download discarded`));
      hash.update(chunk);
      onProgress?.(received);
      done(null, chunk);
    },
  });
  // `exclusive`: the file is made by this download alone — a file or a link put at that name meanwhile is an error
  const out = fs.createWriteStream(to, { mode: 0o600, flags: how.exclusive ? 'wx' : 'w' });
  try {
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), meter, out);
  } catch (err) {
    await released(out);
    fs.rmSync(to, { force: true });
    if (err instanceof ActionableError) throw err;
    throw new ActionableError(`download failed: ${(err as Error).message}`, 'try again');
  }
  const digest = hash.digest('hex');
  if (received !== asset.size || digest !== asset.sha256) {
    fs.rmSync(to, { force: true });
    throw new ActionableError(
      `${asset.name} does not match the release (${received !== asset.size ? `size ${received} ≠ ${asset.size}` : `sha256 ${digest.slice(0, 12)}… ≠ ${asset.sha256.slice(0, 12)}…`}); download discarded`,
      'try again; if it keeps failing the file or the connection is being altered',
    );
  }
}

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export interface InstallOptions {
  release: ReleaseInfo;
  /** A catalog file on this machine, for a release that does not ship one. */
  catalogFile?: string;
  fetchImpl?: FetchLike;
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (received: number, total: number) => void;
  now?: () => Date;
  /** The version was asked for by number: bots stay on it instead of moving to a newer release when they start. */
  pin?: boolean;
}

export interface InstallPlan {
  version: string;
  asset: ReleaseAsset;
  /** Where the list of strategies comes from; `none`: the program is installed alone. */
  catalog: 'release' | 'file' | 'none';
  alreadyInstalled: boolean;
}

/** What an install would download — and the errors that would stop it — without downloading anything. */
export function planInstall(opts: Pick<InstallOptions, 'release' | 'catalogFile' | 'platform' | 'arch'>): InstallPlan {
  const { release } = opts;
  assertSupportedVersion(release.version);
  const name = runtimeAssetName(opts.platform, opts.arch);
  const asset = release.assets.find((a) => a.name === name);
  if (!asset) throw new ActionableError(`release ${release.version} has no file for this platform (${name})`);
  if (!asset.sha256) throw new ActionableError(`release ${release.version} lists no checksum for ${name}; it will not be installed unverified`);
  const fromRelease = release.assets.some((a) => a.name === CATALOG_ASSET);
  const installed = readRuntime(release.version);
  return { version: release.version, asset, catalog: opts.catalogFile ? 'file' : fromRelease ? 'release' : 'none', alreadyInstalled: !!installed && installed.sha256 === asset.sha256 };
}

/** Download, verify and install one release, and make it the version new starts use. */
export async function installRuntime(opts: InstallOptions): Promise<InstalledRuntime & { alreadyInstalled: boolean }> {
  const { release } = opts;
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const plan = planInstall(opts);
  const root = ensurePrivateDir(runtimeRoot());
  // A staging folder of this install alone: two installs of one version at once must not write into each other's
  // files (one of them verified, the other not). Leftovers of installs that died are older and are cleared.
  for (const entry of fs.readdirSync(root)) {
    if (!/\.partial(-|$)/.test(entry)) continue;
    const full = path.join(root, entry);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > 6 * 60 * 60_000) fs.rmSync(full, { recursive: true, force: true });
    } catch {
      // someone else's, or already gone
    }
  }
  const staging = path.join(root, `${release.version}.partial-${process.pid}-${randomBytes(4).toString('hex')}`);
  ensurePrivateDir(staging);
  try {
    // The catalog first, when there is one: it is small, and a release whose catalog is unusable is not worth the
    // large download. Without one the program is installed alone.
    let catalog: BotCatalog | undefined;
    if (plan.catalog !== 'none') {
      let catalogText: string;
      if (opts.catalogFile) {
        // the one way a command reads a file the person names (it is off for an AI tool's commands)
        catalogText = readInputFile(opts.catalogFile, '--catalog');
        if (catalogText.length > MAX_CATALOG_BYTES) throw new ActionableError(`the catalog file ${opts.catalogFile} is implausibly large`);
      } else {
        const catalogAsset = release.assets.find((a) => a.name === CATALOG_ASSET)!;
        if (catalogAsset.size > MAX_CATALOG_BYTES) throw new ActionableError(`the strategy catalog of release ${release.version} is implausibly large`);
        const file = path.join(staging, 'catalog.download');
        await downloadVerified(catalogAsset, file, fetchImpl);
        catalogText = fs.readFileSync(file, 'utf8');
        fs.rmSync(file);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(catalogText);
      } catch {
        // JSON.parse quotes the text around a mistake: a file named by mistake could be one that holds keys
        throw new ActionableError('the strategy catalog is not valid JSON');
      }
      catalog = parseCatalog(parsed, opts.catalogFile ?? CATALOG_ASSET);
      if (catalog.version !== release.version) {
        throw new ActionableError(`the strategy catalog describes runtime ${catalog.version}, not ${release.version}`, 'use the catalog that belongs to this release');
      }
    }

    const target = runtimeDir(release.version);
    if (plan.alreadyInstalled) {
      // a second install only refreshes the catalog; without one, a catalog that is already there is kept
      if (catalog) writePrivateFile(path.join(target, 'catalog.json'), `${JSON.stringify(catalog)}\n`);
    } else {
      const file = path.join(staging, plan.asset.name);
      await downloadVerified(plan.asset, file, fetchImpl, (received) => opts.onProgress?.(received, plan.asset.size));
      // The bytes were hashed as they arrived; what will be run is the file. Hash that, now that it is closed.
      const onDisk = await sha256OfFile(file);
      if (onDisk !== plan.asset.sha256) throw new ActionableError(`${plan.asset.name} on disk does not match the release (sha256 ${onDisk.slice(0, 12)}… ≠ ${plan.asset.sha256!.slice(0, 12)}…); nothing was installed`, 'try again');
      fs.chmodSync(file, 0o755);
      if (catalog) fs.writeFileSync(path.join(staging, 'catalog.json'), `${JSON.stringify(catalog)}\n`, { mode: 0o600 });
      const info: InstalledRuntime = {
        version: release.version,
        asset: plan.asset.name,
        sha256: plan.asset.sha256!,
        sizeBytes: plan.asset.size,
        repo: release.repo,
        installedAt: (opts.now?.() ?? new Date()).toISOString(),
      };
      fs.writeFileSync(path.join(staging, 'runtime.json'), `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
      fs.rmSync(target, { recursive: true, force: true });
      await renameSettled(staging, target);
    }
    writePrivateFile(path.join(root, 'current.json'), `${JSON.stringify({ version: release.version, ...(opts.pin ? { pinned: true } : {}) })}\n`);
    return { ...readRuntime(release.version)!, alreadyInstalled: plan.alreadyInstalled };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
