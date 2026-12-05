/**
 * Audit tests (2026-12-05) against https://api-docs.flipster.io:
 *  - every documented REST operation → exact method, path, query and body bytes, signed over those bytes;
 *  - every request-body example on the Place Order page, signed with vectors from the docs' own Python signer;
 *  - transport details (strict query encoding, rate-limit headers, Retry-After, error mapping, CSV);
 *  - every CLI command → native request (reads) or dry-run payload / wire request (writes).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { Command } from 'commander';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { ActionableError } from '../../../core/errors';
import { FlipsterApiError, FlipsterClient, parseRateLimit, validatePlaceOrder } from '../client';
import { registerFlipsterCommands } from '../commands';
import { buildPlaceOrder, type OrderFlags } from '../commands/shared';
import { buildSortedQuery, encodeRfc3986, signFlipster } from '../signing';
import type { PlaceOrderRequest } from '../types';
import { msToNs } from '../utils';
import { FlipsterStream, mergeStreamRow } from '../ws';

const SECRET = 'test-secret-key';
const KEY = '3|key';
const NOW_MS = 1_700_000_000_000; // api-expires = 1700000030 with the default 30 s offset
const EXPIRES = 1700000030;
const HOST = 'https://trading-api.flipster.io';
const UUID = '0b5c3f9e-1a2b-4c3d-8e9f-0123456789ab';

const client = () => new FlipsterClient({ apiKey: KEY, secretKey: SECRET }, { now: () => NOW_MS });

interface Call {
  method: string;
  url: string;
  pathWithQuery: string;
  body: string | undefined;
  headers: Record<string, string>;
}

function mockFetch(reply: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      const c: Call = {
        method: init.method ?? 'GET',
        url,
        pathWithQuery: u.pathname + u.search,
        body: typeof init.body === 'string' ? init.body : undefined,
        headers: (init.headers ?? {}) as Record<string, string>,
      };
      calls.push(c);
      return reply(c) ?? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

// ─── Every documented operation ───────────────────────────────────────────────────────────

/** [doc page, invocation, method, path + query exactly as sent, body exactly as sent ('' = none), signed?] */
const OPERATIONS: Array<[string, (c: FlipsterClient) => Promise<unknown>, string, string, string, boolean]> = [
  ['Public › Check Service Liveliness', (c) => c.ping(), 'GET', '/api/v1/public/ping', '', false],
  ['Public › Get Server Time', (c) => c.getServerTime(), 'GET', '/api/v1/public/time', '', false],
  [
    'Trade › Place Order',
    (c) =>
      c.placeOrder({
        symbol: 'BTCUSDT.PERP',
        side: 'BUY',
        type: 'LIMIT',
        reduceOnly: true,
        price: '95000',
        quantity: '0.5',
        maxSlippagePrice: '95100',
        timeInForce: 'IOC',
      }),
    'POST',
    '/api/v1/trade/order',
    '{"symbol":"BTCUSDT.PERP","side":"BUY","type":"LIMIT","reduceOnly":true,"price":"95000","quantity":"0.5","maxSlippagePrice":"95100","timeInForce":"IOC"}',
    true,
  ],
  [
    'Trade › Place Order (STOP_LIMIT)',
    (c) => c.placeOrder({ symbol: 'BTCUSDT.PERP', side: 'SELL', type: 'STOP_LIMIT', price: '80000', limitPrice: '79900', amount: '100' }),
    'POST',
    '/api/v1/trade/order',
    '{"symbol":"BTCUSDT.PERP","side":"SELL","type":"STOP_LIMIT","price":"80000","limitPrice":"79900","amount":"100"}',
    true,
  ],
  ['Trade › Set Leverage/Margin Mode', (c) => c.setLeverage({ symbol: 'BTCUSDT.PERP', leverage: 20, marginType: 'ISOLATED' }), 'POST', '/api/v1/trade/leverage', '{"symbol":"BTCUSDT.PERP","leverage":20,"marginType":"ISOLATED"}', true],
  ['Trade › Adjust Margin', (c) => c.adjustMargin({ symbol: 'BTCUSDT.PERP', amount: '12.5', type: 1 }), 'POST', '/api/v1/trade/margin', '{"symbol":"BTCUSDT.PERP","amount":"12.5","type":1}', true],
  [
    'Trade › Set TP/SL',
    (c) =>
      c.setTpSl({
        symbol: 'BTCUSDT.PERP',
        orderId: UUID,
        newTakeProfitPrice: '100000',
        newTakeProfitOrderType: 'LIMIT',
        newTakeProfitLimitPrice: '99900',
        newStopLossPrice: '80000',
        newStopLossOrderType: 'LIMIT',
        newStopLossPriceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1',
      }),
    'PUT',
    '/api/v1/trade/order',
    `{"symbol":"BTCUSDT.PERP","orderId":"${UUID}","newTakeProfitPrice":"100000","newTakeProfitOrderType":"LIMIT","newTakeProfitLimitPrice":"99900","newStopLossPrice":"80000","newStopLossOrderType":"LIMIT","newStopLossPriceMatchStrategy":"PRICE_MATCH_STRATEGY_COUNTERPARTY_1"}`,
    true,
  ],
  ['Trade › Get Pending Orders', (c) => c.getPendingOrders({ symbol: 'BTCUSDT.PERP' }), 'GET', '/api/v1/trade/order?symbol=BTCUSDT.PERP', '', true],
  ['Trade › Get Pending Orders (all)', (c) => c.getPendingOrders(), 'GET', '/api/v1/trade/order', '', true],
  ['Trade › Cancel Pending Order', (c) => c.cancelOrder({ symbol: 'BTCUSDT.PERP', orderId: UUID }), 'DELETE', '/api/v1/trade/order', `{"symbol":"BTCUSDT.PERP","orderId":"${UUID}"}`, true],
  ['Trade › Get Tradable Symbols', (c) => c.getTradableSymbols(), 'GET', '/api/v1/trade/symbol', '', true],
  [
    'Trade › Get Order History',
    (c) =>
      c.getOrderHistory({ productType: 'PERPETUAL', symbol: 'BTCUSDT.PERP', count: 10, before: UUID, startTime: '1700000000000000000', endTime: '1700000100000000000' }),
    'GET',
    `/api/v1/trade/order/history?before=${UUID}&count=10&endTime=1700000100000000000&productType=PERPETUAL&startTime=1700000000000000000&symbol=BTCUSDT.PERP`,
    '',
    true,
  ],
  [
    'Trade › Get Execution History',
    (c) => c.getExecutionHistory({ productType: 'SPOT', symbol: 'BTCUSDT', orderId: UUID, execType: 'TRADE', count: 64, after: UUID }),
    'GET',
    `/api/v1/trade/execution/history?after=${UUID}&count=64&execType=TRADE&orderId=${UUID}&productType=SPOT&symbol=BTCUSDT`,
    '',
    true,
  ],
  [
    'Position › Open Position',
    (c) =>
      c.openPosition({
        symbol: 'BTCUSDT.PERP',
        side: 'SELL',
        type: 'LIMIT',
        marginType: 'CROSS',
        leverage: 7,
        price: '99000',
        quantity: '0.01',
        timeInForce: 'GTC',
      }),
    'POST',
    '/api/v1/trade/positions/BTCUSDT.PERP',
    '{"side":"SELL","type":"LIMIT","marginType":"CROSS","leverage":7,"price":"99000","quantity":"0.01","timeInForce":"GTC"}',
    true,
  ],
  [
    'Position › Close Position',
    (c) => c.closePosition({ symbol: 'BTCUSDT.PERP', slot: 3, side: 'BUY', type: 'LIMIT', price: '90000', timeInForce: 'IOC' }),
    'DELETE',
    '/api/v1/trade/positions/BTCUSDT.PERP/3',
    '{"side":"BUY","type":"LIMIT","price":"90000","timeInForce":"IOC"}',
    true,
  ],
  [
    'Position › Update Position Size',
    (c) => c.updatePositionSize({ symbol: 'BTCUSDT.PERP', slot: 0, side: 'BUY', type: 'LIMIT', amount: '250', priceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1' }),
    'PUT',
    '/api/v1/trade/positions/BTCUSDT.PERP/0/size',
    '{"side":"BUY","type":"LIMIT","amount":"250","priceMatchStrategy":"PRICE_MATCH_STRATEGY_COUNTERPARTY_1"}',
    true,
  ],
  ['Position › Adjust Position Margin', (c) => c.adjustPositionMargin({ symbol: 'BTCUSDT.PERP', slot: 2, amount: '-10' }), 'PUT', '/api/v1/trade/positions/BTCUSDT.PERP/2/margin', '{"amount":"-10"}', true],
  ['Position › Set Position Leverage', (c) => c.setPositionLeverage({ symbol: 'BTCUSDT.PERP', slot: 1, leverage: 15 }), 'PUT', '/api/v1/trade/positions/BTCUSDT.PERP/1/leverage', '{"leverage":15}', true],
  ['Market › Get Contract Info', (c) => c.getContractInfo({ symbol: 'BTCUSDT.PERP' }), 'GET', '/api/v1/market/contract?symbol=BTCUSDT.PERP', '', true],
  ['Market › Get Tickers', (c) => c.getTicker(), 'GET', '/api/v1/market/ticker', '', true],
  ['Market › Get Funding Info', (c) => c.getFundingInfo({ symbol: 'ETHUSDT.PERP' }), 'GET', '/api/v1/market/funding-info?symbol=ETHUSDT.PERP', '', true],
  [
    'Market › Get Kline',
    (c) => c.getKline({ symbol: 'BTCUSDT.PERP', interval: '1D', startTime: '1699000000000000000', endTime: '1700000000000000000', limit: 1000 }),
    'GET',
    '/api/v1/market/kline?endTime=1700000000000000000&interval=1D&limit=1000&startTime=1699000000000000000&symbol=BTCUSDT.PERP',
    '',
    true,
  ],
  ['Market › Get Orderbook', (c) => c.getOrderbook({ symbol: 'BTCUSDT.PERP' }), 'GET', '/api/v1/market/orderbook?symbol=BTCUSDT.PERP', '', true],
  ['Market › Get Trading Fee Rate', (c) => c.getFeeRate(), 'GET', '/api/v1/market/fee-rate', '', true],
  ['Account › Get Account Info', (c) => c.getAccountInfo(), 'GET', '/api/v1/account', '', true],
  ['Account › Get Margin Info', (c) => c.getMarginInfo({ currency: 'USDT' }), 'GET', '/api/v1/account/margin?currency=USDT', '', true],
  ['Account › Get Account Balance', (c) => c.getBalance({ asset: 'USDT' }), 'GET', '/api/v1/account/balance?asset=USDT', '', true],
  ['Account › Get Position Info', (c) => c.getPositions({ symbol: 'BTCUSDT.PERP' }), 'GET', '/api/v1/account/position?symbol=BTCUSDT.PERP', '', true],
  ['Account › Set Trade Mode', (c) => c.setTradeMode({ tradeMode: 'ONE_WAY' }), 'PUT', '/api/v1/account/trade-mode', '{"tradeMode":"ONE_WAY"}', true],
  ['Affiliate › Get User Info', (c) => c.getAffiliateUserInfo(), 'GET', '/api/v1/affiliate/user-info', '', true],
  [
    'Affiliate › Get Referee Info',
    (c) => c.getRefereeInfo({ count: 100, page: 2, signedUpFrom: '1690000000000000000', signedUpTo: '1700000000000000000', referralCode: 'SUB1', uid: 'U1', userId: 9 }),
    'GET',
    '/api/v1/affiliate/referee-info?count=100&page=2&referralCode=SUB1&signedUpFrom=1690000000000000000&signedUpTo=1700000000000000000&uid=U1&userId=9',
    '',
    true,
  ],
  [
    'Affiliate › Get Referee History',
    (c) => c.getRefereeHistory({ startDate: '2026-11-01', endDate: '2026-11-30', lastDate: '2026-11-20', username: 'alice', userId: 7, referralCode: 'SUB1' }),
    'GET',
    '/api/v1/affiliate/overview-referral-history?endDate=2026-11-30&lastDate=2026-11-20&referralCode=SUB1&startDate=2026-11-01&userId=7&username=alice',
    '',
    true,
  ],
  [
    'Affiliate › Download Referee History',
    (c) => c.downloadRefereeHistory({ startDate: '2026-11-01', endDate: '2026-11-30', username: 'alice', referralCode: 'SUB1' }),
    'GET',
    '/api/v1/affiliate/overview-referral-history-csv?endDate=2026-11-30&referralCode=SUB1&startDate=2026-11-01&username=alice',
    '',
    true,
  ],
];

describe('flipster: every documented operation maps to the documented request', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(OPERATIONS)('%s', async (_page, invoke, method, pathWithQuery, body, signed) => {
    const calls = mockFetch();
    await invoke(client());
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.method).toBe(method);
    expect(c.url).toBe(HOST + pathWithQuery);
    expect(c.pathWithQuery).toBe(pathWithQuery); // the URL parser did not re-encode anything
    expect(c.body ?? '').toBe(body);
    if (signed) {
      expect(c.headers['api-key']).toBe(KEY);
      expect(c.headers['api-expires']).toBe(String(EXPIRES));
      expect(c.headers['api-signature']).toBe(signFlipster(SECRET, method, pathWithQuery, EXPIRES, body));
    } else {
      expect(c.headers['api-key']).toBeUndefined();
      expect(c.headers['api-signature']).toBeUndefined();
    }
    if (body) expect(c.headers['Content-Type']).toBe('application/json');
  });
});

// ─── Place Order request-body examples (docs) ─────────────────────────────────────────────

/**
 * Each example body from https://api-docs.flipster.io/api-reference/trade/place-order, the CLI flags that
 * produce it, and the signature the docs' Python `generate_api_key_signature` gives for
 * POST https://trading-api.flipster.io/api/v1/trade/order, expires 1700000030, secret "test-secret-key".
 */
const PLACE_ORDER_EXAMPLES: Array<[string, PlaceOrderRequest, OrderFlags, string]> = [
  [
    'Market Buy Order (1 BTC Long)',
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', quantity: '1.0' },
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', qty: '1.0' },
    '900b2b5f9f584481d02cb05a18ed742465f096db57cd19038fe240875a3bbd36',
  ],
  [
    'Limit Sell Order (Fixed Price)',
    { symbol: 'BTCUSDT.PERP', side: 'SELL', type: 'LIMIT', price: '90000', quantity: '0.1' },
    { symbol: 'BTCUSDT.PERP', side: 'SELL', type: 'LIMIT', price: '90000', qty: '0.1' },
    '29cd7019e4788641d7be1ce782c6f70cd640e6c737c3bd5068c679cf2a2c2f3f',
  ],
  [
    'Limit Buy Order with BBO Strategy',
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'LIMIT', quantity: '0.5', priceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1' },
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'LIMIT', qty: '0.5', bbo: true },
    'f78684271e6f9610b749b9c846aeaa6f45f2a91ae54bb3d0857cbc963eb62b28',
  ],
  [
    'Stop Market Buy Order',
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'STOP_MARKET', price: '86000', quantity: '0.1' },
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'STOP_MARKET', triggerPrice: '86000', qty: '0.1' },
    'c7aabed698a25c35b75427d1e85fc61139123b751ead56026cf50b35b6c161e8',
  ],
  [
    'Limit Order with IOC',
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'LIMIT', price: '95000', quantity: '0.5', timeInForce: 'IOC' },
    { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'LIMIT', price: '95000', qty: '0.5', tif: 'IOC' },
    'd4ba0822cd6783d6cf832f880e5bb44275e88ff8777fec75bf34b136bcde2164',
  ],
];

describe('flipster: Place Order doc examples', () => {
  it.each(PLACE_ORDER_EXAMPLES)('%s — CLI flags build the doc body', (_name, docBody, flags) => {
    expect(buildPlaceOrder(flags)).toEqual(docBody);
  });

  it.each(PLACE_ORDER_EXAMPLES)('%s — body bytes and signature match the docs’ Python signer', (_name, docBody, _flags, sig) => {
    const req = client().prepare('POST', '/trade/order', { body: { ...docBody }, auth: true });
    expect(req.body).toBe(JSON.stringify(docBody));
    expect(req.headers['api-signature']).toBe(sig);
  });

  it('extra vectors from the docs’ Python signer: per-slot route and a paged GET', () => {
    expect(client().prepare('PUT', '/trade/positions/BTCUSDT.PERP/2/margin', { body: { amount: '-10' }, auth: true }).headers['api-signature']).toBe(
      '26a6178ee45df53c660c0a079512cab9d2f26d5d2985854fa660280f8b957b1b',
    );
    expect(client().prepare('GET', '/affiliate/referee-info', { query: { page: 2, count: 100 }, auth: true }).headers['api-signature']).toBe(
      'c2a2ab280f31d20ed0556053df84c60ef2763cdf1b4b0a41e463e0cf04d1d9ad',
    );
  });

  it('rejects documented-invalid combinations before sending', () => {
    // "Providing any value (such as GTC or even IOC) for a Market order will result in a 400 Bad Request error."
    expect(() => buildPlaceOrder({ symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', qty: '1', tif: 'GTC' })).toThrow(/MARKET/);
    // timeInForce: "Only applicable when orderType is LIMIT."
    expect(() => buildPlaceOrder({ symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'STOP_MARKET', qty: '1', triggerPrice: '1', tif: 'IOC' })).toThrow(/STOP_MARKET/);
    expect(() => validatePlaceOrder({ symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'STOP_MARKET', quantity: '1', price: '1', timeInForce: 'GTC' })).toThrow(ActionableError);
    // limitPrice "Must not be set for any other order type" than STOP_LIMIT; mutually exclusive with priceMatchStrategy.
    expect(() =>
      validatePlaceOrder({ symbol: 'X', side: 'BUY', type: 'STOP_LIMIT', quantity: '1', price: '1', limitPrice: '1', priceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1' }),
    ).toThrow(/exclusive/);
    expect(validatePlaceOrder({ symbol: 'X', side: 'BUY', type: 'STOP_LIMIT', quantity: '1', price: '1', limitPrice: '1', timeInForce: 'GTC' })).toBeUndefined();
    // Get Referee Info: count 1–100 (required), page ≥ 1.
    expect(() => client().getRefereeInfo({ count: 101 })).toThrow(/count/);
    expect(() => client().getRefereeInfo({ count: 10, page: 0 })).toThrow(/page/);
  });
});

// ─── Transport ────────────────────────────────────────────────────────────────────────────

describe('flipster transport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('RFC 3986-encodes the query so the URL parser sends exactly the signed bytes', async () => {
    expect(encodeRfc3986("o'neil (x)!*")).toBe('o%27neil%20%28x%29%21%2A');
    expect(buildSortedQuery({ username: "o'neil", b: 'a b' })).toBe('b=a%20b&username=o%27neil');
    const calls = mockFetch();
    await client().getRefereeHistory({ username: "o'neil (x)!*~", referralCode: 'A/B+C' });
    const sent = calls[0].pathWithQuery;
    expect(sent).toBe('/api/v1/affiliate/overview-referral-history?referralCode=A%2FB%2BC&username=o%27neil%20%28x%29%21%2A~');
    expect(calls[0].headers['api-signature']).toBe(signFlipster(SECRET, 'GET', sent, EXPIRES));
  });

  it('records x-ratelimit-* headers from the last response', async () => {
    expect(parseRateLimit(new Headers())).toBeNull();
    mockFetch(() => new Response('{}', { headers: { 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': '97', 'x-ratelimit-reset': '1796416070' } }));
    const c = client();
    expect(c.getRateLimit()).toBeNull();
    await c.ping();
    expect(c.getRateLimit()).toEqual({ limit: 100, remaining: 97, reset: 1796416070 });
  });

  it('429 → FlipsterApiError with retryAfter and the rate-limit counters', async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ error: { type: 'TooManyRequests', message: 'rate limited' } }), {
          status: 429,
          headers: { 'retry-after': '3', 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '100' },
        }),
    );
    const c = client();
    const err = (await c.getAccountInfo().catch((e) => e)) as FlipsterApiError;
    expect(err).toBeInstanceOf(FlipsterApiError);
    expect(err.status).toBe(429);
    expect(err.retryAfter).toBe(3);
    expect(err.message).toBe('[flipster] TooManyRequests rate limited (HTTP 429 GET /api/v1/account, retry after 3s)');
    expect(c.getRateLimit()).toMatchObject({ limit: 100, remaining: 0 });
  });

  it('falls back to the x-prex-error-type header when the body carries no error', async () => {
    mockFetch(() => new Response('', { status: 401, headers: { 'x-prex-error-type': 'api.unauthorized' } }));
    const err = (await client().getBalance().catch((e) => e)) as FlipsterApiError;
    expect(err).toBeInstanceOf(FlipsterApiError);
    expect(err.type).toBe('api.unauthorized');
    expect(err.status).toBe(401);
  });

  it('maps the gateway’s 403 "Invalid Origin" (unknown method/path) to an actionable error', async () => {
    mockFetch(() => new Response('Invalid Origin', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    const err = await client()
      .rawRequest('GET', '/trade/nonexistent', {}, true)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as Error).message).toMatch(/does not serve GET \/api\/v1\/trade\/nonexistent/);
  });

  it('returns CSV unparsed (even when it looks like JSON) and still maps JSON errors', async () => {
    let n = 0;
    mockFetch(() =>
      n++ === 0
        ? new Response('123', { status: 200, headers: { 'content-type': 'text/csv' } })
        : new Response(JSON.stringify({ error: { type: 'UserNotKol', message: 'not an affiliate' } }), { status: 400 }),
    );
    const c = client();
    expect(await c.downloadRefereeHistory()).toBe('123');
    const err = (await c.downloadRefereeHistory().catch((e) => e)) as FlipsterApiError;
    expect(err).toBeInstanceOf(FlipsterApiError);
    expect(err.type).toBe('UserNotKol');
  });
});

// ─── CLI ──────────────────────────────────────────────────────────────────────────────────

describe('flipster CLI → request', () => {
  const saved = { ...process.env };
  let tmp = '';
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipster-cli-'));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  beforeEach(() => {
    process.env.TOOLKIT_HOME = tmp; // never read the real ~/.2oolkit
    process.env.FLIPSTER_API_KEY = KEY;
    process.env.FLIPSTER_SECRET_KEY = SECRET;
  });
  afterEach(() => {
    process.env = { ...saved };
    process.exitCode = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function run(argv: string[], reply?: (c: Call) => Response | undefined) {
    const calls = mockFetch(
      reply ??
        ((c) => {
          if (c.pathWithQuery.startsWith('/api/v1/trade/symbol')) return Response.json({ spot: [], perpetualSwap: ['BTCUSDT.PERP'] });
          if (c.pathWithQuery === '/api/v1/account') return Response.json({ totalWalletBalance: '100', totalUnrealizedPnl: '1' });
          if (c.pathWithQuery === '/api/v1/account/margin') return Response.json([{ marginBalance: '90', reservedForIsolatedMargin: '0', crossMarginAvailable: '80' }]);
          return undefined;
        }),
    );
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.join(' ')));
    vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => (out.push(String(s)), true));
    const program = new Command().exitOverride();
    registerFlipsterCommands(program.command('flipster'));
    await program.parseAsync(['flipster', ...argv], { from: 'user' });
    vi.restoreAllMocks();
    return { calls, out: out.join('\n'), err: err.join('\n'), exitCode: process.exitCode };
  }

  const ns = (iso: string) => msToNs(Date.parse(iso));

  // [argv, expected method + path?query of each request]
  const READS: Array<[string, string[], string[]]> = [
    ['market time', ['market', 'time'], ['GET /api/v1/public/time']],
    ['market ping', ['market', 'ping'], ['GET /api/v1/public/ping']],
    ['market symbols', ['market', 'symbols'], ['GET /api/v1/trade/symbol']],
    ['market contracts', ['market', 'contracts', 'BTCUSDT.PERP'], ['GET /api/v1/market/contract?symbol=BTCUSDT.PERP']],
    ['market ticker', ['market', 'ticker'], ['GET /api/v1/market/ticker']],
    ['market funding', ['market', 'funding', 'BTCUSDT.PERP'], ['GET /api/v1/market/funding-info?symbol=BTCUSDT.PERP']],
    [
      'market kline',
      ['market', 'kline', 'BTCUSDT.PERP', '-i', '4h', '--start', '2026-12-01T00:00:00Z', '--end', '2026-12-02T00:00:00Z', '--limit', '200'],
      [`GET /api/v1/market/kline?endTime=${ns('2026-12-02T00:00:00Z')}&interval=240&limit=200&startTime=${ns('2026-12-01T00:00:00Z')}&symbol=BTCUSDT.PERP`],
    ],
    ['market orderbook', ['market', 'orderbook', 'BTCUSDT.PERP', '--limit', '20'], ['GET /api/v1/market/orderbook?limit=20&symbol=BTCUSDT.PERP']],
    ['account info', ['account', 'info'], ['GET /api/v1/account']],
    ['account margin', ['account', 'margin', '--currency', 'USDT'], ['GET /api/v1/account/margin?currency=USDT']],
    ['account balance', ['account', 'balance', '--asset', 'USDT'], ['GET /api/v1/account/balance?asset=USDT']],
    ['account fee-rate', ['account', 'fee-rate'], ['GET /api/v1/market/fee-rate']],
    [
      'account funding',
      ['account', 'funding', '-s', 'BTCUSDT.PERP', '--limit', '5', '--start', '2026-12-01T00:00:00Z'],
      [`GET /api/v1/trade/execution/history?count=5&execType=FUNDING&startTime=${ns('2026-12-01T00:00:00Z')}&symbol=BTCUSDT.PERP`],
    ],
    ['account equity', ['account', 'equity'], ['GET /api/v1/account', 'GET /api/v1/account/margin']],
    ['order open', ['order', 'open', '-s', 'BTCUSDT.PERP'], ['GET /api/v1/trade/order?symbol=BTCUSDT.PERP']],
    [
      'order history',
      ['order', 'history', '--product-type', 'perpetual', '--limit', '10', '--after', UUID, '--end', '2026-12-02T00:00:00Z'],
      [`GET /api/v1/trade/order/history?after=${UUID}&count=10&endTime=${ns('2026-12-02T00:00:00Z')}&productType=PERPETUAL`],
    ],
    ['order fills', ['order', 'fills', '--order-id', UUID, '--exec-type', 'trade'], [`GET /api/v1/trade/execution/history?execType=TRADE&orderId=${UUID}`]],
    ['position list', ['position', 'list', 'BTCUSDT.PERP'], ['GET /api/v1/account/position?symbol=BTCUSDT.PERP']],
    ['affiliate user-info', ['affiliate', 'user-info'], ['GET /api/v1/affiliate/user-info']],
    ['affiliate referees', ['affiliate', 'referees', '--limit', '50', '--page', '2', '--uid', 'U1'], ['GET /api/v1/affiliate/referee-info?count=50&page=2&uid=U1']],
    [
      'affiliate history',
      ['affiliate', 'history', '--start-date', '2026-11-01', '--last-date', '2026-11-20', '--user-id', '7'],
      ['GET /api/v1/affiliate/overview-referral-history?lastDate=2026-11-20&startDate=2026-11-01&userId=7'],
    ],
    [
      'affiliate history-csv',
      ['affiliate', 'history-csv', '--start-date', '2026-11-01', '--username', 'alice'],
      ['GET /api/v1/affiliate/overview-referral-history-csv?startDate=2026-11-01&username=alice'],
    ],
    ['raw GET --private', ['raw', 'GET', '/api/v1/market/ticker', '--params', '{"symbol":"BTCUSDT.PERP"}', '--private'], ['GET /api/v1/market/ticker?symbol=BTCUSDT.PERP']],
  ];

  it.each(READS)('%s', async (_name, argv, expected) => {
    const { calls, exitCode, err } = await run([...argv, '--json']);
    expect(err).toBe('');
    expect(exitCode).toBeFalsy();
    expect(calls.map((c) => `${c.method} ${c.pathWithQuery}`)).toEqual(expected);
    for (const c of calls) {
      const isPublic = c.pathWithQuery.startsWith('/api/v1/public/');
      expect(c.headers['api-signature']).toBe(isPublic ? undefined : signFlipster(SECRET, c.method, c.pathWithQuery, c.headers['api-expires'], c.body ?? ''));
    }
  });

  it('affiliate history-csv prints the CSV verbatim', async () => {
    const { out } = await run(['affiliate', 'history-csv'], () => new Response('date,totalRewards\n20261201T00,1.5', { headers: { 'content-type': 'text/csv' } }));
    expect(out).toBe('date,totalRewards\n20261201T00,1.5\n');
  });

  // [name, argv (without --yes), preview action, preview request, wire requests with --yes]
  const WRITES: Array<[string, string[], string, unknown, Array<[string, string, unknown]>]> = [
    ['account trade-mode', ['account', 'trade-mode', 'multi'], 'account.trade-mode', { tradeMode: 'MULTIPLE_POSITIONS' }, [['PUT', '/api/v1/account/trade-mode', { tradeMode: 'MULTIPLE_POSITIONS' }]]],
    [
      'order create (market, doc example)',
      ['order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'market', '-q', '0.01'],
      'order.create',
      { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', quantity: '0.01' },
      [
        ['GET', '/api/v1/trade/symbol', undefined],
        ['POST', '/api/v1/trade/order', { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', quantity: '0.01' }],
      ],
    ],
    [
      'order create (stop_limit, reduce-only, slippage)',
      ['order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'sell', '-t', 'stop_limit', '--amount', '100', '--trigger-price', '80000', '-p', '79900', '--reduce-only', '--max-slippage-price', '79000', '--no-check-tradable'],
      'order.create',
      { symbol: 'BTCUSDT.PERP', side: 'SELL', type: 'STOP_LIMIT', amount: '100', price: '80000', limitPrice: '79900', reduceOnly: true, maxSlippagePrice: '79000' },
      [['POST', '/api/v1/trade/order', { symbol: 'BTCUSDT.PERP', side: 'SELL', type: 'STOP_LIMIT', amount: '100', price: '80000', limitPrice: '79900', reduceOnly: true, maxSlippagePrice: '79000' }]],
    ],
    [
      'order tpsl',
      ['order', 'tpsl', '-s', 'BTCUSDT.PERP', '--order-id', UUID, '--tp', '100000', '--sl', '80000', '--sl-limit-price', '79900'],
      'order.tpsl',
      { symbol: 'BTCUSDT.PERP', orderId: UUID, newTakeProfitPrice: '100000', newStopLossPrice: '80000', newStopLossOrderType: 'LIMIT', newStopLossLimitPrice: '79900' },
      [['PUT', '/api/v1/trade/order', { symbol: 'BTCUSDT.PERP', orderId: UUID, newTakeProfitPrice: '100000', newStopLossPrice: '80000', newStopLossOrderType: 'LIMIT', newStopLossLimitPrice: '79900' }]],
    ],
    [
      'order cancel',
      ['order', 'cancel', '-s', 'BTCUSDT.PERP', '--order-id', UUID],
      'order.cancel',
      { symbol: 'BTCUSDT.PERP', orderId: UUID },
      [['DELETE', '/api/v1/trade/order', { symbol: 'BTCUSDT.PERP', orderId: UUID }]],
    ],
    ['order cancel-all', ['order', 'cancel-all', '-s', 'BTCUSDT.PERP'], 'order.cancel-all', { symbol: 'BTCUSDT.PERP' }, [['GET', '/api/v1/trade/order?symbol=BTCUSDT.PERP', undefined]]],
    [
      'position leverage (symbol)',
      ['position', 'leverage', '-s', 'BTCUSDT.PERP', '--leverage', '10', '--margin-type', 'cross'],
      'position.leverage',
      { symbol: 'BTCUSDT.PERP', leverage: 10, marginType: 'CROSS' },
      [['POST', '/api/v1/trade/leverage', { symbol: 'BTCUSDT.PERP', leverage: 10, marginType: 'CROSS' }]],
    ],
    [
      'position leverage (slot)',
      ['position', 'leverage', '-s', 'BTCUSDT.PERP', '--leverage', '10', '--slot', '2'],
      'position.slot-leverage',
      { symbol: 'BTCUSDT.PERP', slot: 2, leverage: 10 },
      [['PUT', '/api/v1/trade/positions/BTCUSDT.PERP/2/leverage', { leverage: 10 }]],
    ],
    [
      'position margin (symbol)',
      ['position', 'margin', '-s', 'BTCUSDT.PERP', '--amount', '5', '--action', 'reduce'],
      'position.margin',
      { symbol: 'BTCUSDT.PERP', amount: '5', type: 2 },
      [['POST', '/api/v1/trade/margin', { symbol: 'BTCUSDT.PERP', amount: '5', type: 2 }]],
    ],
    [
      'position margin (slot)',
      ['position', 'margin', '-s', 'BTCUSDT.PERP', '--amount', '5', '--action', 'reduce', '--slot', '1'],
      'position.slot-margin',
      { symbol: 'BTCUSDT.PERP', slot: 1, amount: '-5' },
      [['PUT', '/api/v1/trade/positions/BTCUSDT.PERP/1/margin', { amount: '-5' }]],
    ],
    [
      'position open',
      ['position', 'open', '-s', 'BTCUSDT.PERP', '--side', 'sell', '--leverage', '3', '--amount', '50', '--margin-type', 'cross', '--no-check-tradable'],
      'position.open',
      { symbol: 'BTCUSDT.PERP', side: 'SELL', leverage: 3, marginType: 'CROSS', amount: '50' },
      [['POST', '/api/v1/trade/positions/BTCUSDT.PERP', { side: 'SELL', leverage: 3, marginType: 'CROSS', amount: '50' }]],
    ],
    [
      'position close',
      ['position', 'close', '-s', 'BTCUSDT.PERP', '--slot', '1', '--side', 'buy', '-t', 'limit', '-p', '90000'],
      'position.close',
      { symbol: 'BTCUSDT.PERP', slot: 1, side: 'BUY', type: 'LIMIT', price: '90000' },
      [['DELETE', '/api/v1/trade/positions/BTCUSDT.PERP/1', { side: 'BUY', type: 'LIMIT', price: '90000' }]],
    ],
    [
      'position resize',
      ['position', 'resize', '-s', 'BTCUSDT.PERP', '--slot', '0', '--side', 'buy', '-q', '0.01'],
      'position.resize',
      { symbol: 'BTCUSDT.PERP', slot: 0, side: 'BUY', quantity: '0.01' },
      [['PUT', '/api/v1/trade/positions/BTCUSDT.PERP/0/size', { side: 'BUY', quantity: '0.01' }]],
    ],
    [
      'raw DELETE --private',
      ['raw', 'DELETE', '/trade/order', '--params', `{"symbol":"BTCUSDT.PERP","orderId":"${UUID}"}`, '--private'],
      'raw',
      { method: 'DELETE', path: '/api/v1/trade/order', body: { symbol: 'BTCUSDT.PERP', orderId: UUID }, signed: true },
      [['DELETE', '/api/v1/trade/order', { symbol: 'BTCUSDT.PERP', orderId: UUID }]],
    ],
  ];

  it.each(WRITES)('%s: preview without --yes, nothing sent', async (_name, argv, act, request) => {
    const { calls, out } = await run([...argv, '--json']);
    expect(calls).toEqual([]);
    expect(JSON.parse(out)).toMatchObject({ dryRun: true, exchange: 'flipster', action: act, request });
  });

  it.each(WRITES)('%s: --yes sends exactly the previewed payload, signed', async (_name, argv, _act, _request, wire) => {
    const { calls, err } = await run([...argv, '--yes', '--json']);
    expect(err).toBe('');
    expect(calls.map((c) => [c.method, c.pathWithQuery, c.body === undefined ? undefined : JSON.parse(c.body)])).toEqual(wire);
    for (const c of calls) expect(c.headers['api-signature']).toBe(signFlipster(SECRET, c.method, c.pathWithQuery, c.headers['api-expires'], c.body ?? ''));
  });

  it.each([
    [['order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'market', '-q', '1', '--tif', 'ioc', '--yes'], /timeInForce cannot be set on a MARKET/],
    [['order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'stop_market', '-q', '1', '--trigger-price', '1', '--tif', 'gtc', '--yes'], /only applies to LIMIT/],
    [['order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'limit', '-q', '1', '-p', '-5', '--yes'], /price must be a positive decimal/],
    [['position', 'leverage', '-s', 'BTCUSDT.PERP', '--leverage', '101', '--margin-type', 'cross', '--yes'], /leverage must be an integer between 1 and 100/],
    [['position', 'margin', '-s', 'BTCUSDT.PERP', '--amount', '5', '--action', 'remove', '--yes'], /action must be one of/],
    [['market', 'kline', 'BTCUSDT.PERP', '--limit', '50'], /limit must be an integer between 100 and 1000/],
    [['affiliate', 'history', '--start-date', '2026/11/01'], /date must be YYYY-MM-DD/],
  ])('rejects %j before any request', async (argv, message) => {
    const errs: string[] = [];
    const program = new Command().exitOverride().configureOutput({ writeErr: (s) => void errs.push(s), writeOut: () => {} });
    program.command('flipster');
    registerFlipsterCommands(program.commands[0]);
    for (const c of program.commands[0].commands) for (const s of [c, ...c.commands]) s.exitOverride().configureOutput({ writeErr: (x) => void errs.push(x), writeOut: () => {} });
    const calls = mockFetch();
    vi.spyOn(console, 'error').mockImplementation((...a) => void errs.push(a.join(' ')));
    await program.parseAsync(['flipster', ...argv], { from: 'user' }).catch((e) => void errs.push(String(e?.message ?? e)));
    expect(calls).toEqual([]);
    expect(errs.join('\n')).toMatch(message);
  });
});

// ─── WebSocket ────────────────────────────────────────────────────────────────────────────

describe('flipster stream helpers', () => {
  it('mergeStreamRow keeps previous values for fields an UPDATE leaves out or blanks', () => {
    const snap = { symbol: 'BTCUSDT.PERP', bidPrice: '100', askPrice: '101', lastPrice: '100.5' };
    expect(mergeStreamRow(undefined, snap)).toEqual(snap);
    expect(mergeStreamRow(snap, { bidPrice: '100.2', askPrice: '', lastPrice: null as unknown as string })).toEqual({ ...snap, bidPrice: '100.2' });
  });

  it('staleTimeoutMs terminates a connection that stays silent', async () => {
    const server = await new Promise<WebSocketServer>((resolve) => {
      const s = new WebSocketServer({ port: 0 });
      s.on('listening', () => resolve(s));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const stream = new FlipsterStream({ apiKey: KEY, secretKey: SECRET }, { url: `ws://127.0.0.1:${port}/api/v1/stream`, staleTimeoutMs: 60 });
      const closed = new Promise<number>((r) => stream.once('close', (code: number) => r(code)));
      await stream.connect();
      const t0 = Date.now();
      expect(await closed).toBe(1006);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe.skipIf(!process.env.LIVE)('flipster live (public, audit)', () => {
  it('captures the x-ratelimit-* headers on a public call', async () => {
    const c = new FlipsterClient();
    expect(await c.ping()).toEqual({});
    const rl = c.getRateLimit();
    expect(rl?.limit).toBeGreaterThan(0);
    expect(rl?.remaining).toBeGreaterThanOrEqual(0);
    expect(rl?.reset).toBeGreaterThan(1_700_000_000);
  });
  it('server time is a 19-digit nanosecond string (not a lossy JSON number)', async () => {
    const { serverTime } = await new FlipsterClient().getServerTime();
    expect(typeof serverTime).toBe('string');
    expect(serverTime).toMatch(/^\d{19}$/);
  });
});
