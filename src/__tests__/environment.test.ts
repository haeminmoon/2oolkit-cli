import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewEnvironment } from '../core/cli';
import { parseSwitch, setActiveProfile, setConfigValue } from '../core/config';
import { EXCHANGES, findExchange } from '../exchanges/registry';
import { buildProgram } from '../index';

/**
 * Which environment a request goes to — the real one or a test one — is said in every write preview, and a setting
 * that is meant to select a test environment never quietly selects the real one.
 */
let out: string[];
let err: string[];
const saved = { ...process.env };

async function run(...argv: string[]) {
  out = [];
  err = [];
  process.exitCode = 0;
  await buildProgram().exitOverride().parseAsync(['node', '2oolkit', ...argv]);
  return out.join('\n');
}
const preview = async (...argv: string[]) => JSON.parse(await run(...argv, '--json')) as { dryRun: boolean; environment?: string; profile?: string };

const BYBIT_ORDER = ['order', 'create', '-s', 'BTCUSDT', '--category', 'linear', '--side', 'buy', '-t', 'limit', '-q', '0.001', '-p', '10000'];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  for (const ex of EXCHANGES) setActiveProfile(ex.id, undefined);
  process.exitCode = 0;
});

describe('a yes/no setting is yes, no, or an error', () => {
  it('parses the usual spellings and refuses the rest', () => {
    for (const yes of ['true', 'TRUE', ' true ', '1', 'yes', 'on', 'On']) expect(parseSwitch(yes, 'x'), yes).toBe(true);
    for (const no of [undefined, '', '  ', 'false', 'False', '0', 'no', 'off']) expect(parseSwitch(no, 'x'), String(no)).toBe(false);
    for (const unclear of ['enabled', 'testnet', 'y', 't', '2', 'truee', 'null']) expect(() => parseSwitch(unclear, 'the switch'), unclear).toThrow(/the switch must be true or false/);
  });
});

describe('a write preview says where the request goes', () => {
  it('every exchange that has a setting for its environment names the environment in use', () => {
    const selects = (key: string) => /^(env|environment|testnet|demo)$/i.test(key);
    const withSetting = EXCHANGES.filter((ex) => ex.credentials.some((c) => selects(c.key)));
    expect(withSetting.map((ex) => ex.id).sort()).toEqual(['arcus', 'binance', 'bybit', 'grvt', 'hyperliquid', 'kiwoom', 'lighter', 'okx', 'pacifica', 'qfex', 'variational']);
    for (const ex of withSetting) {
      expect(typeof ex.environment, ex.id).toBe('function');
      // with nothing set: the real environment, by its own name
      expect(ex.environment!({}, {}), ex.id).toMatch(/^(mainnet|prod|live|real — REAL MONEY)$/);
      // a name the exchange does not have is an error, never the real environment
      if (ex.credentials.some((c) => c.key === 'env')) expect(() => ex.environment!({ env: 'tesnet' }, {}), ex.id).toThrow();
    }
  });

  it('shows it in the preview, in text and in JSON', async () => {
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('mainnet');
    const text = await run('bybit', ...BYBIT_ORDER);
    expect(text.split('\n').slice(0, 4)).toEqual(['DRY RUN — nothing was sent. Add --yes to execute.', 'exchange  bybit', 'env       mainnet', 'action    order.create']);

    process.env.BYBIT_ENV = 'testnet';
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('testnet');
    process.env.BYBIT_ENV = 'tesnet';
    await run('bybit', ...BYBIT_ORDER);
    expect(err.join('\n')).toMatch(/env must be one of mainnet, testnet, demo/);
    expect(out).toEqual([]); // no preview that could be mistaken for a test order
  });

  it('an exchange with one environment has no such line, unless an address of its own was replaced', async () => {
    const upbit = await preview('upbit', 'order', 'create', '-s', 'KRW-BTC', '--side', 'buy', '-t', 'limit', '-q', '0.001', '-p', '10000000');
    expect(upbit.dryRun).toBe(true);
    expect(upbit.environment).toBeUndefined();

    process.env.TOOLKIT_ALLOW_CUSTOM_HOSTS = '1';
    // a made-up address with a made-up key in it: only the host is shown
    process.env.BYBIT_BASE_URL = 'https://relay.example.com/v5?key=made-up-provider-key-0001';
    const bybit = findExchange('bybit')!;
    const baseUrl = bybit.credentials.find((c) => c.endpoint !== undefined);
    if (baseUrl) {
      process.env[baseUrl.env] = 'https://relay.example.com/v5?key=made-up-provider-key-0001';
      const shown = (await preview('bybit', ...BYBIT_ORDER)).environment!;
      expect(shown).toBe(`mainnet, ${baseUrl.key} → relay.example.com`);
      expect(shown).not.toContain('made-up-provider-key');
    }
  });

  it('variational: --env on the command line is what the preview names', () => {
    const variational = findExchange('variational')!;
    expect(variational.environment!({ env: 'mainnet' }, { env: 'testnet' })).toBe('testnet');
    expect(variational.environment!({ env: 'testnet' }, {})).toBe('testnet');
    expect(variational.environment!({}, {})).toBe('mainnet');
  });
});

describe('a switch for a test environment never quietly means the real one', () => {
  const env = (id: string, settings: Record<string, string | undefined> = {}) => findExchange(id)!.environment!(settings, {});

  it('arcus: testnet is yes or no', () => {
    expect([env('arcus', { testnet: 'true' }), env('arcus', { testnet: '1' }), env('arcus', { testnet: 'on' }), env('arcus', { testnet: 'YES' })]).toEqual(['testnet', 'testnet', 'testnet', 'testnet']);
    expect([env('arcus', {}), env('arcus', { testnet: 'false' }), env('arcus', { testnet: '0' })]).toEqual(['mainnet', 'mainnet', 'mainnet']);
    expect(() => env('arcus', { testnet: 'enabled' })).toThrow(/arcus testnet must be true or false/);
    expect(() => env('arcus', { testnet: 'testnet' })).toThrow(/must be true or false/);
  });

  it('bybit: the legacy testnet flag in any spelling; a flag that contradicts env is an error', async () => {
    process.env.BYBIT_TESTNET = '1';
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('testnet');
    process.env.BYBIT_TESTNET = 'on';
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('testnet');
    process.env.BYBIT_ENV = 'demo';
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('demo'); // both ask for something that is not real
    process.env.BYBIT_ENV = 'mainnet';
    await run('bybit', ...BYBIT_ORDER);
    expect(err.join('\n')).toMatch(/testnet is true but env is mainnet — they disagree/);
    expect(out).toEqual([]);
    process.env.BYBIT_TESTNET = 'enabled';
    await run('bybit', ...BYBIT_ORDER);
    expect(err.join('\n')).toMatch(/bybit testnet must be true or false, got "enabled"/);
  });

  it('okx: OKX_DEMO in any spelling', () => {
    for (const yes of ['true', '1', 'on']) {
      process.env.OKX_DEMO = yes;
      expect(env('okx'), yes).toBe('demo');
    }
    process.env.OKX_DEMO = 'false';
    expect(env('okx')).toBe('live');
    process.env.OKX_DEMO = 'demo';
    expect(() => env('okx')).toThrow(/OKX_DEMO must be true or false/);
  });
});

describe('a named account does not read environment variables — and says so when one asks for something else', () => {
  it('the preview names what the account really uses, and stderr notes the variable that was not read', async () => {
    // made-up values, stored for a named account that trades on the real environment
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-corp-01', { profile: 'corp', secret: true });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-corp-02', { profile: 'corp', secret: true });
    process.env.BYBIT_ENV = 'testnet';

    const shown = await preview('bybit', '--profile', 'corp', ...BYBIT_ORDER);
    expect(shown).toMatchObject({ dryRun: true, profile: 'bybit:corp', environment: 'mainnet' });
    expect(err.join('\n')).toMatch(/^Note: BYBIT_ENV is set in this shell, but the account bybit:corp does not read environment variables — its env is "mainnet"\. To change it: 2oolkit config set bybit env --profile corp$/);
    expect(err.join('\n')).not.toContain('made-up');

    // stored for the account: used, and nothing to note when the variable agrees
    setConfigValue('bybit', 'env', 'testnet', { profile: 'corp' });
    const stored = await preview('bybit', '--profile', 'corp', ...BYBIT_ORDER);
    expect(stored.environment).toBe('testnet');
    expect(err).toEqual([]);

    // the default account does read the variable: nothing to note
    setActiveProfile('bybit', undefined);
    expect((await preview('bybit', ...BYBIT_ORDER)).environment).toBe('testnet');
    expect(err).toEqual([]);
  });

  it('previewEnvironment is silent for an exchange this program did not attach', () => {
    expect(previewEnvironment('not-an-exchange')).toBeUndefined();
  });
});
