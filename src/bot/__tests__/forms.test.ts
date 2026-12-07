import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { BotInputError, describeBots, removeBotFromPage, saveBotFromPage, sortSettingNames } from '../forms';
import { settingsFile } from '../launch';
import { renderBotPage } from '../page';
import { findBot } from '../store';
import { runtimeSlotOfVariable } from '../catalog';
import { fetchRelease, installRuntime } from '../runtime';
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

const save = (body: Record<string, unknown>) => saveBotFromPage(EXCHANGES, body);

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

  it('sorts the names of a pasted setting file: settings, what is left out, and the accounts it was written for', () => {
    const sorted = sortSettingNames(['TRADING_TYPE', 'COIN', 'TRADING_MARGIN', 'GRVT_API_KEY_A', 'GRVT_SECRET_KEY_A', 'GRVT_API_KEY_B', 'BITHUMB_CONNECT_KEY', 'TELEGRAM_BOT_TOKEN', 'PORT', 'AUTO_UPDATE', 'not a name', 'COIN']);
    expect(sorted.settings).toEqual(['COIN', 'TRADING_MARGIN']);
    expect(sorted.leftOut).toEqual(['GRVT_API_KEY_A', 'GRVT_SECRET_KEY_A', 'GRVT_API_KEY_B', 'BITHUMB_CONNECT_KEY', 'TELEGRAM_BOT_TOKEN', '(a name that is not a setting name)']);
    expect(sorted.slots).toEqual(['bithumb', 'grvt-a', 'grvt-b']);
    expect(sortSettingNames(['OKX_API_KEY', 'OKX_PASSPHRASE', 'LIGHTER_ACCOUNT_INDEX']).slots).toEqual(['lighter', 'okx']);
    expect([runtimeSlotOfVariable('GRVT_API_KEY'), runtimeSlotOfVariable('grvt_api_key_b'), runtimeSlotOfVariable('COIN'), runtimeSlotOfVariable('HL_WALLET_ADDRESS')]).toEqual(['grvt', 'grvt-b', undefined, 'hyperliquid']);
    for (const bad of ['COIN', { COIN: 1 }, [1, 2], Array.from({ length: 501 }, (_, i) => `N${i}`), ['x'.repeat(201)]]) expect(() => sortSettingNames(bad)).toThrow(BotInputError);
  });

  it('is one page with no backtick, no inline handler and every text in both languages', () => {
    const page = renderBotPage('NONCE123');
    expect(page.match(/nonce="NONCE123"/g)).toHaveLength(2);
    expect(page).not.toContain('`');
    expect(page).not.toContain('${');
    expect(page).not.toMatch(/\son[a-z]+\s*=/i);
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(page).not.toMatch(/\b(src|href|action)\s*=\s*["']?(https?:)?\/\//i);
    const script = /<script nonce="NONCE123">([\s\S]*?)<\/script>/.exec(page)![1];
    expect(() => new Function(script)).not.toThrow();
    const keys = (lang: string) => [...new RegExp(`${lang}: \\{([\\s\\S]*?)\\n    \\}`).exec(script)![1].matchAll(/(?:^|[,{\s])([a-z_]+): '/g)].map((m) => m[1]).sort();
    expect(keys('ko')).toEqual(keys('en'));
    expect(keys('ko').length).toBeGreaterThan(40);
    // every text the script asks for exists
    for (const used of new Set([...script.matchAll(/\bt\('([a-z_]+)'/g)].map((m) => m[1]))) {
      if (used.endsWith('_')) continue; // a name that is put together: the state of a bot
      expect(keys('en'), used).toContain(used);
    }
    for (const state of ['running', 'stopped', 'exited', 'new']) expect(keys('en')).toContain(`state_${state}`);
  });
});
