import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { BotConflictError, BotInputError, describeBots, removeBotFromPage, saveBotFromPage, sortSettingNames, startPending } from '../forms';
import { settingsFile } from '../launch';
import { renderBotPage } from '../page';
import { findBot } from '../store';
import { runtimeSlotOfVariable } from '../catalog';
import { fetchRelease, installRuntime, writeDownloadState } from '../runtime';
import { TEST_REPO, fakeReleaseServer, tempHome } from './fixture';

/**
 * What the bot settings page can do on the server side: list, create, change and remove bot definitions under the
 * rules of `2oolkit bot create` / `bot set` — and never take a key. Keys are made up; the bot program is the test
 * stand-in, installed without a strategy list (as the published one is).
 */
const KEY = 'made-up-bybit-key-id-000111';
const SECRET = 'made-up-bybit-secret-000222';

let home: string;
beforeEach(async () => {
  home = tempHome('bot-forms-');
  // the bot program as it is published: alone, without a list of its strategies
  const server = fakeReleaseServer({});
  await installRuntime({ release: await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl }), fetchImpl: server.fetchImpl });
  setConfigValue('bybit', 'apiKey', KEY, { secret: true });
  setConfigValue('bybit', 'secretKey', SECRET, { secret: true });
  setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-id-000333', { profile: 'sub1', secret: true });
  setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000444', { profile: 'sub1', secret: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** As the page does: a change carries the stamp of the bot it read. */
const save = (body: Record<string, unknown>) => saveBotFromPage(EXCHANGES, { ...(body.create ? {} : { updatedAt: findBot(String(body.name))?.updatedAt }), ...body });

describe('the bot settings page, on the server side', () => {
  it('shows the bot program, the accounts by a key identifier’s ends, and the bots — never a key', () => {
    const state = describeBots(EXCHANGES);
    expect(state.runtime).toMatchObject({ hasCatalog: false });
    expect(state.bots).toEqual([]);
    const bybit = state.exchanges.find((x) => x.id === 'bybit')!;
    expect(bybit.accounts.map((a) => [a.profile, a.ready, a.keyId])).toEqual([
      ['default', true, 'made…0111'],
      ['sub1', true, 'made…0333'],
    ]);
    // only exchanges the bot program takes an account of are offered
    expect(state.exchanges.map((x) => x.id)).not.toContain('upbit');
    expect(JSON.stringify(state)).not.toMatch(/000222|000444|made-up-bybit-key-id/);
  });

  it('creates a bot, changes its settings and accounts as a whole, copies it for another symbol, and removes it', () => {
    const made = save({ name: 'grid-btc', create: true, strategy: 'demo grid', accounts: { bybit: 'default' }, settings: { COIN: 'BTC', TRADING_MARGIN: '100' } });
    expect(made).toMatchObject({ created: true, bot: { name: 'grid-btc', strategy: 'DEMO_GRID', accounts: { bybit: { exchange: 'bybit', profile: 'default' } }, settings: { COIN: 'BTC', TRADING_MARGIN: '100' }, state: 'new' } });
    // the setting file the bot program reads holds the settings and no key
    const file = fs.readFileSync(settingsFile('grid-btc'), 'utf8');
    expect(file).toMatch(/^COIN=BTC$/m);
    expect(file).not.toMatch(/made-up|API_KEY|SECRET/);

    // a change sends everything the bot now has: a setting that is no longer listed is gone, an account is replaced
    const changed = save({ name: 'grid-btc', accounts: { bybit: 'sub1' }, settings: { COIN: 'BTC', LEVERAGE: '3' } });
    expect(changed).toMatchObject({ created: false, bot: { accounts: { bybit: { profile: 'sub1' } }, settings: { COIN: 'BTC', LEVERAGE: '3' } } });
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', LEVERAGE: '3' });
    expect(fs.readFileSync(settingsFile('grid-btc'), 'utf8')).not.toMatch(/TRADING_MARGIN/);
    // the strategy of a bot that exists is not what the page sends
    expect(save({ name: 'grid-btc', strategy: 'SOMETHING_ELSE', accounts: { bybit: 'sub1' }, settings: { COIN: 'BTC', LEVERAGE: '3' } }).bot.strategy).toBe('DEMO_GRID');

    // the same strategy for another symbol: a second bot, side by side; both on one account is allowed and said
    const copy = save({ name: 'grid-eth', create: true, strategy: 'DEMO_GRID', accounts: { bybit: 'sub1' }, settings: { COIN: 'ETH', LEVERAGE: '3' } });
    expect(copy.warnings.join(' ')).toMatch(/bybit:sub1 is also the account of bot grid-btc/);
    expect(describeBots(EXCHANGES).bots.map((b) => [b.name, b.settings.COIN])).toEqual([['grid-btc', 'BTC'], ['grid-eth', 'ETH']]);

    removeBotFromPage('grid-eth');
    expect(findBot('grid-eth')).toBeUndefined();
    expect(() => removeBotFromPage('grid-eth')).toThrow(BotInputError);
  });

  it('refuses what `bot create` refuses, and stores nothing of a refused request', () => {
    const base = { name: 'b1', create: true, strategy: 'DEMO_GRID', accounts: { bybit: 'default' }, settings: {} };
    const refused: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...base, settings: { BYBIT_API_KEY: 'x' } }, /comes from the account/],
      [{ ...base, settings: { TELEGRAM_BOT_TOKEN: 'x' } }, /is a secret/],
      [{ ...base, settings: { PORT: '1' } }, /set by 2oolkit/],
      [{ ...base, settings: { 'bad name': '1' } }, /not a setting name/],
      [{ ...base, accounts: { bybit: 'nobody' } }, /has no account/],
      [{ ...base, accounts: { upbit: 'default' } }, /not an account the bot program reads/],
      [{ ...base, name: 'Bad Name' }, /bot name/],
      [{ ...base, name: '../x' }, /bot name/],
      [{ ...base, strategy: '' }, /which strategy/],
      [{ ...base, settings: ['COIN=BTC'] }, /settings must be an object/],
      [{ ...base, accounts: { bybit: { profile: 'default' } } }, /accounts must be an object/],
      [{ ...base, create: false }, /there is no bot named/],
    ];
    for (const [body, message] of refused) {
      expect(() => save(body), JSON.stringify(body)).toThrow(message);
      expect(() => save(body), JSON.stringify(body)).toThrow(BotInputError);
    }
    expect(describeBots(EXCHANGES).bots).toEqual([]);
    save(base);
    expect(() => save(base)).toThrow(/already exists/);
  });

  it('a change from a page that has not seen the bot as it is now is not taken; nor one to a bot that is being started', async () => {
    const made = save({ name: 'b1', create: true, strategy: 'DEMO_GRID', accounts: { bybit: 'default' }, settings: { COIN: 'BTC' } });
    const seen = made.bot.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    save({ name: 'b1', accounts: { bybit: 'default' }, settings: { COIN: 'BTC', LEVERAGE: '2' } }); // changed elsewhere meanwhile
    // the page still holds what it read first: its whole-bot save would undo the change
    for (const stamp of [seen, undefined, 'x']) expect(() => saveBotFromPage(EXCHANGES, { name: 'b1', accounts: {}, settings: { COIN: 'ETH' }, updatedAt: stamp }), String(stamp)).toThrow(BotConflictError);
    expect(findBot('b1')).toMatchObject({ accounts: { bybit: { profile: 'default' } }, settings: { COIN: 'BTC', LEVERAGE: '2' } });

    // a start that waits for a download uses the bot as it was asked for: until it runs, the page changes nothing of it
    writeDownloadState({ state: 'downloading', version: '9.9.10', asset: 'x', receivedBytes: 1, totalBytes: 2, pid: process.pid, updatedAt: new Date().toISOString(), startsBot: 'b1' });
    expect(startPending('b1')).toBe(true);
    expect(describeBots(EXCHANGES).bots[0].state).toBe('starting');
    expect(() => save({ name: 'b1', accounts: { bybit: 'default' }, settings: {} })).toThrow(/is being started/);
    expect(() => removeBotFromPage('b1')).toThrow(/is being started/);
    expect(findBot('b1')!.settings).toEqual({ COIN: 'BTC', LEVERAGE: '2' });
  });

  it('sorts the names of a pasted setting file: settings, what is left out, the environment, and the accounts it was written for', () => {
    const sort = (names: unknown) => sortSettingNames(names, EXCHANGES);
    const sorted = sort(['TRADING_TYPE', 'COIN', 'TRADING_MARGIN', 'GRVT_API_KEY_A', 'GRVT_SECRET_KEY_A', 'GRVT_API_KEY_B', 'BITHUMB_CONNECT_KEY', 'TELEGRAM_BOT_TOKEN', 'PORT', 'AUTO_UPDATE', 'not a name', 'COIN']);
    expect(sorted.settings).toEqual(['COIN', 'TRADING_MARGIN']);
    expect(sorted.leftOut).toEqual(['GRVT_API_KEY_A', 'GRVT_SECRET_KEY_A', 'GRVT_API_KEY_B', 'BITHUMB_CONNECT_KEY', 'TELEGRAM_BOT_TOKEN', '(a name that is not a setting name)']);
    expect(sorted.slots).toEqual(['bithumb', 'grvt-a', 'grvt-b']);
    expect(sort(['OKX_API_KEY', 'OKX_PASSPHRASE', 'LIGHTER_ACCOUNT_INDEX']).slots).toEqual(['lighter', 'okx']);
    expect([runtimeSlotOfVariable('GRVT_API_KEY'), runtimeSlotOfVariable('grvt_api_key_b'), runtimeSlotOfVariable('COIN'), runtimeSlotOfVariable('HL_WALLET_ADDRESS')]).toEqual(['grvt', 'grvt-b', undefined, 'hyperliquid']);
    for (const bad of ['COIN', { COIN: 1 }, [1, 2], Array.from({ length: 501 }, (_, i) => `N${i}`), ['x'.repeat(201)]]) expect(() => sort(bad)).toThrow(BotInputError);

    // A key under a name the first net did not know is not a setting either: a misspelt or short form, a login, a
    // seed, an address that carries a token, the CLI's own name of a credential.
    const keys = ['OKX_PASSPHASE', 'OKX_PASS', 'KIWOOM_APPKEY', 'PACIFICA_SOLANA_RPC_URL', 'WALLET_SEED', 'TOTP_SEED', 'HL_AGENT_WALLET', 'DISCORD_WEBHOOK_URL', 'KIWOOM_JWT', 'TOSS_AUTH', 'MY_PIN', 'ACCOUNT_PWD', 'BYBIT_KEY1', 'BINANCE_SECRET_KEY', 'UPBIT_ACCESS_KEY'];
    expect(sort(keys)).toMatchObject({ settings: [], leftOut: keys });
    for (const name of keys) expect(() => save({ name: 'k1', create: true, strategy: 'DEMO_GRID', accounts: {}, settings: { [name]: 'made-up-value' } }), name).toThrow(BotInputError);
    expect(findBot('k1')).toBeUndefined();
    // and plain settings stay settings
    const plain = ['COIN', 'TRADING_MARGIN', 'LEVERAGE', 'GRID_COUNT', 'PASSIVE_MODE', 'KEEP_POSITION', 'SESSIONS_PER_DAY', 'MAX_OPEN_ORDERS', 'TAKE_PROFIT_PCT', 'USE_AUTHORIZED_ONLY'];
    expect(sort(plain).settings).toEqual(plain);

    // Which environment an account is for is not a setting: the file's line is named apart, so that a file written
    // for a testnet is not quietly run with the one account that is registered — for the real exchange.
    expect(sort(['COIN', 'GRVT_ENV', 'BYBIT_TESTNET', 'OKX_DEMO', 'LIGHTER_TESTNET', 'HL_TESTNET', 'ARCUS_TESTNET'])).toEqual({ settings: ['COIN'], leftOut: [], environment: ['GRVT_ENV', 'BYBIT_TESTNET', 'OKX_DEMO', 'LIGHTER_TESTNET', 'HL_TESTNET', 'ARCUS_TESTNET'], slots: [] });
    for (const name of ['OKX_DEMO', 'LIGHTER_TESTNET', 'BYBIT_ENV']) expect(() => save({ name: 'e1', create: true, strategy: 'DEMO_GRID', accounts: {}, settings: { [name]: 'true' } }), name).toThrow(/which environment an account is for|comes from the account/);
  });

  it('is one page with no backtick, no inline handler and every text in English (no other language)', () => {
    const page = renderBotPage('NONCE123');
    expect(page.match(/nonce="NONCE123"/g)).toHaveLength(2);
    expect(page).not.toContain('`');
    expect(page).not.toContain('${');
    expect(page).not.toMatch(/\son[a-z]+\s*=/i);
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(page).not.toMatch(/\b(src|href|action)\s*=\s*["']?(https?:)?\/\//i);
    const script = /<script nonce="NONCE123">([\s\S]*?)<\/script>/.exec(page)![1];
    expect(() => new Function(script)).not.toThrow();
    // English only (owner, 2026-12-08): not a word of Korean, and no choice by the browser's language
    expect(page).not.toMatch(/[\uac00-\ud7a3]/);
    expect(script).not.toMatch(/navigator\.language/);
    const texts = /var TEXT = \{([\s\S]*?)\n {2}\};/.exec(script)![1];
    const keys = () => [...texts.matchAll(/(?:^|[,{\s])([a-z_]+): '/g)].map((m) => m[1]).sort();
    expect(keys().length).toBeGreaterThan(40);
    // every text the script asks for exists
    for (const used of new Set([...script.matchAll(/\bt\('([a-z_]+)'/g)].map((m) => m[1]))) {
      if (used.endsWith('_')) continue; // a name that is put together: the state of a bot
      expect(keys(), used).toContain(used);
    }
    for (const state of ['running', 'stopped', 'exited', 'new']) expect(keys()).toContain(`state_${state}`);
  });
});
