import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionableError } from '../../../core/errors';
import { FlipsterApiError, FlipsterClient, normalizePath, parseFlipsterError, validatePlaceOrder } from '../client';
import { registerFlipsterCommands } from '../commands';
import { buildRawRequest } from '../commands/raw';
import {
  buildClosePosition,
  buildHistoryQuery,
  buildKlineQuery,
  buildLeverage,
  buildMarginAdjust,
  buildOpenPosition,
  buildPlaceOrder,
  buildTpSl,
  buildUpdatePositionSize,
  parseTradeMode,
} from '../commands/shared';
import { buildSortedQuery, flipsterAuthHeaders, signFlipster } from '../signing';
import type { AccountInfo, MarginInfo, Position } from '../types';
import {
  computeAccountEquity,
  convertMinutesToInterval,
  getAmountDigitFromUnitOrderQty,
  getPriceDigitFromTickSize,
  marginRows,
  msToNs,
  nsToMs,
  parseKlineInterval,
  snapToStep,
} from '../utils';
import { FlipsterStream, isDocumentedTopic } from '../ws';

const SECRET = 'test-secret-key';
const NOW_MS = 1_700_000_000_000; // → expires 1700000030 with the default 30 s offset

// Vectors produced by the official Python example in https://api-docs.flipster.io/quick-tutorial
// (generate_api_key_signature) with secret "test-secret-key".
const DOC_VECTORS: Array<[string, string, number, string, string]> = [
  ['GET', '/api/v1/account', 1700000000, '', '8b516429cd71130bd88fc784fe290e29b5231bc792a736fb3806b7f163ca713f'],
  [
    'GET',
    '/api/v1/market/kline?endTime=1700000000000000000&interval=60&limit=100&startTime=1699640000000000000&symbol=BTCUSDT.PERP',
    1700000030,
    '',
    '78789c494bc6a84e6557b9d0a03cf5d3b40755a1f75f8fd02f399cfaf4ba9196',
  ],
  [
    'POST',
    '/api/v1/trade/order',
    1700000030,
    '{"symbol":"BTCUSDT.PERP","side":"BUY","type":"MARKET","quantity":"0.01"}',
    '216ebe9a09c96cce0c7bf7685770da689ffb2efcbc8d8f0c2902d7fc0d84c75e',
  ],
  [
    'DELETE',
    '/api/v1/trade/order',
    1700000030,
    '{"symbol":"BTCUSDT.PERP","orderId":"0b5c3f9e-1a2b-4c3d-8e9f-0123456789ab"}',
    '1facdd1b711f84e3b195d47b73a3e8aa818894279520d51a45d42a9e8ea08f81',
  ],
  ['GET', '/api/v1/stream', 1700000030, '', 'dab21c75abd7c6c4438322c79cdedfad5e79e969eccf05eaa32b8087dfd996ba'],
];

const client = () => new FlipsterClient({ apiKey: '3|key', secretKey: SECRET }, { now: () => NOW_MS });

describe('flipster signing', () => {
  it.each(DOC_VECTORS)('matches the doc example: %s %s', (method, path, expires, body, expected) => {
    expect(signFlipster(SECRET, method, path, expires, body)).toBe(expected);
  });

  it('builds headers with absolute expires = floor(now/1000) + 30', () => {
    const h = flipsterAuthHeaders('3|key', SECRET, 'GET', '/api/v1/account', '', { nowMs: NOW_MS + 999 });
    expect(h).toEqual({ 'api-key': '3|key', 'api-expires': '1700000030', 'api-signature': signFlipster(SECRET, 'GET', '/api/v1/account', 1700000030) });
  });

  it('sorts and encodes query params, skipping empty values', () => {
    expect(buildSortedQuery({ symbol: 'BTCUSDT.PERP', interval: '1D', limit: 100, x: undefined, y: null, z: '' })).toBe(
      'interval=1D&limit=100&symbol=BTCUSDT.PERP',
    );
    expect(buildSortedQuery({ a: 'x y/z' })).toBe('a=x%20y%2Fz');
  });
});

describe('flipster request building', () => {
  it('signs the versioned path with the sorted query (kline doc vector)', () => {
    const req = client().prepare('GET', '/market/kline', {
      query: { symbol: 'BTCUSDT.PERP', interval: '60', startTime: '1699640000000000000', endTime: '1700000000000000000', limit: 100 },
      auth: true,
    });
    expect(req.url).toBe(`https://trading-api.flipster.io${DOC_VECTORS[1][1]}`);
    expect(req.headers['api-expires']).toBe('1700000030');
    expect(req.headers['api-signature']).toBe(DOC_VECTORS[1][4]);
    expect(req.body).toBe('');
  });

  it('signs the exact JSON body (place order doc vector)', () => {
    const req = client().prepare('POST', '/trade/order', {
      body: { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', quantity: '0.01', price: undefined },
      auth: true,
    });
    expect(req.body).toBe(DOC_VECTORS[2][3]);
    expect(req.headers['api-signature']).toBe(DOC_VECTORS[2][4]);
    expect(req.headers['Content-Type']).toBe('application/json');
  });

  it('omits auth headers for public calls and fails clearly without credentials', () => {
    const pub = new FlipsterClient().prepare('GET', '/public/time');
    expect(pub.headers['api-key']).toBeUndefined();
    expect(() => new FlipsterClient().prepare('GET', '/account', { auth: true })).toThrow(ActionableError);
  });

  it('applies the syncTime offset to api-expires', async () => {
    const c = client();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ serverTime: msToNs(NOW_MS + 5_000) }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(await c.syncTime()).toBe(5_000);
      expect(c.wsAuthHeaders()['api-expires']).toBe('1700000035');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('normalizes raw paths', () => {
    expect(normalizePath('/api/v1/trade/order')).toBe('/trade/order');
    expect(normalizePath('api/v1/trade/order')).toBe('/trade/order');
    expect(normalizePath('/trade/order')).toBe('/trade/order');
    expect(buildRawRequest('delete', '/api/v1/trade/order', { a: 1 })).toEqual({ method: 'DELETE', path: '/trade/order', params: { a: 1 } });
    expect(() => buildRawRequest('FOO', '/x')).toThrow(/method/);
    expect(() => buildRawRequest('GET', '/x', [1])).toThrow(/object/);
  });
});

describe('flipster transport (mocked fetch)', () => {
  let calls: Array<{ url: string; init: RequestInit }>;
  let responses: Array<{ status: number; body: unknown }>;

  beforeEach(() => {
    calls = [];
    responses = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        const r = responses.shift() ?? { status: 200, body: {} };
        return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const header = (i: number, name: string) => (calls[i].init.headers as Record<string, string>)[name];

  it('sends cancel as DELETE with a signed JSON body', async () => {
    await client().cancelOrder({ symbol: 'BTCUSDT.PERP', orderId: '0b5c3f9e-1a2b-4c3d-8e9f-0123456789ab' });
    expect(calls[0].url).toBe('https://trading-api.flipster.io/api/v1/trade/order');
    expect(calls[0].init.method).toBe('DELETE');
    expect(calls[0].init.body).toBe(DOC_VECTORS[3][3]);
    expect(header(0, 'api-signature')).toBe(DOC_VECTORS[3][4]);
  });

  it('routes position endpoints by symbol and slot', async () => {
    const c = client();
    await c.openPosition({ symbol: 'BTCUSDT.PERP', side: 'BUY', leverage: 5, quantity: '0.01' });
    await c.closePosition({ symbol: 'BTCUSDT.PERP', slot: 2, side: 'SELL' });
    await c.updatePositionSize({ symbol: 'BTCUSDT.PERP', slot: 2, side: 'BUY', amount: '50' });
    await c.adjustPositionMargin({ symbol: 'BTCUSDT.PERP', slot: 2, amount: '-10' });
    await c.setPositionLeverage({ symbol: 'BTCUSDT.PERP', slot: 0, leverage: 3 });
    expect(calls.map((x) => `${x.init.method} ${x.url.replace('https://trading-api.flipster.io', '')} ${x.init.body}`)).toEqual([
      'POST /api/v1/trade/positions/BTCUSDT.PERP {"side":"BUY","leverage":5,"quantity":"0.01"}',
      'DELETE /api/v1/trade/positions/BTCUSDT.PERP/2 {"side":"SELL"}',
      'PUT /api/v1/trade/positions/BTCUSDT.PERP/2/size {"side":"BUY","amount":"50"}',
      'PUT /api/v1/trade/positions/BTCUSDT.PERP/2/margin {"amount":"-10"}',
      'PUT /api/v1/trade/positions/BTCUSDT.PERP/0/leverage {"leverage":3}',
    ]);
  });

  it('maps the other trade/account endpoints', async () => {
    const c = client();
    await c.setTpSl({ symbol: 'BTCUSDT.PERP', orderId: 'o1', newStopLossPrice: '80000' });
    await c.setLeverage({ symbol: 'BTCUSDT.PERP', leverage: 10, marginType: 'CROSS' });
    await c.adjustMargin({ symbol: 'BTCUSDT.PERP', amount: '5', type: 2 });
    await c.setTradeMode({ tradeMode: 'MULTIPLE_POSITIONS' });
    await c.getExecutionHistory({ symbol: 'BTCUSDT.PERP', execType: 'FUNDING', count: 10 });
    await c.getOrderHistory({ productType: 'PERPETUAL', before: 'u1' });
    await c.getRefereeInfo({ count: 100, userId: 7 });
    expect(calls.map((x) => `${x.init.method} ${x.url.replace('https://trading-api.flipster.io', '')} ${x.init.body ?? ''}`)).toEqual([
      'PUT /api/v1/trade/order {"symbol":"BTCUSDT.PERP","orderId":"o1","newStopLossPrice":"80000"}',
      'POST /api/v1/trade/leverage {"symbol":"BTCUSDT.PERP","leverage":10,"marginType":"CROSS"}',
      'POST /api/v1/trade/margin {"symbol":"BTCUSDT.PERP","amount":"5","type":2}',
      'PUT /api/v1/account/trade-mode {"tradeMode":"MULTIPLE_POSITIONS"}',
      'GET /api/v1/trade/execution/history?count=10&execType=FUNDING&symbol=BTCUSDT.PERP ',
      'GET /api/v1/trade/order/history?before=u1&productType=PERPETUAL ',
      'GET /api/v1/affiliate/referee-info?count=100&userId=7 ',
    ]);
    // the signature covers exactly the query string that was sent
    expect(header(4, 'api-signature')).toBe(
      signFlipster(SECRET, 'GET', '/api/v1/trade/execution/history?count=10&execType=FUNDING&symbol=BTCUSDT.PERP', 1700000030),
    );
  });

  it('throws FlipsterApiError for documented and string error bodies', async () => {
    responses.push({ status: 400, body: { error: { type: 'NotEnoughBalance', message: 'not enough balance', code: 1001 } } });
    const err = (await client()
      .placeOrder({ symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', quantity: '1' })
      .catch((e) => e)) as FlipsterApiError;
    expect(err).toBeInstanceOf(FlipsterApiError);
    expect(err.type).toBe('NotEnoughBalance');
    expect(err.status).toBe(400);
    expect(err.errorCode).toBe(1001);
    expect(err.code).toBe('NotEnoughBalance');

    responses.push({ status: 401, body: { error: 'api.unauthorized' } });
    const e2 = (await client().getAccountInfo().catch((e) => e)) as FlipsterApiError;
    expect(e2.type).toBe('api.unauthorized');
    expect(e2.message).toBe('[flipster] api.unauthorized (HTTP 401 GET /api/v1/account)');
  });

  it('returns CSV text verbatim and sends Accept text/csv', async () => {
    responses.push({ status: 200, body: 'date,totalRewards\n20261201T00,1.5\n' });
    const csv = await client().downloadRefereeHistory({ startDate: '2026-12-01' });
    expect(csv).toBe('date,totalRewards\n20261201T00,1.5\n');
    expect(header(0, 'Accept')).toBe('text/csv');
  });

  it('cancelAllOrders cancels each pending order and reports failures', async () => {
    responses.push({
      status: 200,
      body: { orders: [{ orderId: 'a', symbol: 'BTCUSDT.PERP' }, { orderId: 'b', symbol: 'ETHUSDT.PERP' }] },
    });
    responses.push({ status: 200, body: {} });
    responses.push({ status: 400, body: { error: { type: 'OrderNotFound', message: 'gone' } } });
    const res = await client().cancelAllOrders();
    expect(res.cancelled).toEqual(['a']);
    expect(res.failed).toEqual([{ orderId: 'b', symbol: 'ETHUSDT.PERP', error: expect.stringContaining('OrderNotFound') }]);
    expect(calls[2].init.body).toBe('{"symbol":"ETHUSDT.PERP","orderId":"b"}');
  });

  it('getAccountEquity reads positions only when isolated margin is reserved', async () => {
    responses.push({ status: 200, body: { totalWalletBalance: '100', totalUnrealizedPnl: '5' } });
    responses.push({ status: 200, body: [{ marginBalance: '90', reservedForIsolatedMargin: '0', crossMarginAvailable: '80' }] });
    const eq = await client().getAccountEquity();
    expect(calls).toHaveLength(2);
    expect(eq.total).toBe('105');
    expect(eq.crossAvailable).toBe('80');

    calls.length = 0;
    responses.push({ status: 200, body: { totalWalletBalance: '10', totalUnrealizedPnl: '0' } });
    responses.push({ status: 200, body: { margins: [{ marginBalance: '50', reservedForIsolatedMargin: '20', crossMarginAvailable: '30' }] } });
    responses.push({ status: 200, body: [{ marginType: 'ISOLATED', positionQty: '1', unrealizedPnl: '-2.5' }] });
    const eq2 = await client().getAccountEquity();
    expect(calls).toHaveLength(3);
    expect(calls[2].url).toContain('/api/v1/account/position');
    expect(eq2.total).toBe('67.5');
  });
});

describe('flipster validation guards', () => {
  const c = client();
  it('rejects timeInForce on MARKET and missing/duplicate sizes', () => {
    expect(() => validatePlaceOrder({ symbol: 'X.PERP', side: 'BUY', type: 'MARKET', quantity: '1', timeInForce: 'IOC' })).toThrow(/MARKET/);
    expect(() => validatePlaceOrder({ symbol: 'X.PERP', side: 'BUY', type: 'MARKET' })).toThrow(/quantity or amount/);
    expect(() => validatePlaceOrder({ symbol: 'X.PERP', side: 'BUY', type: 'MARKET', quantity: '1', amount: '2' })).toThrow(/exclusive/);
    expect(() => validatePlaceOrder({ symbol: 'X.PERP', side: 'BUY', type: 'STOP_MARKET', quantity: '1' })).toThrow(/trigger/);
    expect(() => validatePlaceOrder({ symbol: 'X.PERP', side: 'BUY', type: 'LIMIT', quantity: '1', limitPrice: '1', price: '1' })).toThrow(/STOP_LIMIT/);
  });
  it('enforces leverage, slot, kline limit and referee count bounds before any request', () => {
    expect(() => c.setLeverage({ symbol: 'X.PERP', leverage: 101, marginType: 'CROSS' })).toThrow(/leverage/);
    expect(() => c.setPositionLeverage({ symbol: 'X.PERP', slot: -1, leverage: 2 })).toThrow(/slot/);
    expect(() => c.getKline({ symbol: 'X.PERP', interval: '1', startTime: '1', endTime: '2', limit: 50 })).toThrow(/100 and 1000/);
    expect(() => c.getRefereeInfo({ count: 0 })).toThrow(/count/);
    expect(() => c.adjustMargin({ symbol: 'X.PERP', amount: '1', type: 3 as 1 })).toThrow(/type/);
  });
  it('parses error bodies', () => {
    expect(parseFlipsterError({ error: 'api.unauthorized' })).toEqual({ type: 'api.unauthorized', message: 'api.unauthorized' });
    expect(parseFlipsterError({ error: { type: 'UserNotKol' } })).toEqual({ type: 'UserNotKol', message: 'UserNotKol', code: undefined });
    expect(parseFlipsterError('Invalid Origin')).toBeNull();
  });
});

describe('flipster account equity (production two-formula max)', () => {
  const acc = (w: string, u: string) => ({ totalWalletBalance: w, totalUnrealizedPnl: u }) as AccountInfo;
  const mg = (rows: Array<Partial<MarginInfo>>) => rows as MarginInfo[];
  const pos = (rows: Array<Partial<Position>>) => rows as Position[];

  it('takes /account when it is larger (D2-like)', () => {
    const r = computeAccountEquity(acc('5800', '92'), mg([{ marginBalance: '5466', reservedForIsolatedMargin: '0', crossMarginAvailable: '5000' }]), []);
    expect(r).toMatchObject({ total: '5892', walletTotal: '5892', marginsTotal: '5466', crossAvailable: '5000' });
  });
  it('takes the margin formula when it is larger (D1-like) and adds isolated margin + uPnL', () => {
    const r = computeAccountEquity(
      acc('3300', '3'),
      { margins: mg([{ marginBalance: '5800', reservedForIsolatedMargin: '100', crossMarginAvailable: '10' }]) },
      pos([
        { marginType: 'ISOLATED', positionQty: '2', unrealizedPnl: '24' },
        { marginType: 'CROSS', positionQty: '1', unrealizedPnl: '999' },
        { marginType: 'ISOLATED', positionQty: '0', unrealizedPnl: null },
      ]),
    );
    expect(r).toMatchObject({ total: '5924', walletTotal: '3303', marginsTotal: '5924', isolatedMargin: '100', isolatedUpnl: '24' });
  });
  it('drops the margin formula when an isolated uPnL is null or positions are unknown', () => {
    const margins = mg([{ marginBalance: '9000', reservedForIsolatedMargin: '10' }]);
    expect(computeAccountEquity(acc('100', '0'), margins, pos([{ marginType: 'ISOLATED', positionQty: '1', unrealizedPnl: null }]))?.total).toBe('100');
    expect(computeAccountEquity(acc('100', '0'), margins, null)?.marginsTotal).toBeNull();
  });
  it('returns null when neither formula is usable', () => {
    expect(computeAccountEquity(null, null, null)).toBeNull();
    expect(computeAccountEquity(acc('-1', '0'), [], [])).toBeNull();
  });
  it('accepts both margin response shapes', () => {
    expect(marginRows([{ currency: 'USDT' } as MarginInfo])).toHaveLength(1);
    expect(marginRows({ margins: [{ currency: 'USDT' } as MarginInfo] })).toHaveLength(1);
    expect(marginRows(null)).toEqual([]);
  });
});

describe('flipster utils', () => {
  it('converts ms ↔ ns without float loss', () => {
    expect(msToNs(1_700_000_000_123)).toBe('1700000000123000000');
    expect(nsToMs('1796377313840923555')).toBe(1796377313840);
  });
  it('parses kline intervals', () => {
    expect(parseKlineInterval('60')).toBe('60');
    expect(parseKlineInterval('1h')).toBe('60');
    expect(parseKlineInterval('4h')).toBe('240');
    expect(parseKlineInterval('1d')).toBe('1D');
    expect(parseKlineInterval('1w')).toBe('1W');
    expect(parseKlineInterval('1M')).toBe('1M');
    expect(() => parseKlineInterval('2m')).toThrow();
    expect(convertMinutesToInterval(1440)).toBe('1D');
    expect(() => convertMinutesToInterval(2)).toThrow();
  });
  it('derives digits and snaps to steps', () => {
    expect(getPriceDigitFromTickSize('0.01')).toBe(2);
    expect(getPriceDigitFromTickSize('0.50')).toBe(1);
    expect(getPriceDigitFromTickSize('1')).toBe(0);
    expect(getAmountDigitFromUnitOrderQty('0.0001')).toBe(4);
    expect(snapToStep('0.123456', '0.001')).toBe('0.123');
    expect(snapToStep('0.1235', '0.001', 'round')).toBe('0.124');
    expect(snapToStep('101.3', '0.5', 'ceil')).toBe('101.5');
    expect(snapToStep('7', '5')).toBe('5');
  });
});

describe('flipster CLI builders', () => {
  it('maps order types to Place Order bodies', () => {
    expect(buildPlaceOrder({ symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'MARKET', qty: '0.01' })).toEqual({
      symbol: 'BTCUSDT.PERP',
      side: 'BUY',
      type: 'MARKET',
      quantity: '0.01',
    });
    expect(buildPlaceOrder({ symbol: 'S.PERP', side: 'SELL', type: 'LIMIT', amount: '100', bbo: true, tif: 'IOC', reduceOnly: true })).toEqual({
      symbol: 'S.PERP',
      side: 'SELL',
      type: 'LIMIT',
      amount: '100',
      priceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1',
      reduceOnly: true,
      timeInForce: 'IOC',
    });
    expect(buildPlaceOrder({ symbol: 'S.PERP', side: 'BUY', type: 'STOP_MARKET', qty: '1', triggerPrice: '86000' })).toMatchObject({ price: '86000' });
    expect(buildPlaceOrder({ symbol: 'S.PERP', side: 'BUY', type: 'STOP_LIMIT', qty: '1', triggerPrice: '86000', price: '86100' })).toMatchObject({
      price: '86000',
      limitPrice: '86100',
    });
    expect(() => buildPlaceOrder({ symbol: 'S.PERP', side: 'BUY', type: 'LIMIT', qty: '1' })).toThrow(/--price/);
    expect(() => buildPlaceOrder({ symbol: 'S.PERP', side: 'BUY', type: 'STOP_MARKET', qty: '1', price: '1' })).toThrow(/trigger/);
    expect(() => buildPlaceOrder({ symbol: 'S.PERP', side: 'BUY', type: 'MARKET', qty: '1', price: '1' })).toThrow(/market/);
  });

  it('builds TP/SL updates (limit price implies LIMIT)', () => {
    expect(buildTpSl({ symbol: 'S.PERP', orderId: 'o', tp: '10', tpLimitPrice: '9.9', sl: '8', slBbo: true })).toEqual({
      symbol: 'S.PERP',
      orderId: 'o',
      newTakeProfitPrice: '10',
      newTakeProfitOrderType: 'LIMIT',
      newTakeProfitLimitPrice: '9.9',
      newStopLossPrice: '8',
      newStopLossOrderType: 'LIMIT',
      newStopLossPriceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1',
    });
    expect(() => buildTpSl({ symbol: 'S.PERP', orderId: 'o' })).toThrow(/at least one/);
    expect(() => buildTpSl({ symbol: 'S.PERP', orderId: 'o', tpType: 'MARKET', tpLimitPrice: '1' })).toThrow(/LIMIT/);
  });

  it('builds position requests', () => {
    expect(buildOpenPosition({ symbol: 'S.PERP', side: 'SELL', leverage: 3, amount: '50', marginType: 'CROSS', tif: 'IOC' })).toEqual({
      symbol: 'S.PERP',
      side: 'SELL',
      leverage: 3,
      marginType: 'CROSS',
      amount: '50',
      timeInForce: 'IOC',
    });
    expect(() => buildOpenPosition({ symbol: 'S.PERP', side: 'SELL', leverage: 3 })).toThrow(/exactly one/);
    expect(buildClosePosition({ symbol: 'S.PERP', slot: 1, side: 'BUY', type: 'LIMIT', price: '5', tif: 'GTC' })).toEqual({
      symbol: 'S.PERP',
      slot: 1,
      side: 'BUY',
      type: 'LIMIT',
      price: '5',
      timeInForce: 'GTC',
    });
    expect(() => buildClosePosition({ symbol: 'S.PERP', slot: 1, side: 'BUY', price: '5' })).toThrow(/limit/);
    expect(buildUpdatePositionSize({ symbol: 'S.PERP', slot: 0, side: 'BUY', qty: '1', type: 'LIMIT', bbo: true })).toEqual({
      symbol: 'S.PERP',
      slot: 0,
      side: 'BUY',
      type: 'LIMIT',
      quantity: '1',
      priceMatchStrategy: 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1',
    });
  });

  it('routes margin and leverage by --slot', () => {
    expect(buildMarginAdjust({ symbol: 'S.PERP', amount: '10', action: 'reduce' })).toEqual({ endpoint: 'symbol', request: { symbol: 'S.PERP', amount: '10', type: 2 } });
    expect(buildMarginAdjust({ symbol: 'S.PERP', amount: '10', action: 'reduce', slot: 1 })).toEqual({
      endpoint: 'slot',
      request: { symbol: 'S.PERP', slot: 1, amount: '-10' },
    });
    expect(buildMarginAdjust({ symbol: 'S.PERP', amount: '10', action: 'add', slot: 0 }).request).toMatchObject({ amount: '10' });
    expect(buildLeverage({ symbol: 'S.PERP', leverage: 5, marginType: 'ISOLATED' })).toEqual({
      endpoint: 'symbol',
      request: { symbol: 'S.PERP', leverage: 5, marginType: 'ISOLATED' },
    });
    expect(buildLeverage({ symbol: 'S.PERP', leverage: 5, slot: 2 })).toEqual({ endpoint: 'slot', request: { symbol: 'S.PERP', slot: 2, leverage: 5 } });
    expect(() => buildLeverage({ symbol: 'S.PERP', leverage: 5 })).toThrow(/margin-type/);
  });

  it('derives kline windows and history cursors in nanoseconds', () => {
    expect(buildKlineQuery({ symbol: 'S.PERP', interval: '60' }, NOW_MS)).toEqual({
      symbol: 'S.PERP',
      interval: '60',
      startTime: msToNs(NOW_MS - 100 * 3_600_000),
      endTime: msToNs(NOW_MS),
    });
    expect(buildKlineQuery({ symbol: 'S.PERP', interval: '1D', limit: 200, end: NOW_MS }).startTime).toBe(msToNs(NOW_MS - 200 * 86_400_000));
    expect(() => buildKlineQuery({ symbol: 'S.PERP', interval: '1', start: NOW_MS, end: NOW_MS })).toThrow(/before/);
    expect(buildHistoryQuery({ symbol: 'S.PERP', limit: 5, start: 1000, execType: 'TRADE' })).toEqual({
      symbol: 'S.PERP',
      count: 5,
      startTime: '1000000000',
      execType: 'TRADE',
    });
    expect(() => buildHistoryQuery({ before: 'a', after: 'b' })).toThrow(/exclusive/);
    expect(parseTradeMode('multi')).toBe('MULTIPLE_POSITIONS');
    expect(parseTradeMode('one-way')).toBe('ONE_WAY');
  });

  it('maps CLI flags to the dry-run payload without touching the network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const program = new Command().exitOverride();
      registerFlipsterCommands(program.command('flipster'));
      await program.parseAsync(
        ['flipster', 'order', 'create', '-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'limit', '-q', '0.5', '-p', '95000', '--tif', 'ioc', '--json'],
        { from: 'user' },
      );
      const out = JSON.parse(log.mock.calls.map((c) => c.join(' ')).join('\n'));
      expect(out).toMatchObject({
        dryRun: true,
        action: 'order.create',
        request: { symbol: 'BTCUSDT.PERP', side: 'BUY', type: 'LIMIT', quantity: '0.5', price: '95000', timeInForce: 'IOC' },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('flipster websocket', () => {
  it('signs the handshake over GET /api/v1/stream', () => {
    const s = new FlipsterStream({ apiKey: '3|key', secretKey: SECRET });
    const h = s.authHeaders(NOW_MS);
    expect(h['api-expires']).toBe('1700000030');
    expect(h['api-signature']).toBe(DOC_VECTORS[4][4]);
    expect(h['api-signature']).toBe(createHmac('sha256', SECRET).update('GET/api/v1/stream1700000030').digest('hex'));
  });
  it('recognises documented topics', () => {
    expect(isDocumentedTopic('ticker.BTCUSDT.PERP')).toBe(true);
    expect(isDocumentedTopic('kline.1D.BTCUSDT.PERP')).toBe(true);
    expect(isDocumentedTopic('kline.2.BTCUSDT.PERP')).toBe(false);
    expect(isDocumentedTopic('orderbook.ETHUSDT.PERP')).toBe(true);
    expect(isDocumentedTopic('account.position')).toBe(true);
    expect(isDocumentedTopic('account.order')).toBe(false);
  });
  it('requires credentials for the handshake', () => {
    expect(() => new FlipsterStream({}).authHeaders()).toThrow(ActionableError);
  });
});

describe.skipIf(!process.env.LIVE)('flipster live (public)', () => {
  const pub = new FlipsterClient();
  it('pings', async () => {
    expect(await pub.ping()).toEqual({});
    expect(await pub.isAlive()).toBe(true);
  });
  it('returns server time in nanoseconds close to the local clock', async () => {
    const { serverTime } = await pub.getServerTime();
    expect(serverTime).toMatch(/^\d{19}$/);
    expect(Math.abs(nsToMs(serverTime) - Date.now())).toBeLessThan(60_000);
    expect(Math.abs(await new FlipsterClient().syncTime())).toBeLessThan(60_000);
  });
  it('maps the unauthenticated market-data rejection to FlipsterApiError (no credentials sent)', async () => {
    const err = (await pub.rawRequest('GET', '/market/ticker', { symbol: 'BTCUSDT.PERP' }).catch((e) => e)) as FlipsterApiError;
    expect(err).toBeInstanceOf(FlipsterApiError);
    expect(err.status).toBe(401);
    expect(err.type).toBe('api.unauthorized');
  });
});
