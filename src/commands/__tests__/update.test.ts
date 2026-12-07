import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FetchLike } from '../../bot/runtime';
import { RELEASE_REPO } from '../../core/update';
import { checksumOf, selfUpdate } from '../update';

/**
 * `2oolkit update` against a stand-in release server and a stand-in installation: a folder with `app/2oolkit.cjs`,
 * where the "program" is a one-line script that prints its version, as the real one does for `--version`.
 */
const program = (version: string) => `console.log(${JSON.stringify(version)});\n`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const DOWNLOAD = `https://github.com/${RELEASE_REPO}/releases/download`;

let dir: string;
let installed: string;
let requests: string[];

interface Release {
  version: string;
  /** What the download of the program returns. */
  body: string;
  /** What `SHA256SUMS` says; `undefined` leaves the file out of the release. */
  sums?: string;
  /** The digest the release list reports for the program; `undefined` reports none. */
  digest?: string;
  /** Where the release list says the program is. */
  url?: string;
}

function server(release: Release): FetchLike {
  return async (url) => {
    requests.push(url);
    const tag = `v${release.version}`;
    if (url === `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`) {
      const assets = [
        { name: '2oolkit.cjs', size: Buffer.byteLength(release.body), ...(release.digest ? { digest: `sha256:${release.digest}` } : {}), browser_download_url: release.url ?? `${DOWNLOAD}/${tag}/2oolkit.cjs` },
        ...(release.sums !== undefined ? [{ name: 'SHA256SUMS', size: Buffer.byteLength(release.sums), browser_download_url: `${DOWNLOAD}/${tag}/SHA256SUMS` }] : []),
      ];
      return new Response(JSON.stringify({ tag_name: tag, assets }), { status: 200 });
    }
    if (url === `${DOWNLOAD}/${tag}/2oolkit.cjs`) return new Response(release.body, { status: 200 });
    if (url === `${DOWNLOAD}/${tag}/SHA256SUMS` && release.sums !== undefined) return new Response(release.sums, { status: 200 });
    return new Response('not found', { status: 404 });
  };
}

const good = (version: string): Release => {
  const body = program(version);
  return { version, body, digest: sha256(body), sums: `${sha256('something else')}  2oolkit-cli.tgz\n${sha256(body)}  2oolkit.cjs\n` };
};
const update = (release: Release, over: Partial<Parameters<typeof selfUpdate>[0]> = {}) => selfUpdate({ version: '0.1.5', entry: installed, platform: 'linux', fetchImpl: server(release), ...over });
const leftovers = () => fs.readdirSync(path.dirname(installed)).filter((name) => name !== '2oolkit.cjs');

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-update-'));
  installed = path.join(dir, 'app', '2oolkit.cjs');
  fs.mkdirSync(path.dirname(installed));
  fs.writeFileSync(installed, program('0.1.5'));
  requests = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('2oolkit update', () => {
  it('replaces the program with the latest release, after checking it and trying it', async () => {
    const said = await update(good('0.2.0'));
    expect(said).toBe('2oolkit 0.2.0 is installed (was 0.1.5).\nAn AI tool that is open (Claude Code, Codex) keeps the old version until it is started again.');
    expect(fs.readFileSync(installed, 'utf8')).toBe(program('0.2.0'));
    expect(leftovers()).toEqual([]);
    // only this repository's release list and its own files were asked for
    expect(requests).toEqual([`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, `${DOWNLOAD}/v0.2.0/SHA256SUMS`, `${DOWNLOAD}/v0.2.0/2oolkit.cjs`]);
  });

  it('leaves a current program alone, and never goes back to an older release', async () => {
    expect(await update(good('0.1.5'))).toBe('2oolkit 0.1.5 is the latest version.');
    expect(await update(good('0.1.4'))).toBe('2oolkit 0.1.5 is the latest version.');
    expect(fs.readFileSync(installed, 'utf8')).toBe(program('0.1.5'));
    expect(requests.filter((url) => url.startsWith(DOWNLOAD))).toEqual([]); // nothing was downloaded
  });

  it('--check only says what is out', async () => {
    expect(await update(good('0.2.0'), { check: true })).toBe('2oolkit 0.2.0 is out — this is 0.1.5. Update: 2oolkit update');
    expect(fs.readFileSync(installed, 'utf8')).toBe(program('0.1.5'));
    expect(requests).toHaveLength(1);
  });

  it('keeps the old program when what was downloaded is not what the release lists', async () => {
    const cases: Array<[string, Release, RegExp]> = [
      ['the download was altered on the way', { ...good('0.2.0'), body: program('0.2.0').replace('console.log', 'console.log /* altered */') }, /does not match the release|larger than/],
      ['the checksum list names another file', { ...good('0.2.0'), sums: `${sha256('another program')}  2oolkit.cjs\n`, digest: undefined }, /does not match the release/],
      ['the release list and the checksum list disagree', { ...good('0.2.0'), sums: `${sha256('another program')}  2oolkit.cjs\n` }, /two different checksums/],
      ['the release has no checksum list', { ...good('0.2.0'), sums: undefined }, /has no SHA256SUMS/],
      ['the checksum list does not name the program', { ...good('0.2.0'), sums: `${sha256('x')}  2oolkit-cli.tgz\n` }, /does not list 2oolkit\.cjs/],
      ['the program is said to be somewhere else', { ...good('0.2.0'), url: 'https://example.com/2oolkit.cjs' }, /has no 2oolkit\.cjs/],
    ];
    for (const [what, release, message] of cases) {
      // the altered download keeps the size and checksums of the genuine file: only its content differs
      if (what.startsWith('the download was altered')) Object.assign(release, { digest: good('0.2.0').digest, sums: good('0.2.0').sums });
      await expect(update(release), what).rejects.toThrow(message);
      expect(fs.readFileSync(installed, 'utf8'), what).toBe(program('0.1.5'));
      expect(leftovers(), what).toEqual([]);
    }
  });

  it('keeps the old program when the new one does not start, or is not the version it was released as', async () => {
    const broken = 'this is not a program (\n';
    await expect(update({ version: '0.2.0', body: broken, digest: sha256(broken), sums: `${sha256(broken)}  2oolkit.cjs\n` })).rejects.toThrow(/does not start with the Node\.js of this installation.*nothing was changed/);
    const other = program('9.9.9');
    await expect(update({ version: '0.2.0', body: other, digest: sha256(other), sums: `${sha256(other)}  2oolkit.cjs\n` })).rejects.toThrow(/says it is version "9\.9\.9"; nothing was changed/);
    expect(fs.readFileSync(installed, 'utf8')).toBe(program('0.1.5'));
    expect(leftovers()).toEqual([]);
  });

  it('says how a copy that is not such an installation is updated, and changes nothing there', async () => {
    const npm = path.join(dir, 'node_modules', '@2oolkit', 'cli', 'dist', 'index.js');
    await expect(update(good('0.2.0'), { entry: npm })).rejects.toThrow(/installed as an npm package/);
    await expect(update(good('0.2.0'), { entry: npm })).rejects.toMatchObject({ hint: `npm i -g https://github.com/${RELEASE_REPO}/releases/latest/download/2oolkit-cli.tgz` });
    const source = path.join(dir, 'src', 'index.ts');
    await expect(update(good('0.2.0'), { entry: source })).rejects.toMatchObject({ hint: `curl -fsSL https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.sh | sh` });
    await expect(update(good('0.2.0'), { entry: source, platform: 'win32' })).rejects.toMatchObject({ hint: `irm https://raw.githubusercontent.com/${RELEASE_REPO}/main/install.ps1 | iex` });
    expect(requests.filter((url) => url.startsWith(DOWNLOAD))).toEqual([]);
  });

  it('reads a checksum list as shasum writes it', () => {
    const a = sha256('a');
    expect(checksumOf(`${a}  2oolkit.cjs\n`, '2oolkit.cjs')).toBe(a);
    expect(checksumOf(`${a.toUpperCase()} *2oolkit.cjs\r\n`, '2oolkit.cjs')).toBe(a);
    expect(checksumOf(`${a}  2oolkit.cjs.sig\n${a}  other/2oolkit.cjs\nnot a line\n`, '2oolkit.cjs')).toBeUndefined();
  });
});
