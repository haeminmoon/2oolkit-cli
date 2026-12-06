import * as fs from 'fs';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOkxProfile, fakeReleaseServer, KEYS, tempHome, TEST_REPO, writeCatalogFile } from '../../bot/__tests__/fixture';
import { botStatus, stopBot } from '../../bot/launch';
import { botDir } from '../../bot/paths';
import { setConfigValue } from '../../core/config';
import { readDownloadState } from '../../bot/runtime';
import { listBots } from '../../bot/store';
import { EXCHANGES } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { SetupInputError, removeProfile } from '../../setup/forms';
import { registerBotCommands, type BotCommandDeps } from '../bot';

/** `2oolkit bot …` end to end: a stand-in release server and runtime, real processes, made-up keys. */
const ALL_SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];

let home: string;
let out: string[];
let err: string[];
let server: ReturnType<typeof fakeReleaseServer>;
let spawned: Array<{ args: string[]; logFile: string }>;
/** How long a start waits before calling it a success: short, except where a test waits for the bot to end. */
let settleMs: number;

beforeEach(() => {
  home = tempHome('botcmd-');
  process.env.TOOLKIT_BOT_REPO = TEST_REPO;
  out = [];
  err = [];
  spawned = [];
  settleMs = 300;
  server = fakeReleaseServer({ withCatalog: true });
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(async () => {
  for (const def of listBots()) await stopBot(def.name, { graceMs: 200 });
  vi.restoreAllMocks();
  delete process.env.TOOLKIT_BOT_REPO;
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

async function run(program: Command, argv: string[]) {
  out.length = 0;
  err.length = 0;
  process.exitCode = 0;
  await program.parseAsync(['node', '2oolkit', ...argv]);
  const text = out.join('\n');
  return { text, err: err.join('\n'), code: process.exitCode ?? 0, json: () => JSON.parse(text) };
}

function bot(...args: string[]) {
  const deps: BotCommandDeps = {
    modules: EXCHANGES,
    fetchImpl: server.fetchImpl,
    settleMs,
    spawnSelf: (a, logFile) => {
      spawned.push({ args: a, logFile });
      return process.ppid; // "the download process": another process that is alive for as long as this test runs
    },
  };
  const program = new Command('2oolkit').exitOverride();
  registerBotCommands(program, deps);
  return run(program, ['bot', ...args]);
}
const full = (...args: string[]) => run(buildProgram().exitOverride(), args);
const install = () => bot('install', '--yes', '--json');

describe('2oolkit bot: runtime', () => {
  it('says what to do when nothing is installed', async () => {
    expect((await bot('strategies', 'grid')).err).toBe('Error: the bot runtime is not installed on this computer\nTry: 2oolkit bot install');
    expect((await bot('runtime', '--json')).json()).toMatchObject({ installed: [], hint: 'not installed: 2oolkit bot install' });
  });

  it('previews an install without downloading, then installs and verifies', async () => {
    const preview = (await bot('install', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, action: 'bot.install', request: { version: '9.9.9', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), source: `https://github.com/${TEST_REPO}/releases/tag/v9.9.9`, catalog: 'included in the release' } });
    expect(server.downloads()).toBe(0);
    expect((await install()).json()).toMatchObject({ installed: true, version: '9.9.9', verified: expect.stringMatching(/^sha256 [0-9a-f]{16}…$/), strategies: 8 });
    expect(server.downloads()).toBe(2);
    expect(readDownloadState()).toMatchObject({ state: 'done' });
    expect((await bot('runtime', '--check', '--json')).json()).toMatchObject({ current: '9.9.9', strategies: 8, latest: '9.9.9', updateAvailable: false, installed: [{ version: '9.9.9', current: true }] });
    expect((await install()).json()).toMatchObject({ installed: true, note: expect.stringMatching(/already installed/) });
    expect(server.downloads()).toBe(3); // the catalog again, not the executable
  });

  it('going back to an older runtime is said in the preview, never silent', async () => {
    server = fakeReleaseServer({ version: '9.10.0', withCatalog: true });
    await install();
    expect((await bot('install', '--json')).json().warnings).toBeUndefined(); // the same version again
    server = fakeReleaseServer({ version: '9.9.9', withCatalog: true });
    const preview = (await bot('install', '--version', '9.9.9', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, request: { version: '9.9.9' }, warnings: ['this replaces runtime 9.10.0 with the older 9.9.9 for every bot started from now on'] });
    expect((await bot('runtime', '--json')).json()).toMatchObject({ current: '9.10.0' });
  });

  it('a release without a catalog needs one as a file', async () => {
    server = fakeReleaseServer();
    expect((await install()).err).toMatch(/does not include a strategy catalog[^]*--catalog <file>/);
    expect((await bot('install', '--catalog', writeCatalogFile(home), '--yes', '--json')).json()).toMatchObject({ installed: true, strategies: 8 });
  });

  it('a failed download is reported and leaves nothing installed', async () => {
    server = fakeReleaseServer({ withCatalog: true, corrupt: 'content' });
    const r = await install();
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not match the release/);
    expect(readDownloadState()).toMatchObject({ state: 'failed', error: expect.stringMatching(/does not match/) });
    expect((await bot('runtime', '--json')).json()).toMatchObject({ installed: [], download: { state: 'failed' } });
  });

  it('--background hands the download to a detached run of this CLI and reports progress meanwhile', async () => {
    expect((await bot('install', '--yes', '--background', '--json')).json()).toMatchObject({ started: true, version: '9.9.9' });
    expect(spawned).toEqual([{ args: ['bot', 'install', '--yes', '--version', '9.9.9'], logFile: path.join(home, 'bots', 'runtime', 'install.log') }]);
    expect(server.downloads()).toBe(0);
    expect((await bot('runtime', '--json')).json()).toMatchObject({ download: { state: 'downloading', version: '9.9.9', percent: 0 } });
    expect((await install()).err).toMatch(/already being downloaded \(0%\)/);
  });
});

describe('2oolkit bot: strategies', () => {
  beforeEach(async () => void (await install()));

  it('lists what can be run, and everything with --all', async () => {
    const listed = (await bot('strategies', '--json')).json();
    expect(listed).toMatchObject({ runtime: '9.9.9', count: 7, hidden: '1 more cannot be run through 2oolkit (--all)' });
    expect(listed.strategies[0]).toEqual({ id: 'DEMO_CROSS', kind: 'trading', exchanges: 'bybit,okx', accounts: 'bybit,okx', settings: 1, runnable: 'yes' });
    expect((await bot('strategies', '--all', '--json')).json().strategies.find((s: { id: string }) => s.id === 'DEMO_BROWSER').runnable).toMatch(/^no: drives a browser/);
    expect((await bot('strategies', 'grid', '-e', 'okx', '--json')).json().strategies.map((s: { id: string }) => s.id)).toEqual(['DEMO_GRID', 'DEMO_GRID_SIMULATOR', 'DEMO_GRID_V2']);
    expect((await bot('strategies', 'nothing', '--json')).json()).toMatchObject({ count: 0, hint: 'nothing matches; exchanges with strategies: binance, bybit, okx' });
  });

  it('one strategy: its accounts with what is registered for each, and its settings — no key', async () => {
    addOkxProfile('default', KEYS.main);
    addOkxProfile('sub1', KEYS.sub1);
    const r = await bot('strategies', 'demo', 'hedge', '--json');
    expect(r.json().strategy).toMatchObject({
      id: 'DEMO_HEDGE',
      runnable: true,
      accounts: [
        { slot: 'okx-a', exchange: 'okx', registered: [{ profile: 'default', ready: true, keyId: 'made…0001' }, { profile: 'sub1', ready: true, keyId: 'made…0002' }] },
        { slot: 'okx-b', exchange: 'okx' },
      ],
    });
    expect(r.json().strategy.settings.map((s: { name: string }) => s.name)).toContain('TRADING_MARGIN');
    for (const secret of ALL_SECRETS) expect(r.text).not.toContain(secret);
    expect((await bot('strategies', 'DEMO_BROWSER', '--json')).json().strategy).toMatchObject({ runnable: false });
  });
});

describe('2oolkit bot: a bot from definition to removal', () => {
  beforeEach(async () => {
    await install();
    addOkxProfile('main', KEYS.main);
    addOkxProfile('sub1', KEYS.sub1);
  });

  it('asks instead of guessing: with two accounts the preview lists the choices and --yes refuses', async () => {
    const preview = (await bot('create', 'grid1', '-s', 'demo grid', '--json')).json();
    expect(preview).toMatchObject({
      dryRun: true,
      action: 'bot.create',
      ready: false,
      bot: { name: 'grid1', strategy: 'DEMO_GRID', runtime: '9.9.9', accounts: [{ slot: 'okx', account: null }], settings: {} },
      needs: [
        { what: 'account', name: 'okx', exchange: 'okx', choices: [{ profile: 'main', keyId: 'made…0001' }, { profile: 'sub1', keyId: 'made…0002' }] },
        { what: 'setting', name: 'COIN' },
      ],
    });
    const forced = await bot('create', 'grid1', '-s', 'DEMO_GRID', '--yes');
    expect(forced.code).toBe(1);
    expect(forced.err).toMatch(/not ready: account okx \(okx has 2 accounts: name one\); setting COIN/);
    expect(listBots()).toEqual([]);
  });

  it('creates, starts, shows, changes, stops and removes a bot; no key is stored with it or shown', async () => {
    const preview = (await bot('create', 'grid1', '-s', 'DEMO_GRID', '-a', 'okx=sub1', '--set', 'COIN=BTC', '--start', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, action: 'bot.create+start', ready: true, bot: { accounts: [{ slot: 'okx', account: 'okx:sub1', keyId: 'made…0002' }], settings: { COIN: 'BTC' } }, notSet: [{ name: 'TRADING_MARGIN', type: 'number' }] });
    expect(listBots()).toEqual([]);

    const created = (await bot('create', 'grid1', '-s', 'DEMO_GRID', '-a', 'okx=sub1', '--set', 'COIN=BTC', '--start', '--yes', '--json')).json();
    expect(created).toMatchObject({ created: true, started: true, name: 'grid1', strategy: 'DEMO_GRID', runtime: '9.9.9', pid: expect.any(Number) });
    expect(botStatus('grid1').state).toBe('running');
    expect((await bot('create', 'grid1', '-s', 'DEMO_GRID', '--yes')).err).toMatch(/a bot named "grid1" already exists/);

    expect((await bot('list', '--json')).json()).toMatchObject([{ name: 'grid1', strategy: 'DEMO_GRID', state: 'running', accounts: 'okx=okx:sub1', runtime: '9.9.9' }]);
    expect((await bot('status', 'grid1', '--json')).json()).toMatchObject({ state: 'running', settings: { COIN: 'BTC' }, port: expect.any(Number) });
    await vi.waitFor(async () => expect((await bot('logs', 'grid1', '--json')).json().lines).toContain('debug OKX_SECRET_KEY=[redacted]'), { timeout: 5_000 });
    const shown = (await bot('logs', 'grid1')).text + (await bot('status', 'grid1')).text;
    const stored = ['bot.json', 'run.json', 'work/setting.env'].map((f) => fs.readFileSync(path.join(botDir('grid1'), f), 'utf8')).join('\n');
    for (const secret of ALL_SECRETS) expect(shown + stored).not.toContain(secret);

    // a change while it runs goes to the settings file the strategy re-reads
    expect((await bot('set', 'grid1', '--set', 'TRADING_MARGIN=250', '--json')).json()).toMatchObject({ dryRun: true, action: 'bot.set', changes: { set: { TRADING_MARGIN: '250' } }, running: true });
    expect((await bot('set', 'grid1', '--set', 'TRADING_MARGIN=250', '--unset', 'ALIAS', '--yes', '--json')).json()).toMatchObject({ changed: true, settings: { COIN: 'BTC', TRADING_MARGIN: '250' }, note: expect.stringMatching(/its settings file was rewritten/) });
    expect(fs.readFileSync(path.join(botDir('grid1'), 'work/setting.env'), 'utf8')).toContain('COIN=BTC\nTRADING_MARGIN=250\n');
    expect((await bot('set', 'grid1', '--yes')).err).toMatch(/nothing to change/);

    expect((await bot('remove', 'grid1', '--yes')).err).toMatch(/bot grid1 is running/);
    expect((await bot('stop', 'grid1', '--json')).json()).toMatchObject({ dryRun: true, action: 'bot.stop', note: 'open orders and positions on okx:sub1 are not closed by stopping: check them' });
    expect(botStatus('grid1').state).toBe('running');
    expect((await bot('stop', 'grid1', '--yes', '--json')).json()).toEqual({ stopped: true, name: 'grid1', note: 'open orders and positions on okx:sub1 are not closed by stopping: check them' });
    expect((await bot('stop', 'grid1', '--yes', '--json')).json()).toMatchObject({ stopped: false, state: 'stopped' });
    expect((await bot('remove', 'grid1', '--yes', '--json')).json()).toEqual({ removed: true, name: 'grid1' });
    expect(fs.existsSync(botDir('grid1'))).toBe(false);
    expect((await bot('status', 'grid1')).err).toMatch(/there is no bot named "grid1"/);
  });

  it('names a bot after its strategy when no name is given', async () => {
    const args = ['-s', 'DEMO_GRID_V2', '-a', 'okx=main', '--set', 'COIN=ETH', '--yes', '--json'];
    expect((await bot('create', ...args)).json()).toMatchObject({ created: true, name: 'demo-grid-v2-1' });
    expect((await bot('create', ...args)).json()).toMatchObject({ created: true, name: 'demo-grid-v2-2' });
  });

  it('a bot that ends right after starting is a failure, with what it printed', async () => {
    settleMs = 10_000;
    const r = await bot('create', 'bad', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--set', 'EXIT_CODE=3', '--start', '--yes', '--json');
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ created: true, started: false, reason: 'the bot ended right after starting (exit code 3)' });
    expect(r.json().lastLines).toContain('rejected setting');
    for (const secret of ALL_SECRETS) expect(r.text).not.toContain(secret);
    expect((await bot('status', 'bad', '--json')).json()).toMatchObject({ state: 'exited', note: expect.stringMatching(/ended on its own/) });
  });

  it('start previews the account and warns about another bot running on it', async () => {
    await bot('create', 'one', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--start', '--yes', '--json');
    await bot('create', 'two', '-s', 'DEMO_GRID_V2', '-a', 'okx=main', '--set', 'COIN=ETH', '--yes', '--json');
    const preview = (await bot('start', 'two', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, action: 'bot.start', ready: true, bot: { accounts: [{ slot: 'okx', account: 'okx:main' }] }, note: expect.stringMatching(/real orders/) });
    expect(preview.warnings).toEqual(['okx:main is also the account of bot one', 'running now on the same account: one']);
    expect(botStatus('two').state).toBe('new');
    expect((await bot('start', 'one', '--yes')).err).toMatch(/already running/);
  });

  it('what the catalog calls a simulator still gets the keys: the preview says it can place real orders', async () => {
    const created = (await bot('create', 'sim', '-s', 'DEMO_GRID_SIMULATOR', '-a', 'okx=main', '--set', 'COIN=BTC', '--start', '--json')).json();
    expect(created).toMatchObject({ dryRun: true, action: 'bot.create+start', bot: { kind: 'simulator' }, note: expect.stringMatching(/calls this a simulator, but it is given the keys.*real orders/) });
    await bot('create', 'sim', '-s', 'DEMO_GRID_SIMULATOR', '-a', 'okx=main', '--set', 'COIN=BTC', '--yes', '--json');
    expect((await bot('start', 'sim', '--json')).json().note).toMatch(/can place real orders/);
    // a strategy that is handed no account has nothing to trade with
    await bot('create', 'watch', '-s', 'DEMO_WATCH_MONITOR', '--yes', '--json');
    expect((await bot('start', 'watch', '--json')).json().note).toBeUndefined();
    // and creating without starting starts nothing
    expect((await bot('create', 'later', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--json')).json().note).toBeUndefined();
  });

  it('`bot logs` shows nothing rather than a line with a key it can no longer mask', async () => {
    await bot('create', 'one', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--start', '--yes', '--json');
    await vi.waitFor(async () => expect((await bot('logs', 'one', '--json')).json().lines.join('\n')).toContain('debug OKX_SECRET_KEY=[redacted]'), { timeout: 5_000 });
    // the key is replaced while the bot keeps running with the earlier one
    setConfigValue('okx', 'secretKey', 'made-up-okx-secret-main-ROTATED', { profile: 'main', secret: true });
    const json = (await bot('logs', 'one', '--json')).json();
    expect(json.lines).toEqual([]);
    expect(json.withheld).toMatch(/okx:main has different keys now than when this bot was started/);
    const human = await bot('logs', 'one');
    expect(human.text).toMatch(/^\(the output is not shown: okx:main has different keys now/);
    for (const secret of ALL_SECRETS) expect(human.text + JSON.stringify(json)).not.toContain(secret);
  });

  it('a profile that a bot is bound to cannot be deleted or renamed — in the CLI or on the registration page', async () => {
    await bot('create', 'grid1', '-s', 'DEMO_GRID', '-a', 'okx=sub1', '--set', 'COIN=BTC', '--yes', '--json');
    for (const argv of [
      ['profiles', 'remove', 'okx:sub1', '--yes'],
      ['profiles', 'rename', 'okx:sub1', 'other', '--yes'],
      ['config', 'unset', 'okx', '--profile', 'sub1'],
    ]) {
      const r = await full(...argv);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/okx:sub1 is the account of bot grid1/);
    }
    const okxModule = EXCHANGES.find((e) => e.id === 'okx')!;
    expect(() => removeProfile(okxModule, 'sub1')).toThrow(SetupInputError);
    expect((await full('profiles', 'remove', 'okx:main', '--yes')).code).toBe(0); // not bound: free to go
    await bot('remove', 'grid1', '--yes');
    expect((await full('profiles', 'remove', 'okx:sub1', '--yes')).code).toBe(0);
  });
});
