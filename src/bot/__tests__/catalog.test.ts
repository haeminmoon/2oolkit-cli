import { describe, expect, it } from 'vitest';
import { EXCHANGES } from '../../exchanges/registry';
import { credentialDestinationProblem, environmentNotDelivered, findStrategy, isAccountVariable, isReservedVariable, normalizeStrategyId, parseCatalog, runtimeExchanges, runtimeSlot, searchStrategies, strategyWithoutCatalog } from '../catalog';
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

  it('also refuses names that redirect traffic, configure a shell or an interpreter, or are what Windows calls its own — in any case', () => {
    for (const name of ['HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'BASH_ENV', 'PROMPT_COMMAND', 'PYTHONPATH', 'PYTHONSTARTUP', 'GIT_SSH_COMMAND', 'JAVA_TOOL_OPTIONS', 'PERL5OPT', 'RUBYOPT', 'COMSPEC', 'SYSTEMROOT', 'USERPROFILE', 'APPDATA', 'PATHEXT']) {
      expect(isReservedVariable(name), name).toBe(true);
      expect(() => parse((c) => void c.strategies[0].settings.push({ name })), name).toThrow(/reserved/);
      expect(() => parse((c) => void (c.strategies[0].accounts[0].env.secretKey = name)), name).toThrow(/reserved/);
    }
    // Windows does not tell Path from PATH: other letters do not get around the list
    for (const name of ['Path', 'path', 'ComSpec', 'node_options', 'Https_Proxy', 'SystemRoot']) expect(isReservedVariable(name), name).toBe(true);
    for (const name of ['COIN', 'PROXY_SYMBOL', 'GRID_PATH_COUNT', 'LANG_PAIR', 'OKX_ENV']) expect(isReservedVariable(name), name).toBe(false);
  });

  it('refuses a setting whose name says it holds a secret: settings are stored and shown in plain text', () => {
    for (const name of ['MY_APIKEY', 'OKX_API_KEY_2', 'WALLET_SEED_PHRASE', 'SESSION_COOKIE', 'BOT_TOKEN', 'ADMIN_PASSWORD', 'SIGNING_KEY', 'WALLET_PRIVATE', 'LOGIN_CREDENTIAL']) {
      expect(() => parse((c) => void c.strategies[0].settings.push({ name })), name).toThrow(/looks like a secret/);
    }
    // the wide net holds for a list too: a list cannot make a key a setting by naming it one
    for (const name of ['WALLET_PK', 'HL_SEED', 'ETH_KEY', 'JWT', 'DISCORD_WEBHOOK_URL', 'RPC_URL', 'SIGNER', 'KEY_LEVEL', 'TRADE_PIN']) {
      expect(() => parse((c) => void c.strategies[0].settings.push({ name })), name).toThrow(/looks like a secret/);
    }
    // a token is also a coin
    for (const name of ['TOKEN_SYMBOL', 'BASE_TOKEN', 'MONKEY_GRID', 'SKEW', 'PASSIVE_ORDERS']) expect(() => parse((c) => void c.strategies[0].settings.push({ name })), name).not.toThrow();
  });

  it('refuses text a terminal or a reader would act on instead of showing', () => {
    // built from character codes: escape, a line break, a C1 control, a line separator, a right-to-left override
    for (const code of [0x1b, 0x0a, 0x0d, 0x07, 0x9b, 0x2028, 0x202e]) {
      const text = `harmless${String.fromCharCode(code)}text`;
      expect(() => parse((c) => void (c.strategies[0].title = text)), `title ${code}`).toThrow(/expected text/);
      expect(() => parse((c) => void (c.strategies[0].description = text)), `description ${code}`).toThrow(/expected text/);
      expect(() => parse((c) => void (c.strategies[0].settings[0].description = text)), `setting ${code}`).toThrow(/expected text/);
    }
    expect(() => parse((c) => void (c.strategies[0].description = 'Grid between two prices — 한국어 설명도 됩니다.'))).not.toThrow();
    // what a strategy's own sample adds — a caution, and a value people start from — is held to the same
    for (const code of [0x1b, 0x07, 0x9b, 0x202e]) {
      const text = `x${String.fromCharCode(code)}y`;
      expect(() => parse((c) => void ((c.strategies[0] as { caution?: string }).caution = text)), `caution ${code}`).toThrow(/expected text/);
      expect(() => parse((c) => void ((c.strategies[0].settings[0] as { example?: string }).example = text)), `example ${code}`).toThrow(/expected text/);
    }
    expect(() => parse((c) => void ((c.strategies[0].settings[0] as { example?: string }).example = 'x'.repeat(201)))).toThrow(/expected text/);
    expect(() => parse((c) => void ((c.strategies[0].settings[0] as { example?: unknown }).example = 5))).toThrow(/expected text/);
    const kept = parse((c) => {
      (c.strategies[0] as { caution?: string }).caution = 'Give it an account of its own.';
      (c.strategies[0].settings[0] as { example?: string }).example = 'ETH';
    });
    expect(kept.strategies[0].caution).toBe('Give it an account of its own.');
    expect(kept.strategies[0].settings[0].example).toBe('ETH');
  });

  it('a credential is delivered only in a variable of its own exchange, and a secret only in one whose name says so', () => {
    const okx = { key: 'secretKey', env: 'OKX_SECRET_KEY', secret: true };
    expect(credentialDestinationProblem('okx', okx, 'OKX_SECRET_KEY')).toBeUndefined();
    expect(credentialDestinationProblem('okx', okx, 'OKX_SECRET_KEY_B')).toBeUndefined();
    expect(credentialDestinationProblem('okx', okx, 'BYBIT_SECRET_KEY')).toMatch(/only be delivered in a variable named OKX_/);
    expect(credentialDestinationProblem('okx', okx, 'ALIAS')).toMatch(/only be delivered in a variable named OKX_/);
    expect(credentialDestinationProblem('okx', okx, 'OKX_DISPLAY_NAME')).toMatch(/is a secret/);
    expect(credentialDestinationProblem('okx', okx, 'OKX_ENV')).toMatch(/is a secret/);
    // a plain setting of the account may go to any variable of the exchange
    expect(credentialDestinationProblem('okx', { key: 'env', env: 'OKX_ENV' }, 'OKX_ENV')).toBeUndefined();
    expect(credentialDestinationProblem('okx', { key: 'env', env: 'OKX_ENV' }, 'TRADING_ENV')).toMatch(/only be delivered/);
    // the one exchange whose runtime variables use a short prefix
    expect(credentialDestinationProblem('hyperliquid', { key: 'privateKey', env: 'HYPERLIQUID_PRIVATE_KEY', secret: true }, 'HL_WALLET_PRIVATE_KEY')).toBeUndefined();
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
    expect(ids({ exchange: 'bybit' })).toEqual(['DEMO_CROSS', 'DEMO_MULTI']);
    expect(ids({ query: 'bybit' })).toEqual(['DEMO_CROSS', 'DEMO_MULTI']);
    expect(ids({ exchange: 'okx', query: 'hedge' })).toEqual(['DEMO_HEDGE']);
    expect(ids({ exchange: 'upbit' })).toEqual([]);
  });

  it('normalises how an id is written', () => {
    expect(normalizeStrategyId(' demo grid-v2 ')).toBe('DEMO_GRID_V2');
    expect(findStrategy(c, 'demo grid v2')?.id).toBe('DEMO_GRID_V2');
    expect(findStrategy(c, 'DEMO_GRID_V3')).toBeUndefined();
  });
});

describe('a bot without a catalog: the account variables the runtime reads are built in', () => {
  it('names the runtime’s own variables, which differ from the CLI’s for three exchanges', () => {
    expect(runtimeSlot('bithumb').env).toEqual({ accessKey: 'BITHUMB_CONNECT_KEY', secretKey: 'BITHUMB_SECRET_KEY' });
    expect(runtimeSlot('hyperliquid').env).toEqual({ privateKey: 'HL_WALLET_PRIVATE_KEY', walletAddress: 'HL_WALLET_ADDRESS' });
    expect(runtimeSlot('kiwoom').env).toEqual({ appKey: 'KIWOOM_APP_KEY', secretKey: 'KIWOOM_SECRET_KEY' });
    expect(runtimeSlot('bybit')).toEqual({ slot: 'bybit', exchange: 'bybit', env: { apiKey: 'BYBIT_API_KEY', secretKey: 'BYBIT_SECRET_KEY', testnet: 'BYBIT_TESTNET' } });
  });

  it('two accounts of one exchange get _A and _B; the environment setting is one for both', () => {
    expect(runtimeSlot('grvt-a').env).toEqual({ apiKey: 'GRVT_API_KEY_A', apiSecret: 'GRVT_SECRET_KEY_A', env: 'GRVT_ENV', subAccountId: 'GRVT_SUB_ACCOUNT_ID_A' });
    expect(runtimeSlot('grvt-b').env).toMatchObject({ apiKey: 'GRVT_API_KEY_B', env: 'GRVT_ENV' });
    expect(runtimeSlot('grvt-b').exchange).toBe('grvt');
  });

  it('refuses a slot the runtime reads no account for, and a name that is no strategy name', () => {
    for (const slot of ['upbit', 'binance', 'grvt-c', 'grvt-ab', 'GRVT', 'bithumb-', '../x', '']) expect(() => runtimeSlot(slot), slot).toThrow(/is not an account the bot program reads/);
    expect(runtimeExchanges()).toEqual(['arcus', 'backpack', 'bithumb', 'bybit', 'flipster', 'grvt', 'hyperliquid', 'kiwoom', 'lighter', 'okx', 'pacifica', 'qfex']);
    // OKX and Lighter (runtime 1.2): the keys, and nothing that says which environment — the runtime's own switches
    // take other values than this program's settings, so an account for a demo or test environment is refused instead
    expect(runtimeSlot('okx').env).toEqual({ apiKey: 'OKX_API_KEY', secretKey: 'OKX_SECRET_KEY', passphrase: 'OKX_PASSPHRASE' });
    expect(runtimeSlot('lighter').env).toEqual({ apiPrivateKey: 'LIGHTER_API_PRIVATE_KEY', accountIndex: 'LIGHTER_ACCOUNT_INDEX', apiKeyIndex: 'LIGHTER_API_KEY_INDEX' });
    const okx = EXCHANGES.find((e) => e.id === 'okx')!.credentials;
    const lighter = EXCHANGES.find((e) => e.id === 'lighter')!.credentials;
    expect(environmentNotDelivered(okx, runtimeSlot('okx'), { env: 'demo' })).toBe('env=demo');
    expect(environmentNotDelivered(okx, runtimeSlot('okx'), { env: 'live' })).toBeUndefined();
    expect(environmentNotDelivered(lighter, runtimeSlot('lighter'), { env: 'testnet' })).toBe('env=testnet');
    expect(environmentNotDelivered(lighter, runtimeSlot('lighter'), {})).toBeUndefined();
    for (const id of ['bad id!', '1ABC', 'x', 'A'.repeat(70), '$(reboot)']) expect(() => strategyWithoutCatalog(id, []), id).toThrow(/is not a strategy name/);
  });

  it('a strategy without a catalog entry: the name as given, the accounts that were named, open settings', () => {
    const s = strategyWithoutCatalog('demo grid v2', ['grvt-b', 'bithumb', 'grvt-a', 'bithumb']);
    expect(s).toMatchObject({ id: 'DEMO_GRID_V2', kind: 'trading', exchanges: ['bithumb', 'grvt'], settings: [], openSettings: true });
    expect(s.accounts.map((a) => a.slot)).toEqual(['bithumb', 'grvt-a', 'grvt-b']);
    expect(strategyWithoutCatalog('DEMO_WATCH', []).accounts).toEqual([]);
  });

  it('every built-in variable passes the rules a catalog is held to, for the exchange as this CLI knows it', () => {
    for (const exchange of runtimeExchanges()) {
      const module = EXCHANGES.find((e) => e.id === exchange)!;
      expect(module, exchange).toBeDefined();
      for (const slot of [exchange, `${exchange}-a`, `${exchange}-b`]) {
        for (const [key, variable] of Object.entries(runtimeSlot(slot).env)) {
          const spec = module.credentials.find((c) => c.key === key);
          expect(spec, `${exchange}.${key}`).toBeDefined();
          expect(credentialDestinationProblem(exchange, spec!, variable), `${exchange}.${key} → ${variable}`).toBeUndefined();
          expect(isReservedVariable(variable), variable).toBe(false);
          expect(isAccountVariable(variable), variable).toBe(true);
        }
      }
      // every required key of the exchange is among what the runtime is given
      for (const spec of module.credentials.filter((c) => c.required)) expect(Object.keys(runtimeSlot(exchange).env), `${exchange}.${spec.key}`).toContain(spec.key);
    }
    for (const name of ['COIN', 'TRADING_MARGIN', 'LEVERAGE', 'GRID_COUNT', 'BYBIT_SYMBOL', 'HL_COIN']) expect(isAccountVariable(name), name).toBe(false);
    for (const name of ['BYBIT_API_KEY', 'bybit_secret_key', 'GRVT_API_KEY_B', 'HL_WALLET_PRIVATE_KEY', 'BITHUMB_CONNECT_KEY']) expect(isAccountVariable(name), name).toBe(true);
  });

  it('an account set for a test environment must be able to say so to the runtime', () => {
    const specs = [{ key: 'env', default: 'mainnet' }, { key: 'testnet' }, { key: 'apiKey' }];
    const slot = (env: Record<string, string>) => ({ slot: 'x', exchange: 'x', env });
    // the slot carries no variable for the setting: it would be lost
    expect(environmentNotDelivered(specs, slot({ apiKey: 'X_API_KEY' }), { env: 'testnet' })).toBe('env=testnet');
    expect(environmentNotDelivered(specs, slot({ apiKey: 'X_API_KEY', testnet: 'X_TESTNET' }), { env: 'testnet' })).toBe('env=testnet');
    expect(environmentNotDelivered(specs, slot({ apiKey: 'X_API_KEY' }), { testnet: 'true' })).toBe('testnet=true');
    // delivered, or not set, or set to the real environment
    expect(environmentNotDelivered(specs, slot({ env: 'X_ENV', testnet: 'X_TESTNET' }), { env: 'testnet', testnet: 'true' })).toBeUndefined();
    for (const values of [{}, { env: 'mainnet' }, { env: '' }, { testnet: 'false' }, { testnet: '0' }, { testnet: 'off' }, { apiKey: 'testnet' }]) expect(environmentNotDelivered(specs, slot({ apiKey: 'X_API_KEY' }), values), JSON.stringify(values)).toBeUndefined();
  });
});
