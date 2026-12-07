import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { Command, Option } from 'commander';
import { downloadVerified, fetchRelease, renameSettled, type FetchLike, type ReleaseAsset } from '../bot/runtime';
import { action } from '../core/cli';
import { ActionableError } from '../core/errors';
import { RELEASE_REPO, fetchLatestVersion, installationOf, newerVersion, rememberLatest } from '../core/update';

/**
 * `2oolkit update`: replace this program with the latest release.
 *
 * It does what the install line does for the program file, and no more: the one file is downloaded from this
 * repository's own releases and kept only when its size and SHA-256 equal what the release's `SHA256SUMS` lists (and
 * what the release list itself reports, when it reports a digest). Before it takes the place of the running file it
 * is started once, with this Node.js, and has to answer with the version it claims — a file that does not start
 * never replaces one that does. Then one rename, in the same folder.
 *
 * It only moves forward (a release that is not newer is left alone), touches nothing else of the installation (the
 * command file, the PATH line, the entry an AI tool keeps all point at the same path), and is a top-level command:
 * no AI tool reaches it through the MCP server.
 */
const PROGRAM = '2oolkit.cjs';
const CHECKSUMS = 'SHA256SUMS';
const MAX_CHECKSUMS_BYTES = 64 * 1024;
const LOOKUP_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const START_TIMEOUT_MS = 30_000;
/** A download that an interrupted run left behind is removed by a later one, once it is this old. */
const LEFTOVER_AFTER_MS = 60 * 60 * 1000;
const INCOMING = /^2oolkit\.[0-9a-f]{16}\.new\.cjs$/;

const installLine = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? `irm https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.ps1 | iex` : `curl -fsSL https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.sh | sh`;

export interface SelfUpdateOptions {
  /** The version of this program. */
  version: string;
  /** Only say whether a newer version is out. */
  check?: boolean;
  /** The file this program runs from (default: the main module). */
  entry?: string;
  platform?: NodeJS.Platform;
  fetchImpl?: FetchLike;
  /** The Node.js the new file is tried with (default: the one running this). */
  nodePath?: string;
}

/** The checksum `SHA256SUMS` lists for one file name (`<64 hex>  <name>` per line, as `shasum -a 256` writes it). */
export function checksumOf(sums: string, name: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return undefined;
}

async function readChecksums(asset: ReleaseAsset, fetchImpl: FetchLike): Promise<string> {
  if (asset.size > MAX_CHECKSUMS_BYTES) throw new ActionableError(`the release's ${CHECKSUMS} is ${asset.size} bytes, which no checksum list of this program is`);
  let res: Response;
  try {
    res = await fetchImpl(asset.url, { headers: { 'User-Agent': '2oolkit-cli', Accept: 'application/octet-stream' }, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
  } catch (err) {
    throw new ActionableError(`could not download the release's checksums: ${(err as Error).message}`, 'check the network connection and try again');
  }
  if (!res.ok) throw new ActionableError(`could not download the release's checksums: the server answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_CHECKSUMS_BYTES) throw new ActionableError(`the release's ${CHECKSUMS} is larger than the release lists`);
  return text;
}

/** What `2oolkit update` does. Resolves to what is said to the person; throws an `ActionableError` when nothing was changed. */
export async function selfUpdate(options: SelfUpdateOptions): Promise<string> {
  const platform = options.platform ?? process.platform;
  const fetchImpl = options.fetchImpl ?? (fetch as FetchLike);
  const installation = installationOf(options.entry ?? require.main?.filename ?? process.argv[1]);

  const release = await fetchRelease({ repo: RELEASE_REPO, fetchImpl, timeoutMs: LOOKUP_TIMEOUT_MS, what: '2oolkit' });
  rememberLatest(release.version);
  // A copy that is not a release itself (a build with a suffix, the source) cannot be compared with one.
  if (!/^\d+\.\d+\.\d+$/.test(options.version.trim())) return `This copy says it is version "${options.version}", which is not a release; the latest release is ${release.version}.`;
  if (!newerVersion(options.version, release.version)) return `2oolkit ${options.version} is the latest version.`;
  const news = `2oolkit ${release.version} is out — this is ${options.version}.`;

  if (installation.kind === 'npm') {
    if (options.check) return `${news} Update: npm i -g https://github.com/${RELEASE_REPO}/releases/latest/download/2oolkit-cli.tgz`;
    throw new ActionableError(`${news} This copy was installed as an npm package, which npm updates`, `npm i -g https://github.com/${RELEASE_REPO}/releases/latest/download/2oolkit-cli.tgz`);
  }
  if (installation.kind !== 'script') {
    if (options.check) return `${news} This copy does not run from an installation; install it with: ${installLine(platform)}`;
    throw new ActionableError(`${news} This copy does not run from an installation that 2oolkit update can replace`, installLine(platform));
  }
  if (options.check) return `${news} Update: 2oolkit update`;

  const program = release.assets.find((a) => a.name === PROGRAM);
  const sums = release.assets.find((a) => a.name === CHECKSUMS);
  if (!program || !sums) throw new ActionableError(`release ${release.version} has no ${!program ? PROGRAM : CHECKSUMS}; nothing was changed`, `run the install line instead: ${installLine(platform)}`);
  const listed = checksumOf(await readChecksums(sums, fetchImpl), PROGRAM);
  if (!listed) throw new ActionableError(`the ${CHECKSUMS} of release ${release.version} does not list ${PROGRAM}; nothing was changed`);
  if (program.sha256 && program.sha256 !== listed) {
    throw new ActionableError(`release ${release.version} names two different checksums for ${PROGRAM}; nothing was changed`, 'try again later; if it stays this way the release is broken or being altered');
  }

  const target = installation.file;
  const folder = path.dirname(target);
  try {
    fs.accessSync(folder, fs.constants.W_OK);
  } catch {
    throw new ActionableError(`${folder} cannot be written by this user; nothing was changed`, `run the install line instead: ${installLine(platform)}`);
  }
  // What an interrupted run left behind.
  for (const name of fs.readdirSync(folder)) {
    const old = path.join(folder, name);
    try {
      if (INCOMING.test(name) && Date.now() - fs.lstatSync(old).mtimeMs > LEFTOVER_AFTER_MS) fs.rmSync(old, { force: true });
    } catch {
      // somebody else's file, or gone meanwhile
    }
  }
  // A name nobody can know beforehand, made by this run alone (`wx`): the download never follows a link that was put there.
  const incoming = path.join(folder, `2oolkit.${randomBytes(8).toString('hex')}.new.cjs`);
  fs.closeSync(fs.openSync(incoming, 'wx', 0o600));
  const withTimeout: FetchLike = (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  try {
    await downloadVerified({ ...program, sha256: listed }, incoming, withTimeout);
    // A file that does not start must never replace one that does: it is tried once, and has to say which version it is.
    let said: string;
    try {
      said = execFileSync(options.nodePath ?? process.execPath, [incoming, '--version'], {
        encoding: 'utf8',
        timeout: START_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, TOOLKIT_NO_UPDATE_CHECK: '1' },
      }).trim();
    } catch (err) {
      throw new ActionableError(
        `2oolkit ${release.version} was downloaded and checked, but it does not start with the Node.js of this installation (${process.version}); nothing was changed`,
        `run the install line, which also brings a current Node.js: ${installLine(platform)}${process.env.DEBUG ? ` (${(err as Error).message})` : ''}`,
      );
    }
    if (said !== release.version) throw new ActionableError(`the file of release ${release.version} says it is version "${said.slice(0, 40)}"; nothing was changed`);
    try {
      fs.chmodSync(incoming, fs.statSync(target).mode & 0o777);
    } catch {
      // a permission that cannot be copied does not stop the update: the file is this user's either way
    }
    await renameSettled(incoming, target);
  } catch (err) {
    fs.rmSync(incoming, { force: true });
    if (err instanceof ActionableError) throw err;
    throw new ActionableError(`could not replace ${target}: ${(err as Error).message}; nothing was changed`, `run the install line instead: ${installLine(platform)}`);
  }
  return [`2oolkit ${release.version} is installed (was ${options.version}).`, 'Start an AI tool that is open (Claude Code, Codex) again, so that all of it runs the new version.'].join('\n');
}

interface UpdateCommandOptions {
  check?: boolean;
  remember?: boolean;
}

export function registerUpdateCommand(program: Command, version: string): void {
  program
    .command('update')
    .description('Update 2oolkit to the latest release. The new file is checked against the release before it replaces this one')
    .option('--check', 'only say whether a newer version is out')
    // What a command starts in the background for the "newer version" note: ask the release list, write the answer
    // down, say nothing.
    .addOption(new Option('--remember').hideHelp())
    .action(
      action(async (opts: UpdateCommandOptions) => {
        if (opts.remember) {
          const latest = await fetchLatestVersion();
          if (latest) rememberLatest(latest);
          return undefined;
        }
        return selfUpdate({ version, check: !!opts.check });
      }),
    );
}
