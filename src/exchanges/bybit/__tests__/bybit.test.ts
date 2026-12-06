import { createHmac, createVerify, generateKeyPairSync } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../../core/http';
import { BybitApiError, BybitClient, validatePlaceOrder } from '../client';
import { buildCollateralBatch, parseDemoFunds } from '../commands/account';
import { klineRequest } from '../commands/market';
import { buildAmendRequest, buildBatchRequest, buildOrderRequest, orderNote } from '../commands/order';
import { buildTradingStopRequest } from '../commands/position';
import { buildRawRequest } from '../commands/raw';
import { parseKlineInterval, resolveEnv } from '../commands/shared';
import { buildStrategyRequest } from '../commands/strategy';
import { buildTransferRequest, buildUniversalTransferRequest, buildWithdrawRequest } from '../commands/wallet';
import {
  FullOrderbookSync,
  adlAlertTopic,
  applyOrderbookPush,
  convertMinutesToInterval,
  countDecimals,
  floorQtyToStep,
  getOrderbookLevels,
  hedgePositionIdx,
  mergeTickerPush,
  orderbookTopic,
  privateTopic,
  roundPriceToTick,
} from '../helpers';
import {
  buildRestAuthHeaders,
  buildSignedBody,
  buildSignedQuery,
  buildWsAuthMessage,
  detectSignType,
  restSignPayload,
  signMessage,
} from '../signing';
import type { InstrumentInfo } from '../types';
import { BybitWebSocket, buildWsTradeRequest, bybitWsUrl, isWsAuthSuccess, isWsPong, isWsSubscribeAck } from '../ws';

// ─── Fixed vectors ─────────────────────────────────────────────────────
// Sign strings are the docs' examples (/v5/guide "Create A Request"); the docs hide their secret, so
// expected values were produced independently with `openssl dgst -sha256 -hmac test-secret` and
// `openssl dgst -sha256 -sign test_rsa.pem | base64`.
const DOC_GET = '1658384314791XXXXXXXXXX5000category=option&symbol=BTC-29JUL22-25000-C';
const DOC_POST = '1658385579423XXXXXXXXXX5000{"category": "option"}';
const HMAC_GET = '236d8f7132d3e4c8bad803010e296f3d07211356e54c01455b26c8229a682297';
const HMAC_POST = '17a6bfe3e7a2aa41dffd3f16bfa0febb8b18ff79bb33de625705dc86876feffe';
const HMAC_WS = 'f072aab6fa18cd774da998325df6cfc87c3ccf10d5722e6b43b570c5feaf6172'; // GET/realtime1662350400000

// Test-only 1024-bit key generated for these vectors (not a credential).
const TEST_RSA_PEM = `-----BEGIN PRIVATE KEY-----
MIICdQIBADANBgkqhkiG9w0BAQEFAASCAl8wggJbAgEAAoGBAKMtg3j3tAHvLeDU
Ii0Atoio25YXbsAvp/1iY3ZiFGPh73xVmLiU2tzg/+htp3r/fnwgwy/7+0Qt5UnN
TId3mLlpCfeS/HjhW2MMk1FyKSVUnJD/w6uAdUVFlkRxFh1gowlnBOv8KHkb+KaQ
9TNjTXKm80RDe77HQFGNwryX3lH3AgMBAAECgYBaBVLhmm2hH41E2mLcRudsbxNt
MxIzTlcz72KFvcgX7l4LTsGJGv2/GxWy6UObFHZ4Di8AOtg8ncE/vNW6al1DEn6x
OkLLecrJwnOuPaoHjgZg7YnrkayXvaMZx2qxsSY93m0IwzH3+zGe9XrXwkiXXdhD
ia9QHAfTPlVKjgpP2QJBANeACcHBzjHqSka5VTH2sZiMYOjqPBT9sokJBfF3YRoA
08v4DkuVNeIz9vEm4eTDEDiAHNqgXHg+gWAtom0Wk5UCQQDB2C+eLX3W7bY8t8nB
otWPZizgD4CLKnglq/w6LyE/Kf6SAHzafpQvMyK4FjhrwNDUV7a8aM6KZlsra0cb
AWxbAkBkrBPiyD8jYmhAkeQS60QcF7hOFt7qj3oQOn7kRvi9xRUsfD1xYctCWTRL
g/aTf+zb+D2ChNet9MVLwQXYIGvhAkA778SJfDd0xXubupg/r0GpXUZy4Vg1r6QG
we7zbq8xAKMeMdhpFspq7bzGfthjOPNZNOXjy+RRFuUJv9n0l7QRAkBJSzeeKW8a
lenAA9rp4C8XnK+OdJtiS9yrjM5GK5eUXhCbvvWPZCzbq0w7/P2uMIGOZ6Ye5RXV
xo3sZWeKJNcY
-----END PRIVATE KEY-----`;
const RSA_GET =
  'cGHEAwalCIxO2WoUZRfuqR26BHd53ZVnUCd4NZ1pfHq9xvvSQtgOzXu8fRlfDMUxeJPJnmiSjkFmupb3StNCWOy2AP/VeYC+9NAbvB7J7711y3kX/dmxb4E5djcpaJ6wyugDpmxkQfpDZ6MnxNUPhY/2ILIy6Y/KkSAmwKG/QkU=';
const RSA_WS =
  'cMz2TLeQoT3lDSKjOhRGccPbfQEyBfJF2XRe4vz9XWfn+BB81WCBjHGsq7PtmUuoYHtjSqjsREIxH6RhERiNeRnwjxbljIG00H58HOVAhOlfGaQO9/2fsr6ags0FiEXzk0TBt3iPrxOV9lz7mqosod2KikyNfCNT/3aaSqlr618=';

describe('bybit signing', () => {
  it('HMAC-SHA256 hex over the docs GET/POST sign strings', () => {
    expect(restSignPayload('1658384314791', 'XXXXXXXXXX', '5000', 'category=option&symbol=BTC-29JUL22-25000-C')).toBe(DOC_GET);
    expect(signMessage('test-secret', DOC_GET)).toBe(HMAC_GET);
    expect(signMessage('test-secret', DOC_POST)).toBe(HMAC_POST);
  });

  it('RSA-SHA256 (PKCS#1 v1.5) base64, PEM with real or literal \\n newlines', () => {
    expect(detectSignType(TEST_RSA_PEM)).toBe('rsa');
    expect(detectSignType('test-secret')).toBe('hmac');
    expect(signMessage(TEST_RSA_PEM, DOC_GET)).toBe(RSA_GET);
    expect(signMessage(TEST_RSA_PEM.replace(/\n/g, '\\n'), DOC_GET)).toBe(RSA_GET);
    // bare base64 body (no PEM armor) with an explicit sign type
    const bare = TEST_RSA_PEM.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
    expect(signMessage(bare, DOC_GET, 'rsa')).toBe(RSA_GET);
  });

  it('RSA signatures verify with the public key (PKCS#1 RSA PRIVATE KEY format too)', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 1024,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const sig = signMessage(privateKey, 'payload');
    expect(createVerify('RSA-SHA256').update('payload').verify(publicKey, sig, 'base64')).toBe(true);
  });

  it('REST headers carry key, timestamp, recv window, sign and sign type 2', () => {
    const h = buildRestAuthHeaders({ apiKey: 'XXXXXXXXXX', secret: 'test-secret', timestamp: 1658384314791, recvWindow: 5000, payload: 'category=option&symbol=BTC-29JUL22-25000-C' });
    expect(h).toEqual({
      'X-BAPI-API-KEY': 'XXXXXXXXXX',
      'X-BAPI-TIMESTAMP': '1658384314791',
      'X-BAPI-RECV-WINDOW': '5000',
      'X-BAPI-SIGN': HMAC_GET,
      'X-BAPI-SIGN-TYPE': '2',
    });
  });

  it('WS auth signs "GET/realtime" + expires (HMAC and RSA)', () => {
    expect(buildWsAuthMessage('key', 'test-secret', 1662350400000)).toEqual({ op: 'auth', args: ['key', 1662350400000, HMAC_WS] });
    expect(buildWsAuthMessage('key', TEST_RSA_PEM, 1662350400000, { reqId: 'r1' })).toEqual({ req_id: 'r1', op: 'auth', args: ['key', 1662350400000, RSA_WS] });
  });

  it('query: keys sorted, empty values dropped, values encoded; pre-encoded cursors kept verbatim', () => {
    expect(buildSignedQuery({ symbol: 'BTCUSDT', category: 'linear', cursor: undefined, baseCoin: '', limit: 50 })).toBe('category=linear&limit=50&symbol=BTCUSDT');
    expect(buildSignedQuery({ vipLevel: 'No VIP', coin: ['BTC', 'ETH'] })).toBe('coin=BTC%2CETH&vipLevel=No%20VIP');
    expect(buildSignedQuery({ cursor: 'lastid%3D28659431%26lasttime%3D1796378100' })).toBe('cursor=lastid%3D28659431%26lasttime%3D1796378100');
    expect(buildSignedQuery({ cursor: 'page=2&x' })).toBe('cursor=page%3D2%26x');
    expect(buildSignedBody({ a: 1, b: undefined, c: null, d: [{ e: undefined, f: '1' }] })).toBe('{"a":1,"d":[{"f":"1"}]}');
  });
});

// ─── Transport (fetch mocked) ──────────────────────────────────────────

function mockFetch(responses: Array<{ status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift() ?? { body: { retCode: 0, retMsg: 'OK', result: {}, retExtInfo: {}, time: 0 } };
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status ?? 200, headers: r.headers });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const ok = (result: unknown, retExtInfo: unknown = {}) => ({ body: { retCode: 0, retMsg: 'OK', result, retExtInfo, time: 1 } });

describe('bybit client transport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('signed GET: sorted query in URL equals the signed payload, no body', async () => {
    const calls = mockFetch([ok({ list: [] })]);
    const c = new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });
    await c.getOpenOrders({ category: 'linear', symbol: 'BTCUSDT', limit: 10 });
    const { url, init } = calls[0];
    expect(url).toBe('https://api.bybit.com/v5/order/realtime?category=linear&limit=10&symbol=BTCUSDT');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    const h = init.headers as Record<string, string>;
    const expected = createHmac('sha256', 'test-secret').update(`${h['X-BAPI-TIMESTAMP']}k5000category=linear&limit=10&symbol=BTCUSDT`).digest('hex');
    expect(h['X-BAPI-SIGN']).toBe(expected);
    expect(h['X-BAPI-RECV-WINDOW']).toBe('5000');
  });

  it('signed POST: body bytes equal the signed payload; env/baseUrl select the host', async () => {
    const calls = mockFetch([ok({ orderId: '1', orderLinkId: '' })]);
    const c = new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { env: 'testnet', timeOffsetMs: 0 });
    await c.placeOrder({ category: 'linear', symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '0.001', price: '50000', positionIdx: undefined });
    const { url, init } = calls[0];
    expect(url).toBe('https://api-testnet.bybit.com/v5/order/create');
    expect(init.body).toBe('{"category":"linear","symbol":"BTCUSDT","side":"Buy","orderType":"Limit","qty":"0.001","price":"50000"}');
    const h = init.headers as Record<string, string>;
    expect(h['Content-Type']).toBe('application/json');
    expect(h['X-BAPI-SIGN']).toBe(createHmac('sha256', 'test-secret').update(`${h['X-BAPI-TIMESTAMP']}k10000${init.body}`).digest('hex'));
    expect(new BybitClient({}, { env: 'demo' }).baseUrl).toBe('https://api-demo.bybit.com');
    expect(new BybitClient({}, { baseUrl: 'https://api.bytick.com/' }).baseUrl).toBe('https://api.bytick.com');
  });

  it('public GET is unsigned', async () => {
    const calls = mockFetch([ok({ timeSecond: '1', timeNano: '1000000000' })]);
    await new BybitClient().getServerTime();
    expect((calls[0].init.headers as Record<string, string>)['X-BAPI-SIGN']).toBeUndefined();
  });

  it('retCode != 0 → BybitApiError with retCode / retExtInfo / result', async () => {
    mockFetch([{ body: { retCode: 110007, retMsg: 'ab not enough', result: { reasons: [1] }, retExtInfo: { x: 1 }, time: 1 } }]);
    const err = await new BybitClient({ apiKey: 'k', secretKey: 's' }).getAccountInfo().catch((e) => e);
    expect(err).toBeInstanceOf(BybitApiError);
    expect(err.retCode).toBe(110007);
    expect(err.code).toBe(110007);
    expect(err.result).toEqual({ reasons: [1] });
    expect(err.retExtInfo).toEqual({ x: 1 });
    expect(err.message).toContain('/v5/account/info');
  });

  it('non-2xx with a retCode body → BybitApiError; empty 401 stays HttpError', async () => {
    mockFetch([{ status: 403, body: { retCode: 10010, retMsg: 'Unmatched IP', result: {}, retExtInfo: {} } }, { status: 401, body: '' }]);
    const c = new BybitClient({ apiKey: 'k', secretKey: 's' });
    const e1 = await c.getAccountInfo().catch((e) => e);
    expect(e1).toBeInstanceOf(BybitApiError);
    expect(e1.retCode).toBe(10010);
    const e2 = await c.getAccountInfo().catch((e) => e);
    expect(e2).toBeInstanceOf(HttpError);
    expect(e2.status).toBe(401);
  });

  it('captures X-Bapi-Limit headers', async () => {
    mockFetch([{ ...ok({}), headers: { 'X-Bapi-Limit': '10', 'X-Bapi-Limit-Status': '9', 'X-Bapi-Limit-Reset-Timestamp': '1672738134824' } }]);
    const c = new BybitClient({ apiKey: 'k', secretKey: 's' });
    await c.getAccountInfo();
    expect(c.lastRateLimit).toEqual({ limit: 10, remaining: 9, resetTimestamp: 1672738134824 });
  });

  it('batch responses pair result.list with retExtInfo.list', async () => {
    mockFetch([ok({ list: [{ orderId: '1' }, { orderId: '' }] }, { list: [{ code: 0, msg: 'OK' }, { code: 10001, msg: 'bad' }] })]);
    const res = await new BybitClient({ apiKey: 'k', secretKey: 's' }).batchPlaceOrders({
      category: 'linear',
      request: [
        { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '1', price: '1' },
        { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '1', price: '1' },
      ],
    });
    expect(res.extInfo[1].code).toBe(10001);
    expect(res.list).toHaveLength(2);
  });

  it('setLeverage absorbs 110043 unless strict; other codes propagate', async () => {
    const c = new BybitClient({ apiKey: 'k', secretKey: 's' });
    const notModified = { body: { retCode: 110043, retMsg: 'leverage not modified', result: {}, retExtInfo: {} } };
    mockFetch([notModified, notModified, { body: { retCode: 10001, retMsg: 'x', result: {}, retExtInfo: {} } }]);
    const req = { category: 'linear' as const, symbol: 'BTCUSDT', buyLeverage: '5', sellLeverage: '5' };
    await expect(c.setLeverage(req)).resolves.toEqual({});
    await expect(c.setLeverage(req, { ignoreNotModified: false })).rejects.toMatchObject({ retCode: 110043 });
    await expect(c.setLeverage(req)).rejects.toMatchObject({ retCode: 10001 });
    await expect(c.setLeverage({ ...req, buyLeverage: '0.5' })).rejects.toThrow(/Invalid leverage/);
  });

  it('findInstrument maps 10001 (unknown symbol) to null', async () => {
    mockFetch([{ body: { retCode: 10001, retMsg: 'params error: symbol invalid', result: {}, retExtInfo: {} } }]);
    expect(await new BybitClient().findInstrument('linear', 'NOPEUSDT')).toBeNull();
  });

  it('syncServerTime applies server − local offset', async () => {
    const serverMs = Date.now() + 5000;
    mockFetch([ok({ timeSecond: String(Math.floor(serverMs / 1000)), timeNano: `${serverMs}000000` })]);
    const c = new BybitClient();
    const offset = await c.syncServerTime();
    expect(offset).toBeGreaterThan(4000);
    expect(c.timeOffsetMs).toBe(offset);
  });

  it('closePosition sends opposite-side reduce-only market orders on every open leg', async () => {
    const calls = mockFetch([
      ok({ list: [
        { symbol: 'BTCUSDT', side: 'Buy', size: '0.5', positionIdx: 1 },
        { symbol: 'BTCUSDT', side: 'Sell', size: '0.2', positionIdx: 2 },
        { symbol: 'BTCUSDT', side: '', size: '0', positionIdx: 0 },
      ] }),
      ok({ orderId: 'a' }),
      ok({ orderId: 'b' }),
    ]);
    const res = await new BybitClient({ apiKey: 'k', secretKey: 's' }).closePosition({ category: 'linear', symbol: 'btcusdt', slippagePercent: 50 });
    expect(res).toHaveLength(2);
    expect(JSON.parse(calls[1].init.body as string)).toMatchObject({ side: 'Sell', qty: '0.5', reduceOnly: true, positionIdx: 1, orderType: 'Market', slippageToleranceType: 'Percent', slippageTolerance: '10.00' });
    expect(JSON.parse(calls[2].init.body as string)).toMatchObject({ side: 'Buy', qty: '0.2', positionIdx: 2 });
  });

  it('spot placeMarketOrder forces marketUnit=baseCoin; transfers get a UUID; withdraw gets a timestamp', async () => {
    const calls = mockFetch([ok({}), ok({}), ok({})]);
    const c = new BybitClient({ apiKey: 'k', secretKey: 's' });
    await c.placeMarketOrder({ category: 'spot', symbol: 'BTCUSDT', side: 'Buy', qty: '0.01', slippagePercent: '0.001' });
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ marketUnit: 'baseCoin', slippageTolerance: '0.01' });
    await c.createInternalTransfer({ coin: 'usdt', amount: '1', fromAccountType: 'UNIFIED', toAccountType: 'FUND' });
    expect(JSON.parse(calls[1].init.body as string).transferId).toMatch(/^[0-9a-f-]{36}$/);
    await c.withdraw({ coin: 'usdt', address: 'a', amount: '1', chain: 'ETH', accountType: 'FUND' });
    expect(JSON.parse(calls[2].init.body as string)).toMatchObject({ coin: 'USDT', timestamp: expect.any(Number) });
  });
});

describe('bybit client validation (no network)', () => {
  const c = new BybitClient({ apiKey: 'k', secretKey: 's' });
  const base = { category: 'linear' as const, symbol: 'BTCUSDT', side: 'Buy' as const, orderType: 'Limit' as const, qty: '1', price: '1' };

  it('validatePlaceOrder', () => {
    expect(() => validatePlaceOrder({ ...base, price: undefined })).toThrow(/price/);
    expect(() => validatePlaceOrder({ ...base, qty: '0' })).toThrow(/qty/);
    expect(() => validatePlaceOrder({ ...base, qty: '0', reduceOnly: true, closeOnTrigger: true })).not.toThrow();
    expect(() => validatePlaceOrder({ ...base, orderLinkId: 'bad id!' })).toThrow(/orderLinkId/);
    expect(() => validatePlaceOrder({ ...base, reduceOnly: true, takeProfit: '2' })).toThrow(/reduceOnly/);
    expect(() => validatePlaceOrder({ ...base, slippageToleranceType: 'TickSize', slippageTolerance: '1.5' })).toThrow(/TickSize/);
  });

  it('rejects before sending', async () => {
    await expect(c.cancelAllOrders({ category: 'linear' })).rejects.toThrow(/symbol, baseCoin, settleCoin/);
    await expect(c.cancelOrder({ category: 'linear', symbol: 'BTCUSDT' })).rejects.toThrow(/orderId/);
    await expect(c.getPositions({ category: 'linear' })).rejects.toThrow(/symbol, settleCoin/);
    await expect(c.batchPlaceOrders({ category: 'spot', request: Array(11).fill({ symbol: 'X', side: 'Buy', orderType: 'Market', qty: '1' }) })).rejects.toThrow(/1-10/);
    await expect(c.batchAmendOrders({ category: 'linear', request: [{ symbol: 'X' }] })).rejects.toThrow(/orderId/);
    await expect(c.getFundingRateHistory({ category: 'linear', symbol: 'BTCUSDT', startTime: 1 })).rejects.toThrow(/endTime/);
    await expect(c.setDisconnectCancelAll({ product: 'DERIVATIVES', timeWindow: 2 })).rejects.toThrow(/3-300/);
    await expect(c.getAllCoinsBalance({ accountType: 'UNIFIED' })).rejects.toThrow(/1-10 coins/);
    await expect(c.createInternalTransfer({ coin: 'USDT', amount: '1', fromAccountType: 'FUND', toAccountType: 'FUND' })).rejects.toThrow(/differ/);
    await expect(c.preCheckOrder({ ...base, category: 'spot' })).rejects.toThrow(/linear \/ inverse \/ option/);
    await expect(c.setTradingStop({ category: 'linear', symbol: 'X', tpslMode: 'Partial', tpSize: '1', slSize: '2' })).rejects.toThrow(/tpSize/);
    await expect(new BybitClient().getAccountInfo()).rejects.toThrow(/apiKey and secretKey/);
  });
});

// ─── Helpers ───────────────────────────────────────────────────────────

const LINEAR_BTC = { symbol: 'BTCUSDT', priceFilter: { tickSize: '0.10' }, lotSizeFilter: { qtyStep: '0.001' } } as InstrumentInfo;
const SPOT_BTC = { symbol: 'BTCUSDT', priceFilter: { tickSize: '0.01' }, lotSizeFilter: { basePrecision: '0.000001' } } as InstrumentInfo;

describe('bybit helpers', () => {
  it('tick / step rounding with decimal strings', () => {
    expect(roundPriceToTick(LINEAR_BTC, 65000.26)).toBe('65000.3');
    expect(roundPriceToTick(LINEAR_BTC, '65000.26', 'floor')).toBe('65000.2');
    expect(roundPriceToTick(LINEAR_BTC, 65000.21, 'ceil')).toBe('65000.3');
    expect(() => roundPriceToTick(LINEAR_BTC, 0)).toThrow();
    expect(floorQtyToStep(LINEAR_BTC, 0.0129)).toBe('0.012');
    expect(floorQtyToStep(LINEAR_BTC, '0.0009')).toBe('0');
    expect(floorQtyToStep(SPOT_BTC, '0.0123456789')).toBe('0.012345');
    expect(countDecimals('0.10')).toBe(1);
    expect(countDecimals('0.0001')).toBe(4);
    expect(countDecimals('1')).toBe(0);
  });

  it('intervals and hedge positionIdx', () => {
    expect(convertMinutesToInterval(5)).toBe('5');
    expect(convertMinutesToInterval(1440)).toBe('D');
    expect(() => convertMinutesToInterval(7)).toThrow();
    expect(hedgePositionIdx('Buy')).toBe(1);
    expect(hedgePositionIdx('Sell')).toBe(2);
    expect(hedgePositionIdx('Sell', true)).toBe(1);
    expect(hedgePositionIdx('Buy', true)).toBe(2);
  });

  it('local orderbook: snapshot → delta (delete/insert/update) → u=1 reset; ignores pre-snapshot deltas', () => {
    const push = (type: 'snapshot' | 'delta', b: [string, string][], a: [string, string][], u: number) => ({ topic: 'orderbook.50.BTCUSDT', type, ts: u, data: { s: 'BTCUSDT', b, a, u, seq: u } });
    expect(applyOrderbookPush(undefined, push('delta', [['1', '1']], [], 5))).toBeUndefined();
    let book = applyOrderbookPush(undefined, push('snapshot', [['100', '1'], ['99', '2']], [['101', '1'], ['102', '3']], 10))!;
    book = applyOrderbookPush(book, push('delta', [['100', '0'], ['99.5', '4']], [['101', '5']], 11))!;
    expect(getOrderbookLevels(book, 5)).toEqual({ bids: [['99.5', '4'], ['99', '2']], asks: [['101', '5'], ['102', '3']] });
    book = applyOrderbookPush(book, push('delta', [['50', '1']], [], 1))!;
    expect(getOrderbookLevels(book).bids).toEqual([['50', '1']]);
    expect(book.u).toBe(1);
  });

  it('levels sort numerically, not lexically', () => {
    const book = { bids: new Map([['9.5', '1'], ['10.1', '1']]), asks: new Map([['100', '1'], ['20', '1']]), u: 1, seq: 1, ts: 1 };
    expect(getOrderbookLevels(book)).toEqual({ bids: [['10.1', '1'], ['9.5', '1']], asks: [['20', '1'], ['100', '1']] });
  });

  it('full orderbook sync: buffer, snapshot, continuity, resync', () => {
    const d = (u: number, b: [string, string][] = [], seq = u) => ({ topic: 'orderbook.full.X', type: 'delta' as const, ts: u, data: { s: 'X', b, a: [] as [string, string][], u, seq } });
    const s = new FullOrderbookSync();
    expect(s.onDelta(d(10, [['1', '1']]))).toBe('buffered');
    expect(s.onDelta(d(11, [['2', '1']]))).toBe('buffered');
    expect(s.onSnapshot({ b: [['1', '9']], a: [], u: 8, seq: 8 })).toBe(false); // older than buffer (gap 9)
    expect(s.onSnapshot({ b: [['1', '9']], a: [], u: 10, seq: 10 })).toBe(true); // drops u≤10, applies 11
    expect(s.book!.u).toBe(11);
    expect(getOrderbookLevels(s.book!).bids).toEqual([['2', '1'], ['1', '9']]);
    expect(s.onDelta(d(11))).toBe('ignored');
    expect(s.onDelta(d(12, [['2', '0']]))).toBe('applied');
    expect(getOrderbookLevels(s.book!).bids).toEqual([['1', '9']]);
    expect(s.onDelta(d(14))).toBe('resync');
    expect(s.synced).toBe(false);
  });

  it('ticker merge and topic names', () => {
    const snap = mergeTickerPush(undefined, { topic: 't', type: 'snapshot', data: { symbol: 'X', lastPrice: '1', bid1Price: '0.9' } });
    expect(mergeTickerPush(snap, { topic: 't', type: 'delta', data: { lastPrice: '2' } })).toEqual({ symbol: 'X', lastPrice: '2', bid1Price: '0.9' });
    expect(orderbookTopic('btcusdt', 200)).toBe('orderbook.200.BTCUSDT');
    expect(adlAlertTopic('inverse')).toBe('adlAlert.inverse');
    expect(adlAlertTopic('usdt')).toBe('adlAlert.USDT');
    expect(privateTopic('order', 'linear')).toBe('order.linear');
    expect(privateTopic('wallet', 'linear')).toBe('wallet');
    expect(privateTopic('dcp', 'inverse')).toBe('dcp.future');
    expect(privateTopic('dcp', 'spot')).toBe('dcp.spot');
    expect(() => privateTopic('position', 'spot')).toThrow();
  });
});

describe('bybit websocket frames', () => {
  it('URLs per env / channel', () => {
    expect(bybitWsUrl('mainnet', 'linear')).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(bybitWsUrl('testnet', 'private', { maxActiveTime: '1m' })).toBe('wss://stream-testnet.bybit.com/v5/private?max_active_time=1m');
    expect(bybitWsUrl('mainnet', 'trade')).toBe('wss://stream.bybit.com/v5/trade');
    expect(bybitWsUrl('mainnet', 'status')).toBe('wss://stream.bybit.com/v5/public/misc/status');
    expect(bybitWsUrl('demo', 'private')).toBe('wss://stream-demo.bybit.com/v5/private');
    expect(bybitWsUrl('demo', 'spot')).toBe('wss://stream.bybit.com/v5/public/spot');
    expect(new BybitWebSocket({ channel: 'inverse', host: 'wss://stream.bybit.tr' }).url).toBe('wss://stream.bybit.tr/v5/public/inverse');
  });

  it('reply classification (documented shapes)', () => {
    expect(isWsPong({ success: true, ret_msg: 'pong', op: 'ping' })).toBe(true);
    expect(isWsPong({ op: 'pong', args: ['1675418560633'] })).toBe(true);
    expect(isWsPong({ op: 'subscribe' })).toBe(false);
    expect(isWsAuthSuccess({ success: true, ret_msg: '', op: 'auth' })).toBe(true);
    expect(isWsAuthSuccess({ retCode: 0, retMsg: 'OK', op: 'auth' })).toBe(true);
    expect(isWsAuthSuccess({ retCode: 10004, op: 'auth' })).toBe(false);
    expect(isWsAuthSuccess({ op: 'subscribe' })).toBeNull();
    expect(isWsSubscribeAck({ success: true, op: 'subscribe' })).toBe(true);
    expect(isWsSubscribeAck({ success: false, type: 'COMMAND_RESP' })).toBe(false);
    expect(isWsSubscribeAck({ topic: 'x' })).toBeNull();
  });

  it('WS trade request frame', () => {
    const f = buildWsTradeRequest('order.create', [{ category: 'linear', symbol: 'ETHUSDT' }], { reqId: 'test-005', timestamp: 1711001595207, recvWindow: 8000 });
    expect(f).toEqual({
      reqId: 'test-005',
      header: { 'X-BAPI-TIMESTAMP': '1711001595207', 'X-BAPI-RECV-WINDOW': '8000' },
      op: 'order.create',
      args: [{ category: 'linear', symbol: 'ETHUSDT' }],
    });
    expect(() => buildWsTradeRequest('order.cancel', [{}, {}])).toThrow(/exactly one/);
    expect(() => buildWsTradeRequest('order.create', [{}], { reqId: 'x'.repeat(37) })).toThrow(/36/);
    expect(buildWsTradeRequest('order.create-batch', [{ category: 'linear', request: [{}, {}] }]).args).toHaveLength(1);
  });
});

// ─── CLI flag → payload builders ───────────────────────────────────────

describe('bybit CLI builders', () => {
  const flags = { category: 'linear' as const, symbol: 'btcusdt', side: 'Buy' as const, type: 'Limit' as const, qty: '0.001', price: '50000' };

  it('order create', () => {
    expect(buildOrderRequest({ ...flags, postOnly: true, clientId: 'c1', tp: '60000', sl: '45000', tpslMode: 'Full' })).toEqual({
      category: 'linear',
      symbol: 'BTCUSDT',
      side: 'Buy',
      orderType: 'Limit',
      qty: '0.001',
      price: '50000',
      timeInForce: 'PostOnly',
      orderLinkId: 'c1',
      takeProfit: '60000',
      stopLoss: '45000',
      tpslMode: 'Full',
    });
    const mkt = buildOrderRequest({ ...flags, type: 'Market', side: 'Sell', reduceOnly: true, positionIdx: 2, slippageType: 'Percent', slippage: '0.5', params: { smpType: 'CancelMaker' } });
    expect(mkt).toEqual({ category: 'linear', symbol: 'BTCUSDT', side: 'Sell', orderType: 'Market', qty: '0.001', positionIdx: 2, reduceOnly: true, slippageToleranceType: 'Percent', slippageTolerance: '0.5', smpType: 'CancelMaker' });
    expect(() => buildOrderRequest({ ...flags, price: undefined })).toThrow(/--price/);
    expect(() => buildOrderRequest({ ...flags, tif: 'IOC', postOnly: true })).toThrow(/conflicts/);
    expect(() => buildOrderRequest({ ...flags, category: 'spot', reduceOnly: true })).toThrow(/spot/);
    expect(() => buildOrderRequest({ ...flags, spotMargin: true })).toThrow(/spot only/);
    const spot = buildOrderRequest({ ...flags, category: 'spot', type: 'Market', qty: '10', spotMargin: true });
    expect(spot).toMatchObject({ isLeverage: 1, orderType: 'Market' });
    expect(orderNote(spot)).toMatch(/QUOTE/);
    expect(orderNote(buildOrderRequest({ ...flags, category: 'spot', type: 'Market', marketUnit: 'baseCoin' }))).toBeUndefined();
  });

  it('amend / batch / trading stop', () => {
    expect(buildAmendRequest({ category: 'linear', symbol: 'ethusdt', clientId: 'x', price: '1' })).toEqual({ category: 'linear', symbol: 'ETHUSDT', orderLinkId: 'x', price: '1' });
    expect(() => buildAmendRequest({ category: 'linear', symbol: 'X' })).toThrow(/order-id/);
    expect(buildBatchRequest('linear', [{ symbol: 'X', orderId: '1' }], 'batch-cancel').request).toHaveLength(1);
    expect(() => buildBatchRequest('spot', Array(11).fill({ symbol: 'X', orderId: '1' }), 'batch-cancel')).toThrow(/1-10/);
    expect(() => buildBatchRequest('linear', {}, 'batch-cancel')).toThrow(/JSON array/);
    expect(buildTradingStopRequest({ category: 'linear', symbol: 'ethusdt', tp: '4000' })).toEqual({ category: 'linear', symbol: 'ETHUSDT', tpslMode: 'Full', positionIdx: 0, takeProfit: '4000' });
    expect(() => buildTradingStopRequest({ category: 'linear', symbol: 'X' })).toThrow(/--tp/);
    expect(() => buildTradingStopRequest({ category: 'linear', symbol: 'X', tp: '1', tpOrderType: 'Limit' })).toThrow(/Full/);
  });

  it('wallet / account / strategy / raw', () => {
    expect(buildTransferRequest({ coin: 'usdt', amount: '5', from: 'unified', to: 'fund', transferId: 't' })).toEqual({ transferId: 't', coin: 'USDT', amount: '5', fromAccountType: 'UNIFIED', toAccountType: 'FUND' });
    expect(() => buildTransferRequest({ coin: 'usdt', amount: '5', from: 'fund', to: 'FUND' })).toThrow(/differ/);
    expect(buildUniversalTransferRequest({ coin: 'btc', amount: '1', from: 'fund', to: 'unified', fromMember: '1', toMember: '2', transferId: 'u' })).toMatchObject({ fromMemberId: 1, toMemberId: 2, coin: 'BTC' });
    expect(buildWithdrawRequest({ coin: 'usdt', address: 'a', amount: '1', chain: 'trx', questionnaire: { a: 1 } })).toEqual({ coin: 'USDT', chain: 'TRX', address: 'a', amount: '1', accountType: 'FUND', questionnaire: '{"a":1}' });
    expect(() => buildWithdrawRequest({ coin: 'usdt', address: 'a', amount: '1' })).toThrow(/--chain/);
    expect(buildWithdrawRequest({ coin: 'usdt', address: '123', amount: '1', forceChain: '2' })).toMatchObject({ forceChain: 2 });
    expect(buildCollateralBatch(['btc'], ['eth'])).toEqual({ request: [{ coin: 'BTC', collateralSwitch: 'ON' }, { coin: 'ETH', collateralSwitch: 'OFF' }] });
    expect(parseDemoFunds('usdt:1000,BTC:1')).toEqual([{ coin: 'USDT', amountStr: '1000' }, { coin: 'BTC', amountStr: '1' }]);
    expect(() => parseDemoFunds('USDT')).toThrow();
    expect(buildStrategyRequest({ category: 'UTA_USDT', symbol: 'btcusdt', side: 'Buy', type: 'chase', size: '1', params: { maxChasePrice: '1' } })).toEqual({ category: 'UTA_USDT', symbol: 'BTCUSDT', side: 'Buy', strategyType: 'chaseOrder', size: '1', maxChasePrice: '1' });
    expect(buildRawRequest('get', 'market/time')).toEqual({ method: 'GET', path: '/v5/market/time', params: {} });
    expect(buildRawRequest('POST', '/v5/order/create', { a: 1 }).params).toEqual({ a: 1 });
    expect(() => buildRawRequest('DELETE', '/v5/x')).toThrow(/GET and POST/);
  });

  it('intervals and kline endpoint selection', () => {
    expect(parseKlineInterval('1h')).toBe('60');
    expect(parseKlineInterval('1M')).toBe('M');
    expect(parseKlineInterval('1m')).toBe('1');
    expect(parseKlineInterval('D')).toBe('D');
    expect(() => parseKlineInterval('2m')).toThrow();
    const base = { category: 'linear' as const, symbol: 'BTCUSDT', interval: '60' as const };
    expect(klineRequest({ ...base, priceType: 'mark' }).method).toBe('getMarkPriceKline');
    expect(klineRequest({ ...base, priceType: 'premium' }).params.category).toBe('linear');
    // docs: premium index kline is linear only; index kline linear | inverse; mark kline also option
    expect(() => klineRequest({ ...base, priceType: 'premium', category: 'inverse' })).toThrow(/linear/);
    expect(() => klineRequest({ ...base, priceType: 'index', category: 'spot' })).toThrow(/linear \| inverse/);
    expect(klineRequest({ ...base, priceType: 'mark', category: 'option', symbol: 'BTC-27DEC26-100000-C' }).method).toBe('getMarkPriceKline');
    expect(() => klineRequest({ ...base, priceType: 'last', category: 'option' })).toThrow(/spot \| linear \| inverse/);
  });

  it('env resolution: BYBIT_ENV wins, legacy BYBIT_TESTNET=true applies when env is unset', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bybit-cfg-'));
    const saved = { TOOLKIT_HOME: process.env.TOOLKIT_HOME, BYBIT_ENV: process.env.BYBIT_ENV, BYBIT_TESTNET: process.env.BYBIT_TESTNET };
    try {
      process.env.TOOLKIT_HOME = home;
      delete process.env.BYBIT_ENV;
      process.env.BYBIT_TESTNET = 'true';
      expect(resolveEnv({ env: 'mainnet', testnet: 'true' })).toBe('testnet');
      process.env.BYBIT_ENV = 'demo';
      expect(resolveEnv({ env: 'demo', testnet: 'true' })).toBe('demo');
      expect(() => resolveEnv({ env: 'prod' })).toThrow(/env must be/);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
    }
  });
});
