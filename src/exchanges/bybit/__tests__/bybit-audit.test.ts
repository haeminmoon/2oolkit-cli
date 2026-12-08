/**
 * Checks against the docs (2026-12-05): signing vectors through the full client, option support,
 * the endpoints added from the docs inventory (options, pre-upgrade, rate-limit, institution),
 * WebSocket order entry and the CLI builders / dry-run previews they feed.
 */
import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BybitClient, validatePlaceOrder } from '../client';
import { buildApiRateLimitSet } from '../commands/institution';
import { klineRequest } from '../commands/market';
import { buildAmendRequest, buildBatchRequest, buildCancelAllRequest, buildCancelRequest, buildOrderRequest } from '../commands/order';
import { buildMovePositionsRequest, buildTradingStopRequest } from '../commands/position';
import { choiceArg } from '../commands/shared';
import { buildStrategyRequest } from '../commands/strategy';
import { registerBybitCommands } from '../commands';
import { signMessage } from '../signing';

// ─── Fixed vectors ─────────────────────────────────────────────────────
// Expected values computed independently with OpenSSL (not with this code):
//   printf '%s' "<sign string>" | openssl dgst -sha256 -hmac test-secret
//   printf '%s' "<sign string>" | openssl dgst -sha256 -sign test_rsa.pem | base64
// The sign-string rule is the docs' (/v5/guide "Create A Request"): timestamp + apiKey + recvWindow +
// (GET: queryString | POST: jsonBodyString); the docs hide their own secret, so their sample signature
// cannot be reproduced. test_rsa.pem is the throwaway key below (same as bybit.test.ts).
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

const TS = 1700000000000;
const VEC = {
  // GET /v5/order/realtime?category=linear&settleCoin=USDT
  getQuery: 'category=linear&settleCoin=USDT',
  getHmac: 'e3925d1d81cc8185ab7496cfeed219011d9e8bcda87df980f875b613c0b6cd38',
  getRsa:
    'g7SPJGN6ZUIkbQBSxI9HZ8tQVZqo0T/ITqURN4h5rPbnzzwqaj7di5SFADR37lg86x0BS/rgIXfPK++Py5LdkNFnX59lQk/VzUA/TfKWCSHPKKpTxvxz10ikSb/wDFiP+eG6J7w7t+zd9x17qFSA6D4j7IruG/PCqdphcCsGp5w=',
  // POST /v5/order/create
  postBody: '{"category":"linear","symbol":"BTCUSDT","side":"Buy","orderType":"Limit","qty":"0.001","price":"10000","timeInForce":"GTC","orderLinkId":"vec-1"}',
  postHmac: 'a8590aadca245bdc1db92963d055610364833092e5ea925ff313b8078b8492b2',
  postRsa:
    'eb86E531L/8VAZvdJq9yVwACFa5rtx+y3RedB+fynG7IUI9JM3DI+V9qlM5ZFhnrzPCA/pwyqZVhcSscLEP0mx3BWbLy/1PIGUG8/11cFA+oFwOwf+WAZt4NWWtfxb59ahkDo97DY9Up1/57E7Vb/59gJ+Lgea+lfZP+PL59h7A=',
  // GET /v5/spot-margin-trade/interest-rate-history — "No VIP" must go out as No%20VIP (docs) and is signed that way
  spaceQuery: 'currency=USDT&vipLevel=No%20VIP',
  spaceHmac: '02483e8ce30a19076054101bd55d80b035ba4c1b19579d802b4439f27e031913',
  spaceRsa:
    'Pmuyh8epTPSvjR09Z1+SbDoUXaJl0m9eslKvE+uWS8eU+Z15q+uMRCMwonVDyAbxOuH9UPoLi698YMZ6ITZovgEh4wkH0zAQPZ6wRMKd/b+BnxrtKT8KHRqj92aybVFMLZgFhvVOqQpNI+xrOXCb+soIs+boBbiu8F4RBSUYBBA=',
  // docs POST sign string, RSA (the HMAC one is in bybit.test.ts)
  docPost: '1658385579423XXXXXXXXXX5000{"category": "option"}',
  docPostRsa:
    'GXX5Rdxi+ZW+oxnpjVjH6ucAzh+Q2KFzvTg+CLU3eG+Yid9m9k3q0YF63A4mdJVlfF1Nsw2Qd/FxIuuYva9xU7bfNoZzdmxoszP3wwUIrBc+IfSLh9asBZZUINlbUSSEte66u7XQEFMyXMJzhdlrt5+lzPioi5YAYmD1iXHcU20=',
};

function mockFetch(results: unknown[] = []) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const result = results.length ? results.shift() : {};
      return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result, retExtInfo: {}, time: 1 }), { status: 200 });
    }),
  );
  return calls;
}

/** Freezes Date.now() so the client signs with the vector timestamp. */
function atVectorTime<T>(fn: () => Promise<T>): Promise<T> {
  vi.spyOn(Date, 'now').mockReturnValue(TS);
  return fn().finally(() => vi.restoreAllMocks());
}

const hdr = (init: RequestInit) => init.headers as Record<string, string>;

describe('bybit signing vectors through the client (HMAC + RSA, GET query + POST body)', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const [kind, secret, getSig, postSig, spaceSig] of [
    ['HMAC', 'test-secret', VEC.getHmac, VEC.postHmac, VEC.spaceHmac],
    ['RSA', TEST_RSA_PEM, VEC.getRsa, VEC.postRsa, VEC.spaceRsa],
  ] as const) {
    it(`${kind}: signed GET query, signed POST body, encoded query value`, async () => {
      const c = new BybitClient({ apiKey: 'test-key', secretKey: secret }, { recvWindow: 10000 });
      const calls = mockFetch();
      await atVectorTime(async () => {
        await c.getOpenOrders({ category: 'linear', settleCoin: 'USDT' });
        await c.placeOrder({ category: 'linear', symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '0.001', price: '10000', timeInForce: 'GTC', orderLinkId: 'vec-1' });
        await c.getSpotMarginInterestRateHistory({ currency: 'USDT', vipLevel: 'No VIP' });
      });
      expect(calls[0].url).toBe(`https://api.bybit.com/v5/order/realtime?${VEC.getQuery}`);
      expect(hdr(calls[0].init)).toMatchObject({ 'X-BAPI-API-KEY': 'test-key', 'X-BAPI-TIMESTAMP': String(TS), 'X-BAPI-RECV-WINDOW': '10000', 'X-BAPI-SIGN': getSig, 'X-BAPI-SIGN-TYPE': '2' });
      expect(calls[1].init.body).toBe(VEC.postBody);
      expect(hdr(calls[1].init)['X-BAPI-SIGN']).toBe(postSig);
      expect(calls[2].url).toBe(`https://api.bybit.com/v5/spot-margin-trade/interest-rate-history?${VEC.spaceQuery}`);
      expect(hdr(calls[2].init)['X-BAPI-SIGN']).toBe(spaceSig);
      expect(c.signType).toBe(kind === 'RSA' ? 'rsa' : 'hmac');
    });
  }

  it('RSA over the docs POST sign string', () => {
    expect(signMessage(TEST_RSA_PEM, VEC.docPost)).toBe(VEC.docPostRsa);
  });
});

describe('bybit option support (client)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const c = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' });

  it('validatePlaceOrder: option needs orderLinkId; price or orderIv; orderIv/mmp option-only', () => {
    const base = { category: 'option' as const, symbol: 'BTC-27DEC26-100000-C', side: 'Buy' as const, orderType: 'Limit' as const, qty: '0.01' };
    expect(() => validatePlaceOrder({ ...base, price: '100' })).toThrow(/orderLinkId/);
    expect(() => validatePlaceOrder({ ...base, orderLinkId: 'o1' })).toThrow(/price or orderIv/);
    expect(() => validatePlaceOrder({ ...base, orderLinkId: 'o1', orderIv: '0.5', mmp: true })).not.toThrow();
    expect(() => validatePlaceOrder({ ...base, category: 'linear', symbol: 'BTCUSDT', price: '1', orderIv: '0.5' })).toThrow(/option-only/);
  });

  it('recent trades: symbol optional for option only; tickers/positions/trading-stop take option', async () => {
    const calls = mockFetch([{ list: [] }, { list: [] }, { list: [] }, {}]);
    await c().getRecentTrades({ category: 'option', baseCoin: 'BTC', optionType: 'Call' });
    expect(calls[0].url).toBe('https://api.bybit.com/v5/market/recent-trade?baseCoin=BTC&category=option&optionType=Call');
    await expect(c().getRecentTrades({ category: 'linear' })).rejects.toThrow(/symbol is required/);
    await c().getTickers({ category: 'option', baseCoin: 'ETH', expDate: '27DEC26' });
    expect(calls[1].url).toBe('https://api.bybit.com/v5/market/tickers?baseCoin=ETH&category=option&expDate=27DEC26');
    await c().getPositions({ category: 'option', baseCoin: 'BTC' });
    expect(calls[2].url).toBe('https://api.bybit.com/v5/position/list?baseCoin=BTC&category=option');
    await expect(c().setTradingStop({ category: 'option', symbol: 'X', tpslMode: 'Partial', takeProfit: '1' })).rejects.toThrow(/Full only/);
    await c().setTradingStop({ category: 'option', symbol: 'BTC-27DEC26-100000-C', tpslMode: 'Full', takeProfit: '200' });
    expect(calls[3].init.body).toBe('{"positionIdx":0,"category":"option","symbol":"BTC-27DEC26-100000-C","tpslMode":"Full","takeProfit":"200"}');
  });

  it('cancel-all: option and spot may cancel everything, linear/inverse need a filter', async () => {
    const calls = mockFetch([{ list: [] }]);
    await c().cancelAllOrders({ category: 'option' });
    expect(calls[0].init.body).toBe('{"category":"option"}');
    await expect(c().cancelAllOrders({ category: 'inverse' })).rejects.toThrow(/symbol, baseCoin, settleCoin/);
  });

  it('assertApiKeyTradable checks Options:OptionsTrade for option', async () => {
    mockFetch([{ readOnly: 0, uta: 1, permissions: { Options: [] } }, { readOnly: 0, uta: 1, permissions: { Options: ['OptionsTrade'] } }]);
    await expect(c().assertApiKeyTradable('option')).rejects.toThrow(/OptionsTrade/);
    await expect(c().assertApiKeyTradable('option')).resolves.toMatchObject({ uta: 1 });
  });

  it('modifyMasterApiKey sends only readOnly / permissions (docs removed `ips`)', async () => {
    const calls = mockFetch();
    await c().modifyMasterApiKey({ readOnly: 1, permissions: { Spot: ['SpotTrade'] } });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ readOnly: 1, permissions: { Spot: ['SpotTrade'] } });
  });
});

describe('bybit endpoints added from the docs inventory (transport)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const c = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });

  // [call, method, path + query (GET) | path (POST), body (POST), signed]
  const cases: Array<[string, (x: BybitClient) => Promise<unknown>, 'GET' | 'POST', string, string | undefined, boolean]> = [
    ['historical volatility', (x) => x.getHistoricalVolatility({ baseCoin: 'ETH', period: 30 }), 'GET', '/v5/market/historical-volatility?baseCoin=ETH&category=option&period=30', undefined, false],
    ['new delivery price', (x) => x.getNewDeliveryPrice({ baseCoin: 'BTC' }), 'GET', '/v5/market/new-delivery-price?baseCoin=BTC&category=option', undefined, false],
    ['option base coins', (x) => x.getOptionBaseCoins({ underlyingType: '0,2' }), 'GET', '/v5/market/option-base-coins?underlyingType=0%2C2', undefined, false],
    ['corporate actions', (x) => x.getCorporateActions({ category: 'option', actionType: 'Dividend' }), 'GET', '/v5/market/corporate-action?actionType=Dividend&category=option', undefined, false],
    ['closed options positions', (x) => x.getClosedOptionsPositions({ limit: 10 }), 'GET', '/v5/position/get-closed-positions?category=option&limit=10', undefined, true],
    ['coin greeks', (x) => x.getCoinGreeks({ baseCoin: 'BTC' }), 'GET', '/v5/asset/coin-greeks?baseCoin=BTC', undefined, true],
    ['option asset info', (x) => x.getOptionAssetInfo(), 'GET', '/v5/account/option-asset-info', undefined, true],
    ['pre-upgrade orders', (x) => x.getPreUpgradeOrderHistory({ category: 'linear', symbol: 'BTCPERP', startTime: 1, endTime: 2 }), 'GET', '/v5/pre-upgrade/order/history?category=linear&endTime=2&startTime=1&symbol=BTCPERP', undefined, true],
    ['pre-upgrade executions', (x) => x.getPreUpgradeExecutions({ category: 'option', baseCoin: 'ETH' }), 'GET', '/v5/pre-upgrade/execution/list?baseCoin=ETH&category=option', undefined, true],
    ['pre-upgrade closed pnl', (x) => x.getPreUpgradeClosedPnl({ category: 'inverse', symbol: 'BTCUSD' }), 'GET', '/v5/pre-upgrade/position/closed-pnl?category=inverse&symbol=BTCUSD', undefined, true],
    ['pre-upgrade transaction log', (x) => x.getPreUpgradeTransactionLog({ category: 'option', type: 'TRADE' }), 'GET', '/v5/pre-upgrade/account/transaction-log?category=option&type=TRADE', undefined, true],
    ['pre-upgrade delivery', (x) => x.getPreUpgradeDeliveryRecord({ expDate: '25MAR22' }), 'GET', '/v5/pre-upgrade/asset/delivery-record?category=option&expDate=25MAR22', undefined, true],
    ['pre-upgrade settlement', (x) => x.getPreUpgradeSettlementRecord({ symbol: 'BTCPERP' }), 'GET', '/v5/pre-upgrade/asset/settlement-record?category=linear&symbol=BTCPERP', undefined, true],
    ['api rate limit set', (x) => x.setApiRateLimit({ list: [{ uids: '1,2', bizType: 'SPOT', rate: 50 }] }), 'POST', '/v5/apilimit/set', '{"list":[{"uids":"1,2","bizType":"SPOT","rate":50}]}', true],
    ['api rate limit query', (x) => x.getApiRateLimit({ uids: '1,2' }), 'GET', '/v5/apilimit/query?uids=1%2C2', undefined, true],
    ['api rate limit query-all', (x) => x.getAllApiRateLimits({ limit: 100 }), 'GET', '/v5/apilimit/query-all?limit=100', undefined, true],
    ['api rate limit cap', (x) => x.getApiRateLimitCap(), 'GET', '/v5/apilimit/query-cap', undefined, true],
    ['ins connection limit', (x) => x.getInsConnectionLimit(), 'GET', '/v5/ins/connection-limit', undefined, true],
    ['ins whitelist ip', (x) => x.getInsWhitelistIp(), 'GET', '/v5/ins/whitelist/ip', undefined, true],
    ['ins ip changelog', (x) => x.getInsIpChangelog({ startTime: '1', limit: 5 }), 'GET', '/v5/ins/ip/changelog?limit=5&startTime=1', undefined, true],
  ];

  for (const [name, call, method, target, body, signed] of cases) {
    it(name, async () => {
      const calls = mockFetch();
      await call(c());
      const { url, init } = calls[0];
      expect(init.method).toBe(method);
      expect(url).toBe(`https://api.bybit.com${target}`);
      expect(init.body).toBe(body);
      const h = hdr(init);
      if (!signed) {
        expect(h['X-BAPI-SIGN']).toBeUndefined();
        return;
      }
      const payload = method === 'GET' ? (url.split('?')[1] ?? '') : (body as string);
      expect(h['X-BAPI-SIGN']).toBe(createHmac('sha256', 'test-secret').update(`${h['X-BAPI-TIMESTAMP']}k5000${payload}`).digest('hex'));
    });
  }

  it('client-side checks before sending', async () => {
    const calls = mockFetch();
    await expect(c().getPreUpgradeOrderHistory({ category: 'linear', startTime: 1 })).rejects.toThrow(/together/);
    await expect(c().setApiRateLimit({ list: [] })).rejects.toThrow(/at least one/);
    await expect(c().setApiRateLimit({ list: [{ uids: '1', bizType: 'SPOT', rate: 0 }] })).rejects.toThrow(/rate/);
    expect(calls).toHaveLength(0);
  });
});

describe('bybit CLI builders (docs check)', () => {
  const flags = { category: 'option' as const, symbol: 'btc-27dec26-100000-c', side: 'Buy' as const, type: 'Limit' as const, qty: '0.01' };

  it('option orders: auto orderLinkId, orderIv instead of price, mmp; spot/linear reject option fields', () => {
    const req = buildOrderRequest({ ...flags, orderIv: '0.55', mmp: true });
    expect(req).toMatchObject({ category: 'option', symbol: 'BTC-27DEC26-100000-C', orderIv: '0.55', mmp: true });
    expect(req.price).toBeUndefined();
    expect(req.orderLinkId).toMatch(/^[0-9a-f-]{36}$/);
    expect(buildOrderRequest({ ...flags, price: '500', clientId: 'mine' }).orderLinkId).toBe('mine');
    expect(() => buildOrderRequest(flags)).toThrow(/--price or --order-iv/);
    expect(() => buildOrderRequest({ ...flags, category: 'linear', symbol: 'BTCUSDT', price: '1', orderIv: '0.5' })).toThrow(/option only/);
    expect(() => buildOrderRequest({ ...flags, price: '1', triggerPrice: '2' })).toThrow(/not supported for option/);
  });

  it('amend / cancel / cancel-all', () => {
    expect(buildAmendRequest({ category: 'option', symbol: 'x', clientId: 'o1', orderIv: '0.6' })).toEqual({ category: 'option', symbol: 'X', orderLinkId: 'o1', orderIv: '0.6' });
    expect(() => buildAmendRequest({ category: 'linear', symbol: 'x', orderId: '1', orderIv: '0.6' })).toThrow(/option only/);
    expect(buildCancelRequest({ category: 'spot', symbol: 'btcusdt', orderId: '1', orderFilter: 'tpslOrder' })).toEqual({ category: 'spot', symbol: 'BTCUSDT', orderId: '1', orderFilter: 'tpslOrder' });
    expect(() => buildCancelRequest({ category: 'linear', symbol: 'x', orderId: '1', orderFilter: 'StopOrder' })).toThrow(/spot only/);
    expect(buildCancelAllRequest({ category: 'option' })).toEqual({ category: 'option' });
    expect(buildCancelAllRequest({ category: 'linear', settleCoin: 'usdt', orderFilter: 'open' })).toEqual({ category: 'linear', settleCoin: 'USDT', orderFilter: 'OpenOrder' });
    expect(buildCancelAllRequest({ category: 'linear', symbol: 'btcusdt', stopOnly: true })).toEqual({ category: 'linear', symbol: 'BTCUSDT', orderFilter: 'StopOrder', stopOrderType: 'Stop' });
    expect(buildCancelAllRequest({ category: 'spot', orderFilter: 'oco' })).toEqual({ category: 'spot', orderFilter: 'OcoOrder' });
    expect(() => buildCancelAllRequest({ category: 'spot', orderFilter: 'open' })).toThrow(/order-filter for spot/);
    expect(() => buildCancelAllRequest({ category: 'inverse' })).toThrow(/requires --symbol/);
    expect(() => buildCancelAllRequest({ category: 'option', orderFilter: 'stop' })).toThrow(/not supported for option/);
  });

  it('batches: REST option ≤5, WebSocket option ≤20; per-item rules', () => {
    const opt = (i: number) => ({ symbol: 'BTC-27DEC26-100000-C', side: 'Buy', orderType: 'Limit', qty: '0.01', price: '5', orderLinkId: `o${i}` });
    const six = Array.from({ length: 6 }, (_, i) => opt(i));
    expect(() => buildBatchRequest('option', six, 'batch-create')).toThrow(/1-5 orders for option/);
    expect(buildBatchRequest('option', six, 'batch-create', 'ws').request).toHaveLength(6);
    expect(() => buildBatchRequest('option', [{ ...opt(0), orderLinkId: undefined }], 'batch-create')).toThrow(/orderLinkId is required/);
    expect(() => buildBatchRequest('linear', [{ symbol: 'BTCUSDT', side: 'buy', orderType: 'Limit', qty: '1' }], 'batch-create')).toThrow(/side must be Buy or Sell/);
    expect(() => buildBatchRequest('linear', [{ symbol: 'BTCUSDT' }], 'batch-amend')).toThrow(/orderId or orderLinkId/);
    expect(() => buildBatchRequest('spot', Array(11).fill({ symbol: 'X', orderId: '1' }), 'batch-cancel', 'ws')).toThrow(/1-10/);
  });

  it('move positions / trading stop (option full only)', () => {
    const leg = { category: 'linear', symbol: 'BTCUSDT', price: '50000', side: 'Sell', qty: '0.01', reduceOnly: true };
    expect(buildMovePositionsRequest('1', '2', [leg])).toEqual({ fromUid: '1', toUid: '2', list: [leg] });
    expect(() => buildMovePositionsRequest('1', '2', [{ ...leg, category: 'event' }])).toThrow(/category/);
    expect(() => buildMovePositionsRequest('1', '2', [{ ...leg, qty: 1 }])).toThrow(/qty must be a decimal string/);
    expect(() => buildMovePositionsRequest('1', '2', Array(26).fill(leg))).toThrow(/1-25/);
    expect(() => buildMovePositionsRequest('abc', '2', [leg])).toThrow(/numeric/);
    expect(buildTradingStopRequest({ category: 'option', symbol: 'x', tp: '1' })).toMatchObject({ category: 'option', tpslMode: 'Full' });
    expect(() => buildTradingStopRequest({ category: 'option', symbol: 'x', tp: '1', tpslMode: 'Partial' })).toThrow(/full only/);
  });

  it('strategy create: per-type rules from /v5/strategy/create-strategy', () => {
    const base = { category: 'UTA_USDT', symbol: 'btcusdt', side: 'Buy' as const, size: '1' };
    expect(buildStrategyRequest({ ...base, type: 'twap', duration: 600, interval: 30, random: true })).toEqual({
      category: 'UTA_USDT', symbol: 'BTCUSDT', side: 'Buy', strategyType: 'twap', size: '1', duration: 600, interval: 30, isRandom: true,
    });
    expect(() => buildStrategyRequest({ ...base, type: 'twap' })).toThrow(/--duration/);
    expect(() => buildStrategyRequest({ ...base, type: 'twap', duration: 601 })).toThrow(/divisible/);
    expect(() => buildStrategyRequest({ ...base, type: 'twap', duration: 600, interval: 7 })).toThrow(/interval must be one of/);
    expect(buildStrategyRequest({ ...base, type: 'iceberg', orderCount: 10, takerAllowed: false, limitPrice: '50000' })).toMatchObject({ strategyType: 'iceberg', orderCount: 10, postOnly: 0, limitPrice: '50000' });
    expect(() => buildStrategyRequest({ ...base, type: 'chase', subSize: '1' })).toThrow(/iceberg only/);
    expect(buildStrategyRequest({ ...base, type: 'pov', povMode: 'volume', participationRate: '25.1', referenceWindow: '600' })).toMatchObject({
      strategyType: 'pov',
      povParams: { mode: 'TradedVolume', participationRate: '25.1', referenceWindow: '600' },
    });
    expect(() => buildStrategyRequest({ ...base, type: 'pov', povMode: 'same', participationRate: '10' })).toThrow(/--depth-reference/);
    expect(() => buildStrategyRequest({ ...base, type: 'chase', borrow: true })).toThrow(/UTA_SPOT/);
    expect(() => buildStrategyRequest({ ...base, size: undefined, type: 'chase' })).toThrow(/--size or --value/);
  });

  it('rate-limit set', () => {
    expect(buildApiRateLimitSet({ uids: '1, 2', bizType: 'DERIVATIVES', rate: 20 })).toEqual({ list: [{ uids: '1,2', bizType: 'DERIVATIVES', rate: 20 }] });
    expect(buildApiRateLimitSet({ list: [{ uids: '3', bizType: 'options', rate: 5 }] })).toEqual({ list: [{ uids: '3', bizType: 'OPTIONS', rate: 5 }] });
    expect(() => buildApiRateLimitSet({ uids: '1', bizType: 'SPOT' })).toThrow(/--rate/);
    expect(() => buildApiRateLimitSet({ list: [{ uids: 'x', bizType: 'SPOT', rate: 1 }] })).toThrow(/numeric UIDs/);
    expect(() => buildApiRateLimitSet({ uids: '1', bizType: 'FUTURES', rate: 1 })).toThrow(/bizType/);
  });

  it('kline endpoint per category (docs)', () => {
    const base = { symbol: 'X', interval: '60' as const };
    expect(klineRequest({ ...base, priceType: 'last', category: 'spot' }).method).toBe('getKline');
    expect(klineRequest({ ...base, priceType: 'index', category: 'inverse' }).method).toBe('getIndexPriceKline');
    expect(() => klineRequest({ ...base, priceType: 'index', category: 'option' })).toThrow(/linear \| inverse/);
  });

  it('choiceArg accepts any case and returns the canonical spelling', () => {
    const arg = choiceArg('<state>', 'on | off', ['on', 'off']);
    expect(arg.argChoices).toEqual(['on', 'off']);
    expect((arg as any).parseArg('ON')).toBe('on');
    expect(() => (arg as any).parseArg('maybe')).toThrow(/state must be one of: on, off/);
  });
});

describe('bybit CLI dry runs (docs check)', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function run(argv: string[]): Promise<{ out: any; fetches: number }> {
    const fetches = mockFetch();
    const program = new Command('x');
    program.exitOverride();
    registerBybitCommands(program.command('bybit'));
    const out: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((s) => void out.push(String(s)));
    const err = vi.spyOn(console, 'error').mockImplementation((s) => void out.push(String(s)));
    const saved = { k: process.env.BYBIT_API_KEY, s: process.env.BYBIT_SECRET_KEY };
    process.env.BYBIT_API_KEY = 'k';
    process.env.BYBIT_SECRET_KEY = 'test-secret';
    try {
      await program.parseAsync(['node', 'x', 'bybit', ...argv, '--json']);
    } finally {
      log.mockRestore();
      err.mockRestore();
      process.env.BYBIT_API_KEY = saved.k;
      process.env.BYBIT_SECRET_KEY = saved.s;
      if (saved.k === undefined) delete process.env.BYBIT_API_KEY;
      if (saved.s === undefined) delete process.env.BYBIT_SECRET_KEY;
      process.exitCode = 0;
    }
    return { out: JSON.parse(out.join('\n')), fetches: fetches.length };
  }

  it('order ws-create previews the WebSocket frame args and sends nothing', async () => {
    const { out, fetches } = await run(['order', 'ws-create', '-c', 'option', '-s', 'BTC-27DEC26-100000-C', '--side', 'sell', '-t', 'limit', '-q', '0.01', '--order-iv', '0.6', '--client-id', 'opt-1']);
    expect(out).toMatchObject({ dryRun: true, action: 'order.ws-create', request: { op: 'order.create', args: [{ category: 'option', orderIv: '0.6', orderLinkId: 'opt-1', side: 'Sell' }] } });
    expect(fetches).toBe(0);
  });

  it('order ws-batch-cancel previews op order.cancel-batch with { category, request }', async () => {
    const { out } = await run(['order', 'ws-batch-cancel', '-c', 'linear', '--orders', '[{"symbol":"BTCUSDT","orderLinkId":"a"}]']);
    expect(out.request).toEqual({ op: 'order.cancel-batch', args: [{ category: 'linear', request: [{ symbol: 'BTCUSDT', orderLinkId: 'a' }] }] });
  });

  it('positional choices: case-insensitive; invalid values are rejected before anything runs', async () => {
    expect((await run(['account', 'set-collateral', 'btc', 'ON'])).out.request).toEqual({ coin: 'BTC', collateralSwitch: 'ON' });
    expect((await run(['position', 'auto-add-margin', 'off', '-s', 'btcusdt'])).out.request).toEqual({ category: 'linear', symbol: 'BTCUSDT', autoAddMargin: 0 });
    expect((await run(['account', 'agreement', 'Oil'])).out.request).toEqual({ categoryV2: 2, agree: true });
    expect((await run(['account', 'price-limit-action', 'reject', '-c', 'spot'])).out.request).toEqual({ category: 'spot', modifyEnable: false });
    await expect(run(['account', 'spot-hedging', 'maybe'])).rejects.toThrow(/state must be one of: on, off/);
  });

  it('apikey update no longer offers --ips', async () => {
    const { out } = await run(['apikey', 'update', '--read-only', '1']);
    expect(out.request).toEqual({ readOnly: 1 });
    await expect(run(['apikey', 'update', '--ips', '1.2.3.4'])).rejects.toThrow(/unknown option/);
  });
});
