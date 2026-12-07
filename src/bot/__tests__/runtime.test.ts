import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runtimeRoot } from '../paths';
import {
  downloadVerified,
  currentRuntime,
  fetchRelease,
  installRuntime,
  installedRuntimes,
  isOlderVersion,
  loadCatalog,
  MIN_RUNTIME_VERSION,
  planInstall,
  readDownloadState,
  releaseRepo,
  requireRuntime,
  runtimeAssetName,
  runtimeExecutable,
  writeDownloadState,
} from '../runtime';
import { fakeReleaseServer, fakeRuntime, tempHome, TEST_REPO, writeCatalogFile } from './fixture';

let home: string;
beforeEach(() => {
  home = tempHome('bot-runtime-');
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

const release = (server: ReturnType<typeof fakeReleaseServer>, version?: string) => fetchRelease({ repo: TEST_REPO, version, fetchImpl: server.fetchImpl });
const leftovers = () => (fs.existsSync(runtimeRoot()) ? fs.readdirSync(runtimeRoot()).filter((f) => f.includes('partial')) : []);

describe('bot runtime: looking a release up', () => {
  it('reads the files of this repository with their digests and ignores anything hosted elsewhere', async () => {
    const r = await release(fakeReleaseServer({ withCatalog: true }));
    expect(r).toMatchObject({ repo: TEST_REPO, tag: 'v9.9.9', version: '9.9.9' });
    expect(r.assets.map((a) => a.name)).toEqual([runtimeAssetName(), '2oolkit-bot-catalog.json']);
    expect(r.assets[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.assets.every((a) => a.url.startsWith(`https://github.com/${TEST_REPO}/releases/download/`))).toBe(true);
  });

  it('asks for one version by tag, and says so when there is none', async () => {
    const server = fakeReleaseServer();
    await release(server, '9.9.9');
    expect(server.calls).toEqual([`https://api.github.com/repos/${TEST_REPO}/releases/tags/v9.9.9`]);
    await expect(release(server, '1.0.0')).rejects.toThrow(/no bot runtime release 1\.0\.0/);
    await expect(release(server, 'latest; rm -rf')).rejects.toThrow(/not a runtime version/);
  });

  it('takes only the release that was asked for, and only files whose address is really under this repository’s releases', async () => {
    const digest = `sha256:${'0'.repeat(64)}`;
    const base = `https://github.com/${TEST_REPO}/releases/download/v9.9.9/`;
    const addresses: Record<string, string> = {
      'ok-file': `${base}ok-file`,
      'dot-dot': `https://github.com/${TEST_REPO}/releases/download/../../../../someone-else/their-repo/releases/download/v1/dot-dot`,
      'encoded-dot-dot': `https://github.com/${TEST_REPO}/releases/download/%2e%2e/%2e%2e/dot-dot`,
      'user-info': `https://github.com${String.fromCharCode(64)}example.org/${TEST_REPO}/releases/download/v9.9.9/user-info`,
      'other-host': `https://github.com.example.org/${TEST_REPO}/releases/download/v9.9.9/other-host`,
      'plain-http': `http://github.com/${TEST_REPO}/releases/download/v9.9.9/plain-http`,
      'with-query': `${base}with-query?x=1`,
    };
    const assets = Object.entries(addresses).map(([name, browser_download_url]) => ({ name, size: 1, digest, browser_download_url }));
    const answer = (tag: string) => async () => new Response(JSON.stringify({ tag_name: tag, assets }), { status: 200 });
    const r = await fetchRelease({ repo: TEST_REPO, version: '9.9.9', fetchImpl: answer('v9.9.9') });
    expect(r.assets.map((a) => a.name)).toEqual(['ok-file']);
    // asked for 9.9.9, answered with another release: nothing of it is used
    await expect(fetchRelease({ repo: TEST_REPO, version: '9.9.9', fetchImpl: answer('v9.9.8') })).rejects.toThrow(/asked for runtime 9\.9\.9, but the release server answered with 9\.9\.8/);
  });

  it('names the file per platform and refuses a repository that is not owner/name', () => {
    expect(runtimeAssetName('darwin', 'arm64')).toBe('2oolkit-bot-macos-arm64');
    expect(runtimeAssetName('win32', 'x64')).toBe('2oolkit-bot-win-x64.exe');
    expect(runtimeAssetName('linux', 'arm64')).toBe('2oolkit-bot-linux-arm64');
    expect(() => runtimeAssetName('freebsd', 'x64')).toThrow(/not built for/);
    expect(releaseRepo({ TOOLKIT_BOT_REPO: 'someone/their-bots' })).toBe('someone/their-bots');
    expect(() => releaseRepo({ TOOLKIT_BOT_REPO: 'https://evil.example/x' })).toThrow(/owner/);
  });
});

describe('bot runtime: install', () => {
  it('keeps a download whose size and SHA-256 match, with its catalog, and makes it current', async () => {
    const server = fakeReleaseServer({ withCatalog: true });
    const progress: number[] = [];
    const installed = await installRuntime({ release: await release(server), fetchImpl: server.fetchImpl, onProgress: (n) => progress.push(n) });
    expect(installed).toMatchObject({ version: '9.9.9', asset: runtimeAssetName(), repo: TEST_REPO, alreadyInstalled: false });
    const exe = runtimeExecutable(installed);
    expect(fs.readFileSync(exe).equals(fakeRuntime())).toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(exe).mode & 0o777).toBe(0o755);
    expect(progress[progress.length - 1]).toBe(fs.statSync(exe).size);
    expect(currentRuntime()?.version).toBe('9.9.9');
    expect(installedRuntimes().map((r) => r.version)).toEqual(['9.9.9']);
    expect(loadCatalog(installed).strategies.length).toBeGreaterThan(3);
    expect(leftovers()).toEqual([]);
    if (process.platform !== 'win32') expect(fs.statSync(runtimeRoot()).mode & 0o077).toBe(0);
  });

  it('discards a download whose content differs from the release, and installs nothing', async () => {
    const server = fakeReleaseServer({ withCatalog: true, corrupt: 'content' });
    await expect(installRuntime({ release: await release(server), fetchImpl: server.fetchImpl })).rejects.toThrow(/does not match the release \(sha256/);
    expect(installedRuntimes()).toEqual([]);
    expect(currentRuntime()).toBeUndefined();
    expect(leftovers()).toEqual([]);
  });

  it('stops a download that is larger than the release says', async () => {
    const server = fakeReleaseServer({ withCatalog: true, corrupt: 'longer' });
    await expect(installRuntime({ release: await release(server), fetchImpl: server.fetchImpl })).rejects.toThrow(/larger than/);
    expect(installedRuntimes()).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('never installs a file the release lists no checksum for, nor one for another platform', async () => {
    const noDigest = fakeReleaseServer({ withCatalog: true, noDigest: true });
    expect(() => planInstall({ release: { repo: TEST_REPO, tag: 'v9.9.9', version: '9.9.9', assets: [] } })).toThrow(/no file for this platform/);
    await expect(installRuntime({ release: await release(noDigest), fetchImpl: noDigest.fetchImpl })).rejects.toThrow(/no checksum/);
    const other = fakeReleaseServer({ withCatalog: true, otherPlatformOnly: true });
    await expect(installRuntime({ release: await release(other), fetchImpl: other.fetchImpl })).rejects.toThrow(/no file for this platform/);
    expect(noDigest.downloads() + other.downloads()).toBe(0);
  });

  it('a catalog comes from the release or from a file — which must describe the same version', async () => {
    const server = fakeReleaseServer();
    const r = await release(server);
    expect(planInstall({ release: r }).catalog).toBe('none'); // the release has none: the program can still be installed alone
    expect(planInstall({ release: r, catalogFile: writeCatalogFile(home) }).catalog).toBe('file');
    expect(planInstall({ release: await release(fakeReleaseServer({ withCatalog: true })) }).catalog).toBe('release');
    const wrong = writeCatalogFile(home, '9.9.8');
    await expect(installRuntime({ release: r, catalogFile: wrong, fetchImpl: server.fetchImpl })).rejects.toThrow(/describes runtime 9\.9\.8, not 9\.9\.9/);
    const broken = path.join(home, 'broken.json');
    fs.writeFileSync(broken, '{ "format": 1, "version": "9.9.9", "strategies": [{ "id": "bad id" }] }');
    await expect(installRuntime({ release: r, catalogFile: broken, fetchImpl: server.fetchImpl })).rejects.toThrow(/strategies\[0\]\.id/);
    expect(server.downloads()).toBe(0); // the catalog is checked before the large download starts
    const installed = await installRuntime({ release: r, catalogFile: writeCatalogFile(home), fetchImpl: server.fetchImpl });
    expect(loadCatalog(installed).version).toBe('9.9.9');
  });

  it('installs the program alone when no catalog comes with it: verified the same way, with an empty list of strategies', async () => {
    const server = fakeReleaseServer();
    const installed = await installRuntime({ release: await release(server), fetchImpl: server.fetchImpl });
    expect(fs.readFileSync(runtimeExecutable(installed))).toEqual(fakeRuntime());
    expect(fs.existsSync(path.join(path.dirname(runtimeExecutable(installed)), 'catalog.json'))).toBe(false);
    expect(loadCatalog(installed)).toEqual({ format: 1, version: '9.9.9', strategies: [], absent: true });
    expect(currentRuntime()?.version).toBe('9.9.9');
    // a download that does not match is refused exactly as with a catalog
    const bad = fakeReleaseServer({ version: '9.10.0', corrupt: 'content' });
    await expect(installRuntime({ release: await release(bad), fetchImpl: bad.fetchImpl })).rejects.toThrow();
    expect(installedRuntimes().map((x) => x.version)).toEqual(['9.9.9']);
    // a catalog given later for the same version is added; installing again without one keeps it
    const withFile = await installRuntime({ release: await release(server), catalogFile: writeCatalogFile(home), fetchImpl: server.fetchImpl });
    expect(loadCatalog(withFile).absent).toBeUndefined();
    const again = await installRuntime({ release: await release(server), fetchImpl: server.fetchImpl });
    expect(loadCatalog(again).strategies.length).toBeGreaterThan(0);
  });

  it('does not download a version again; a second install only refreshes the catalog', async () => {
    const server = fakeReleaseServer();
    const r = await release(server);
    await installRuntime({ release: r, catalogFile: writeCatalogFile(home), fetchImpl: server.fetchImpl });
    expect(server.downloads()).toBe(1);
    const fewer = writeCatalogFile(home, '9.9.9', (c) => ({ ...c, strategies: c.strategies.slice(0, 2) }));
    const again = await installRuntime({ release: r, catalogFile: fewer, fetchImpl: server.fetchImpl });
    expect(again.alreadyInstalled).toBe(true);
    expect(server.downloads()).toBe(1);
    expect(loadCatalog(again).strategies).toHaveLength(2);
  });

  it('two installs of one version at once do not share a staging folder, and leave none behind', async () => {
    const server = fakeReleaseServer({ withCatalog: true });
    const r = await release(server);
    const both = await Promise.all([installRuntime({ release: r, fetchImpl: server.fetchImpl }), installRuntime({ release: r, fetchImpl: server.fetchImpl })]);
    for (const installed of both) expect(fs.readFileSync(runtimeExecutable(installed))).toEqual(fakeRuntime());
    expect(installedRuntimes().map((x) => x.version)).toEqual(['9.9.9']);
    expect(leftovers()).toEqual([]);
    // what an install that died long ago left behind is cleared by the next one; a fresh one (maybe still running) is not
    const old = path.join(runtimeRoot(), '9.9.8.partial-1-deadbeef');
    const fresh = path.join(runtimeRoot(), '9.9.7.partial-2-cafef00d');
    for (const dir of [old, fresh]) fs.mkdirSync(dir);
    const longAgo = new Date(Date.now() - 24 * 60 * 60_000);
    fs.utimesSync(old, longAgo, longAgo);
    const next = fakeReleaseServer({ version: '9.10.0', withCatalog: true });
    await installRuntime({ release: await release(next), fetchImpl: next.fetchImpl });
    expect(leftovers()).toEqual(['9.9.7.partial-2-cafef00d']);
  });

  it('refuses a runtime from before the one that leaves updating to 2oolkit — to install, and to start', async () => {
    expect(MIN_RUNTIME_VERSION).toBe('1.0.7');
    expect([isOlderVersion('1.0.6', '1.0.7'), isOlderVersion('1.0.7', '1.0.7'), isOlderVersion('1.0.10', '1.0.7'), isOlderVersion('0.9.99', '1.0.7'), isOlderVersion('1.1.0', '1.0.70')]).toEqual([true, false, false, true, false]);
    for (const version of ['1.0.5', '1.0.6']) {
      const server = fakeReleaseServer({ version, withCatalog: true });
      expect(() => planInstall({ release: { repo: TEST_REPO, tag: `v${version}`, version, assets: [] } })).toThrow(/older than 1\.0\.7/);
      await expect(release(server).then((r) => installRuntime({ release: r, fetchImpl: server.fetchImpl }))).rejects.toThrow(/older than 1\.0\.7/);
      expect(server.downloads()).toBe(0);
    }
    // one that is already on the disk (installed by an earlier version of this CLI) is not started either
    const ok = fakeReleaseServer({ version: '1.0.7', withCatalog: true });
    const installed = await installRuntime({ release: await release(ok), fetchImpl: ok.fetchImpl });
    expect(requireRuntime().version).toBe('1.0.7');
    const dir = path.dirname(runtimeExecutable(installed));
    const older = path.join(runtimeRoot(), '1.0.6');
    fs.renameSync(dir, older);
    fs.writeFileSync(path.join(older, 'runtime.json'), JSON.stringify({ ...installed, version: '1.0.6' }));
    fs.writeFileSync(path.join(runtimeRoot(), 'current.json'), JSON.stringify({ version: '1.0.6' }));
    expect(() => requireRuntime()).toThrow(/older than 1\.0\.7/);
  });

  it('keeps earlier versions and uses the one installed last', async () => {
    for (const version of ['9.9.9', '9.10.0']) {
      const server = fakeReleaseServer({ version, withCatalog: true });
      await installRuntime({ release: await release(server), fetchImpl: server.fetchImpl });
    }
    expect(installedRuntimes().map((r) => r.version)).toEqual(['9.9.9', '9.10.0']);
    expect(currentRuntime()?.version).toBe('9.10.0');
  });
});

describe('bot runtime: download progress', () => {
  it('reports a download whose process is gone as failed, not as still running', () => {
    const base = { version: '9.9.9', asset: 'x', receivedBytes: 10, totalBytes: 100, updatedAt: '2026-01-01T00:00:00.000Z' };
    expect(readDownloadState()).toBeUndefined();
    const at = Date.parse(base.updatedAt);
    writeDownloadState({ ...base, state: 'downloading', pid: process.pid });
    expect(readDownloadState(() => at + 5_000)).toMatchObject({ state: 'downloading', receivedBytes: 10 });
    writeDownloadState({ ...base, state: 'downloading', pid: 2 ** 22 + 12345 }); // no such process
    expect(readDownloadState(() => at + 5_000)).toMatchObject({ state: 'failed', error: 'the download was interrupted' });
  });

  it('a download that has reported nothing for a while is not shown as still running, whatever its process id says', () => {
    // the process id is alive (this test's own) — as it would be when something else has taken the id, or when the
    // process that was to download ended without downloading and nothing collected it
    const at = Date.parse('2026-01-01T00:00:00.000Z');
    writeDownloadState({ state: 'downloading', version: '9.9.9', asset: 'x', receivedBytes: 0, totalBytes: 100, pid: process.pid, updatedAt: '2026-01-01T00:00:00.000Z' });
    expect(readDownloadState(() => at + 89_000)).toMatchObject({ state: 'downloading' });
    expect(readDownloadState(() => at + 91_000)).toMatchObject({ state: 'failed', error: 'the download stopped reporting progress 91 seconds ago; start it again' });
    writeDownloadState({ state: 'done', version: '9.9.9', asset: 'x', receivedBytes: 100, totalBytes: 100, pid: process.pid, updatedAt: '2026-01-01T00:00:00.000Z' });
    expect(readDownloadState(() => at + 10 * 60_000)).toMatchObject({ state: 'done' }); // a finished one stays finished
  });
});

describe('a release file that is listed larger than any can be', () => {
  it('is not downloaded at all: the size a list names is fetched before the checksum can say anything', async () => {
    let fetched = false;
    const asset = { name: 'bot-linux-x64', size: 3 * 1024 * 1024 * 1024, sha256: 'a'.repeat(64), url: 'https://github.com/example/release/releases/download/v1.0.0/bot-linux-x64' };
    const fetchImpl = async () => {
      fetched = true;
      return new Response('');
    };
    await expect(downloadVerified(asset, path.join(os.tmpdir(), `never-written-${process.pid}`), fetchImpl as never)).rejects.toThrow(/more than any release file of this program is; not downloaded/);
    expect(fetched).toBe(false);
  });
});
