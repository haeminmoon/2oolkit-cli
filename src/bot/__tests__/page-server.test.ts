import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { startSetupSession, type SetupSession } from '../../setup/session';
import { parseCatalog } from '../catalog';
import { BotControlError, type BotControl } from '../control';
import { BotConflictError, BotInputError, assertUnchanged, describeBots, monitorBot, saveBotFromPage, type MaskCache } from '../forms';
import { logFileOf, startBot, stopBot } from '../launch';
import { botDir } from '../paths';
import { requireStrategy } from '../plan';
import { currentRuntime, fetchRelease, installRuntime, type InstalledRuntime } from '../runtime';
import { ensureDescribed } from '../describe';
import { findBot } from '../store';
import { KEYS, TEST_REPO, addOkxProfile, fakeReleaseServer, installFakeRuntime, tempHome, testCatalog } from './fixture';

/**
 * The bot page on the server side, where the bot program came with a list of its strategies: what the page is told
 * of a strategy, a bot's label, what a monitor shows, and starting and stopping over HTTP. The bot program is the
 * test stand-in (a real process); keys are made up.
 */
const catalog = parseCatalog(testCatalog(), 'test catalog');
const ALL_SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];

let home: string;
let runtime: InstalledRuntime;
let started: string[];
const open: SetupSession[] = [];
beforeEach(async () => {
  home = tempHome('bot-page-server-');
  runtime = await installFakeRuntime();
  started = [];
  addOkxProfile('main', KEYS.main);
  addOkxProfile('sub1', KEYS.sub1);
});
afterEach(async () => {
  for (const s of open.splice(0)) s.close();
  for (const name of started) await stopBot(name, { graceMs: 200 });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

const create = (over: Record<string, unknown> = {}) => saveBotFromPage(EXCHANGES, { create: true, strategy: 'DEMO_GRID', accounts: { okx: 'main' }, settings: { COIN: 'BTC', TRADING_MARGIN: '100' }, ...over }).bot;
const run = async (name: string) => {
  const def = findBot(name)!;
  const r = await startBot(def, { runtime, strategy: requireStrategy(catalog, def.strategy), modules: EXCHANGES, settleMs: 300 });
  if (r.started) started.push(name);
  return r;
};

/** What a monitor shows once the bot has printed its first lines (a process that was just started has not, yet). */
async function watched(name: string, cache?: MaskCache) {
  for (const until = Date.now() + 10_000; ; ) {
    const seen = monitorBot(EXCHANGES, name, 120, cache);
    if (seen.lines.some((l) => /^debug OKX_SECRET_KEY=/.test(l)) || Date.now() > until) return seen;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('bot page: the strategies of the bot program', () => {
  it('tells the page what a strategy is, the exchanges it trades on, and its settings with what they mean and a value to start from', () => {
    const state = describeBots(EXCHANGES);
    expect(state.runtime).toMatchObject({ hasCatalog: true });
    expect(state.strategies.find((s) => s.id === 'DEMO_GRID')).toEqual({
      id: 'DEMO_GRID',
      title: 'Demo Grid',
      description: 'Rests buy and sell orders at set distances around the price of one coin.',
      caution: 'Give the bot an account of its own: a fresh start cancels every open order there.',
      accounts: [{ slot: 'okx', exchange: 'okx' }],
      // the settings its sample names; the rest (ALIAS, EXIT_CODE, …) stay settable by name
      settings: [
        { name: 'COIN', description: 'The coin to trade, by its ticker.', example: 'BTC', type: 'string', required: true },
        { name: 'TRADING_MARGIN', description: 'Margin per order, in the quote currency. Higher = larger orders.', example: '100', type: 'number' },
        { name: 'LEVERAGE', description: 'Leverage set at start.', default: '1', type: 'number' },
        { name: 'USE_HEDGE', description: 'Whether the other side is opened as well.', default: 'false', type: 'boolean' },
      ],
      openSettings: false,
    });
    // the accounts a strategy trades with are its own exchanges, by slot — two of one exchange, or two exchanges
    const accounts = (id: string) => state.strategies.find((s) => s.id === id)!.accounts.map((a) => `${a.slot}:${a.exchange}`);
    expect(accounts('DEMO_HEDGE')).toEqual(['okx-a:okx', 'okx-b:okx']);
    expect(accounts('DEMO_CROSS')).toEqual(['bybit:bybit', 'okx:okx']);
    expect(accounts('DEMO_OPEN')).toEqual([]);
    expect(state.strategies.find((s) => s.id === 'DEMO_OPEN')!.openSettings).toBe(true);
    // what this program cannot run is not offered, and nothing says into which variable a key goes
    expect(state.strategies.map((s) => s.id)).not.toContain('DEMO_BROWSER');
    expect(JSON.stringify(state.strategies)).not.toMatch(/OKX_API_KEY|OKX_SECRET_KEY|OKX_PASSPHRASE|"env"/);
    expect(JSON.stringify(state)).not.toMatch(new RegExp(ALL_SECRETS.join('|')));
  });
});

describe('bot page: what the person calls a bot', () => {
  it('a new bot needs only that: its name is made from the strategy', () => {
    expect(create({ label: 'BTC 그리드 1호' })).toMatchObject({ name: 'demo-grid-1', label: 'BTC 그리드 1호', strategy: 'DEMO_GRID' });
    expect(create({ label: '  ETH grid, small  ', settings: { COIN: 'ETH' } })).toMatchObject({ name: 'demo-grid-2', label: 'ETH grid, small' });
    expect(create({ settings: { COIN: 'SOL' } })).toMatchObject({ name: 'demo-grid-3' });
    expect(findBot('demo-grid-3')!.label).toBeUndefined();
    expect(describeBots(EXCHANGES).bots.map((b) => b.label)).toEqual(['BTC 그리드 1호', 'ETH grid, small', undefined]);
    // a name that was asked for is that name
    expect(create({ name: 'my-own', label: 'x', settings: { COIN: 'XRP' } }).name).toBe('my-own');
    // a change without a name is no change
    expect(() => saveBotFromPage(EXCHANGES, { label: 'x', accounts: {}, settings: {} })).toThrow(/which bot/);
  });

  it('the label is changed and taken away with the rest of the bot, and is plain text or nothing', () => {
    const bot = create({ label: 'first' });
    const change = (label: unknown) => saveBotFromPage(EXCHANGES, { name: bot.name, label, accounts: { okx: 'main' }, settings: { COIN: 'BTC' }, updatedAt: findBot(bot.name)!.updatedAt }).bot;
    expect(change('second').label).toBe('second');
    expect(change('').label).toBeUndefined();
    expect(findBot(bot.name)!.label).toBeUndefined();
    change('kept');
    for (const bad of ['x'.repeat(61), 'red \u001b[31m', 'two\nlines', 'turned ‮ around', 7, { a: 1 }]) {
      expect(() => change(bad), JSON.stringify(bad)).toThrow(BotInputError);
    }
    expect(findBot(bot.name)!.label).toBe('kept');
    // a label written into the file by hand that a screen would act on is not shown as one
    const file = path.join(botDir(bot.name), 'bot.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), label: 'x\u001b]0;title\u0007' }));
    expect(findBot(bot.name)).toMatchObject({ name: bot.name, strategy: 'DEMO_GRID' });
    expect(findBot(bot.name)!.label).toBeUndefined();
  });
});

describe('bot page: what a refusal names, and a running bot', () => {
  it('a refusal names the settings and accounts it is about, so the page can mark them', () => {
    const bot = create();
    const save = (settings: Record<string, string>, accounts: Record<string, string> = { okx: 'main' }) => {
      try {
        saveBotFromPage(EXCHANGES, { name: bot.name, accounts, settings, updatedAt: findBot(bot.name)!.updatedAt });
        return [];
      } catch (err) {
        return (err as BotInputError).fields;
      }
    };
    expect(save({ COIN: 'BTC', NOT_A_SETTING: '1' })).toEqual(['NOT_A_SETTING']);
    expect(save({ COIN: 'BTC', LEVERAGE: 'many' })).toEqual(['LEVERAGE']);
    expect(save({ COIN: 'BTC' }, { okx: 'nobody' })).toEqual(['okx']);
    expect(save({})).toEqual(['COIN']); // what the strategy needs, by name
  });

  it('a page that may not start bots does not change a running one either: that would change what it trades now', async () => {
    const bot = create();
    await run(bot.name);
    const change = (changeRunning: boolean) => saveBotFromPage(EXCHANGES, { name: bot.name, accounts: { okx: 'main' }, settings: { COIN: 'ETH' }, updatedAt: findBot(bot.name)!.updatedAt }, { changeRunning });
    expect(() => change(false)).toThrow(/is running, and this page was opened without the right to change a running bot/);
    expect(findBot(bot.name)!.settings.COIN).toBe('BTC');
    expect(change(true).bot.settings.COIN).toBe('ETH');
    // a stopped bot is a definition: any page may change it
    await stopBot(bot.name, { graceMs: 200 });
    expect(change(false).bot.settings.COIN).toBe('ETH');
  });
});

describe('bot page: watching a bot', () => {
  it('shows whether it runs and what it printed, with every key masked — also from a program that prints them', async () => {
    const bot = create();
    expect(monitorBot(EXCHANGES, bot.name)).toEqual({ name: bot.name, state: 'new', updatedAt: bot.updatedAt, lines: [] });
    expect((await run(bot.name)).started).toBe(true);
    const seen = await watched(bot.name);
    expect(seen).toMatchObject({ name: bot.name, state: 'running', version: runtime.version });
    expect(seen.lines.join('\n')).toMatch(/^\d\d:\d\d:\d\d started DEMO_GRID on port \d+ auto-update false$/m);
    const printed = seen.lines.map((l) => l.replace(/^\d\d:\d\d:\d\d /, '')); // as the bot printed them, without the time in front
    expect(printed).toContain('setting COIN=BTC');
    // the stand-in prints the keys it was given; none of them is in what a monitor gets
    expect(printed.some((l) => /^debug OKX_SECRET_KEY=/.test(l))).toBe(true);
    for (const secret of ALL_SECRETS) expect(JSON.stringify(seen)).not.toContain(secret);
    expect(monitorBot(EXCHANGES, bot.name, 2).lines).toHaveLength(2);
    expect(monitorBot(EXCHANGES, bot.name, 0).lines).toEqual([]); // a look at the state alone reads no output
  });

  it('masks with the keys it read for this run of the bot; a look that has not read them since the keys changed shows nothing', async () => {
    const bot = create();
    await run(bot.name);
    const cache: MaskCache = new Map();
    const before = await watched(bot.name, cache);
    expect(before.lines.length).toBeGreaterThan(2);
    expect(cache.get(bot.name)!.values.sort()).toEqual(Object.values(KEYS.main).sort()); // what this bot runs with
    const firstRun = cache.get(bot.name)!.key;
    // the account gets another key while the bot runs with the old one
    setConfigValue('okx', 'secretKey', 'made-up-okx-secret-main-ZZZZ', { profile: 'main', secret: true });
    fs.appendFileSync(logFileOf(bot.name)!, `debug OKX_SECRET_KEY=${KEYS.main.secretKey}\n`);
    // the session that read the keys of this run still masks with them: the old key, which the bot uses, is masked
    const kept = monitorBot(EXCHANGES, bot.name, 120, cache);
    expect(kept.withheld).toBeUndefined();
    expect(kept.lines[kept.lines.length - 1]).toBe('debug OKX_SECRET_KEY=[redacted]');
    // one that has not read them (another page, or after the time it keeps them) cannot know the old key: nothing
    const otherPage: MaskCache = new Map();
    const fresh = monitorBot(EXCHANGES, bot.name, 120, otherPage);
    expect(fresh.lines).toEqual([]);
    expect(fresh.withheld).toMatch(/different keys now than when this bot was started/);
    // that it cannot is kept a minute, without lines: the secret store is not asked at every look
    expect(otherPage.get(bot.name)).toMatchObject({ values: [], withheld: fresh.withheld });
    for (const r of [kept, fresh]) expect(JSON.stringify(r)).not.toContain(KEYS.main.secretKey);
    // what was kept belongs to that run: after a restart the keys are read again
    await stopBot(bot.name, { graceMs: 200 });
    setConfigValue('okx', 'secretKey', KEYS.main.secretKey, { profile: 'main', secret: true });
    await run(bot.name);
    await watched(bot.name, cache);
    expect(cache.get(bot.name)!.key).not.toBe(firstRun);
  });

  it('knows only bots that exist, and holds a start to the bot as the page showed it', () => {
    const bot = create();
    for (const bad of ['nope', '../x', 'Bad Name', 7, null, undefined]) {
      expect(() => monitorBot(EXCHANGES, bad), String(bad)).toThrow(BotInputError);
      expect(() => assertUnchanged(bad, bot.updatedAt), String(bad)).toThrow(BotInputError);
    }
    expect(assertUnchanged(bot.name, bot.updatedAt).name).toBe(bot.name);
    for (const stamp of ['2020-01-01T00:00:00.000Z', undefined, null, 1]) expect(() => assertUnchanged(bot.name, stamp), String(stamp)).toThrow(BotConflictError);
  });
});

describe('bot page: starting and stopping over HTTP', () => {
  let clock: number;
  let calls: string[];
  let audited: unknown[];
  let control: BotControl;
  const session = async (over: Partial<Parameters<typeof startSetupSession>[0]> = {}) => {
    const s = await startSetupSession({ modules: EXCHANGES, version: '9.9.9', kind: 'bots', allowControl: true, botControl: control, onControl: (e) => void audited.push(e), now: () => clock, ...over });
    open.push(s);
    return s;
  };
  const call = async (s: SetupSession, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${s.port}${route}`, {
      method,
      headers: { Authorization: `Bearer ${new URL(s.url).hash.slice(1)}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => undefined)) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  beforeEach(() => {
    clock = Date.now();
    calls = [];
    audited = [];
    control = {
      preview: async (name) => (calls.push(`preview ${name}`), { dryRun: true, ready: true, bot: { name, accounts: [{ slot: 'okx', account: 'okx:main', keyId: 'made…0001' }] } }),
      start: async (name, how) => (calls.push(`start ${name}${how?.update ? ` --expect-version=${how.update}` : ' --no-update'}${how?.updatedAt ? ' (as asked)' : ''}`), { started: (await run(name)).started, name }),
      stop: async (name) => (calls.push(`stop ${name}`), { stopped: (await stopBot(name, { graceMs: 200 })).stopped, name }),
    };
  });

  it('a start is asked about first, then done; a stop is done; both are in what the page reports when it closes', async () => {
    const bot = create();
    const s = await session();
    const asked = await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    expect(asked).toMatchObject({ status: 200, json: { preview: { dryRun: true, ready: true }, updatedAt: bot.updatedAt } });
    expect(monitorBot(EXCHANGES, bot.name, 0).state).toBe('new'); // a look starts nothing

    const startedIt = await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: asked.json.updatedAt });
    expect(startedIt).toMatchObject({ status: 200, json: { result: { started: true }, bot: { name: bot.name, state: 'running', lines: [] } } });
    await watched(bot.name);
    const overHttp = await call(s, 'GET', `/api/bots/monitor?name=${bot.name}`);
    expect(overHttp.json).toMatchObject({ state: 'running' });
    expect(overHttp.json.lines.join('\n')).toMatch(/started DEMO_GRID/);
    for (const secret of ALL_SECRETS) expect(JSON.stringify(overHttp.json)).not.toContain(secret);

    expect(await call(s, 'POST', '/api/bots/stop', { name: bot.name })).toMatchObject({ status: 200, json: { result: { stopped: true }, bot: { state: 'stopped' } } });
    // the question is asked again at the start; no newer bot program was shown, so none is fetched
    expect(calls).toEqual([`preview ${bot.name}`, `preview ${bot.name}`, `start ${bot.name} --no-update (as asked)`, `stop ${bot.name}`]);
    // each told before it was done and after (the MCP server writes these to its audit log)
    expect(audited).toEqual([
      { step: 'execute', action: 'start', bot: bot.name },
      { step: 'result', action: 'start', bot: bot.name, ok: true },
      { step: 'execute', action: 'stop', bot: bot.name },
      { step: 'result', action: 'stop', bot: bot.name, ok: true },
    ]);
    await call(s, 'POST', '/api/finish', {});
    expect((await s.done).bots).toEqual([{ name: bot.name, what: ['started', 'stopped'] }]);
  });

  it('nothing is started for a bot that is not the one the page showed, that does not exist, or without the page’s token', async () => {
    const bot = create();
    const s = await session();
    // changed in a terminal or by an AI tool after the page read it
    await new Promise((r) => setTimeout(r, 5));
    saveBotFromPage(EXCHANGES, { name: bot.name, accounts: { okx: 'sub1' }, settings: { COIN: 'BTC' }, updatedAt: bot.updatedAt });
    for (const route of ['/api/bots/preview', '/api/bots/start']) {
      const refused = await call(s, 'POST', route, { name: bot.name, updatedAt: bot.updatedAt });
      expect(refused, route).toMatchObject({ status: 409, json: { message: expect.stringMatching(/was changed elsewhere since this page read it/) } });
      expect((await call(s, 'POST', route, { name: bot.name })).status, route).toBe(409); // no stamp is not the right stamp
      expect((await call(s, 'POST', route, { name: 'nope', updatedAt: bot.updatedAt })).status, route).toBe(400);
      expect((await call(s, 'POST', route, { name: '--yes', updatedAt: bot.updatedAt })).status, route).toBe(400);
    }
    expect((await call(s, 'POST', '/api/bots/stop', { name: 'nope' })).status).toBe(400);
    // the same door as every other request of the page
    const fresh = findBot(bot.name)!.updatedAt;
    expect((await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: fresh }, { Authorization: 'Bearer not-the-token' })).status).toBe(401);
    expect((await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: fresh }, { Origin: 'https://example.com' })).status).toBe(403);
    expect((await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: fresh }, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await call(s, 'GET', `/api/bots/start?name=${bot.name}`)).status).toBe(404); // a link cannot start a bot
    expect(calls).toEqual([]);
    expect(monitorBot(EXCHANGES, bot.name, 0).state).toBe('new');
    // the key page has no such routes
    const keys = await startSetupSession({ modules: EXCHANGES, version: '9.9.9', allowControl: true, botControl: control });
    open.push(keys);
    for (const route of ['/api/bots/preview', '/api/bots/start', '/api/bots/stop']) expect((await call(keys, 'POST', route, { name: bot.name, updatedAt: fresh })).status, route).toBe(404);
    expect((await call(keys, 'GET', `/api/bots/monitor?name=${bot.name}`)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('what the command says went wrong is said to the page, and a start that did not happen is not reported as one', async () => {
    const bot = create();
    control = {
      preview: async () => Promise.reject(new BotControlError('runtime 9.9.9 has no strategy "X"')),
      start: async () => ({ started: false, reason: 'the bot ended right after starting (exit code 3)' }),
      stop: async () => ({ stopped: false, state: 'new' }),
    };
    const s = await session();
    expect(await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt })).toMatchObject({ status: 400, json: { message: 'runtime 9.9.9 has no strategy "X"' } });
    control.preview = async () => ({ dryRun: true, ready: true, bot: { name: bot.name } });
    await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    expect((await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: bot.updatedAt })).json.result).toMatchObject({ started: false });
    expect((await call(s, 'POST', '/api/bots/stop', { name: bot.name })).json.result).toMatchObject({ stopped: false });
    s.close();
    expect((await s.done).bots).toEqual([]);
  });

  it('the yes is to what was shown: a start without a question, after it ran out, or when the answer changed is not made', async () => {
    const bot = create();
    let shown: Record<string, unknown> = { dryRun: true, ready: true, bot: { name: bot.name, accounts: [{ slot: 'okx', account: 'okx:main', keyId: 'made…0001' }] } };
    control.preview = async (name) => (calls.push(`preview ${name}`), shown);
    const s = await session();
    const start = () => call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: bot.updatedAt });
    const ask = () => call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    // no question was asked
    expect(await start()).toMatchObject({ status: 409, json: { message: expect.stringMatching(/question .* is no longer open/) } });
    // the question ran out (five minutes)
    await ask();
    clock += 5 * 60_000 + 1;
    expect((await start()).status).toBe(409);
    // the account's key was replaced between the question and the yes: another key id, another answer
    await ask();
    shown = { ...shown, bot: { name: bot.name, accounts: [{ slot: 'okx', account: 'okx:main', keyId: 'made…9999' }] } };
    expect(await start()).toMatchObject({ status: 409, json: { message: expect.stringMatching(/has changed since the question/) } });
    // a newer bot program appeared after the question
    await ask();
    shown = { ...shown, runtimeUpdate: { from: '9.9.9', to: '9.9.10', sizeMB: 460 } };
    expect((await start()).status).toBe(409);
    // one yes, one start: a second press needs a second question
    await ask();
    expect((await start()).status).toBe(200);
    expect(calls.filter((c) => c.startsWith('start'))).toEqual([`start ${bot.name} --expect-version=9.9.10 (as asked)`]); // the update was shown, so it is fetched — that one
    await stopBot(bot.name, { graceMs: 200 });
    expect((await start()).status).toBe(409);
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
  });

  it('a start under way finishes before the page closes, and the summary says what it did', async () => {
    const bot = create();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    control.start = async (name) => {
      calls.push(`start ${name}`);
      await held;
      return { started: (await run(name)).started, name };
    };
    const s = await session();
    await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    const answer = call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: bot.updatedAt });
    while (!calls.includes(`start ${bot.name}`)) await new Promise((r) => setTimeout(r, 10));
    s.close(); // Ctrl-C at the terminal, or the clock, while the bot is being started
    let settled = false;
    void s.done.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    release();
    expect((await answer).json.result).toMatchObject({ started: true });
    expect(await s.done).toMatchObject({ reason: 'closed', bots: [{ name: bot.name, what: ['started'] }] });
    // and the page that asked is told the session is over, not served on
    expect((await call(s, 'GET', '/api/state').catch(() => ({ status: 0 }))).status).not.toBe(200);
  });

  it('a page opened without the right to start bots shows them and starts nothing', async () => {
    const bot = create();
    const s = await session({ allowControl: false });
    expect((await call(s, 'GET', '/api/state')).json.control).toBe(false);
    for (const route of ['/api/bots/preview', '/api/bots/start', '/api/bots/stop']) expect((await call(s, 'POST', route, { name: bot.name, updatedAt: bot.updatedAt })).status, route).toBe(404);
    expect((await call(s, 'GET', `/api/bots/monitor?name=${bot.name}`)).status).toBe(200);
    expect(calls).toEqual([]);
    // and a running bot is not changed from it
    await run(bot.name);
    const saved = await call(s, 'POST', '/api/bots/save', { name: bot.name, accounts: { okx: 'main' }, settings: { COIN: 'ETH' }, updatedAt: findBot(bot.name)!.updatedAt });
    expect(saved).toMatchObject({ status: 400, json: { message: expect.stringMatching(/without the right to change a running bot/) } });
    expect(findBot(bot.name)!.settings.COIN).toBe('BTC');
  });

  it('a page the MCP server opened starts, stops and changes a running bot only after the person approved it in the AI tool’s dialog', async () => {
    const bot = create();
    const dialogs: Array<{ question: string; detail: Record<string, unknown> }> = [];
    let answer = false;
    const s = await session({ approve: async (question, detail) => (dialogs.push({ question, detail }), answer) });
    expect((await call(s, 'GET', '/api/state')).json).toMatchObject({ control: true, approval: 'dialog' });
    // a model that drives the browser presses Start and the page's own Yes: the dialog says no
    await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    const refused = await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: bot.updatedAt });
    expect(refused).toMatchObject({ status: 403, json: { message: expect.stringMatching(/not approved in the AI tool’s dialog/) } });
    expect(calls.filter((c) => c.startsWith('start'))).toEqual([]);
    expect(dialogs.map((d) => d.question)).toEqual([`start bot ${bot.name}?`]);
    expect(dialogs[0].detail).toMatchObject({ dryRun: true, ready: true, bot: { name: bot.name } }); // what the start would do
    // the person approves
    answer = true;
    await call(s, 'POST', '/api/bots/preview', { name: bot.name, updatedAt: bot.updatedAt });
    expect((await call(s, 'POST', '/api/bots/start', { name: bot.name, updatedAt: bot.updatedAt })).status).toBe(200);
    // a change to the running bot: asked, and in the audit log
    answer = false;
    const change = { name: bot.name, accounts: { okx: 'main' }, settings: { COIN: 'ETH' }, updatedAt: findBot(bot.name)!.updatedAt };
    expect((await call(s, 'POST', '/api/bots/save', change)).status).toBe(403);
    expect(findBot(bot.name)!.settings.COIN).toBe('BTC');
    answer = true;
    expect((await call(s, 'POST', '/api/bots/save', change)).status).toBe(200);
    expect(findBot(bot.name)!.settings.COIN).toBe('ETH');
    // a stop: asked as well
    answer = false;
    expect((await call(s, 'POST', '/api/bots/stop', { name: bot.name })).status).toBe(403);
    expect(monitorBot(EXCHANGES, bot.name, 0).state).toBe('running');
    answer = true;
    expect((await call(s, 'POST', '/api/bots/stop', { name: bot.name })).status).toBe(200);
    expect(dialogs.map((d) => d.question)).toEqual([`start bot ${bot.name}?`, `start bot ${bot.name}?`, `change the settings of running bot ${bot.name}?`, `change the settings of running bot ${bot.name}?`, `stop bot ${bot.name}?`, `stop bot ${bot.name}?`]);
    expect(audited).toEqual([
      { step: 'execute', action: 'start', bot: bot.name },
      { step: 'result', action: 'start', bot: bot.name, ok: true },
      { step: 'execute', action: 'change', bot: bot.name },
      { step: 'result', action: 'change', bot: bot.name, ok: true },
      { step: 'execute', action: 'stop', bot: bot.name },
      { step: 'result', action: 'stop', bot: bot.name, ok: true },
    ]);
    // a stopped bot is changed without a dialog: nothing trades until it is started, which is asked
    expect((await call(s, 'POST', '/api/bots/save', { ...change, settings: { COIN: 'XRP' }, updatedAt: findBot(bot.name)!.updatedAt })).status).toBe(200);
    expect(dialogs).toHaveLength(6);
  });

  it('opens the key page for an exchange of this program, and only where it can open one', async () => {
    const opened: string[] = [];
    const s = await session({ openKeys: async (exchange) => void opened.push(exchange) });
    expect((await call(s, 'GET', '/api/state')).json.keys).toBe(true);
    expect(await call(s, 'POST', '/api/keys/open', { exchange: 'bybit' })).toMatchObject({ status: 200, json: { opened: true } });
    for (const exchange of ['nope', '../x', 1, null]) expect((await call(s, 'POST', '/api/keys/open', { exchange })).status, String(exchange)).toBe(400);
    expect(opened).toEqual(['bybit']);
    // without a browser to open one (--no-open): no such route, and the page says the command instead
    const plain = await session();
    expect((await call(plain, 'GET', '/api/state')).json.keys).toBeUndefined();
    expect((await call(plain, 'POST', '/api/keys/open', { exchange: 'bybit' })).status).toBe(404);
  });

  it('a page whose AI tool cannot show that dialog says why it starts nothing', async () => {
    const s = await session({ allowControl: false, controlOff: 'no-dialog' });
    expect((await call(s, 'GET', '/api/state')).json).toMatchObject({ control: false, controlOff: 'no-dialog' });
  });

  it('a page that only watches does not keep itself open: asking by a timer is not a person using it', async () => {
    const bot = create();
    const s = await session({ idleMs: 60_000 });
    const expiry = async () => (await call(s, 'GET', '/api/state')).json.expiresAt as number;
    const first = await expiry();
    clock += 30_000;
    // the page's own timer asks; the session ends when it would have ended
    expect((await call(s, 'GET', `/api/bots/monitor?name=${bot.name}`)).json.expiresAt).toBe(first);
    expect(s.expiresAt()).toBe(first);
    // the person did something in the page since: that request counts
    expect((await call(s, 'GET', `/api/bots/monitor?name=${bot.name}&here=1`)).json.expiresAt).toBe(clock + 60_000);
    clock += 59_000;
    expect((await call(s, 'GET', `/api/bots/monitor?name=${bot.name}`)).status).toBe(200);
    clock += 2_000;
    expect((await call(s, 'GET', `/api/bots/monitor?name=${bot.name}`)).status).toBe(401);
    expect((await s.done).reason).toBe('expired');
  });
});

describe('bot page: what the bot program says of itself', () => {
  it('a program that describes itself is set up from its own list; one from before that, by name', async () => {
    const strategiesFor = async (describe: 'list' | 'none') => {
      fs.rmSync(path.join(home, 'bots'), { recursive: true, force: true });
      const server = fakeReleaseServer({ describe });
      await installRuntime({ release: await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl }), fetchImpl: server.fetchImpl });
      await ensureDescribed(currentRuntime()!);
      return describeBots(EXCHANGES);
    };
    const listed = await strategiesFor('list');
    expect(listed.runtime).toMatchObject({ hasCatalog: true });
    expect(listed.strategies.map((s) => s.id)).toContain('DEMO_MULTI');
    const unlisted = await strategiesFor('none');
    expect(unlisted.runtime).toMatchObject({ hasCatalog: false });
    expect(unlisted.strategies).toEqual([]);
  });
});
