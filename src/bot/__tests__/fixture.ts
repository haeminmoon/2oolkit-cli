import { spawnSync } from 'child_process';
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
// What a strategy's own sample says of a setting: what it means, and a value to start from (`example`).
const COMMON = [
  { name: 'COIN', type: 'string', required: true, description: 'The coin to trade, by its ticker.', example: 'BTC' },
  { name: 'TRADING_MARGIN', type: 'number', ask: true, description: 'Margin per order, in the quote currency. Higher = larger orders.', example: '100' },
  { name: 'LEVERAGE', type: 'number', default: '1', description: 'Leverage set at start.' },
  { name: 'USE_HEDGE', type: 'boolean', default: 'false', description: 'Whether the other side is opened as well.' },
  { name: 'ALIAS', type: 'string' },
  { name: 'EXIT_CODE', type: 'number' },
  { name: 'IGNORE_TERM', type: 'boolean' },
];

export function testCatalog(version = TEST_VERSION) {
  return {
    format: 1,
    version,
    strategies: [
      {
        id: 'DEMO_GRID',
        title: 'Demo Grid',
        description: 'Rests buy and sell orders at set distances around the price of one coin.',
        caution: 'Give the bot an account of its own: a fresh start cancels every open order there.',
        kind: 'trading',
        exchanges: ['okx'],
        accounts: [{ slot: 'okx', exchange: 'okx', env: okx() }],
        settings: COMMON,
      },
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
      {
        // every way the bot page asks for a value: a list of symbols, a number with its unit and range, a few
        // choices, a setting read only with one of them, two numbers, a list of choices, a switch
        id: 'DEMO_MULTI',
        title: 'Demo Multi',
        description: 'Runs one cycle per coin.',
        kind: 'trading',
        exchanges: ['bybit'],
        accounts: [{ slot: 'bybit', exchange: 'bybit', env: { apiKey: 'BYBIT_API_KEY', secretKey: 'BYBIT_SECRET_KEY' } }],
        settings: [
          { name: 'COIN', type: 'list', required: true, group: 'Coins & size', description: 'The coins to trade, one cycle each.', example: '[BTC,ETH]', list: { of: 'string', brackets: true } },
          { name: 'TRADING_MARGIN', type: 'number', group: 'Coins & size', description: 'Margin per cycle.', example: '100', unit: 'USDT', range: '> 0 and <= 10000', min: 0, minExclusive: true, max: 10000 },
          { name: 'START_POSITION', type: 'string', group: 'Direction', description: 'Where a cycle starts.', default: 'LONG', choices: ['LONG', 'SHORT', 'AUTO'] },
          { name: 'TREND_EMA_PERIODS', type: 'list', group: 'Direction', description: 'Averages the trend is read from.', example: '20,50,100', list: { of: 'number', integer: true }, requires: { name: 'START_POSITION', value: 'AUTO' } },
          { name: 'RSI_RANGE', type: 'list', group: 'Direction', description: 'Low and high RSI.', example: '[30,70]', list: { of: 'number', brackets: true, count: 2 } },
          { name: 'CHART_TIME', type: 'number', group: 'Direction', description: 'Candle size.', default: '5', unit: 'minutes', choices: ['1', '5', '15', '60', '240'] },
          { name: 'STOP_ON_LOSS', type: 'boolean', group: 'Stop', description: 'Stop a cycle at the loss line.', default: 'false', change: 'Read at the next cycle.' },
        ],
      },
      { id: 'DEMO_WATCH_MONITOR', kind: 'monitor', exchanges: ['binance'], accounts: [], settings: [{ name: 'SYMBOL', type: 'string', default: 'BTCUSDT' }, ...COMMON.slice(5)], unmanagedSecrets: ['NOTIFY_TOKEN'] },
      { id: 'DEMO_OPEN', kind: 'monitor', accounts: [], settings: [{ name: 'SYMBOL', type: 'string' }], openSettings: true },
      { id: 'DEMO_BROWSER', kind: 'trading', exchanges: ['okx'], accounts: [], settings: [], unsupported: 'drives a browser session, which 2oolkit does not provide' },
    ],
  };
}

/**
 * The stand-in runtime's program. It records what it was given into its own folder, where a test can read it.
 * `HERE` is that folder: next to its own file where a script can be started directly, the working directory on
 * Windows (which is also where the real runtime looks there).
 */
function fakeRuntimeScript(here: string, describe: Describe = 'none'): string {
  // Asked for its strategies (`--describe-strategies`): what the real program does — answer and end before anything
  // else — or, as a program from before that, say that no strategy is set; or answer with a list it may not give;
  // or never answer. Its answer also says what it was given, so a test can see that no key was.
  const answer =
    describe === 'list'
      ? `process.stdout.write(JSON.stringify({ format: 1, version: '0.0.1', strategies: ${JSON.stringify(testCatalog().strategies)}, seen: { env: Object.keys(process.env).filter((k) => k !== 'FAKE_RUNTIME_JS'), autoUpdate: process.env.AUTO_UPDATE, files: fs.readdirSync(process.cwd()) } }) + '\\n'); process.exit(0);`
      : describe === 'malformed'
        ? `process.stdout.write(JSON.stringify({ format: 1, version: '0.0.1', strategies: [{ id: 'DEMO_BAD', kind: 'trading', accounts: [], settings: [{ name: 'NODE_OPTIONS' }] }, ...${JSON.stringify(testCatalog().strategies)}] }) + '\\n'); process.exit(0);`
        : describe === 'hang'
          ? `setInterval(() => {}, 1000);`
          : describe === 'escape'
            ? // never answers, and leaves a program of its own (in a session of its own, so ending this one's group does not end it) that holds its output open for a while
              `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref(); setInterval(() => {}, 1000);`
            : `console.error('TRADING_TYPE is not set. Set TRADING_TYPE in setting.env.'); process.exit(1);`;
  return `const fs = require('fs');
const path = require('path');
if (process.argv.includes('--describe-strategies')) { ${answer} }
else {
delete process.env.FAKE_RUNTIME_JS;
const dir = ${here};
fs.writeFileSync(path.join(dir, 'seen-env.json'), JSON.stringify(process.env));
let settings = '';
try { settings = fs.readFileSync(path.join(dir, 'setting.env'), 'utf8'); } catch {}
// written at once, in order: on Windows a pipe is written later by Node, and a program that ends right away can leave
// its last lines out of order (or out)
const say = (fd, text) => fs.writeSync(fd, text + '\\n');
say(1, 'started ' + process.env.TRADING_TYPE + ' on port ' + process.env.PORT + ' auto-update ' + process.env.AUTO_UPDATE);
for (const line of settings.split('\\n')) if (line && !line.startsWith('#')) say(1, 'setting ' + line);
// a careless program that prints what it holds: the launcher's log reader must mask it
for (const [k, v] of Object.entries(process.env)) if (/SECRET|API_KEY|PASSPHRASE/.test(k)) say(1, 'debug ' + k + '=' + v);
const exit = settings.match(/^EXIT_CODE=(\\d+)$/m);
if (exit) { say(2, 'rejected setting'); process.exit(Number(exit[1])); }
if (/^IGNORE_TERM=true$/m.test(settings)) process.on('SIGTERM', () => console.log('still here'));
setInterval(() => {}, 1000);
}
`;
}

/** How the stand-in answers `--describe-strategies`: as a program from before it (`none`), or see `fakeRuntimeScript`. */
export type Describe = 'none' | 'list' | 'malformed' | 'hang' | 'escape';

/**
 * Windows starts only real executables, so there the stand-in is a few lines of C# compiled on the spot (the compiler
 * ships with Windows) that run the same program under this Node, as a child of the process the launcher started.
 */
function buildWindowsRuntime(describe: Describe): Buffer {
  const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-runtime-'));
  try {
    const script = Buffer.from(fakeRuntimeScript('process.cwd()', describe)).toString('base64');
    fs.writeFileSync(
      path.join(dir, 'runtime.cs'),
      `using System; using System.Diagnostics; using System.Threading.Tasks;
class Runtime {
  static int Main(string[] args) {
    // what this program was started with goes on to the script, after -- (else node takes --describe-strategies as
    // an option of its own and stops); a plain flag here: no quoting needed
    var start = new ProcessStartInfo(@"${process.execPath}", "-e \\"eval(Buffer.from(process.env.FAKE_RUNTIME_JS,'base64').toString())\\" -- " + string.Join(" ", args));
    start.UseShellExecute = false;
    start.CreateNoWindow = true;
    // The launcher hands this process a log file as its output. A child does not get those handles by itself when
    // there is no console, so what the program prints is passed on by hand.
    start.RedirectStandardOutput = true;
    start.RedirectStandardError = true;
    start.EnvironmentVariables["FAKE_RUNTIME_JS"] = "${script}";
    using (var p = Process.Start(start)) {
      var o = p.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
      var e = p.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
      p.WaitForExit();
      Task.WaitAll(o, e);
      return p.ExitCode;
    }
  }
}
`,
    );
    const out = path.join(dir, 'runtime.exe');
    const r = spawnSync(csc, ['/nologo', '/target:exe', `/out:${out}`, path.join(dir, 'runtime.cs')], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`could not build the stand-in runtime with ${csc}: ${r.error?.message ?? ''}${r.stdout}${r.stderr}`);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const built = new Map<Describe, Buffer>();

/** The stand-in runtime as the file a release would carry for this platform: the same bytes on every call. */
export function fakeRuntime(describe: Describe = 'none'): Buffer {
  let exe = built.get(describe);
  if (!exe) {
    exe = process.platform === 'win32' ? buildWindowsRuntime(describe) : Buffer.from(`#!${process.execPath}\n${fakeRuntimeScript('path.dirname(process.argv[1])', describe)}`);
    built.set(describe, exe);
  }
  return exe;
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
  /** How the published program answers when asked for its strategies (default: as one from before that). */
  describe?: Describe;
}

export function fakeReleaseServer(opts: FakeServerOptions = {}) {
  const version = opts.version ?? TEST_VERSION;
  const exe = fakeRuntime(opts.describe);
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
      return new Response(new Uint8Array(served), { status: 200 });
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
