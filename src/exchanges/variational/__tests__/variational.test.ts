import Decimal from 'decimal.js';
import { createHash } from 'crypto';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { buildPlaceOrderBody, priceMeetsPrecision, requestTarget, VariationalClient } from '../client';
import { orderParamsFromFlags, parseClientOrderId, parseOmniDecimal, parseSlippage, type OrderFlags } from '../commands';
import { canonicalString, derivePublicKey, parseSeed, privateKeyFromSeed, signCanonical } from '../signing';
import { estimateQuote, findListing, fundingRow, listingRow, platformSummary, quoteRows, quoteSpread, quoteSpreads, suggestTickers } from '../stats';
import type { PlatformStats } from '../types';

// Official offline vector: https://docs.variational.io/api-specification/authentication
const SEED = '0x3333333333333333333333333333333333333333333333333333333333333333';
const PUBLIC_KEY = '0x17cb79fb2b4120f2b1ec65e4198d6e08b28e813feb01e4a400839b85e18080ce';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function verifyWithNacl(canonical: string, signatureHex: string, publicKeyHex: string): boolean {
  return nacl.sign.detached.verify(
    Buffer.from(canonical, 'utf8'),
    Buffer.from(signatureHex.slice(2), 'hex'),
    Buffer.from(publicKeyHex.slice(2), 'hex'),
  );
}

describe('variational signing (official vectors)', () => {
  it('derives the documented public key from the seed (cross-checked with tweetnacl)', () => {
    expect(derivePublicKey(SEED)).toBe(PUBLIC_KEY);
    const kp = nacl.sign.keyPair.fromSeed(parseSeed(SEED));
    expect('0x' + Buffer.from(kp.publicKey).toString('hex')).toBe(PUBLIC_KEY);
  });

  it('builds the seven-line canonical string with no trailing newline', () => {
    const c = canonicalString({ environment: 'test', publicKey: PUBLIC_KEY, timestampMs: 1790000000123, method: 'get', pathAndQuery: '/v1/orders?limit=10&symbol=BTC-PERP' });
    expect(c).toBe(['variational-omni-api/v1', 'test', PUBLIC_KEY, '1790000000123', 'GET', '/v1/orders?limit=10&symbol=BTC-PERP', EMPTY_SHA256].join('\n'));
  });

  it('matches the spec vector (environment "test")', () => {
    const c = canonicalString({ environment: 'test', publicKey: PUBLIC_KEY, timestampMs: 1790000000123, method: 'GET', pathAndQuery: '/v1/orders?limit=10&symbol=BTC-PERP' });
    expect(signCanonical(c, privateKeyFromSeed(parseSeed(SEED)))).toBe(
      '0x9f0fd3388c95fcd9ee6e581a03a4757fbd4aeec8cb103731b98e9800e5f9e73ae9c35db7ce6d8df1918a6a3257dd308999f3c695af1670b7d21372b7bf3b600b',
    );
  });

  it('matches the worked example (environment "testnet")', () => {
    const c = canonicalString({ environment: 'testnet', publicKey: PUBLIC_KEY, timestampMs: 1790000000123, method: 'GET', pathAndQuery: '/v1/orders?limit=10&symbol=BTC-PERP' });
    expect(signCanonical(c, privateKeyFromSeed(parseSeed(SEED)))).toBe(
      '0x220cd5edab6547e74fb79110fe4c2fcd9a6cbd014ce96874d5c527d3d2a51010d3712df3af73ec76d7223b8a8c16567613b6f658d3db2dfeed75d79d2d5f790f',
    );
  });

  it('accepts a seed without 0x and a 64-byte seed||public secret key', () => {
    expect(parseSeed(SEED.slice(2))).toEqual(parseSeed(SEED));
    expect(parseSeed(SEED + PUBLIC_KEY.slice(2))).toEqual(parseSeed(SEED));
    expect(() => parseSeed('0x1234')).toThrow(/32-byte/);
  });
});

// ─── Client transport (fetch mocked; nothing leaves the process) ─────────

type Call = { url: string; init: RequestInit };

function mockFetch(responses: Array<{ status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...r.headers } });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const header = (c: Call, name: string) => (c.init.headers as Record<string, string>)[name];

/** Re-derive the canonical string from what was actually sent and verify the signature independently. */
function verifySent(c: Call, env: string) {
  const u = new URL(c.url);
  const pathAndQuery = c.url.slice(u.origin.length);
  const canonical = canonicalString({
    environment: env,
    publicKey: header(c, 'x-variational-key'),
    timestampMs: header(c, 'x-request-timestamp-ms'),
    method: c.init.method as string,
    pathAndQuery,
    body: (c.init.body as string | undefined) ?? '',
  });
  return verifyWithNacl(canonical, header(c, 'x-variational-signature'), header(c, 'x-variational-key'));
}

describe('variational client requests', () => {
  afterEach(() => vi.unstubAllGlobals());
  const client = (opts = {}) => new VariationalClient({ apiSecret: SEED }, { env: 'testnet', ...opts });

  it('signs GETs over the exact path and query sent, on the env host', async () => {
    const calls = mockFetch([{ body: { results: [] }, headers: { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '57', 'x-ratelimit-reset': '1796377500' } }]);
    const c = client();
    await c.listOrders({ clientOrderId: 'my-bot:0001' });
    expect(calls[0].url).toBe('https://api.omni.testnet.variational.io/v1/orders?client_order_id=my-bot%3A0001');
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.body).toBeUndefined();
    expect(header(calls[0], 'x-variational-key')).toBe(PUBLIC_KEY);
    expect(header(calls[0], 'x-request-timestamp-ms')).toMatch(/^\d{13}$/);
    expect(header(calls[0], 'x-variational-signature')).toMatch(/^0x[0-9a-f]{128}$/);
    expect(verifySent(calls[0], 'testnet')).toBe(true);
    expect(verifySent(calls[0], 'mainnet')).toBe(false);
    expect(c.rateLimit).toEqual({ limit: 60, remaining: 57, reset: 1796377500 });
  });

  it('maps every documented route', async () => {
    const calls = mockFetch([{ body: {} }]);
    const c = client();
    await c.getStatus();
    await c.getOpenApiDocument();
    await c.listInstruments();
    await c.getInstrument('btc-perp');
    await c.listTickers();
    await c.getTicker('BTC-PERP');
    await c.getAccount();
    await c.listPositions();
    await c.getPosition('ETH-PERP');
    await c.getOrder('0b5c6a7e-1111-4222-8333-944445555666');
    await c.listOrderHistory({ symbol: 'BTC-PERP', start: 1, end: 2, limit: 500, cursor: 'abc' });
    await c.listFills({ limit: 10 });
    await c.cancelOrder({ orderId: '0b5c6a7e-1111-4222-8333-944445555666' });
    await c.cancelAllOrders({ all: true });
    await c.cancelAllOrders({ symbol: 'BTC-PERP' });
    const base = 'https://api.omni.testnet.variational.io';
    expect(calls.map((x) => `${x.init.method} ${x.url.slice(base.length)}`)).toEqual([
      'GET /v1/status',
      'GET /v1/openapi.json',
      'GET /v1/instruments',
      'GET /v1/instruments/btc-perp',
      'GET /v1/tickers',
      'GET /v1/tickers/BTC-PERP',
      'GET /v1/account',
      'GET /v1/positions',
      'GET /v1/positions/ETH-PERP',
      'GET /v1/orders/0b5c6a7e-1111-4222-8333-944445555666',
      'GET /v1/orders/history?symbol=BTC-PERP&start=1&end=2&limit=500&cursor=abc',
      'GET /v1/fills?limit=10',
      'DELETE /v1/orders?order_id=0b5c6a7e-1111-4222-8333-944445555666',
      'DELETE /v1/orders/batch?all=true',
      'DELETE /v1/orders/batch?symbol=BTC-PERP',
    ]);
    for (const call of calls) expect(verifySent(call, 'testnet')).toBe(true);
  });

  it('signs the SHA-256 of the exact JSON body bytes it sends', async () => {
    const calls = mockFetch([{ status: 202, body: { placed: [] } }]);
    await client().placeOrder({ type: 'market', symbol: 'BTC-PERP', side: 'buy', size: '0.001', maxSlippage: '0.01', clientOrderId: 'bot-1' });
    const sent = calls[0].init.body as string;
    expect(JSON.parse(sent)).toEqual({ type: 'market', symbol: 'BTC-PERP', side: 'buy', client_order_id: 'bot-1', size: '0.001', max_slippage: '0.01' });
    expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(verifySent(calls[0], 'testnet')).toBe(true);
    expect(createHash('sha256').update(sent).digest('hex')).toHaveLength(64);
  });

  it('passes a native body through untouched', async () => {
    const calls = mockFetch([{ status: 202, body: { placed: [] } }]);
    const body = { type: 'stop_loss' as const, symbol: 'BTC-PERP', side: 'sell' as const, size: 'position', trigger_price: '45000', trigger_by: 'mark' as const, max_slippage: null };
    await client().placeOrder(body);
    expect(calls[0].init.body).toBe(JSON.stringify(body));
  });

  it('uses mainnet by default and signs with "mainnet"', async () => {
    const calls = mockFetch([{ body: { status: 'ok' } }]);
    await new VariationalClient({ apiSecret: SEED }).getStatus();
    expect(calls[0].url).toBe('https://api.omni.variational.io/v1/status');
    expect(verifySent(calls[0], 'mainnet')).toBe(true);
  });

  it('turns error bodies into ExchangeError with the stable error_code', async () => {
    mockFetch([{ status: 422, body: { error_code: 'validation_failed', error_message: 'invalid fields', error_fields: [{ field: 'size', code: 'invalid_decimal' }], request_id: 'r1' } }]);
    const err = (await client().getAccount().catch((e) => e)) as ExchangeError;
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('validation_failed');
    expect(err.message).toContain('size: invalid_decimal');
    expect((err.data as { request_id: string }).request_id).toBe('r1');
  });

  it('re-signs once with the server clock on timestamp_out_of_window', async () => {
    const serverTime = Date.now() + 60_000;
    const calls = mockFetch([
      { status: 401, body: { error_code: 'timestamp_out_of_window', error_message: 'stale', server_time_ms: serverTime } },
      { body: { status: 'ok' } },
    ]);
    const c = client();
    await expect(c.getStatus()).resolves.toEqual({ status: 'ok' });
    expect(calls).toHaveLength(2);
    expect(Number(header(calls[1], 'x-request-timestamp-ms'))).toBeGreaterThanOrEqual(serverTime - 1000);
    expect(c.timeOffsetMs).toBeGreaterThan(50_000);
    expect(verifySent(calls[1], 'testnet')).toBe(true);
  });

  it('does not retry other refusals', async () => {
    const calls = mockFetch([{ status: 429, body: { error_code: 'rate_limited', error_message: 'rate limit exceeded', retry_after_ms: 1500 } }]);
    const err = (await client().listTickers().catch((e) => e)) as ExchangeError;
    expect(err.code).toBe('rate_limited');
    expect(err.message).toContain('retry after 1500 ms');
    expect((err as ExchangeError & { retryAfter?: number }).retryAfter).toBe(2); // CLI hint: "Rate limited — retry after 2s"
    expect(calls).toHaveLength(1);
  });

  it('sends unsigned requests when asked (raw without --private)', async () => {
    const calls = mockFetch([{ status: 401, body: { error_code: 'missing_credentials', error_message: 'x' } }]);
    const err = (await new VariationalClient({}, { env: 'testnet' }).request('GET', '/v1/status', { signed: false }).catch((e) => e)) as ExchangeError;
    expect(err.code).toBe('missing_credentials');
    expect(header(calls[0], 'x-variational-key')).toBeUndefined();
  });

  it('checks a configured apiKey against the seed and requires apiSecret to sign', () => {
    expect(new VariationalClient({ apiSecret: SEED, apiKey: PUBLIC_KEY.toUpperCase().replace('0X', '0x') }).publicKey()).toBe(PUBLIC_KEY.toUpperCase().replace('0X', '0x'));
    expect(() => new VariationalClient({ apiSecret: SEED, apiKey: '0x' + '00'.repeat(32) }).publicKey()).toThrow(/does not match/);
    expect(() => new VariationalClient({}).prepare('GET', '/v1/account')).toThrow(/apiSecret/);
  });

  it('validates cancel selectors locally', () => {
    const c = client();
    expect(() => c.cancelOrder({})).toThrow(/exactly one/);
    expect(() => c.cancelOrder({ orderId: 'a', clientOrderId: 'b' })).toThrow(/exactly one/);
    expect(() => c.cancelAllOrders({ all: true, symbol: 'BTC-PERP' })).toThrow(/exactly one/);
  });

  it('reproduces the documented worked example through the whole request builder (testnet, query from an object)', () => {
    // https://docs.variational.io/api-documentation/examples — "A worked example"
    const req = client().prepare('GET', '/v1/orders', { query: { limit: 10, symbol: 'BTC-PERP' } }, 1790000000123);
    expect(req.url).toBe('https://api.omni.testnet.variational.io/v1/orders?limit=10&symbol=BTC-PERP');
    expect(req.body).toBeUndefined();
    expect(req.headers).toEqual({
      'x-variational-key': PUBLIC_KEY,
      'x-request-timestamp-ms': '1790000000123',
      'x-variational-signature':
        '0x220cd5edab6547e74fb79110fe4c2fcd9a6cbd014ce96874d5c527d3d2a51010d3712df3af73ec76d7223b8a8c16567613b6f658d3db2dfeed75d79d2d5f790f',
    });
  });

  it('signs the request target exactly as fetch serialises it (raw paths with unsafe characters)', async () => {
    expect(requestTarget('/v1/tickers/BTC PERP')).toBe('/v1/tickers/BTC%20PERP');
    expect(requestTarget('v1/./x/../status')).toBe('/v1/status');
    expect(requestTarget('//evil.example/v1/status')).toBe('/evil.example/v1/status');
    expect(requestTarget('/v1/status?')).toBe('/v1/status');
    expect(requestTarget('/v1/orders?symbol=BTC-PERP', 'client_order_id=a')).toBe('/v1/orders?symbol=BTC-PERP&client_order_id=a');
    expect(requestTarget('/v1/orders', "symbol=it's")).toBe('/v1/orders?symbol=it%27s');
    expect(requestTarget('/v1/orders#frag')).toBe('/v1/orders');
    const calls = mockFetch([{ body: {} }]);
    await client().request('GET', '/v1/tickers/BTC PERP');
    await client().request('GET', '/v1/orders', { query: "symbol=it's" });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.omni.testnet.variational.io/v1/tickers/BTC%20PERP',
      'https://api.omni.testnet.variational.io/v1/orders?symbol=it%27s',
    ]);
    // what fetch puts on the request line is pathname + search of the parsed URL — and that is what was signed
    for (const c of calls) {
      const u = new URL(c.url);
      expect(u.pathname + u.search).toBe(c.url.slice(u.origin.length));
      expect(verifySent(c, 'testnet')).toBe(true);
    }
  });

  it('keeps the HTTP status on ExchangeError and the rate-limit budget from refusals', async () => {
    mockFetch([
      {
        status: 401,
        body: { error_code: 'unknown_key', error_message: 'no API key has this id in this environment', request_id: 'r' },
        headers: { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '12', 'x-ratelimit-reset': '1796416080' },
      },
    ]);
    const c = client();
    const err = (await c.getStatus().catch((e) => e)) as ExchangeError;
    expect(err.code).toBe('unknown_key');
    expect(err.status).toBe(401);
    expect(c.rateLimit).toEqual({ limit: 60, remaining: 12, reset: 1796416080 });
  });

  it('maps the mainnet edge refusal ip_not_allowed (body without request_id, seen live)', async () => {
    mockFetch([{ status: 403, body: { error_code: 'ip_not_allowed', error_message: 'This address is not on the beta allowlist.' } }]);
    const err = (await new VariationalClient({ apiSecret: SEED }).getAccount().catch((e) => e)) as ExchangeError;
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('ip_not_allowed');
    expect(err.status).toBe(403);
  });

  it('refuses combined listOrders filters locally (the API answers invalid_query)', () => {
    expect(() => client().listOrders({ symbol: 'BTC-PERP', clientOrderId: 'a' })).toThrow(/cannot be combined/);
  });

  it('maps the stats host 429 body', async () => {
    mockFetch([{ status: 429, body: { retry_after_seconds: 3 } }]);
    const err = (await client().getStats().catch((e) => e)) as ExchangeError;
    expect(err.code).toBe('rate_limited');
  });
});

// ─── Order body builder ──────────────────────────────────────────────────

describe('buildPlaceOrderBody', () => {
  it('builds the documented limit example with an attached stop-loss', () => {
    // https://docs.variational.io/api-documentation/usage — "Order format for POST /v1/orders"
    expect(
      buildPlaceOrderBody({
        type: 'limit',
        symbol: 'BTC-PERP',
        side: 'buy',
        size: '1',
        price: '10000',
        triggerBy: 'mark',
        maxSlippage: '0.01',
        clientOrderId: 'my-bot:0001',
        stopLoss: { triggerPrice: '1000', triggerBy: 'mark', maxSlippage: null },
      }),
    ).toEqual({
      type: 'limit',
      symbol: 'BTC-PERP',
      side: 'buy',
      size: '1',
      price: '10000',
      trigger_by: 'mark',
      max_slippage: '0.01',
      client_order_id: 'my-bot:0001',
      stop_loss: { trigger_price: '1000', trigger_by: 'mark', max_slippage: null },
    });
  });

  it('builds standalone take-profit / stop-loss without reduce_only, size may be "position"', () => {
    expect(buildPlaceOrderBody({ type: 'take_profit', symbol: 'ETH-PERP', side: 'sell', size: 'position', triggerPrice: '2000', triggerBy: 'quote', maxSlippage: null })).toEqual({
      type: 'take_profit',
      symbol: 'ETH-PERP',
      side: 'sell',
      size: 'position',
      trigger_price: '2000',
      trigger_by: 'quote',
      max_slippage: null,
    });
  });

  it('keeps reduce_only and child size on market orders', () => {
    const body = buildPlaceOrderBody({
      type: 'market',
      symbol: 'BTC-PERP',
      side: 'sell',
      size: '0.5',
      maxSlippage: '0.02',
      reduceOnly: true,
      takeProfit: { triggerPrice: '40000', triggerBy: 'mark', maxSlippage: '0.02', size: 'position' },
    });
    expect(body).toMatchObject({ reduce_only: true, take_profit: { size: 'position' } });
    expect(body).not.toHaveProperty('trigger_by');
  });

  it('refuses fields the type does not accept instead of dropping them', () => {
    const base = { symbol: 'BTC-PERP', side: 'buy' as const, size: '1', maxSlippage: '0.01' };
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', price: '1' })).toThrow(/price is not accepted/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', maxSlippage: null })).toThrow(/may not be null/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'limit', price: '1' })).toThrow(/triggerBy is required/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'stop_loss', triggerPrice: '1', triggerBy: 'mark', reduceOnly: true })).toThrow(/always reduce-only/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', size: '1e-3' })).toThrow(/plain decimal/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', size: '0.0000000000001' })).toThrow(/12 decimals/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', maxSlippage: '0' })).toThrow(/> 0 and <= 1/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', clientOrderId: 'has space' })).toThrow(/clientOrderId/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', size: 'position' })).toThrow(/plain decimal/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'market', size: '0' })).toThrow(/size must be positive/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'stop_loss', size: '0.000', triggerPrice: '1', triggerBy: 'mark' })).toThrow(/size must be positive/);
    expect(() => buildPlaceOrderBody({ ...base, type: 'limit', price: '1', triggerBy: 'mark', maxSlippage: '1.5' })).toThrow(/> 0 and <= 1/);
    expect(() =>
      buildPlaceOrderBody({ ...base, type: 'market', takeProfit: { triggerPrice: '1', triggerBy: 'mark', maxSlippage: undefined as unknown as null } }),
    ).toThrow(/takeProfit.maxSlippage is required/);
  });
});

describe('priceMeetsPrecision (doc table: min 2 decimals, 4 decimal-only, 6 significant)', () => {
  const p = { min_decimal_figures: 2, max_decimal_only_figures: 4, max_significant_figures: 6 };
  it.each([
    ['123456.78', true],
    ['123.456', true],
    ['123.4567', false],
    ['0.001234', true],
    ['0.0012345', false],
    ['123.4560000', true],
    ['abc', false],
  ])('%s → %s', (price, ok) => expect(priceMeetsPrecision(price, p)).toBe(ok));
});

// ─── CLI flag mapping ────────────────────────────────────────────────────

describe('order flags → params', () => {
  const base: OrderFlags = { symbol: 'BTC-PERP', side: 'buy', type: 'market', qty: '0.001', maxSlippage: '0.01' };
  const gen = () => 'generated-id';

  it('market: no trigger_by, generated client id, children inherit trigger-by and slippage', () => {
    const p = orderParamsFromFlags({ ...base, tp: '60000', sl: '45000', slSize: 'position' }, gen);
    expect(p).toMatchObject({ type: 'market', triggerBy: undefined, clientOrderId: 'generated-id', maxSlippage: '0.01' });
    expect(p.takeProfit).toEqual({ triggerPrice: '60000', triggerBy: 'mark', maxSlippage: '0.01', size: undefined });
    expect(p.stopLoss).toMatchObject({ size: 'position' });
  });

  it('limit: --trigger-by is required (the API requires trigger_by), none → null, child overrides win', () => {
    expect(() => orderParamsFromFlags({ ...base, type: 'limit', price: '50000' }, gen)).toThrow(/limit orders require --trigger-by/);
    const p = orderParamsFromFlags({ ...base, type: 'limit', price: '50000', triggerBy: 'quote', maxSlippage: 'none', clientId: 'x:1', sl: '1', slTriggerBy: 'quote', slMaxSlippage: '0.05' }, gen);
    expect(p).toMatchObject({ triggerBy: 'quote', maxSlippage: null, clientOrderId: 'x:1', price: '50000' });
    expect(p.stopLoss).toEqual({ triggerPrice: '1', triggerBy: 'quote', maxSlippage: '0.05', size: undefined });
  });

  it('attached TP/SL default to trigger_by mark (documented TP/SL default), not the parent\'s trigger-by', () => {
    const p = orderParamsFromFlags({ ...base, type: 'limit', price: '50000', triggerBy: 'quote', tp: '60000' }, gen);
    expect(p.takeProfit).toEqual({ triggerPrice: '60000', triggerBy: 'mark', maxSlippage: '0.01', size: undefined });
  });

  it('standalone take_profit / stop_loss default to trigger_by mark', () => {
    expect(orderParamsFromFlags({ ...base, type: 'stop_loss', qty: 'position', triggerPrice: '40000' }, gen).triggerBy).toBe('mark');
  });

  it('take_profit: size position, no reduce-only, no children', () => {
    const p = orderParamsFromFlags({ ...base, type: 'take_profit', qty: 'position', triggerPrice: '2000', triggerBy: 'quote' }, gen);
    expect(buildPlaceOrderBody(p)).toEqual({ type: 'take_profit', symbol: 'BTC-PERP', side: 'buy', client_order_id: 'generated-id', size: 'position', trigger_price: '2000', trigger_by: 'quote', max_slippage: '0.01' });
  });

  it('rejects contradictory flags', () => {
    expect(() => orderParamsFromFlags({ ...base, maxSlippage: 'none' })).toThrow(/numeric --max-slippage/);
    expect(() => orderParamsFromFlags({ ...base, price: '1' })).toThrow(/--price is only for limit/);
    expect(() => orderParamsFromFlags({ ...base, triggerBy: 'mark' })).toThrow(/does not apply to market/);
    expect(() => orderParamsFromFlags({ ...base, type: 'limit', triggerBy: 'mark' })).toThrow(/require --price/);
    expect(() => orderParamsFromFlags({ ...base, type: 'stop_loss' })).toThrow(/--trigger-price/);
    expect(() => orderParamsFromFlags({ ...base, type: 'stop_loss', triggerPrice: '1', reduceOnly: true })).toThrow(/reduce-only/);
    expect(() => orderParamsFromFlags({ ...base, type: 'stop_loss', triggerPrice: '1', tp: '2' })).toThrow(/market or limit/);
    expect(() => orderParamsFromFlags({ ...base, tpSize: 'position' })).toThrow(/need --tp/);
    expect(() => orderParamsFromFlags({ ...base, qty: 'position' })).toThrow(/only for take_profit/);
  });

  it('parses decimals, slippage and client ids', () => {
    expect(parseOmniDecimal('0.5')).toBe('0.5');
    expect(() => parseOmniDecimal('-1')).toThrow();
    expect(() => parseOmniDecimal('1e5')).toThrow();
    expect(parseSlippage('NONE')).toBe('none');
    expect(parseSlippage('1')).toBe('1');
    expect(() => parseSlippage('0')).toThrow();
    expect(() => parseSlippage('1.01')).toThrow();
    expect(parseClientOrderId('my-bot:0001')).toBe('my-bot:0001');
    expect(() => parseClientOrderId('x'.repeat(37))).toThrow();
  });
});

// ─── Stats helpers (sample from https://docs.variational.io/technical-documentation/api) ─

const SAMPLE: PlatformStats = {
  total_volume_24h: '2920943245.388420',
  cumulative_volume: '416044064688.200274',
  tvl: '248014344.061357238319',
  open_interest: '1987286354.4650931360216989168',
  num_markets: 574,
  loss_refund: { pool_size: '0', refunded_24h: '0' },
  listings: [
    {
      ticker: 'BTC-PERP',
      contract_type: 'perpetual',
      name: 'Bitcoin',
      mark_price: '81949.0209200006',
      volume_24h: '528168457.662900',
      open_interest: { long_open_interest: '110044164.72693555847828704000', short_open_interest: '78790752.081392375376751770000' },
      funding: { last: { annualized_rate: '0.09029', interval_rate: '0.00008246' }, next: { annualized_rate: '0.09029', interval_rate: '0.00008246' }, interval_seconds: 28800, next_timestamp: 1792137600 },
      base_spread_bps: '1.2568789577187207946037940000',
      quotes: { updated_at: '2026-10-16T02:51:10.363561208Z', base: { bid: '81918.72', ask: '81929.02' }, size_1k: { bid: '81918.72', ask: '81929.02' }, size_100k: { bid: '81913.39', ask: '81937.02' }, size_1m: { bid: '81906.19', ask: '81947.81' } },
    },
    {
      ticker: 'XAU-SWAP',
      contract_type: 'swap',
      name: 'Swap on Gold Spot',
      mark_price: '4166.07',
      volume_24h: '113948680.184497',
      open_interest: { long_open_interest: '40296541.62545700000000', short_open_interest: '9480588.76858260000000' },
      funding: {
        last: { annualized_long_rate: '0.05752', annualized_short_rate: '0.02548', interval_long_rate: '0.0001598', interval_short_rate: '0.00007078' },
        next: { annualized_long_rate: '0.05843', annualized_short_rate: '0.02569', interval_long_rate: '0.0001623', interval_short_rate: '0.00007135' },
        interval_seconds: 86400,
        next_timestamp: 1792184700,
      },
    },
  ],
};

describe('stats helpers', () => {
  it('finds listings case-insensitively and suggests suffixed tickers', () => {
    expect(findListing(SAMPLE, 'btc-perp')?.name).toBe('Bitcoin');
    expect(findListing(SAMPLE, 'BTC')).toBeUndefined();
    expect(suggestTickers(SAMPLE, 'btc')).toEqual(['BTC-PERP']);
  });

  it('flattens perpetual and swap funding without changing the decimals', () => {
    expect(fundingRow(SAMPLE.listings[0])).toEqual({
      ticker: 'BTC-PERP',
      contract_type: 'perpetual',
      interval_seconds: 28800,
      next_funding: '2026-10-16T08:00:00.000Z',
      interval_rate: '0.00008246',
      annualized_rate: '0.09029',
      next_interval_rate: '0.00008246',
    });
    expect(fundingRow(SAMPLE.listings[1])).toMatchObject({ interval_long_rate: '0.0001623', interval_short_rate: '0.00007135', annualized_long_rate: '0.05843' });
  });

  it('builds listing rows, quote rows and the platform summary', () => {
    expect(listingRow(SAMPLE.listings[0])).toMatchObject({ ticker: 'BTC-PERP', bid: '81918.72', ask: '81929.02', funding_interval_rate: '0.00008246' });
    expect(listingRow(SAMPLE.listings[1]).funding_interval_rate).toBe('L 0.0001623 / S 0.00007135');
    expect(quoteRows(SAMPLE.listings[0]).map((r) => r.size)).toEqual(['base', 'size_1k', 'size_100k', 'size_1m']);
    expect(quoteRows(SAMPLE.listings[1])).toEqual([]);
    expect(platformSummary(SAMPLE)).toMatchObject({ num_markets: 574, listings_count: 2 });
    expect(platformSummary(SAMPLE)).not.toHaveProperty('listings');
  });
});

describe('quote spreads (to estimate a bid and ask around a live mark)', () => {
  it('gives each published size its spread over its own mid, to 12 significant digits (checked with Python decimal)', () => {
    const btc = quoteSpread(SAMPLE.listings[0]);
    expect(btc).toEqual({
      ticker: 'BTC-PERP',
      mark_price: '81949.0209200006',
      base_spread_bps: '1.2568789577187207946037940000',
      updated_at: '2026-10-16T02:51:10.363561208Z',
      sizes: [
        { size: 'base', bid: '81918.72', ask: '81929.02', spread_bps: '1.25726482404', half_spread: '0.0000628632412019' },
        { size: 'size_1k', bid: '81918.72', ask: '81929.02', spread_bps: '1.25726482404', half_spread: '0.0000628632412019' },
        { size: 'size_100k', bid: '81913.39', ask: '81937.02', spread_bps: '2.88433822045', half_spread: '0.000144216911023' },
        { size: 'size_1m', bid: '81906.19', ask: '81947.81', spread_bps: '5.08013231291', half_spread: '0.000254006615646' },
      ],
    });
    // the published base_spread_bps is the same width over the payload's mark price (docs: "in basis points of the mark price")
    const q = SAMPLE.listings[0].quotes!.base!;
    expect(new Decimal(q.ask).minus(q.bid).div(SAMPLE.listings[0].mark_price).times(10_000).toSignificantDigits(20).toString()).toBe(
      new Decimal(SAMPLE.listings[0].base_spread_bps!).toSignificantDigits(20).toString(),
    );
  });

  it('a listing without quotes (a closed swap) has no sizes; a quote that cannot be one is left out', () => {
    expect(quoteSpread(SAMPLE.listings[1])).toEqual({ ticker: 'XAU-SWAP', mark_price: '4166.07', base_spread_bps: undefined, updated_at: undefined, sizes: [] });
    const odd = {
      ...SAMPLE.listings[0],
      quotes: { updated_at: 'x', base: { bid: '10', ask: '9' }, size_1k: { bid: 'n/a', ask: '1' }, size_100k: { bid: '0', ask: '1' }, size_1m: { bid: 1, ask: 2 } as never },
    };
    expect(quoteSpread(odd).sizes).toEqual([]); // ask below bid, not a number, a zero bid, numbers instead of decimal strings
    expect(quoteSpreads(SAMPLE).map((s) => s.ticker)).toEqual(['BTC-PERP', 'XAU-SWAP']);
  });

  it('estimates bid and ask as mark × (1 ∓ half spread), in decimals', () => {
    expect(estimateQuote('100', '0.0005')).toEqual({ bid: '99.95', ask: '100.05' });
    expect(estimateQuote('47552.21', '0.0000518974081929')).toEqual({ bid: '47549.7421635', ask: '47554.6778365' });
    expect(estimateQuote('0.04777', '0')).toEqual({ bid: '0.04777', ask: '0.04777' });
    for (const [mark, half] of [['0', '0.001'], ['-1', '0.001'], ['100', '1'], ['100', '-0.1'], ['abc', '0.1'], ['0x10', '0.1'], ['1e2', '0.1'], [' 100', '0.1'], ['100', '5e-5']]) {
      expect(() => estimateQuote(mark, half), `${mark} ${half}`).toThrow(/estimateQuote needs/);
    }
  });
});
