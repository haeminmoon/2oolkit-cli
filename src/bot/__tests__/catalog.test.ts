import { describe, expect, it } from 'vitest';
import { findStrategy, isReservedVariable, normalizeStrategyId, parseCatalog, searchStrategies } from '../catalog';
import { testCatalog } from './fixture';

const parse = (patch: (c: any) => void = () => undefined) => {
  const c = JSON.parse(JSON.stringify(testCatalog()));
  patch(c);
  return parseCatalog(c, 'test catalog');
};

describe('strategy catalog: reading downloaded data', () => {
  it('accepts a well-formed catalog and fills in what is implied', () => {
    const c = parse();
    expect(c.version).toBe('9.9.9');
    expect(c.strategies.map((s) => s.id)).toContain('DEMO_HEDGE');
    const hedge = findStrategy(c, 'DEMO_HEDGE')!;
    expect(hedge.exchanges).toEqual(['okx']); // from its accounts
    expect(hedge.accounts.map((a) => a.slot)).toEqual(['okx-a', 'okx-b']);
    expect(hedge.accounts[0].env).toEqual({ apiKey: 'OKX_API_KEY_A', secretKey: 'OKX_SECRET_KEY_A', passphrase: 'OKX_PASSPHRASE_A', env: 'OKX_ENV' });
    expect(findStrategy(c, 'DEMO_OPEN')).toMatchObject({ openSettings: true, unmanagedSecrets: [] });
    expect(findStrategy(c, 'DEMO_BROWSER')!.unsupported).toMatch(/browser/);
  });

  it.each([
    ['another format', (c: any) => void (c.format = 2), /format/],
    ['no version', (c: any) => void delete c.version, /version/],
    ['a lower-case strategy id', (c: any) => void (c.strategies[0].id = 'demo'), /id/],
    ['the same strategy twice', (c: any) => void c.strategies.push(c.strategies[0]), /listed twice/],
    ['an unknown kind', (c: any) => void (c.strategies[0].kind = 'fast'), /kind/],
    ['a setting that is not a variable name', (c: any) => void (c.strategies[0].settings[0].name = 'coin name'), /not a variable name/],
    ['a setting listed twice', (c: any) => void c.strategies[0].settings.push({ name: 'COIN' }), /COIN listed twice/],
    ['a setting that is also a credential', (c: any) => void c.strategies[0].settings.push({ name: 'OKX_SECRET_KEY' }), /also a credential/],
    ['an account slot with spaces', (c: any) => void (c.strategies[0].accounts[0].slot = 'my okx'), /slot/],
    ['an account without variables', (c: any) => void (c.strategies[0].accounts[0].env = {}), /empty/],
    ['a credential key that is not a name', (c: any) => void (c.strategies[0].accounts[0].env = { 'api-key': 'X' }), /not a credential key/],
    ['an unknown setting type', (c: any) => void (c.strategies[0].settings[0].type = 'date'), /unknown type/],
  ])('rejects %s', (_what, patch, message) => {
    expect(() => parse(patch)).toThrow(message);
  });

  it('refuses names that change how a process starts, as a setting or as the destination of a credential', () => {
    for (const name of ['NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PATH', 'HOME', 'TOOLKIT_HOME', 'TRADING_TYPE', 'AUTO_UPDATE', 'PORT', 'ELECTRON_RUN_AS_NODE']) {
      expect(isReservedVariable(name)).toBe(true);
      expect(() => parse((c) => void c.strategies[0].settings.push({ name }))).toThrow(/reserved/);
      expect(() => parse((c) => void (c.strategies[0].accounts[0].env.secretKey = name))).toThrow(/reserved/);
    }
    expect(isReservedVariable('TRADING_MARGIN')).toBe(false);
  });
});

describe('strategy catalog: finding a strategy', () => {
  const c = parse();
  const ids = (filter: Parameters<typeof searchStrategies>[1]) => searchStrategies(c, filter).map((s) => s.id);

  it('matches every word against the name, closest name first', () => {
    expect(ids({ query: 'grid' })).toEqual(['DEMO_GRID', 'DEMO_GRID_SIMULATOR', 'DEMO_GRID_V2']);
    expect(ids({ query: 'demo grid v2' })).toEqual(['DEMO_GRID_V2']);
    expect(ids({ query: 'gri sim' })).toEqual(['DEMO_GRID_SIMULATOR']); // prefixes
    expect(ids({ query: 'nothing like this' })).toEqual([]);
  });

  it('"v1" means the one without a version suffix', () => {
    expect(ids({ query: 'grid v1' })).toEqual(['DEMO_GRID', 'DEMO_GRID_SIMULATOR']);
  });

  it('filters by exchange, also as a word of the query', () => {
    expect(ids({ exchange: 'bybit' })).toEqual(['DEMO_CROSS']);
    expect(ids({ query: 'bybit' })).toEqual(['DEMO_CROSS']);
    expect(ids({ exchange: 'okx', query: 'hedge' })).toEqual(['DEMO_HEDGE']);
    expect(ids({ exchange: 'upbit' })).toEqual([]);
  });

  it('normalises how an id is written', () => {
    expect(normalizeStrategyId(' demo grid-v2 ')).toBe('DEMO_GRID_V2');
    expect(findStrategy(c, 'demo grid v2')?.id).toBe('DEMO_GRID_V2');
    expect(findStrategy(c, 'DEMO_GRID_V3')).toBeUndefined();
  });
});
