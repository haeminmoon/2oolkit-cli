import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { setConfigValue } from '../../core/config';
import { CATALOG_ASSET, fetchRelease, installRuntime, runtimeAssetName, type FetchLike, type InstalledRuntime } from '../runtime';

/**
 * A stand-in for the bot runtime and its release server. The "runtime" is a small script that behaves like the real
 * one where the launcher depends on it: it runs from the folder of its own executable, reads `setting.env` there,
 * takes credentials from its environment, prints to stdout and stays up. Strategy names and keys are made up.
 */
export const TEST_VERSION = '9.9.9';
export const TEST_REPO = 'example/bot-runtime';

// Made-up values (not keys of any account): long and distinct so a leak into output is detectable.
export const KEYS = {
  main: { apiKey: 'made-up-okx-key-main-0001', secretKey: 'made-up-okx-secret-main-AAAA', passphrase: 'made-up-pass-main-1111' },
  sub1: { apiKey: 'made-up-okx-key-sub1-0002', secretKey: 'made-up-okx-secret-sub1-BBBB', passphrase: 'made-up-pass-sub1-2222' },
  bybit: { apiKey: 'made-up-bybit-key-000003', secretKey: 'made-up-bybit-secret-CCCC' },
};

/** Store a made-up OKX profile. */
export function addOkxProfile(profile: string, keys: { apiKey: string; secretKey: string; passphrase: string }, extra: Record<string, string> = {}): void {
  for (const [key, value] of Object.entries(keys)) setConfigValue('okx', key, value, { profile, secret: true });
  for (const [key, value] of Object.entries(extra)) setConfigValue('okx', key, value, { profile });
}

const okx = (letter = '') => {
  const s = letter ? `_${letter}` : '';
  return { apiKey: `OKX_API_KEY${s}`, secretKey: `OKX_SECRET_KEY${s}`, passphrase: `OKX_PASSPHRASE${s}`, env: 'OKX_ENV' };
};
const COMMON = [
  { name: 'COIN', type: 'string', required: true },
  { name: 'TRADING_MARGIN', type: 'number', ask: true },
  { name: 'LEVERAGE', type: 'number', default: '1' },
  { name: 'USE_HEDGE', type: 'boolean', default: 'false' },
  { name: 'ALIAS', type: 'string' },
  { name: 'EXIT_CODE', type: 'number' },
  { name: 'IGNORE_TERM', type: 'boolean' },
];

export function testCatalog(version = TEST_VERSION) {
  return {
    format: 1,
    version,
    strategies: [
      { id: 'DEMO_GRID', kind: 'trading', exchanges: ['okx'], accounts: [{ slot: 'okx', exchange: 'okx', env: okx() }], settings: COMMON },
      { id: 'DEMO_GRID_V2', kind: 'trading', exchanges: ['okx'], accounts: [{ slot: 'okx', exchange: 'okx', env: okx() }], settings: COMMON },
      { id: 'DEMO_GRID_SIMULATOR', kind: 'simulator', exchanges: ['okx'], accounts: [{ slot: 'okx', exchange: 'okx', env: okx() }], settings: COMMON },
      {
        id: 'DEMO_HEDGE',
        kind: 'trading',
        accounts: [
          { slot: 'okx-a', exchange: 'okx', env: okx('A') },
          { slot: 'okx-b', exchange: 'okx', env: okx('B') },
        ],
        settings: COMMON.filter((s) => s.name !== 'COIN'),
      },
      {
        id: 'DEMO_CROSS',
        kind: 'trading',
        accounts: [
          { slot: 'bybit', exchange: 'bybit', env: { apiKey: 'BYBIT_API_KEY', secretKey: 'BYBIT_SECRET_KEY' } },
          { slot: 'okx', exchange: 'okx', env: okx() },
        ],
        settings: [{ name: 'COIN', type: 'string' }],
      },
      { id: 'DEMO_WATCH_MONITOR', kind: 'monitor', exchanges: ['binance'], accounts: [], settings: [{ name: 'SYMBOL', type: 'string', default: 'BTCUSDT' }, ...COMMON.slice(5)], unmanagedSecrets: ['NOTIFY_TOKEN'] },
      { id: 'DEMO_OPEN', kind: 'monitor', accounts: [], settings: [{ name: 'SYMBOL', type: 'string' }], openSettings: true },
      { id: 'DEMO_BROWSER', kind: 'trading', exchanges: ['okx'], accounts: [], settings: [], unsupported: 'drives a browser session, which 2oolkit does not provide' },
    ],
  };
}

/** The stand-in runtime. It records what it was given into its own folder, where a test can read it. */
export function fakeRuntimeSource(): string {
  return `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const dir = path.dirname(process.argv[1]);
fs.writeFileSync(path.join(dir, 'seen-env.json'), JSON.stringify(process.env));
let settings = '';
try { settings = fs.readFileSync(path.join(dir, 'setting.env'), 'utf8'); } catch {}
console.log('started ' + process.env.TRADING_TYPE + ' on port ' + process.env.PORT + ' auto-update ' + process.env.AUTO_UPDATE);
for (const line of settings.split('\\n')) if (line && !line.startsWith('#')) console.log('setting ' + line);
// a careless program that prints what it holds: the launcher's log reader must mask it
for (const [k, v] of Object.entries(process.env)) if (/SECRET|API_KEY|PASSPHRASE/.test(k)) console.log('debug ' + k + '=' + v);
const exit = settings.match(/^EXIT_CODE=(\\d+)$/m);
if (exit) { console.error('rejected setting'); process.exit(Number(exit[1])); }
if (/^IGNORE_TERM=true$/m.test(settings)) process.on('SIGTERM', () => console.log('still here'));
setInterval(() => {}, 1000);
`;
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export interface FakeServerOptions {
  version?: string;
  /** Publish the catalog as a release file. */
  withCatalog?: boolean;
  /** What is wrong with the download: other bytes of the same length, or more bytes than listed. */
  corrupt?: 'content' | 'longer';
  noDigest?: boolean;
  /** Publish no file for this platform. */
  otherPlatformOnly?: boolean;
}

export function fakeReleaseServer(opts: FakeServerOptions = {}) {
  const version = opts.version ?? TEST_VERSION;
  const exe = Buffer.from(fakeRuntimeSource());
  const catalog = Buffer.from(JSON.stringify(testCatalog(version)));
  const name = opts.otherPlatformOnly ? 'bot-for-another-platform' : runtimeAssetName();
  const base = `https://github.com/${TEST_REPO}/releases/download/v${version}/`;
  const assets = [
    { name, size: exe.length, ...(opts.noDigest ? {} : { digest: `sha256:${sha256(exe)}` }), browser_download_url: base + name },
    ...(opts.withCatalog ? [{ name: CATALOG_ASSET, size: catalog.length, digest: `sha256:${sha256(catalog)}`, browser_download_url: base + CATALOG_ASSET }] : []),
    { name: 'elsewhere', size: 1, digest: `sha256:${'0'.repeat(64)}`, browser_download_url: 'https://example.org/elsewhere' },
  ];
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    const api = `https://api.github.com/repos/${TEST_REPO}/releases/`;
    if (url === `${api}latest` || url === `${api}tags/v${version}`) return new Response(JSON.stringify({ tag_name: `v${version}`, assets }), { status: 200 });
    if (url.startsWith(api)) return new Response('{}', { status: 404 });
    if (url === base + name) {
      const served = opts.corrupt === 'content' ? Buffer.from(exe.map((b, i) => (i === 40 ? b ^ 1 : b))) : opts.corrupt === 'longer' ? Buffer.concat([exe, Buffer.from('extra')]) : exe;
      return new Response(served, { status: 200 });
    }
    if (url === base + CATALOG_ASSET) return new Response(catalog, { status: 200 });
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, calls, version, downloads: () => calls.filter((u) => u.startsWith(base)).length };
}

/** Write the test catalog to a file (for `--catalog`). */
export function writeCatalogFile(dir: string, version = TEST_VERSION, patch: (c: ReturnType<typeof testCatalog>) => unknown = (c) => c): string {
  const file = path.join(dir, `catalog-${version}.json`);
  fs.writeFileSync(file, JSON.stringify(patch(testCatalog(version))));
  return file;
}

/** Install the stand-in runtime into the current `TOOLKIT_HOME` through the real install path. */
export async function installFakeRuntime(version = TEST_VERSION): Promise<InstalledRuntime> {
  const server = fakeReleaseServer({ version, withCatalog: true });
  const release = await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl });
  return installRuntime({ release, fetchImpl: server.fetchImpl });
}

export function tempHome(prefix: string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.TOOLKIT_HOME = home;
  return home;
}
