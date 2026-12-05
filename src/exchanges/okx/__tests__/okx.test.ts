import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OkxClient, okxBodyString, okxQueryString } from '../client';
import { OKX_ERROR } from '../constants';
import { OkxApiError, toOkxApiError } from '../errors';
import { okxAuthHeaders, okxPrehash, okxSign, okxWsLoginArgs } from '../signing';
import type { OkxInstrument } from '../types';
import * as u from '../units';
import { OkxWebSocket, okxWsRoute } from '../ws';
import {
  accountId,
  buildOkxAlgoOrder,
  buildOkxOrder,
  buildOkxTransfer,
  buildOkxWithdrawal,
  buildRawRequest,
  collectParams,
  flagFor,
  planStream,
  qtyToSz,
  registerOkxCommands,
  resolveOrdType,
} from '../commands';

// Docs example secret (https://www.okx.com/docs-v5/en/#overview-rest-authentication-signature).
// Expected signatures computed independently with `openssl dgst -sha256 -hmac <secret> -binary | base64`.
const DOC_SECRET = '22582BD0CFF14C41EDBF1AB98506286D';
const TS = '2020-12-08T09:08:57.715Z';

// Instrument specs taken from live responses (2026-11-30 / 2026-12-04)
const inst = (over: Partial<OkxInstrument>): OkxInstrument => ({
  instType: 'SWAP',
  instId: 'DOGE-USDT-SWAP',
  instFamily: 'DOGE-USDT',
  uly: 'DOGE-USDT',
  settleCcy: 'USDT',
  ctVal: '1000',
  ctMult: '1',
  ctValCcy: 'DOGE',
  ctType: 'linear',
  lotSz: '0.01',
  minSz: '0.01',
  tickSz: '0.00001',
  lever: '50',
  maxMktSz: '24000',
  maxLmtSz: '100000000',
  state: 'live',
  groupId: '4',
  ...over,
});
const DOGE = inst({});
const BTC = inst({ instId: 'BTC-USDT-SWAP', instFamily: 'BTC-USDT', ctVal: '0.01', tickSz: '0.1', lever: '100', maxMktSz: '35000', groupId: '1' });
const HYPE = inst({ instId: 'HYPE-USDT-SWAP', ctVal: '0.1', lotSz: '1', minSz: '1', tickSz: '0.001' });
const PEPE = inst({ instId: 'PEPE-USDT-SWAP', ctVal: '10000000', lotSz: '0.1', minSz: '0.1', tickSz: '0.0000000001' });
const BTC_SPOT = inst({ instType: 'SPOT', instId: 'BTC-USDT', ctVal: '', ctMult: '', lotSz: '0.00000001', minSz: '0.00001', tickSz: '0.1' });

function mockFetch(...responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('okx signing (fixed vectors)', () => {
  it('GET: docs example prehash timestamp + GET + /api/v5/account/balance?ccy=BTC', () => {
    const prehash = okxPrehash(TS, 'get', '/api/v5/account/balance?ccy=BTC');
    expect(prehash).toBe('2020-12-08T09:08:57.715ZGET/api/v5/account/balance?ccy=BTC');
    expect(okxSign(prehash, DOC_SECRET)).toBe('HiZhvSfMtWJA3uUIVXV3a/bSXNPCWvYFXoGCVS8V4zY=');
  });

  it('POST: body JSON is appended (docs example body)', () => {
    const body = '{"instId":"BTC-USDT","lever":"5","mgnMode":"isolated"}';
    expect(okxSign(okxPrehash(TS, 'POST', '/api/v5/account/set-leverage', body), DOC_SECRET)).toBe('eCnnCgWLjlQ9XnpUkrcny3qNq3WW/81KNrDr/XR6Xv8=');
  });

  it('WebSocket login: sign(timestamp + GET + /users/self/verify)', () => {
    const args = okxWsLoginArgs({ apiKey: 'k', secretKey: DOC_SECRET, passphrase: 'p' }, '1538054050');
    expect(args).toEqual({ apiKey: 'k', passphrase: 'p', timestamp: '1538054050', sign: '+LdIr8lkkvhr5hoA3g9TMC0+uQJ849ftAcocA/ouu4M=' });
  });

  it('auth headers carry key, passphrase, timestamp and the signature', () => {
    const h = okxAuthHeaders({ apiKey: 'key', secretKey: DOC_SECRET, passphrase: 'pass' }, 'GET', '/api/v5/account/balance?ccy=BTC', '', TS);
    expect(h).toEqual({
      'OK-ACCESS-KEY': 'key',
      'OK-ACCESS-SIGN': 'HiZhvSfMtWJA3uUIVXV3a/bSXNPCWvYFXoGCVS8V4zY=',
      'OK-ACCESS-TIMESTAMP': TS,
      'OK-ACCESS-PASSPHRASE': 'pass',
    });
  });
});

describe('okx request building', () => {
  const client = new OkxClient({ apiKey: 'key', secretKey: DOC_SECRET, passphrase: 'pass' });

  it('signs the exact query that is sent (insertion order, empty values dropped)', () => {
    const r = client.buildRequest('GET', '/api/v5/account/balance', { params: { ccy: 'BTC', foo: '', bar: undefined }, auth: true }, TS);
    expect(r.requestPath).toBe('/api/v5/account/balance?ccy=BTC');
    expect(r.url).toBe('https://openapi.okx.com/api/v5/account/balance?ccy=BTC');
    expect(r.body).toBe('');
    expect(r.headers['OK-ACCESS-SIGN']).toBe('HiZhvSfMtWJA3uUIVXV3a/bSXNPCWvYFXoGCVS8V4zY=');
    expect(r.headers['x-simulated-trading']).toBeUndefined();
  });

  it('POST signs the JSON body string it sends; undefined fields are dropped', () => {
    const r = client.buildRequest('POST', '/api/v5/account/set-leverage', { body: { instId: 'BTC-USDT', lever: '5', mgnMode: 'isolated', posSide: undefined }, auth: true }, TS);
    expect(r.body).toBe('{"instId":"BTC-USDT","lever":"5","mgnMode":"isolated"}');
    expect(r.headers['OK-ACCESS-SIGN']).toBe('eCnnCgWLjlQ9XnpUkrcny3qNq3WW/81KNrDr/XR6Xv8=');
  });

  it('demo env adds x-simulated-trading and uses the wspap WebSocket host', () => {
    const demo = new OkxClient({}, { env: 'demo' });
    expect(demo.buildRequest('GET', '/api/v5/public/time').headers['x-simulated-trading']).toBe('1');
    expect(demo.wsUrl('private')).toBe('wss://wspap.okx.com/ws/v5/private');
    expect(new OkxClient().wsUrl('business')).toBe('wss://ws.okx.com/ws/v5/business');
    expect(new OkxClient({}, { wsBaseUrl: 'wss://wseea.okx.com/' }).wsUrl('public')).toBe('wss://wseea.okx.com/ws/v5/public');
  });

  it('expTime header and missing-credential errors', () => {
    expect(client.buildRequest('POST', '/x', { body: {}, headers: { expTime: '1597026383085' } }).headers.expTime).toBe('1597026383085');
    expect(() => new OkxClient().buildRequest('GET', '/x', { auth: true })).toThrow('API key not set');
    expect(() => new OkxClient({ apiKey: 'k', secretKey: 's' }).buildRequest('GET', '/x', { auth: true })).toThrow('passphrase not set');
    expect(() => new OkxClient({ apiKey: 'k', passphrase: 'p' }).buildRequest('GET', '/x', { auth: true })).toThrow('secret key not set');
  });

  it('query/body helpers', () => {
    expect(okxQueryString({ instType: 'SWAP', instId: 'A,B', after: undefined, ccy: '', limit: 50 })).toBe('instType=SWAP&instId=A%2CB&limit=50');
    expect(okxBodyString([{ a: 1, b: undefined }, { c: '' }])).toBe('[{"a":1},{"c":""}]');
    expect(okxBodyString(undefined)).toBe('{}');
    expect(okxBodyString({ attachAlgoOrds: [{ tpTriggerPx: '1', slTriggerPx: undefined }] })).toBe('{"attachAlgoOrds":[{"tpTriggerPx":"1"}]}');
  });
});

describe('okx envelope / error handling', () => {
  const client = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });

  it('code 0 → data', async () => {
    const calls = mockFetch({ body: { code: '0', msg: '', data: [{ ts: '1' }] } });
    expect(await client.getSystemTime()).toEqual([{ ts: '1' }]);
    expect(calls[0].url).toBe('https://openapi.okx.com/api/v5/public/time');
    expect((calls[0].init.headers as Record<string, string>)['OK-ACCESS-KEY']).toBeUndefined();
  });

  it('order rejection: envelope 1 → sCode + subCode lifted', async () => {
    mockFetch({ body: { code: '1', msg: 'All operations failed', data: [{ sCode: '51008', sMsg: 'Insufficient USDT margin', subCode: '1001' }] } });
    const err = (await client.placeOrder({ instId: 'X-USDT-SWAP', tdMode: 'cross', side: 'buy', ordType: 'market', sz: '1' }).catch((e) => e)) as OkxApiError;
    expect(err).toBeInstanceOf(OkxApiError);
    expect(err.code).toBe(OKX_ERROR.INSUFFICIENT_BALANCE);
    expect(err.subCode).toBe('1001');
    expect(err.message).toContain('51008_1001');
    expect(err.exchange).toBe('okx');
  });

  it('batch partial success (code 2) returns every row', async () => {
    const rows = [
      { sCode: '0', ordId: '1' },
      { sCode: '51008', sMsg: 'x' },
    ];
    mockFetch({ body: { code: '2', msg: '', data: rows } });
    expect(await client.cancelBatchOrders([{ instId: 'A', ordId: '1' }, { instId: 'A', ordId: '2' }])).toEqual(rows);
  });

  it('HTTP 401 with an OKX body → OkxApiError carrying httpStatus', async () => {
    mockFetch({ status: 401, body: { code: '50113', msg: 'Invalid Sign' } });
    await expect(client.getAccountConfig()).rejects.toMatchObject({ code: OKX_ERROR.INVALID_SIGN, httpStatus: 401 });
  });

  it('50102 (clock skew) re-syncs the server time and retries once', async () => {
    const serverTs = Date.now() + 3_600_000;
    const calls = mockFetch(
      { status: 401, body: { code: '50102', msg: 'Timestamp request expired' } },
      { body: { code: '0', msg: '', data: [{ ts: String(serverTs) }] } },
      { body: { code: '0', msg: '', data: [{ uid: '1' }] } },
    );
    const c = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });
    expect(await c.getAccountConfig()).toEqual([{ uid: '1' }]);
    expect(calls.map((x) => new URL(x.url).pathname)).toEqual(['/api/v5/account/config', '/api/v5/public/time', '/api/v5/account/config']);
    expect(c.timeOffsetMs).toBeGreaterThan(3_500_000);
    const retriedTs = (calls[2].init.headers as Record<string, string>)['OK-ACCESS-TIMESTAMP'];
    expect(Date.parse(retriedTs) - Date.now()).toBeGreaterThan(3_500_000);
  });

  it('toOkxApiError: plain envelope, non-numeric code, classification helpers', () => {
    expect(toOkxApiError({ code: '50113', msg: 'Invalid Sign' }, '/p', 401)).toMatchObject({ code: 50113, httpStatus: 401, subCode: '' });
    expect(toOkxApiError({ code: 'weird', msg: 'x' }, '/p').code).toBe(-1);
    expect(toOkxApiError({ code: '50102', msg: 'x' }, '/p').isTimestampError()).toBe(true);
    expect(toOkxApiError({ code: '50011', msg: 'x' }, '/p').isRateLimited()).toBe(true);
    expect(toOkxApiError({ code: '51149', msg: 'x' }, '/p').isAmbiguous()).toBe(true);
    expect(toOkxApiError({ code: '50105', msg: 'x' }, '/p').isAuthRejection()).toBe(true);
    expect(toOkxApiError({ code: '50113', msg: 'x' }, '/p').isAuthRejection()).toBe(false);
  });
});

describe('okx client-side validation (nothing is sent)', () => {
  const client = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });
  const base = { instId: 'DOGE-USDT-SWAP', tdMode: 'cross' as const, side: 'buy' as const, posSide: 'long' as const };

  it('limit-type orders need px; sz must be positive; clOrdId/tag alphanumeric', async () => {
    const fetchSpy = mockFetch({ body: { code: '0', data: [] } });
    await expect(client.placeOrder({ ...base, ordType: 'ioc', sz: '0.01' })).rejects.toThrow('px is required');
    for (const sz of ['0', '-1', 'abc', '']) await expect(client.placeOrder({ ...base, ordType: 'market', sz })).rejects.toThrow('Invalid order sz');
    for (const clOrdId of ['rb-abc', 'rb_abc', 'x'.repeat(33), '']) {
      await expect(client.placeOrder({ ...base, ordType: 'market', sz: '0.01', clOrdId })).rejects.toThrow('clOrdId');
    }
    await expect(client.placeOrder({ ...base, ordType: 'market', sz: '1', tag: 'bad-tag' })).rejects.toThrow('tag');
    await expect(client.placeBatchOrders([])).rejects.toThrow('1-20');
    await expect(client.getOrder({ instId: 'X' })).rejects.toThrow('Either ordId or clOrdId');
    await expect(client.cancelOrder({ instId: 'X' })).rejects.toThrow('Either ordId or clOrdId');
    await expect(client.cancelAlgoOrders([{ instId: 'X' }])).rejects.toThrow('algoId');
    await expect(client.getCandles({ instId: 'X', limit: 301 })).rejects.toThrow('between 1 and 300');
    await expect(client.getOrdersHistory({} as never)).rejects.toThrow('instType');
    await expect(client.getAlgoOrdersHistory({ ordType: 'conditional' })).rejects.toThrow('state or algoId');
    expect(fetchSpy).toHaveLength(0);
  });
});

describe('okx conversions (fixed vectors)', () => {
  it('contract value, steps and limits in coin', () => {
    expect(u.getContractValue(DOGE)).toBe('1000');
    expect(u.getContractValue(BTC)).toBe('0.01');
    expect(u.getContractValue(inst({ ctVal: '10', ctMult: '0.1' }))).toBe('1');
    expect(u.getContractValue(BTC_SPOT)).toBe('1');
    expect(u.getQtyStepCoin(DOGE)).toBe('10');
    expect(u.getMinQtyCoin(DOGE)).toBe('10');
    expect(u.getMaxMarketQtyCoin(DOGE)).toBe('24000000');
    expect(u.getQtyStepCoin(BTC)).toBe('0.0001');
    expect(u.getQtyStepCoin(HYPE)).toBe('0.1');
    expect(u.getQtyStepCoin(PEPE)).toBe('1000000');
    expect(u.getMaxMarketQtyCoin(inst({ maxMktSz: '' }))).toBe('0');
  });

  it('contractsToCoin / coinToContracts (floored to lotSz, no float drift)', () => {
    expect(u.contractsToCoin(DOGE, '0.03')).toBe('30');
    expect(u.contractsToCoin(BTC, '0.07')).toBe('0.0007');
    expect(u.contractsToCoin(HYPE, '7')).toBe('0.7');
    expect(u.contractsToCoin(DOGE, '')).toBe('0');
    expect(u.coinToContracts(DOGE, 37)).toBe('0.03');
    expect(u.coinToContracts(DOGE, 9.99)).toBe('0');
    expect(u.coinToContracts(BTC, 0.0007)).toBe('0.07');
    expect(u.coinToContracts(HYPE, 0.26)).toBe('2');
    expect(u.coinToContracts(PEPE, 2_500_000)).toBe('0.2');
    expect(u.coinToContracts(inst({ ctVal: '0.1' }), 0.1 + 0.2)).toBe('3');
    expect(() => u.coinToContracts(DOGE, -1)).toThrow('Invalid qty');
    expect(() => u.coinToContracts(DOGE, 'abc')).toThrow('Invalid qty');
    expect(u.floorSzToLot(DOGE, 0.019)).toBe('0.01');
    expect(u.floorSzToLot(HYPE, '7.9')).toBe('7');
  });

  it('prices: tick rounding and the slippage-capped IOC price', () => {
    expect(u.roundPriceToTick(DOGE, 0.058794)).toBe('0.05879');
    expect(u.roundPriceToTick(DOGE, 0.058796)).toBe('0.0588');
    expect(u.roundPriceToTick(DOGE, 0.058799, 'floor')).toBe('0.05879');
    expect(u.roundPriceToTick(DOGE, 0.058791, 'ceil')).toBe('0.0588');
    expect(u.roundPriceToTick(BTC, '59445.17')).toBe('59445.2');
    expect(u.roundPriceToTick(PEPE, 0.00000351537)).toBe('0.0000035154');
    expect(() => u.roundPriceToTick(DOGE, 0)).toThrow('Invalid price');
    // 0.05821 × 1.01 = 0.0587921 → floor 0.05879 (matches a 2026-11-30 production order)
    expect(u.slippageLimitPrice(DOGE, 'buy', 0.05821, 1)).toBe('0.05879');
    expect(u.slippageLimitPrice(DOGE, 'sell', 0.0582, 1)).toBe('0.05762');
    expect(u.slippageLimitPrice(DOGE, 'buy', 0.05, 50)).toBe('0.055'); // clamped to 10%
  });

  it('symbol and enum helpers', () => {
    expect(u.instTypeOf('DOGE-USDT-SWAP')).toBe('SWAP');
    expect(u.instTypeOf('BTC-USDT')).toBe('SPOT');
    expect(u.instTypeOf('BTC-USD-261225')).toBe('FUTURES');
    expect(u.instTypeOf('BTC-USD-261225-90000-C')).toBe('OPTION');
    expect(u.swapInstId('doge')).toBe('DOGE-USDT-SWAP');
    expect(u.hedgePosSide('buy')).toBe('long');
    expect(u.hedgePosSide('sell', true)).toBe('long');
    expect(u.isOrderFinal({ state: 'mmp_canceled' })).toBe(true);
    expect(u.isOrderFinal({ state: 'partially_filled' })).toBe(false);
    expect(u.convertMinutesToBar(360)).toBe('6Hutc');
    expect(() => u.convertMinutesToBar(45)).toThrow('Unsupported');
    expect(u.countDecimals('0.10')).toBe(1);
    expect(u.countDecimals('1e-8')).toBe(8);
    const fee = { feeGroup: [{ groupId: '4', taker: '-0.00036', maker: '-0.00015' }], takerU: '-0.0004' };
    expect(u.takerFeeRateOf(fee, DOGE)).toBe(0.00036);
    expect(u.takerFeeRateOf(fee, BTC)).toBe(0.0004);
    expect(u.takerFeeRateOf({ feeGroup: [], takerU: '' }, DOGE)).toBeNull();
  });
});

describe('okx client conveniences (mocked endpoints)', () => {
  const rows = (top: number, n: number, step = 60_000) => Array.from({ length: n }, (_, i) => [String(top - i * step), '1', '2', '0.5', '1.5', '0', '0', '0', i === 0 ? '0' : '1']);
  const TOP = 1_700_000_000_000;

  it('getRecentCandles pages back with `after` and falls through to history-candles', async () => {
    const c = new OkxClient();
    const calls: Array<{ after?: unknown; limit?: number }> = [];
    vi.spyOn(c, 'getCandles').mockImplementation(async (p) => {
      calls.push(p);
      const top = p.after ? Number(p.after) - 60_000 : TOP;
      const left = 400 - (TOP - top) / 60_000; // recent endpoint only has 400 bars
      return rows(top, Math.max(0, Math.min(p.limit!, left)));
    });
    const history = vi.spyOn(c, 'getHistoryCandles').mockImplementation(async (p) => rows(Number(p.after) - 60_000, p.limit!));
    const out = await c.getRecentCandles('X', '1m', 1000);
    expect(out).toHaveLength(1000);
    expect(calls[0]).toMatchObject({ limit: 300 });
    expect(calls[0].after).toBeUndefined();
    expect(history).toHaveBeenCalled();
    for (let i = 1; i < out.length; i++) expect(Number(out[i - 1][0]) - Number(out[i][0])).toBe(60_000);
  });

  it('getRecentCandles returns what exists for short histories', async () => {
    const c = new OkxClient();
    vi.spyOn(c, 'getCandles').mockImplementation(async (p) => {
      const top = p.after ? Number(p.after) - 60_000 : TOP;
      return rows(top, Math.max(0, Math.min(p.limit!, 120 - (TOP - top) / 60_000)));
    });
    vi.spyOn(c, 'getHistoryCandles').mockResolvedValue([]);
    expect(await c.getRecentCandles('X', '1m', 500)).toHaveLength(120);
    await expect(c.getRecentCandles('X', '1m', 0)).rejects.toThrow('Invalid candle count');
  });

  it('ensureLeverage / ensurePositionMode skip no-op changes', async () => {
    const c = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });
    vi.spyOn(c, 'getLeverage').mockResolvedValue([
      { instId: 'X', mgnMode: 'cross', posSide: 'long', lever: '5', ccy: '' },
      { instId: 'X', mgnMode: 'cross', posSide: 'short', lever: '5.0', ccy: '' },
    ]);
    const set = vi.spyOn(c, 'setLeverage').mockResolvedValue([]);
    expect(await c.ensureLeverage({ instId: 'X', lever: '5', mgnMode: 'cross' })).toBe(false);
    expect(await c.ensureLeverage({ instId: 'X', lever: '7', mgnMode: 'cross' })).toBe(true);
    expect(set).toHaveBeenCalledTimes(1);
    await expect(c.ensureLeverage({ instId: 'X', lever: '0', mgnMode: 'cross' })).rejects.toThrow('Invalid leverage');

    vi.spyOn(c, 'getAccountConfig').mockResolvedValue([{ posMode: 'long_short_mode' } as never]);
    const mode = vi.spyOn(c, 'setPositionMode').mockResolvedValue([]);
    expect(await c.ensurePositionMode('long_short_mode')).toBe(false);
    expect(await c.ensurePositionMode('net_mode')).toBe(true);
    expect(mode).toHaveBeenCalledWith({ posMode: 'net_mode' });
  });

  it('assertApiKeyTradable checks trade permission and account mode', async () => {
    const c = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });
    const cfg = vi.spyOn(c, 'getAccountConfig');
    cfg.mockResolvedValue([{ perm: 'read_only,trade', acctLv: '2' } as never]);
    await expect(c.assertApiKeyTradable()).resolves.toBeDefined();
    cfg.mockResolvedValue([{ perm: 'read_only', acctLv: '2' } as never]);
    await expect(c.assertApiKeyTradable()).rejects.toThrow('no trade permission');
    cfg.mockResolvedValue([{ perm: 'read_only,trade', acctLv: '1' } as never]);
    await expect(c.assertApiKeyTradable()).rejects.toThrow('Spot mode');
  });

  it('placeMarketOrder: market without slippage, capped IOC with it', async () => {
    const c = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });
    vi.spyOn(c, 'getInstrumentCached').mockResolvedValue(DOGE);
    const sent: unknown[] = [];
    vi.spyOn(c, 'placeOrder').mockImplementation(async (p) => {
      sent.push(p);
      return [];
    });
    await c.placeMarketOrder({ instId: 'DOGE-USDT-SWAP', tdMode: 'cross', side: 'sell', posSide: 'long', sz: '0.02' });
    await c.placeMarketOrder({ instId: 'DOGE-USDT-SWAP', tdMode: 'cross', side: 'buy', sz: '0.01', slippagePercent: 1, refPrice: 0.05821, clOrdId: 'rbabc' });
    expect(sent[0]).toEqual({ instId: 'DOGE-USDT-SWAP', tdMode: 'cross', side: 'sell', ordType: 'market', sz: '0.02', posSide: 'long', clOrdId: undefined, tag: undefined });
    expect(sent[1]).toMatchObject({ ordType: 'ioc', px: '0.05879', pxAmendType: '1', clOrdId: 'rbabc' });
    await expect(c.placeMarketOrder({ instId: 'DOGE-USDT-SWAP', tdMode: 'cross', side: 'buy', sz: '1', slippagePercent: 1 })).rejects.toThrow('refPrice');
  });

  it('findOrder maps 51603 to null', async () => {
    mockFetch({ body: { code: '51603', msg: 'Order does not exist', data: [] } });
    expect(await new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' }).findOrder({ instId: 'X', clOrdId: 'abc' })).toBeNull();
  });
});

describe('okx CLI builders', () => {
  const flags = { symbol: 'BTC-USDT-SWAP', side: 'buy' as const, type: 'limit', price: '50000' };

  it('order: default tdMode, tif → ordType, attached TP/SL', () => {
    expect(buildOkxOrder(flags, '1')).toEqual({ instId: 'BTC-USDT-SWAP', tdMode: 'cross', side: 'buy', ordType: 'limit', sz: '1', px: '50000' });
    expect(buildOkxOrder({ ...flags, symbol: 'BTC-USDT' }, '0.01').tdMode).toBe('cash');
    expect(buildOkxOrder({ ...flags, tif: 'post_only' }, '1').ordType).toBe('post_only');
    expect(() => resolveOrdType('market', 'ioc')).toThrow('--tif');
    expect(buildOkxOrder({ ...flags, tpTriggerPrice: '60000', slTriggerPrice: '45000', slPrice: '44900', slTriggerType: 'mark' }, '1').attachAlgoOrds).toEqual([
      { tpTriggerPx: '60000', tpOrdPx: '-1', slTriggerPx: '45000', slOrdPx: '44900', slTriggerPxType: 'mark' },
    ]);
    expect(() => buildOkxOrder({ ...flags, symbol: 'BTC-USDT', posSide: 'long' }, '1')).toThrow('pos-side');
    expect(buildOkxOrder({ ...flags, reduceOnly: true, extra: { stpMode: 'cancel_both' } }, '1')).toMatchObject({ reduceOnly: true, stpMode: 'cancel_both' });
  });

  it('qty-unit: coin converts derivatives via ctVal/lotSz, contracts and spot pass through', () => {
    expect(qtyToSz('0.0123', 'coin', BTC)).toMatchObject({ sz: '1.23' });
    expect(qtyToSz('37', 'coin', DOGE).sz).toBe('0.03');
    expect(() => qtyToSz('5', 'coin', DOGE)).toThrow('below one lot');
    expect(qtyToSz('3', 'contracts', BTC)).toEqual({ sz: '3' });
    expect(qtyToSz('0.5', 'coin', BTC_SPOT)).toEqual({ sz: '0.5' });
  });

  it('algo: per-type requirements', () => {
    const a = { symbol: 'ETH-USDT-SWAP', side: 'sell' as const };
    expect(buildOkxAlgoOrder({ ...a, type: 'conditional', slTriggerPrice: '1400' }, '1')).toEqual({
      instId: 'ETH-USDT-SWAP',
      tdMode: 'cross',
      side: 'sell',
      ordType: 'conditional',
      sz: '1',
      slTriggerPx: '1400',
      slOrdPx: '-1',
    });
    expect(() => buildOkxAlgoOrder({ ...a, type: 'oco', slTriggerPrice: '1' }, '1')).toThrow('oco needs both');
    expect(buildOkxAlgoOrder({ ...a, type: 'conditional', closeFraction: '1', reduceOnly: true, tpTriggerPrice: '2000' })).toMatchObject({ closeFraction: '1', reduceOnly: true });
    expect(() => buildOkxAlgoOrder({ ...a, type: 'conditional', slTriggerPrice: '1' })).toThrow('--qty or --close-fraction');
    expect(buildOkxAlgoOrder({ ...a, type: 'trigger', triggerPrice: '1500', orderPrice: '-1', triggerType: 'mark' }, '1')).toMatchObject({ triggerPx: '1500', orderPx: '-1', triggerPxType: 'mark' });
    expect(() => buildOkxAlgoOrder({ ...a, type: 'trigger', triggerPrice: '1500' }, '1')).toThrow('--order-price');
    expect(() => buildOkxAlgoOrder({ ...a, type: 'move_order_stop', callbackRatio: '0.01', callbackSpread: '5' }, '1')).toThrow('exactly one');
    expect(buildOkxAlgoOrder({ ...a, type: 'move_order_stop', callbackSpread: '5', activePrice: '1600' }, '1')).toMatchObject({ callbackSpread: '5', activePx: '1600' });
    expect(buildOkxAlgoOrder({ ...a, type: 'twap', szLimit: '0.1', pxLimit: '1500', timeInterval: '10', pxVar: '0.001' }, '1')).toMatchObject({ szLimit: '0.1', pxVar: '0.001', timeInterval: '10' });
    expect(() => buildOkxAlgoOrder({ ...a, type: 'twap', szLimit: '0.1', pxLimit: '1', timeInterval: '10' }, '1')).toThrow('px-var');
    expect(() => buildOkxAlgoOrder({ ...a, type: 'smart_iceberg', szLimit: '1' }, '1')).toThrow('smart_iceberg');
    expect(() => buildOkxAlgoOrder({ ...a, type: 'chase', maxChaseType: 'ratio' }, '1')).toThrow('together');
  });

  it('transfer and withdrawal builders', () => {
    expect(accountId('funding')).toBe('6');
    expect(accountId('18')).toBe('18');
    expect(() => accountId('spot')).toThrow();
    expect(buildOkxTransfer({ ccy: 'USDT', amt: '1.5', from: 'funding', to: 'trading' })).toEqual({ ccy: 'USDT', amt: '1.5', from: '6', to: '18' });
    expect(() => buildOkxTransfer({ ccy: 'USDT', amt: '1', from: '6', to: '6', type: '1' })).toThrow('--sub-acct');
    expect(buildOkxWithdrawal({ ccy: 'USDT', amt: '10', dest: 'onchain', toAddr: 'T1', chain: 'USDT-TRC20' })).toEqual({ ccy: 'USDT', amt: '10', dest: '4', toAddr: 'T1', chain: 'USDT-TRC20' });
    expect(() => buildOkxWithdrawal({ ccy: 'USDT', amt: '10', dest: 'onchain', toAddr: 'T1' })).toThrow('--chain');
    expect(buildOkxWithdrawal({ ccy: 'USDT', amt: '1', dest: 'internal', toAddr: '123', toAddrType: '2' })).toMatchObject({ dest: '3', toAddrType: '2' });
  });

  it('raw request validation', () => {
    expect(buildRawRequest('get', '/api/v5/public/time', undefined)).toEqual({ method: 'GET', path: '/api/v5/public/time', params: undefined });
    expect(buildRawRequest('POST', '/api/v5/trade/cancel-batch-orders', [{ instId: 'A', ordId: '1' }])).toMatchObject({ method: 'POST', body: [{ instId: 'A', ordId: '1' }] });
    expect(() => buildRawRequest('DELETE', '/api/v5/x', undefined)).toThrow('GET and POST');
    expect(() => buildRawRequest('GET', '/api/v5/x?a=1', undefined)).toThrow('--params');
    expect(() => buildRawRequest('GET', '/v5/x', undefined)).toThrow('/api/v5/');
  });

  it('flag conventions and param collection', () => {
    expect(flagFor({ name: 'instId', desc: '' })).toEqual({ flags: '-s, --symbol <instId>', key: 'symbol' });
    expect(flagFor({ name: 'begin', desc: '' }).flags).toBe('--start <begin>');
    expect(flagFor({ name: 'instType', desc: '' })).toEqual({ flags: '--inst-type <instType>', key: 'instType' });
    expect(flagFor({ name: 'autoCxl', flag: '--auto-cancel', desc: '', kind: 'flag' })).toEqual({ flags: '--auto-cancel', key: 'autoCancel' });
    const def = { cmd: 'funding-history <instId>', desc: '', params: [{ name: 'limit', desc: '' }, { name: 'begin', desc: '' }], run: () => undefined };
    expect(collectParams(def, ['BTC-USDT-SWAP'], { limit: 5, start: '1' })).toEqual({ instId: 'BTC-USDT-SWAP', limit: 5, begin: '1' });
  });
});

describe('okx WebSocket', () => {
  it('routes channels to public / business / private endpoints', () => {
    expect(okxWsRoute('tickers')).toEqual({ endpoint: 'public', login: false });
    expect(okxWsRoute('candle1H')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('mark-price-candle1m')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('trades-all')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('orders')).toEqual({ endpoint: 'private', login: true });
    expect(okxWsRoute('orders-algo')).toEqual({ endpoint: 'business', login: true });
    expect(okxWsRoute('books-l2-tbt')).toEqual({ endpoint: 'public', login: true });
    expect(planStream([{ channel: 'tickers', instId: 'A' }, { channel: 'books5', instId: 'A' }])).toEqual({ endpoint: 'public', login: false });
    expect(() => planStream([{ channel: 'tickers' }, { channel: 'candle1m' }])).toThrow('different endpoints');
  });

  it('correlates subscribe acks / errors by id, logs in, emits pushes', async () => {
    const ws = new OkxWebSocket({ url: 'wss://example', credentials: { apiKey: 'k', secretKey: DOC_SECRET, passphrase: 'p' }, pingIntervalMs: 60_000 });
    const sent: string[] = [];
    (ws as unknown as { ws: unknown }).ws = { readyState: 1, send: (s: string) => sent.push(s), close: () => undefined };

    const login = ws.login();
    const loginMsg = JSON.parse(sent[0]);
    expect(loginMsg.op).toBe('login');
    expect(loginMsg.args[0].sign).toBe(createHmac('sha256', DOC_SECRET).update(`${loginMsg.args[0].timestamp}GET/users/self/verify`).digest('base64'));
    ws.onFrame(JSON.stringify({ event: 'login', code: '0', msg: '', connId: 'c' }));
    await expect(login).resolves.toMatchObject({ event: 'login' });

    const sub = ws.subscribe([{ channel: 'orders', instType: 'ANY' }]);
    const subMsg = JSON.parse(sent[1]);
    expect(subMsg).toEqual({ id: '1', op: 'subscribe', args: [{ channel: 'orders', instType: 'ANY' }] });
    ws.onFrame(JSON.stringify({ id: '1', event: 'subscribe', arg: { channel: 'orders', instType: 'ANY' } }));
    await expect(sub).resolves.toMatchObject({ event: 'subscribe' });

    const bad = ws.subscribe([{ channel: 'nope' }]);
    ws.onFrame(JSON.stringify({ id: '2', event: 'error', code: '60018', msg: 'wrong channel' }));
    await expect(bad).rejects.toThrow('60018');

    const order = ws.request('order', [{ instIdCode: 10459, side: 'buy', tdMode: 'cross', ordType: 'market', sz: '1' }], { expTime: 123 });
    expect(JSON.parse(sent[3])).toMatchObject({ id: '3', op: 'order', expTime: '123' });
    ws.onFrame(JSON.stringify({ id: '3', op: 'order', code: '1', msg: '', data: [{ sCode: '51008', sMsg: 'Insufficient margin' }] }));
    await expect(order).rejects.toThrow('51008');

    const pushes: unknown[] = [];
    ws.on('push', (m) => pushes.push(m));
    ws.onFrame('pong');
    ws.onFrame(JSON.stringify({ arg: { channel: 'tickers', instId: 'BTC-USDT' }, data: [{ last: '1' }] }));
    expect(pushes).toEqual([{ arg: { channel: 'tickers', instId: 'BTC-USDT' }, data: [{ last: '1' }] }]);
    ws.close();
  });
});

describe('okx command tree', () => {
  it('registers without flag collisions', () => {
    const root = new Command('okx');
    registerOkxCommands(root);
    const walk = (c: Command): number => {
      const seen = new Set<string>();
      for (const o of c.options) {
        for (const f of [o.short, o.long].filter(Boolean) as string[]) {
          expect(seen.has(f), `${c.name()} duplicates ${f}`).toBe(false);
          seen.add(f);
        }
      }
      return 1 + c.commands.reduce((n, sub) => n + walk(sub), 0);
    };
    const total = walk(root);
    expect(total).toBeGreaterThan(150);
  });
});

describe.skipIf(!process.env.LIVE)('okx live (public endpoints)', () => {
  const okx = new OkxClient();

  it('server time offset is sane', async () => {
    expect(Math.abs(await okx.syncServerTime())).toBeLessThan(30_000);
  });

  it('instrument metadata; unknown instrument → null / throws', async () => {
    const info = await okx.getInstrument('SWAP', 'BTC-USDT-SWAP');
    expect(info.instId).toBe('BTC-USDT-SWAP');
    expect(Number(info.ctVal)).toBeGreaterThan(0);
    expect(info.settleCcy).toBe('USDT');
    expect(typeof info.instIdCode).toBe('number');
    expect(await okx.findInstrument('SWAP', 'NOPE-USDT-SWAP')).toBeNull();
    await expect(okx.getInstrument('SWAP', 'NOPE-USDT-SWAP')).rejects.toThrow('Unknown OKX SWAP instrument');
    await expect(okx.getTicker({ instId: 'NOPE-USDT-SWAP' })).rejects.toMatchObject({ code: OKX_ERROR.INSTRUMENT_NOT_EXIST });
  });

  it('ticker, book, mark price, funding, OI, price limit', async () => {
    const [t] = await okx.getTicker({ instId: 'BTC-USDT-SWAP' });
    expect(Number(t.last)).toBeGreaterThan(0);
    const [book] = await okx.getOrderBook({ instId: 'BTC-USDT-SWAP', sz: 5 });
    expect(Number(book.asks[0][0])).toBeGreaterThanOrEqual(Number(book.bids[0][0]));
    expect(Number((await okx.getMarkPrice({ instType: 'SWAP', instId: 'BTC-USDT-SWAP' }))[0].markPx)).toBeGreaterThan(0);
    expect((await okx.getFundingRate({ instId: 'BTC-USDT-SWAP' }))[0].instId).toBe('BTC-USDT-SWAP');
    expect(Number((await okx.getOpenInterest({ instType: 'SWAP', instId: 'BTC-USDT-SWAP' }))[0].oi)).toBeGreaterThan(0);
    expect(Number((await okx.getPriceLimit({ instId: 'BTC-USDT-SWAP' }))[0].buyLmt)).toBeGreaterThan(0);
  });

  it('recent 650 hourly candles are contiguous and newest first', async () => {
    const out = await okx.getRecentCandles('BTC-USDT-SWAP', '1H', 650);
    expect(out).toHaveLength(650);
    for (let i = 1; i < out.length; i++) expect(Number(out[i - 1][0]) - Number(out[i][0])).toBe(3_600_000);
  });

  it('position tiers shrink as leverage grows', async () => {
    const tiers = await okx.getPositionTiers({ instType: 'SWAP', tdMode: 'cross', instFamily: 'BTC-USDT' });
    expect(tiers.length).toBeGreaterThan(1);
    expect(Number(tiers[0].maxLever)).toBeGreaterThanOrEqual(Number(tiers[tiers.length - 1].maxLever));
  });

  it('server-side contract conversion agrees with coinToContracts', async () => {
    const info = await okx.getInstrument('SWAP', 'BTC-USDT-SWAP');
    const [r] = await okx.convertContractCoin({ instId: 'BTC-USDT-SWAP', sz: '0.0123', type: '1', opType: 'open' });
    expect(Number(r.sz)).toBe(Number(u.coinToContracts(info, '0.0123')));
  });

  it('trading statistics and system endpoints', async () => {
    expect(await okx.getSupportCoin()).toHaveProperty('contract');
    expect((await okx.getTakerVolume({ ccy: 'BTC', instType: 'CONTRACTS', period: '1D' })).length).toBeGreaterThan(0);
    expect(Array.isArray(await okx.getSystemStatus())).toBe(true);
    expect((await okx.getAnnouncementTypes()).length).toBeGreaterThan(0);
  });

  it('public WebSocket: tickers push and candles on the business endpoint', async () => {
    for (const [kind, arg] of [
      ['public', { channel: 'tickers', instId: 'BTC-USDT' }],
      ['business', { channel: 'candle1m', instId: 'BTC-USDT' }],
    ] as const) {
      const ws = new OkxWebSocket({ url: okx.wsUrl(kind) });
      const first = new Promise<Record<string, unknown>>((resolve) => ws.once('push', resolve));
      await ws.connect();
      await ws.subscribe([arg]);
      const msg = await first;
      expect((msg.arg as { channel: string }).channel).toBe(arg.channel);
      ws.close();
    }
  });
});
