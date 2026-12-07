import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { absentCatalog, parseCatalog } from '../catalog';
import { accountChoices, describeStrategy, planBot, requireStrategy, type BotRequest } from '../plan';
import type { BotDefinition } from '../store';
import { addOkxProfile, KEYS, tempHome, testCatalog } from './fixture';

const catalog = parseCatalog(testCatalog(), 'test catalog');
const okxModule = EXCHANGES.find((e) => e.id === 'okx')!;
const plan = (request: BotRequest, extra: { bots?: BotDefinition[]; current?: BotDefinition } = {}) => planBot(request, { catalog, modules: EXCHANGES, bots: extra.bots ?? [], current: extra.current });
const bot = (name: string, profile: string, over: Partial<BotDefinition> = {}): BotDefinition => ({
  name,
  strategy: 'DEMO_GRID',
  accounts: { okx: { exchange: 'okx', profile } },
  settings: { COIN: 'BTC' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

let home: string;
beforeEach(() => {
  home = tempHome('bot-plan-');
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

describe('bot plan: which account', () => {
  it('uses the only account that has keys, and says that it chose', () => {
    addOkxProfile('default', KEYS.main);
    const p = plan({ strategy: 'demo grid', settings: { COIN: 'BTC' } });
    expect(p.accounts).toEqual({ okx: { exchange: 'okx', profile: 'default' } });
    expect(p.chosenAutomatically).toEqual(['okx']);
    expect(p.needs).toEqual([]);
  });

  it('never picks between two accounts: it returns the choices, each with a masked key id and no key', () => {
    addOkxProfile('default', KEYS.main);
    addOkxProfile('sub1', KEYS.sub1);
    const p = plan({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC' } });
    expect(p.accounts).toEqual({});
    expect(p.needs).toEqual([
      {
        what: 'account',
        name: 'okx',
        exchange: 'okx',
        reason: 'okx has 2 accounts: name one',
        choices: [
          { profile: 'default', ready: true, keyId: 'made…0001' },
          { profile: 'sub1', ready: true, keyId: 'made…0002' },
        ],
      },
    ]);
    const shown = JSON.stringify(p);
    for (const k of [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)]) expect(shown).not.toContain(k);
    expect(plan({ strategy: 'DEMO_GRID', accounts: { okx: 'sub1' }, settings: { COIN: 'BTC' } })).toMatchObject({ accounts: { okx: { profile: 'sub1' } }, chosenAutomatically: [], needs: [] });
  });

  it('a strategy with two accounts of one exchange needs both named, even when only one account exists', () => {
    addOkxProfile('default', KEYS.main);
    const one = plan({ strategy: 'DEMO_HEDGE' });
    expect(one.needs.map((n) => [n.name, n.reason])).toEqual([
      ['okx-a', 'this strategy uses 2 okx accounts: name the one for okx-a'],
      ['okx-b', 'this strategy uses 2 okx accounts: name the one for okx-b'],
    ]);
    addOkxProfile('sub1', KEYS.sub1);
    const both = plan({ strategy: 'DEMO_HEDGE', accounts: { 'okx-a': 'default', 'okx-b': 'sub1' } });
    expect(both.needs).toEqual([]);
    expect(both.accounts).toEqual({ 'okx-a': { exchange: 'okx', profile: 'default' }, 'okx-b': { exchange: 'okx', profile: 'sub1' } });
    expect(plan({ strategy: 'DEMO_HEDGE', accounts: { 'okx-a': 'sub1', 'okx-b': 'sub1' } }).warnings).toEqual(['okx-a and okx-b are the same account (okx:sub1)']);
  });

  it('says what is missing when nothing is registered, or when the named account is incomplete', () => {
    expect(plan({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC' } }).needs).toMatchObject([{ what: 'account', name: 'okx', reason: 'no okx account has keys registered on this computer', choices: [] }]);
    setConfigValue('okx', 'apiKey', KEYS.sub1.apiKey, { profile: 'half', secret: true });
    const p = plan({ strategy: 'DEMO_GRID', accounts: { okx: 'half' }, settings: { COIN: 'BTC' } });
    expect(p.needs[0]).toMatchObject({ name: 'okx', reason: expect.stringMatching(/okx:half is missing secretKey, passphrase/) });
    expect(accountChoices(okxModule)).toEqual([{ profile: 'half', ready: false, missing: ['secretKey', 'passphrase'] }]);
  });

  it('an unknown account, slot or strategy is an error, never a fall-back', () => {
    addOkxProfile('default', KEYS.main);
    expect(() => plan({ strategy: 'DEMO_GRID', accounts: { okx: 'corp' } })).toThrow(/okx has no account \(profile\) "corp"/);
    expect(() => plan({ strategy: 'DEMO_GRID', accounts: { bybit: 'default' } })).toThrow(/has no account "bybit"/);
    expect(() => plan({ strategy: 'DEMO_GRID', accounts: { okx: 'Not A Name' } })).toThrow(/not an account name/);
    expect(() => plan({ strategy: 'DEMO_GRIDS' })).toThrow(/no strategy "DEMO_GRIDS"/);
    try {
      requireStrategy(catalog, 'grid');
    } catch (err) {
      expect((err as { hint: string }).hint).toBe('similar: DEMO_GRID, DEMO_GRID_SIMULATOR, DEMO_GRID_V2');
    }
    expect(() => plan({ strategy: 'DEMO_BROWSER' })).toThrow(/cannot be run through 2oolkit: drives a browser/);
  });

  it('an account the strategy can do without is used only when it is named — also when it is the only one', () => {
    const withOptional = parseCatalog(
      (() => {
        const c = testCatalog();
        const cross = c.strategies.find((s) => s.id === 'DEMO_CROSS')! as { accounts: Array<Record<string, unknown>> };
        cross.accounts[0].optional = true; // bybit
        return c;
      })(),
      'test catalog',
    );
    const crossPlan = (accounts: Record<string, string>) => planBot({ strategy: 'DEMO_CROSS', accounts, settings: { COIN: 'BTC' } }, { catalog: withOptional, modules: EXCHANGES, bots: [] });
    addOkxProfile('default', KEYS.main);
    setConfigValue('bybit', 'apiKey', KEYS.bybit.apiKey, { secret: true });
    setConfigValue('bybit', 'secretKey', KEYS.bybit.secretKey, { secret: true });
    const p = crossPlan({});
    expect(p.accounts).toEqual({ okx: { exchange: 'okx', profile: 'default' } }); // "not used" stays not used
    expect(p.chosenAutomatically).toEqual(['okx']);
    expect(p.needs).toEqual([]);
    expect(crossPlan({ bybit: 'default' }).accounts).toMatchObject({ bybit: { exchange: 'bybit', profile: 'default' } });
  });

  it('warns when another bot is bound to the same account', () => {
    addOkxProfile('default', KEYS.main);
    const p = plan({ strategy: 'DEMO_GRID_V2', settings: { COIN: 'ETH' } }, { bots: [bot('first', 'default')] });
    expect(p.warnings).toEqual(['okx:default is also the account of bot first']);
    expect(accountChoices(okxModule, [bot('first', 'default')])[0].usedBy).toEqual(['first']);
  });
});

describe('bot plan: settings', () => {
  beforeEach(() => addOkxProfile('default', KEYS.main));

  it('asks for a required setting, lists the ones without a default, and checks types', () => {
    const p = plan({ strategy: 'DEMO_GRID' });
    expect(p.needs).toMatchObject([{ what: 'setting', name: 'COIN', setting: { name: 'COIN', required: true } }]);
    expect(p.unsetWithoutDefault.map((s) => s.name)).toEqual(['TRADING_MARGIN']);
    const full = plan({ strategy: 'DEMO_GRID', settings: { COIN: ' BTC ', TRADING_MARGIN: '100.5', USE_HEDGE: 'TRUE' } });
    expect(full.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '100.5', USE_HEDGE: 'true' });
    expect(full.needs).toEqual([]);
    expect(full.unsetWithoutDefault).toEqual([]);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { TRADING_MARGIN: 'a lot' } })).toThrow(/TRADING_MARGIN must be a number/);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { USE_HEDGE: 'yes' } })).toThrow(/USE_HEDGE must be true or false/);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC\nOKX_SECRET_KEY=x' } })).toThrow(/one line/);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { COIN: '' } })).toThrow(/empty value/);
  });

  it('refuses a name that is not a setting of the strategy: unknown, reserved, a credential, a secret', () => {
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { COINS: 'BTC' } })).toThrow(/no setting COINS/);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { coin: 'BTC' } })).toThrow(/not a setting name/);
    for (const name of ['TRADING_TYPE', 'PORT', 'AUTO_UPDATE', 'NODE_OPTIONS', 'PATH']) expect(() => plan({ strategy: 'DEMO_GRID', settings: { [name]: 'x' } })).toThrow(/set by 2oolkit/);
    expect(() => plan({ strategy: 'DEMO_GRID', settings: { OKX_SECRET_KEY: 'x' } })).toThrow(/comes from the account \(profile\)/);
    expect(() => plan({ strategy: 'DEMO_WATCH_MONITOR', settings: { NOTIFY_TOKEN: 'x' } })).toThrow(/is a secret/);
  });

  it('passes an unlisted setting on, with a warning, only for a strategy whose settings cannot all be listed — never a secret', () => {
    const p = plan({ strategy: 'DEMO_OPEN', settings: { EXTRA_THRESHOLD: '3' } });
    expect(p.settings).toEqual({ EXTRA_THRESHOLD: '3' });
    expect(p.warnings[0]).toMatch(/EXTRA_THRESHOLD is not a setting the catalog lists/);
    expect(() => plan({ strategy: 'DEMO_OPEN', settings: { SOME_API_SECRET: 'x' } })).toThrow(/is a secret/);
  });

  it('a required setting that is read only with another setting’s value is needed only then', () => {
    const c = testCatalog();
    const multi = c.strategies.find((s) => s.id === 'DEMO_MULTI')! as { settings: Array<Record<string, unknown>> };
    multi.settings.find((s) => s.name === 'TREND_EMA_PERIODS')!.required = true; // read only with START_POSITION=AUTO
    const conditional = parseCatalog(c, 'test catalog');
    setConfigValue('bybit', 'apiKey', KEYS.bybit.apiKey, { secret: true });
    setConfigValue('bybit', 'secretKey', KEYS.bybit.secretKey, { secret: true });
    const needs = (settings: Record<string, string>) => planBot({ strategy: 'DEMO_MULTI', settings: { COIN: '[BTC]', ...settings } }, { catalog: conditional, modules: EXCHANGES, bots: [] }).needs.map((n) => n.name);
    expect(needs({})).toEqual([]); // START_POSITION is LONG by default: the setting is not read
    expect(needs({ START_POSITION: 'SHORT' })).toEqual([]);
    expect(needs({ START_POSITION: 'AUTO' })).toEqual(['TREND_EMA_PERIODS']);
    expect(needs({ START_POSITION: 'AUTO', TREND_EMA_PERIODS: '20,50' })).toEqual([]);
  });

  it('changing a bot keeps its accounts and settings unless the request replaces them', () => {
    addOkxProfile('sub1', KEYS.sub1);
    const current = bot('first', 'sub1', { settings: { COIN: 'BTC', LEVERAGE: '3' } });
    const p = plan({ strategy: 'DEMO_GRID', settings: { TRADING_MARGIN: '50' }, unset: ['LEVERAGE'] }, { current, bots: [current] });
    expect(p.accounts).toEqual({ okx: { exchange: 'okx', profile: 'sub1' } });
    expect(p.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '50' });
    expect(p.warnings).toEqual([]); // its own binding is not "another bot"
  });
});

describe('bot plan: describing a strategy', () => {
  it('shows the slots with the accounts registered for each, without any key', () => {
    addOkxProfile('default', KEYS.main);
    addOkxProfile('sub1', KEYS.sub1, { env: 'demo' });
    const d = describeStrategy(requireStrategy(catalog, 'DEMO_HEDGE'), EXCHANGES, []);
    expect(d).toMatchObject({ id: 'DEMO_HEDGE', runnable: true, exchanges: ['okx'] });
    expect(d.accounts.map((a) => [a.slot, a.registered.map((r) => r.profile)])).toEqual([
      ['okx-a', ['default', 'sub1']],
      ['okx-b', ['default', 'sub1']],
    ]);
    const shown = JSON.stringify(d);
    for (const k of [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)]) expect(shown).not.toContain(k);
    expect(describeStrategy(requireStrategy(catalog, 'DEMO_BROWSER'), EXCHANGES, [])).toMatchObject({ runnable: false, reason: expect.stringMatching(/browser/) });
  });
});

describe('bot plan: what a catalog may not arrange', () => {
  const withOkxEnv = (env: Record<string, string>) => {
    const data = testCatalog();
    (data.strategies[0].accounts[0] as { env: Record<string, string> }).env = env;
    return parseCatalog(data, 'test catalog');
  };
  const planWith = (cat: ReturnType<typeof parseCatalog>) => planBot({ strategy: 'DEMO_GRID', settings: { COIN: 'BTC' } }, { catalog: cat, modules: EXCHANGES, bots: [] });

  it('a secret key in a variable that is not a secret of that exchange: the strategy cannot be planned', () => {
    addOkxProfile('default', KEYS.main);
    expect(() => planWith(withOkxEnv({ apiKey: 'OKX_API_KEY', secretKey: 'OKX_DISPLAY_NAME', passphrase: 'OKX_PASSPHRASE' }))).toThrow(/okx\.secretKey is a secret/);
    expect(() => planWith(withOkxEnv({ apiKey: 'OKX_API_KEY', secretKey: 'BYBIT_SECRET_KEY', passphrase: 'OKX_PASSPHRASE' }))).toThrow(/only be delivered in a variable named OKX_/);
    expect(() => planWith(withOkxEnv({ apiKey: 'OKX_API_KEY', secretKey: 'ALIAS_SECRET_KEY', passphrase: 'OKX_PASSPHRASE' }))).toThrow(/only be delivered in a variable named OKX_/);
    expect(planWith(withOkxEnv({ apiKey: 'OKX_API_KEY', secretKey: 'OKX_SECRET_KEY', passphrase: 'OKX_PASSPHRASE' })).needs).toEqual([]);
  });

  it('a strategy with open settings still takes no name that may hold a secret or that changes how a program runs', () => {
    const open = (settings: Record<string, string>) => plan({ strategy: 'DEMO_OPEN', settings: { SYMBOL: 'BTCUSDT', ...settings } });
    for (const name of ['MY_APIKEY', 'SEED_PHRASE', 'SESSION_COOKIE', 'TELEGRAM_TOKEN', 'WALLET_PK', 'SIGNER_KEY']) expect(() => open({ [name]: 'value-12345678' }), name).toThrow(/is a secret/);
    for (const name of ['HTTPS_PROXY', 'BASH_ENV', 'PYTHONPATH', 'GIT_SSH_COMMAND', 'COMSPEC']) expect(() => open({ [name]: 'value' }), name).toThrow(/set by 2oolkit/);
    expect(open({ EXTRA_OPTION: 'on' }).settings).toMatchObject({ EXTRA_OPTION: 'on' });
  });
});

describe('bot plan: a runtime that came without a catalog', () => {
  const none = absentCatalog('9.9.9');
  const planNone = (request: BotRequest, current?: BotDefinition) => planBot(request, { catalog: none, modules: EXCHANGES, bots: [], current });
  // made-up keys of a made-up bybit account
  const addBybit = (profile: string, extra: Record<string, string> = {}) => {
    setConfigValue('bybit', 'apiKey', `made-up-bybit-key-${profile}`, { profile, secret: true });
    setConfigValue('bybit', 'secretKey', `made-up-bybit-secret-${profile}`, { profile, secret: true });
    for (const [key, value] of Object.entries(extra)) setConfigValue('bybit', key, value, { profile });
  };

  it('the strategy is taken by name, the accounts are the ones that were named, settings are passed on — and it says so', () => {
    addBybit('main');
    const p = planNone({ strategy: 'demo grid', accounts: { bybit: 'main' }, settings: { COIN: 'BTC', GRID_COUNT: '20' } });
    expect(p.strategy).toMatchObject({ id: 'DEMO_GRID', openSettings: true });
    expect(p.accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'main' } });
    expect(p.settings).toEqual({ COIN: 'BTC', GRID_COUNT: '20' });
    expect(p.needs).toEqual([]);
    expect(p.chosenAutomatically).toEqual([]); // nothing is ever picked
    expect(p.warnings).toEqual([expect.stringMatching(/came without a list of its strategies: "DEMO_GRID" and the settings are passed on as given/)]);
  });

  it('no account is guessed: one that is not named is not used, even when it is the only one', () => {
    addBybit('default');
    const p = planNone({ strategy: 'DEMO_WATCH', settings: { SYMBOL: 'BTCUSDT' } });
    expect(p.accounts).toEqual({});
    expect(p.warnings.join(' ')).toMatch(/no account was named, so the bot gets no keys/);
  });

  it('an account has to exist, have its keys, and be of an exchange the runtime reads', () => {
    addBybit('main');
    expect(() => planNone({ strategy: 'DEMO_GRID', accounts: { bybit: 'nope' } })).toThrow(/bybit has no account \(profile\) "nope"/);
    expect(() => planNone({ strategy: 'DEMO_GRID', accounts: { upbit: 'main' } })).toThrow(/"upbit" is not an account the bot program reads/);
    expect(() => planNone({ strategy: 'DEMO_GRID', accounts: { 'bybit-c': 'main' } })).toThrow(/is not an account the bot program reads/);
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-half', { profile: 'half', secret: true });
    expect(planNone({ strategy: 'DEMO_GRID', accounts: { bybit: 'half' } }).needs).toEqual([expect.objectContaining({ what: 'account', name: 'bybit', reason: expect.stringMatching(/missing secretKey/) })]);
  });

  it('settings: no key, nothing named like a secret, nothing that changes how a program runs', () => {
    addBybit('main');
    const withSetting = (settings: Record<string, string>) => planNone({ strategy: 'DEMO_GRID', accounts: { bybit: 'main' }, settings });
    for (const name of ['BYBIT_API_KEY', 'BYBIT_SECRET_KEY', 'GRVT_API_KEY_A', 'HL_WALLET_PRIVATE_KEY', 'BITHUMB_CONNECT_KEY']) expect(() => withSetting({ [name]: 'made-up-value-0001' }), name).toThrow(/comes from the account \(profile\), not from a setting/);
    for (const name of ['TELEGRAM_TOKEN', 'MY_APIKEY', 'WALLET_SEED_PHRASE', 'SIGNER_PK']) expect(() => withSetting({ [name]: 'made-up-value-0001' }), name).toThrow(/is a secret/);
    for (const name of ['TRADING_TYPE', 'PORT', 'AUTO_UPDATE', 'NODE_OPTIONS', 'HTTPS_PROXY', 'PATH']) expect(() => withSetting({ [name]: 'x' }), name).toThrow(/set by 2oolkit/);
  });

  it('changing such a bot keeps its accounts and its strategy', () => {
    addBybit('main');
    addBybit('sub');
    const current = bot('g1', 'main', { strategy: 'DEMO_GRID', accounts: { bybit: { exchange: 'bybit', profile: 'main' } }, settings: { COIN: 'BTC' } });
    const p = planNone({ strategy: 'DEMO_GRID', settings: { GRID_COUNT: '5' } }, current);
    expect(p.accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'main' } });
    expect(p.settings).toEqual({ COIN: 'BTC', GRID_COUNT: '5' });
    expect(planNone({ strategy: 'DEMO_GRID', accounts: { bybit: 'sub' } }, current).accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'sub' } });
  });
});

describe('bot plan: an account for a test environment goes only to a bot that is told so', () => {
  const none = absentCatalog('9.9.9');
  const keys = (exchange: string, profile: string, values: Record<string, string>, plain: Record<string, string> = {}) => {
    for (const [key, value] of Object.entries(values)) setConfigValue(exchange, key, value, { profile, secret: true });
    for (const [key, value] of Object.entries(plain)) setConfigValue(exchange, key, value, { profile });
  };
  const planFor = (slot: string, profile: string) => planBot({ strategy: 'DEMO_GRID', accounts: { [slot]: profile } }, { catalog: none, modules: EXCHANGES, bots: [] });

  it('a wallet key is valid on test and real networks alike: without a way to say "testnet" the bot would trade for real', () => {
    // made-up hex, the shape of a key: never an account
    keys('hyperliquid', 'paper', { privateKey: `0x${'3c'.repeat(32)}` }, { env: 'testnet' });
    expect(() => planFor('hyperliquid', 'paper')).toThrow(/hyperliquid:paper is set to env=testnet, but the bot program is not told that setting for hyperliquid accounts: it would use the real environment/);
    keys('hyperliquid', 'real', { privateKey: `0x${'4d'.repeat(32)}` });
    expect(planFor('hyperliquid', 'real').accounts).toEqual({ hyperliquid: { exchange: 'hyperliquid', profile: 'real' } });
  });

  it('where the runtime does read the setting, the account is given with it', () => {
    keys('grvt', 'paper', { apiKey: 'made-up-grvt-key-0001', apiSecret: `0x${'5e'.repeat(32)}` }, { env: 'testnet', subAccountId: '1234567890' });
    expect(planFor('grvt', 'paper').accounts).toEqual({ grvt: { exchange: 'grvt', profile: 'paper' } });
    // bybit: the runtime reads `testnet`, not `env`
    keys('bybit', 'viaenv', { apiKey: 'made-up-bybit-key-0002', secretKey: 'made-up-bybit-secret-0002' }, { env: 'testnet' });
    expect(() => planFor('bybit', 'viaenv')).toThrow(/bybit:viaenv is set to env=testnet/);
    try {
      planFor('bybit', 'viaenv');
    } catch (err) {
      expect((err as { hint?: string }).hint).toMatch(/the bot program reads testnet for bybit/);
    }
    keys('bybit', 'viaflag', { apiKey: 'made-up-bybit-key-0003', secretKey: 'made-up-bybit-secret-0003' }, { testnet: 'true' });
    expect(planFor('bybit', 'viaflag').accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'viaflag' } });
  });

  it('holds with a catalog as well: a slot that carries no environment variable does not take a test account', () => {
    keys('bybit', 'paper', { apiKey: 'made-up-bybit-key-0004', secretKey: 'made-up-bybit-secret-0004' }, { testnet: 'true' });
    addOkxProfile('default', KEYS.main);
    // DEMO_CROSS has a bybit account that is given the two keys only
    expect(() => plan({ strategy: 'DEMO_CROSS', accounts: { bybit: 'paper' } })).toThrow(/bybit:paper is set to testnet=true/);
  });
});
