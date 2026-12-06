import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runtimeRoot } from '../paths';
import {
  currentRuntime,
  fetchRelease,
  installRuntime,
  installedRuntimes,
  loadCatalog,
  planInstall,
  readDownloadState,
  releaseRepo,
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
  fs.rmSync(home, { recursive: true, force: true });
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

  it('needs a catalog: from the release, or from a file — which must describe the same version', async () => {
    const server = fakeReleaseServer();
    const r = await release(server);
    expect(() => planInstall({ release: r })).toThrow(/does not include a strategy catalog/);
    const wrong = writeCatalogFile(home, '9.9.8');
    await expect(installRuntime({ release: r, catalogFile: wrong, fetchImpl: server.fetchImpl })).rejects.toThrow(/describes runtime 9\.9\.8, not 9\.9\.9/);
    const broken = path.join(home, 'broken.json');
    fs.writeFileSync(broken, '{ "format": 1, "version": "9.9.9", "strategies": [{ "id": "bad id" }] }');
    await expect(installRuntime({ release: r, catalogFile: broken, fetchImpl: server.fetchImpl })).rejects.toThrow(/strategies\[0\]\.id/);
    expect(server.downloads()).toBe(0); // the catalog is checked before the large download starts
    const installed = await installRuntime({ release: r, catalogFile: writeCatalogFile(home), fetchImpl: server.fetchImpl });
    expect(loadCatalog(installed).version).toBe('9.9.9');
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
    writeDownloadState({ ...base, state: 'downloading', pid: process.pid });
    expect(readDownloadState()).toMatchObject({ state: 'downloading', receivedBytes: 10 });
    writeDownloadState({ ...base, state: 'downloading', pid: 2 ** 22 + 12345 }); // no such process
    expect(readDownloadState()).toMatchObject({ state: 'failed', error: 'the download was interrupted' });
  });
});
