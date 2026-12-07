import * as fs from 'fs';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOkxProfile, fakeReleaseServer, KEYS, tempHome, TEST_REPO, writeCatalogFile } from '../../bot/__tests__/fixture';
import { botStatus, settingsFile, stopBot } from '../../bot/launch';
import { botDir } from '../../bot/paths';
import { setConfigValue } from '../../core/config';
import { currentRuntime, readDownloadState, runtimePinned, writeDownloadState } from '../../bot/runtime';
import { findBot, listBots } from '../../bot/store';
import { EXCHANGES } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { SetupInputError, removeProfile } from '../../setup/forms';
import { tunnelCommand } from '../../setup/browser';
import { registerBotCommands, settingChanges, settingsFromFile, type BotCommandDeps } from '../bot';
import { manualLines } from '../setup';

/** `2oolkit bot …` end to end: a stand-in release server and runtime, real processes, made-up keys. */
const ALL_SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];

let home: string;
let out: string[];
let err: string[];
let server: ReturnType<typeof fakeReleaseServer>;
let spawned: Array<{ args: string[]; logFile: string }>;
/** How long a start waits before calling it a success: short, except where a test waits for the bot to end. */
let settleMs: number;
/** Which network addresses a bot's port "answers" on in a test (the stand-in runtime opens no port of its own). */
let answersOn: string[];

beforeEach(() => {
  home = tempHome('botcmd-');
  process.env.TOOLKIT_BOT_REPO = TEST_REPO;
  out = [];
  err = [];
  spawned = [];
  settleMs = 300;
  answersOn = [];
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
    reachable: async () => answersOn,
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
    expect((await install()).json()).toMatchObject({ installed: true, version: '9.9.9', verified: expect.stringMatching(/^sha256 [0-9a-f]{16}…$/), strategies: 9 });
    expect(server.downloads()).toBe(2);
    expect(readDownloadState()).toMatchObject({ state: 'done' });
    expect((await bot('runtime', '--check', '--json')).json()).toMatchObject({ current: '9.9.9', strategies: 9, latest: '9.9.9', updateAvailable: false, installed: [{ version: '9.9.9', current: true }] });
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

  it('a release without a catalog installs the program alone; a catalog file can still be given', async () => {
    server = fakeReleaseServer();
    const preview = (await bot('install', '--json')).json();
    expect(preview.request.catalog).toMatch(/^none: the program is installed alone/);
    expect((await install()).json()).toMatchObject({ installed: true, version: '9.9.9', strategies: expect.stringMatching(/no list came with this runtime/) });
    expect((await bot('runtime', '--json')).json()).toMatchObject({ current: '9.9.9', strategies: expect.stringMatching(/no list/) });
    const listed = (await bot('strategies', 'grid', '--json')).json();
    expect(listed).toMatchObject({ count: 0, strategies: [], hint: expect.stringMatching(/installed without a list of its strategies, so none can be looked up[^]*come from whoever runs the bot[^]*bithumb/) });
    expect((await bot('install', '--catalog', writeCatalogFile(home), '--yes', '--json')).json()).toMatchObject({ installed: true, strategies: 9 });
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
    // every option of the second run carries its value in the same argument: `--version 9.9.9` in two arguments is
    // what the whole program once took for its own `--version` flag — it printed the CLI's version and installed nothing
    // (--no-pin: the version was not asked for by number, so bots still move to a newer one when they start)
    expect(spawned).toEqual([{ args: ['bot', 'install', '--yes', '--version=9.9.9', '--no-pin'], logFile: path.join(home, 'bots', 'runtime', 'install.log') }]);
    for (const arg of spawned[0].args.filter((a) => a.startsWith('--'))) expect(arg === '--yes' || arg === '--no-pin' || arg.includes('=')).toBe(true);
    expect(server.downloads()).toBe(0);
    expect((await bot('runtime', '--json')).json()).toMatchObject({ download: { state: 'downloading', version: '9.9.9', percent: 0 } });
    expect((await install()).err).toMatch(/already being downloaded \(0%\)/);
  });
});

describe('2oolkit bot: strategies', () => {
  beforeEach(async () => void (await install()));

  it('lists what can be run, and everything with --all', async () => {
    const listed = (await bot('strategies', '--json')).json();
    expect(listed).toMatchObject({ runtime: '9.9.9', count: 8, hidden: '1 more cannot be run through 2oolkit (--all)' });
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
    await vi.waitFor(async () => expect(((await bot('logs', 'grid1', '--json')).json().lines as string[]).map((l) => l.replace(/^\d\d:\d\d:\d\d /, ''))).toContain('debug OKX_SECRET_KEY=[redacted]'), { timeout: 5_000 });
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

  it('a bot can be given a label — what the person calls it — and loses it only when asked to', async () => {
    const made = (await bot('create', 'grid-btc', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--label', 'BTC grid, small', '--yes', '--json')).json();
    expect(made).toMatchObject({ created: true, name: 'grid-btc' });
    expect(findBot('grid-btc')!.label).toBe('BTC grid, small');
    expect((await bot('list', '--json')).json()).toMatchObject([{ name: 'grid-btc', label: 'BTC grid, small' }]);
    // a change of something else leaves it; a new one replaces it; an empty one takes it away
    await bot('set', 'grid-btc', '--set', 'LEVERAGE=2', '--yes', '--json');
    expect(findBot('grid-btc')!.label).toBe('BTC grid, small');
    expect((await bot('set', 'grid-btc', '--label', 'BTC 그리드', '--json')).json()).toMatchObject({ dryRun: true, changes: { label: 'BTC 그리드' } });
    expect((await bot('set', 'grid-btc', '--label', 'BTC 그리드', '--yes', '--json')).json()).toMatchObject({ changed: true, label: 'BTC 그리드' });
    await bot('set', 'grid-btc', '--label', '', '--yes', '--json');
    expect(findBot('grid-btc')!.label).toBeUndefined();
    expect((await bot('list', '--json')).json()[0]).not.toHaveProperty('label');
    // a copy has its own, or none
    await bot('copy', 'grid-btc', 'grid-eth', '--set', 'COIN=ETH', '--label', 'ETH', '--yes', '--json');
    expect(findBot('grid-eth')!.label).toBe('ETH');
  });

  describe('a newer bot version when a bot is started', () => {
    // Run by hand, the bot program looks for a newer release, fetches it and runs that. For a bot this CLI starts,
    // the CLI does the same (the program's own updating is off: it would start again outside the CLI, without keys).
    const newer = () => (server = fakeReleaseServer({ version: '9.9.10', withCatalog: true }));
    const create = () => bot('create', 'grid1', '-s', 'DEMO_GRID', '-a', 'okx=sub1', '--set', 'COIN=BTC', '--yes', '--json');
    const stop = () => bot('stop', 'grid1', '--yes', '--json');

    it('is downloaded and verified first, then the bot runs it; nothing newer, nothing downloaded', async () => {
      await create();
      newer();
      expect((await bot('start', 'grid1', '--json')).json()).toMatchObject({ dryRun: true, action: 'bot.start', runtimeUpdate: { from: '9.9.9', to: '9.9.10' } });
      expect(server.downloads()).toBe(0); // a preview fetches nothing
      expect((await bot('start', 'grid1', '--yes', '--json')).json()).toMatchObject({ started: true, runtime: '9.9.10' });
      const fetched = server.downloads();
      expect(fetched).toBeGreaterThan(0);
      expect(currentRuntime()?.version).toBe('9.9.10');
      expect(botStatus('grid1')).toMatchObject({ state: 'running', version: '9.9.10' });
      await stop();
      expect((await bot('start', 'grid1', '--json')).json().runtimeUpdate).toBeUndefined();
      expect((await bot('start', 'grid1', '--yes', '--json')).json()).toMatchObject({ started: true, runtime: '9.9.10' });
      expect(server.downloads()).toBe(fetched);
    });

    it('--no-update, or a version that was asked for by number, keeps the installed one — the release server is not even asked', async () => {
      await create();
      newer();
      expect((await bot('start', 'grid1', '--no-update', '--yes', '--json')).json()).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(server.calls).toEqual([]);
      await stop();

      server = fakeReleaseServer({ withCatalog: true });
      expect((await bot('install', '--version', '9.9.9', '--json')).json().request.pinned).toMatch(/stay on this version/);
      await bot('install', '--version', '9.9.9', '--yes', '--json');
      expect(runtimePinned()).toBe(true);
      newer();
      expect((await bot('start', 'grid1', '--json')).json().runtimeUpdate).toBeUndefined();
      expect((await bot('start', 'grid1', '--yes', '--json')).json()).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(server.calls).toEqual([]);
      await stop();

      // `bot install` without a version follows the latest again
      await install();
      expect(runtimePinned()).toBe(false);
      expect(currentRuntime()?.version).toBe('9.9.10');
    });

    it('a release server that does not answer, or a download that fails, is said — and the bot starts with the installed version', async () => {
      await create();
      server = { ...fakeReleaseServer({ withCatalog: true }), fetchImpl: async () => Promise.reject(new Error('getaddrinfo ENOTFOUND api.github.com')) };
      const offline = (await bot('start', 'grid1', '--yes', '--json')).json();
      expect(offline).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(offline.notes.join(' ')).toMatch(/could not look for a newer bot version .*ENOTFOUND.*this start uses 9\.9\.9/);
      await stop();

      const next = fakeReleaseServer({ version: '9.9.10', withCatalog: true });
      server = { ...next, fetchImpl: async (url, init) => (url.includes('/releases/download/') ? new Response('gone', { status: 500 }) : next.fetchImpl(url, init)) };
      const failed = (await bot('start', 'grid1', '--yes', '--json')).json();
      expect(failed).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(failed.notes.join(' ')).toMatch(/bot version 9\.9\.10 could not be downloaded .*this start uses 9\.9\.9/);
      expect(currentRuntime()?.version).toBe('9.9.9');
      expect((await bot('runtime', '--json')).json()).toMatchObject({ download: { state: 'failed', version: '9.9.10' } });
    });

    it('--background (what an AI tool uses): the call returns at once; a detached run of this CLI downloads and then starts the bot', async () => {
      await create();
      newer();
      expect((await bot('start', 'grid1', '--yes', '--background', '--json')).json()).toMatchObject({ started: false, updating: true, name: 'grid1', runtime: '9.9.10' });
      // the detached run fetches the version that was shown and no other, for the bot as it is now
      const updatedAt = findBot('grid1')!.updatedAt;
      expect(spawned).toEqual([{ args: ['bot', 'start', '--yes', '--json', '--expect-version=9.9.10', `--expect-updated=${updatedAt}`, '--', 'grid1'], logFile: path.join(home, 'bots', 'runtime', 'install.log') }]);
      expect(server.downloads()).toBe(0);
      expect(botStatus('grid1').state).not.toBe('running');
      expect((await bot('status', 'grid1', '--json')).json()).toMatchObject({ state: 'updating', update: expect.stringMatching(/bot version 9\.9\.10 is being downloaded \(0%\)/) });
      expect((await bot('list', '--json')).json()).toMatchObject([{ name: 'grid1', state: 'updating' }]);
      // started again meanwhile: no second download — the installed version runs now, the new one from the next start
      const meanwhile = (await bot('start', 'grid1', '--yes', '--background', '--json')).json();
      expect(meanwhile).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(meanwhile.notes.join(' ')).toMatch(/bot version 9\.9\.10 is being downloaded \(0%\); this start uses 9\.9\.9, the next one the new version/);
      expect(spawned).toHaveLength(1);
    });

    it('a start that waits for a newer bot program is cancelled by bot stop — the one at a terminal and the one in the background', async () => {
      await create();
      // a terminal: the download runs in this call; it is slow, and the bot is stopped meanwhile
      const next = fakeReleaseServer({ version: '9.9.10', withCatalog: true });
      server = { ...next, fetchImpl: async (url, init) => (url.includes('/releases/download/') && !url.endsWith('.json') ? new Promise((r) => setTimeout(r, 1_200)).then(() => next.fetchImpl(url, init)) : next.fetchImpl(url, init)) };
      const starting = bot('start', 'grid1', '--yes', '--json');
      await vi.waitFor(() => expect(readDownloadState()).toMatchObject({ state: 'downloading', startsBot: 'grid1' }), { timeout: 5_000 });
      const stopped = (await bot('stop', 'grid1', '--yes', '--json')).json();
      expect(stopped).toMatchObject({ stopped: false, cancelled: true, name: 'grid1' });
      await starting;
      expect(JSON.parse(out[out.length - 1])).toMatchObject({ started: false, cancelled: true, name: 'grid1' });
      expect(botStatus('grid1').state).not.toBe('running');
      expect(fs.existsSync(path.join(botDir('grid1'), 'start.cancel'))).toBe(false); // used up
      // a cancel that nothing took (the run had died) does not cancel the next start
      fs.writeFileSync(path.join(botDir('grid1'), 'start.cancel'), 'left over\n');
      expect((await bot('start', 'grid1', '--yes', '--json')).json()).toMatchObject({ started: true });
      await stop();
      // the background run: this process plays it (the download state names it), and finds the cancel before the start
      writeDownloadState({ state: 'downloading', version: '9.9.10', asset: 'x', receivedBytes: 0, totalBytes: 1, pid: process.pid, updatedAt: new Date().toISOString(), startsBot: 'grid1' });
      expect((await bot('stop', 'grid1', '--yes', '--json')).json()).toMatchObject({ cancelled: true });
      expect((await bot('start', 'grid1', '--yes', '--no-update', '--json')).json()).toMatchObject({ started: false, cancelled: true });
      expect(botStatus('grid1').state).not.toBe('running');
    });

    it('--background with nothing newer starts the bot in the same call', async () => {
      await create();
      expect((await bot('start', 'grid1', '--yes', '--background', '--json')).json()).toMatchObject({ started: true, runtime: '9.9.9' });
      expect(spawned).toEqual([]);
    });
  });

  it('a bot that ends right after starting is a failure, with what it printed', async () => {
    settleMs = 10_000;
    const r = await bot('create', 'bad', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--set', 'EXIT_CODE=3', '--start', '--yes', '--json');
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ created: true, started: false, reason: 'the bot ended right after starting (exit code 3)' });
    expect((r.json().lastLines as string[]).map((l) => l.replace(/^\d\d:\d\d:\d\d /, ''))).toContain('rejected setting');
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

/**
 * The program alone, no list of strategies: what a person who has been running the bot program by hand has is a
 * `setting.env` — the strategy, its settings and, usually, the keys. The bot is made from that file, without its keys.
 */
describe('2oolkit bot: a runtime without a catalog', () => {
  // made-up values; long and distinct so that a leak into a stored file or into output is found
  const BYBIT = { apiKey: 'made-up-bybit-key-nocat-01', secretKey: 'made-up-bybit-secret-nocat-02' };
  const IN_FILE = { apiKey: 'made-up-key-in-setting-file-03', secretKey: 'made-up-secret-in-setting-file-04', notify: 'made-up-notify-token-05' };
  const settingFile = () => {
    const file = path.join(home, 'setting.env');
    fs.writeFileSync(
      file,
      ['# as kept next to the bot program', 'TRADING_TYPE=DEMO_GRID', 'COIN=BTC', 'GRID_COUNT="20"', `BYBIT_API_KEY=${IN_FILE.apiKey}`, `BYBIT_SECRET_KEY=${IN_FILE.secretKey}`, `TELEGRAM_TOKEN=${IN_FILE.notify}`, 'PORT=3000', 'AUTO_UPDATE=true', 'EMPTY=', ''].join('\n'),
      { mode: 0o600 },
    );
    return file;
  };
  beforeEach(async () => {
    server = fakeReleaseServer(); // a release with the program only
    setConfigValue('bybit', 'apiKey', BYBIT.apiKey, { profile: 'main', secret: true });
    setConfigValue('bybit', 'secretKey', BYBIT.secretKey, { profile: 'main', secret: true });
    await install();
  });

  it('a setting file gives the strategy and the settings; its keys are left out and named, never copied', () => {
    const read = settingsFromFile(fs.readFileSync(settingFile(), 'utf8'));
    expect(read).toEqual({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC', GRID_COUNT: '20' }, leftOut: ['BYBIT_API_KEY', 'BYBIT_SECRET_KEY', 'TELEGRAM_TOKEN'] });
    expect(JSON.stringify(read)).not.toMatch(/made-up/);
  });

  it('creates and starts a bot from the file: keys from the account that was named, in the variables the program reads', async () => {
    const file = settingFile();
    const preview = (await bot('create', 'g1', '--settings-file', file, '-a', 'bybit=main', '--start', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, action: 'bot.create+start', ready: true, bot: { strategy: 'DEMO_GRID', settings: { COIN: 'BTC', GRID_COUNT: '20' }, accounts: [{ slot: 'bybit', account: 'bybit:main' }] }, note: expect.stringMatching(/real orders/) });
    expect(preview.warnings.join('\n')).toMatch(/came without a list of its strategies/);
    expect(preview.warnings.join('\n')).toMatch(/not taken from .*setting\.env: BYBIT_API_KEY, BYBIT_SECRET_KEY, TELEGRAM_TOKEN — keys are never copied/);

    const started = (await bot('create', 'g1', '--settings-file', file, '-a', 'bybit=main', '--set', 'GRID_COUNT=30', '--start', '--yes', '--json')).json();
    expect(started).toMatchObject({ created: true, started: true, name: 'g1' });
    const work = (f: string) => path.join(botDir('g1'), 'work', f);
    await vi.waitFor(() => expect(fs.existsSync(work('seen-env.json'))).toBe(true), { timeout: 5_000 });
    const env = JSON.parse(fs.readFileSync(work('seen-env.json'), 'utf8')) as Record<string, string>;
    // the account's keys, under the program's names; the strategy; this launcher's own switches — not the file's
    expect(env).toMatchObject({ TRADING_TYPE: 'DEMO_GRID', BYBIT_API_KEY: BYBIT.apiKey, BYBIT_SECRET_KEY: BYBIT.secretKey, AUTO_UPDATE: 'false' });
    expect(env.PORT).not.toBe('3000');
    expect(env.TELEGRAM_TOKEN).toBeUndefined();
    // the setting file in the bot's folder: settings only (the one given on the command line wins)
    expect(fs.readFileSync(work('setting.env'), 'utf8')).toContain('COIN=BTC\nGRID_COUNT=30\n');
    const stored = ['bot.json', 'run.json', 'work/setting.env'].map((f) => fs.readFileSync(path.join(botDir('g1'), f), 'utf8')).join('\n') + out.join('\n') + err.join('\n');
    for (const value of [...Object.values(BYBIT), ...Object.values(IN_FILE)]) expect(stored).not.toContain(value);
    // its log shows what the program printed, with the keys masked
    await vi.waitFor(async () => expect((await bot('logs', 'g1', '--json')).json().lines.join('\n')).toContain('debug BYBIT_SECRET_KEY=[redacted]'), { timeout: 5_000 });
    expect((await bot('stop', 'g1', '--yes', '--json')).json()).toMatchObject({ stopped: true });
  });

  it('asks for what it cannot know: the strategy, and an account that exists', async () => {
    expect((await bot('create', 'g2', '-a', 'bybit=main', '--json')).err).toMatch(/which strategy\? give --strategy <id>/);
    expect((await bot('create', 'g2', '-s', 'DEMO_GRID', '-a', 'upbit=main', '--json')).err).toMatch(/upbit.{1,3} is not an account the bot program reads/); // quotes are escaped in the JSON error
    expect((await bot('create', 'g2', '-s', 'DEMO_GRID', '-a', 'bybit=nope', '--json')).err).toMatch(/bybit has no account \(profile\) .{1,2}nope/);
    // no account named: created, but the preview says the bot gets no keys
    const none = (await bot('create', 'g2', '-s', 'DEMO_WATCH', '--set', 'SYMBOL=BTCUSDT', '--json')).json();
    expect(none.warnings.join(' ')).toMatch(/no account was named, so the bot gets no keys/);
    expect(none.bot.accounts).toEqual([]);
  });
});

/** Several bots at once: each is its own process, in its own folder, with its own settings file, port and log. */
describe('2oolkit bot: reading and changing settings without a browser', () => {
  const BYBIT = { apiKey: 'made-up-bybit-key-term-01', secretKey: 'made-up-bybit-secret-term-02' };
  beforeEach(async () => {
    server = fakeReleaseServer(); // the program alone, as it is published
    setConfigValue('bybit', 'apiKey', BYBIT.apiKey, { profile: 'main', secret: true });
    setConfigValue('bybit', 'secretKey', BYBIT.secretKey, { profile: 'main', secret: true });
    await install();
    await bot('create', 'grid-btc', '-s', 'DEMO_GRID', '-a', 'bybit=main', '--set', 'COIN=BTC', '--set', 'TRADING_MARGIN=100', '--yes', '--json');
  });

  it('prints the settings as the text of a setting file, takes that text back as the whole, and never a key', async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    await bot('settings', 'grid-btc');
    spy.mockRestore();
    expect(written.join('')).toBe(
      ['# Settings of bot grid-btc (strategy DEMO_GRID). One NAME=value per line; a line that is removed removes the setting.', '# Keys are not here and are not taken from here: they come from the account (bybit=main).', 'COIN=BTC', 'TRADING_MARGIN=100', ''].join('\n'),
    );
    expect((await bot('settings', 'grid-btc', '--json')).json()).toMatchObject({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC', TRADING_MARGIN: '100' } });

    // the edited text comes back: what it lists is the whole — a line that is gone removes the setting; a key line is not taken
    const file = path.join(home, 'grid.env');
    fs.writeFileSync(file, `${written.join('')}`.replace('TRADING_MARGIN=100', 'LEVERAGE=5') + 'BYBIT_SECRET_KEY=made-up-secret-in-a-file-03\n');
    const preview = (await bot('set', 'grid-btc', '--settings-file', file, '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, changes: { settings: { set: { LEVERAGE: '5' }, removed: ['TRADING_MARGIN'] } } });
    expect(JSON.stringify(preview)).toMatch(/not taken from .*BYBIT_SECRET_KEY/);
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '100' }); // a preview changes nothing
    await bot('set', 'grid-btc', '--settings-file', file, '--yes', '--json');
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', LEVERAGE: '5' });
    // --set on top of the file wins; a file of another strategy is refused
    await bot('set', 'grid-btc', '--settings-file', file, '--set', 'LEVERAGE=9', '--yes', '--json');
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', LEVERAGE: '9' });
    fs.writeFileSync(file, 'TRADING_TYPE=DEMO_OTHER\nCOIN=ETH\n');
    expect((await bot('set', 'grid-btc', '--settings-file', file, '--yes', '--json')).err).toMatch(/bot grid-btc runs DEMO_GRID; the text names DEMO_OTHER/);
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', LEVERAGE: '9' });
    for (const stored of [fs.readFileSync(settingsFile('grid-btc'), 'utf8'), JSON.stringify(findBot('grid-btc'))]) expect(stored).not.toMatch(/made-up-secret-in-a-file|made-up-bybit/);
  });

  it('copies a bot for another symbol, and edits nothing where there is no terminal', async () => {
    const preview = (await bot('copy', 'grid-btc', 'grid-eth', '--set', 'COIN=ETH', '--json')).json();
    expect(preview).toMatchObject({ dryRun: true, action: 'bot.copy', from: 'grid-btc' });
    expect(findBot('grid-eth')).toBeUndefined();
    const made = (await bot('copy', 'grid-btc', 'grid-eth', '--set', 'COIN=ETH', '--unset', 'TRADING_MARGIN', '--yes', '--json')).json();
    expect(made).toMatchObject({ created: true, name: 'grid-eth', from: 'grid-btc', strategy: 'DEMO_GRID', settings: { COIN: 'ETH' } });
    expect(findBot('grid-eth')).toMatchObject({ accounts: { bybit: { exchange: 'bybit', profile: 'main' } }, settings: { COIN: 'ETH' } });
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '100' }); // the original is as it was
    expect((await bot('copy', 'grid-btc', 'grid-eth', '--yes', '--json')).err).toMatch(/already exists/);
    expect((await bot('copy', 'grid-btc', 'Bad Name', '--yes', '--json')).err).toMatch(/bot name|not a bot name|name/i);
    // `bot edit` opens an editor: in a test there is no terminal, and it says what to use instead
    expect((await bot('edit', 'grid-btc')).err).toMatch(/needs a terminal[\s\S]*bot set grid-btc --set NAME=VALUE, or --settings-file/);
    expect(fs.existsSync(path.join(home, 'bots', 'instances', 'grid-btc', 'settings.edit.env'))).toBe(false);
  });

  it('says what changes, by name', () => {
    expect(settingChanges({ A: '1', B: '2', C: '3' }, { A: '1', B: '5', D: '4' })).toEqual({ set: { B: '5', D: '4' }, removed: ['C'] });
    expect(settingChanges({}, {})).toEqual({ set: {}, removed: [] });
  });

  it('a page that has to be opened by hand comes with the command that reaches it from one’s own computer', () => {
    // inside an SSH session: the address and port that session came in on
    expect(tunnelCommand(8765, 'trader', { SSH_CONNECTION: '203.0.113.7 51000 198.51.100.20 22' })).toBe('ssh -L 8765:127.0.0.1:8765 trader@198.51.100.20');
    expect(tunnelCommand(8765, 'trader', { SSH_CONNECTION: '203.0.113.7 51000 198.51.100.20 2222' })).toBe('ssh -L 8765:127.0.0.1:8765 -p 2222 trader@198.51.100.20');
    expect(tunnelCommand(8765, 'trader', { SSH_CONNECTION: '2001:db8::7 51000 2001:db8::20 22' })).toBe('ssh -L 8765:127.0.0.1:8765 trader@2001:db8::20');
    // elsewhere, or with something odd in the environment: placeholders, never that text
    expect(tunnelCommand(8765, 'trader', {})).toBe('ssh -L 8765:127.0.0.1:8765 trader@<this server>');
    expect(tunnelCommand(8765, 'x; rm -rf ~', { SSH_CONNECTION: '1.2.3.4 1 $(reboot) 22' })).toBe('ssh -L 8765:127.0.0.1:8765 <user>@<this server>');
    const lines = manualLines('http://127.0.0.1:8765/#made-up-token', 8765, { SSH_CONNECTION: '203.0.113.7 51000 198.51.100.20 22' });
    expect(lines).toMatch(/^Open this address in a browser on this machine[\s\S]*http:\/\/127\.0\.0\.1:8765\/#made-up-token\nNo browser on this machine \(a server\)\? Run this on your own computer, then open the same address there:\n  ssh -L 8765:127\.0\.0\.1:8765 \S+@198\.51\.100\.20$/);
  });
});

describe('2oolkit bot: several bots side by side', () => {
  beforeEach(async () => {
    await install();
    addOkxProfile('main', KEYS.main);
    addOkxProfile('sub1', KEYS.sub1);
  });
  const row = async (name: string) => (await bot('status', name, '--json')).json() as { state: string; pid?: number; port?: number; folder: string; network?: string; settings: Record<string, string> };

  it('each has its own folder, settings, port, process and log — and a command names the bot it is for', async () => {
    await bot('create', 'btc', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--start', '--yes', '--json');
    await bot('create', 'eth', '-s', 'DEMO_GRID_V2', '-a', 'okx=sub1', '--set', 'COIN=ETH', '--start', '--yes', '--json');
    const [btc, eth] = [await row('btc'), await row('eth')];
    expect([btc.state, eth.state]).toEqual(['running', 'running']);
    expect(btc.pid).not.toBe(eth.pid);
    expect(btc.port).not.toBe(eth.port);
    expect([btc.folder, eth.folder]).toEqual([botDir('btc'), botDir('eth')]);
    for (const name of ['btc', 'eth']) expect(fs.readdirSync(botDir(name)).sort()).toEqual(['bot.json', 'logs', 'run.json', 'work']);
    const listed = (await bot('list', '--json')).json() as Array<{ name: string; state: string; port: number }>;
    expect(listed.map((b) => [b.name, b.state])).toEqual([['btc', 'running'], ['eth', 'running']]);
    expect(new Set(listed.map((b) => b.port)).size).toBe(2);

    // a change to one is a change to that one's folder
    await bot('set', 'eth', '--set', 'TRADING_MARGIN=75', '--yes', '--json');
    expect(fs.readFileSync(path.join(botDir('eth'), 'work/setting.env'), 'utf8')).toContain('COIN=ETH\nTRADING_MARGIN=75\n');
    expect(fs.readFileSync(path.join(botDir('btc'), 'work/setting.env'), 'utf8')).not.toContain('TRADING_MARGIN');
    // each log is that bot's own output, with that bot's keys masked
    // (two programs starting at once on a small machine take their time before the first line is out)
    const logOf = async (name: string) => (await bot('logs', name, '--json')).json().lines.join('\n') as string;
    await vi.waitFor(async () => expect(await logOf('eth')).toContain('setting COIN=ETH'), { timeout: 20_000, interval: 250 });
    await vi.waitFor(async () => expect(await logOf('btc')).toContain('started DEMO_GRID on port'), { timeout: 20_000, interval: 250 });
    expect(await logOf('btc')).not.toContain('COIN=ETH');
    expect(await logOf('eth')).not.toContain('COIN=BTC');
    // stopping one leaves the other running; removing it removes only its folder
    expect((await bot('stop', 'btc', '--yes', '--json')).json()).toMatchObject({ stopped: true });
    expect([(await row('btc')).state, (await row('eth')).state]).toEqual(['stopped', 'running']);
    expect((await bot('remove', 'btc', '--yes', '--json')).json()).toEqual({ removed: true, name: 'btc' });
    expect([fs.existsSync(botDir('btc')), fs.existsSync(botDir('eth'))]).toEqual([false, true]);
    expect((await row('eth')).state).toBe('running');
  });

  it('says so when a bot’s port answers to other machines on the network', async () => {
    const started = (await bot('create', 'btc', '-s', 'DEMO_GRID', '-a', 'okx=main', '--set', 'COIN=BTC', '--start', '--yes', '--json')).json();
    expect(started).toMatchObject({ started: true, port: expect.any(Number), folder: botDir('btc') });
    expect(started.warning).toBeUndefined(); // it answers on this computer only
    expect((await row('btc')).network).toBeUndefined();

    answersOn = ['10.0.0.5']; // made-up address of this machine on its network
    const status = await row('btc');
    expect(status.network).toBe(`the bot program's own port ${status.port} answers to other machines on this network (at 10.0.0.5). It has no login: anyone who can reach this computer there can call it. Keep this computer behind a firewall or on a network you trust`);
    expect(((await bot('list', '--json')).json() as Array<{ network?: string }>)[0].network).toMatch(/answers to other machines on this network/);
    await bot('stop', 'btc', '--yes', '--json');
    expect((await row('btc')).network).toBeUndefined(); // a bot that does not run has no port
    const again = (await bot('start', 'btc', '--yes', '--json')).json();
    expect(again.warning).toMatch(/answers to other machines on this network \(at 10\.0\.0\.5\)/);
  });
});
