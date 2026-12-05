import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError, serializeError } from '../../../core/errors';
import { pathNeedsAccount, rateLimitGroupFor, TossClient, type TossClientOptions } from '../client';
import { requestIdFromHeaders, retryAfterSeconds, TossApiError } from '../errors';
import { backoffDelay, retryDelay } from '../rate-limit';
import { fail, fakeTokens, mockFetch, ok } from './helpers';

const BASE = 'https://openapi.tossinvest.com';

function client(opts: TossClientOptions = {}) {
  const tokens = fakeTokens();
  const c = new TossClient({}, { tokenSource: tokens, rateLimit: false, retryDelayMs: 1, accountSeq: 7, ...opts });
  return { c, tokens };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toss request building', () => {
  it('GET /prices: comma-joined symbols, bearer token, no account header, result unwrapped', async () => {
    const calls = mockFetch(() => ok([{ symbol: '005930', lastPrice: '70000', currency: 'KRW', timestamp: null }]));
    const { c } = client();
    const res = await c.getPrices(['005930', 'AAPL']);
    expect(res).toEqual([{ symbol: '005930', lastPrice: '70000', currency: 'KRW', timestamp: null }]);
    expect(calls[0].url).toBe(`${BASE}/api/v1/prices?symbols=005930%2CAAPL`);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers.Authorization).toBe('Bearer tok1');
    expect(calls[0].headers['X-Tossinvest-Account']).toBeUndefined();
  });

  it('GET /candles: `+` of the offset is %2B-encoded, adjusted=false kept, undefined params dropped', async () => {
    const calls = mockFetch(() => ok({ candles: [], nextBefore: null }));
    await client().c.getCandles({ symbol: '005930', interval: '1m', before: '2026-03-25T09:00:00+09:00', adjusted: false });
    expect(calls[0].url).toBe(`${BASE}/api/v1/candles?symbol=005930&interval=1m&before=2026-03-25T09%3A00%3A00%2B09%3A00&adjusted=false`);
  });

  it('path params are encoded; trend endpoints take count/until', async () => {
    const calls = mockFetch(() => ok({ nextUntil: null, records: [] }));
    await client().c.getStockShortSelling({ symbol: '005930', count: 30, until: '2026-11-30' });
    expect(calls[0].url).toBe(`${BASE}/api/v1/stocks/005930/short-selling?count=30&until=2026-11-30`);
  });

  it('account calls send X-Tossinvest-Account (default, then per-call override)', async () => {
    const calls = mockFetch(() => ok({ items: [] }));
    const { c } = client();
    await c.getHoldings({ symbol: 'AAPL' });
    await c.getHoldings({ accountSeq: 3 });
    expect(calls[0].url).toBe(`${BASE}/api/v1/holdings?symbol=AAPL`);
    expect(calls[0].headers['X-Tossinvest-Account']).toBe('7');
    expect(calls[1].headers['X-Tossinvest-Account']).toBe('3');
  });

  it('auto-resolves the first BROKERAGE account once and caches it', async () => {
    const calls = mockFetch((call) =>
      call.url.endsWith('/api/v1/accounts')
        ? ok([
            { accountNo: '1', accountSeq: 5, accountType: 'PENSION_SAVINGS' },
            { accountNo: '2', accountSeq: 9, accountType: 'BROKERAGE' },
          ])
        : ok([]),
    );
    const { c } = client({ accountSeq: undefined });
    await c.getCommissions();
    await c.getBuyingPower({ currency: 'USD' });
    expect(calls.map((x) => x.url)).toEqual([
      `${BASE}/api/v1/accounts`,
      `${BASE}/api/v1/commissions`,
      `${BASE}/api/v1/buying-power?currency=USD`,
    ]);
    expect(calls[1].headers['X-Tossinvest-Account']).toBe('9');
    expect(calls[2].headers['X-Tossinvest-Account']).toBe('9');
  });

  it('autoAccount=false without accountSeq fails before any request', async () => {
    const calls = mockFetch(() => ok([]));
    await expect(client({ accountSeq: undefined, autoAccount: false }).c.getCommissions()).rejects.toMatchObject({ code: 'account-header-required' });
    expect(calls).toHaveLength(0);
  });

  it('POST /orders sends the JSON body and account header', async () => {
    const calls = mockFetch(() => ok({ orderId: 'o1', clientOrderId: 'k1' }));
    const body = { symbol: '005930', side: 'BUY', orderType: 'LIMIT', quantity: '10', price: '70000', clientOrderId: 'k1' } as const;
    const res = await client().c.createOrder(body, { accountSeq: '3' });
    expect(res).toEqual({ orderId: 'o1', clientOrderId: 'k1' });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(`${BASE}/api/v1/orders`);
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(calls[0].headers['X-Tossinvest-Account']).toBe('3');
    expect(JSON.parse(calls[0].body!)).toEqual(body);
  });

  it('modify / cancel order paths and bodies', async () => {
    const calls = mockFetch(() => ok({ orderId: 'new' }));
    const { c } = client();
    await c.modifyOrder('a/b', { orderType: 'LIMIT', price: '71000', quantity: '5' });
    await c.cancelOrder('o1');
    expect(calls[0].url).toBe(`${BASE}/api/v1/orders/a%2Fb/modify`);
    expect(JSON.parse(calls[0].body!)).toEqual({ orderType: 'LIMIT', price: '71000', quantity: '5' });
    expect(calls[1].url).toBe(`${BASE}/api/v1/orders/o1/cancel`);
    expect(calls[1].body).toBe('{}');
  });

  it('conditional orders: create/modify POST, list GET, cancel DELETE → 204 resolves undefined', async () => {
    const calls = mockFetch((call) => (call.method === 'DELETE' ? { status: 204 } : ok({ conditionalOrderId: 'c2', hasNext: false, conditionalOrders: [] })));
    const { c } = client();
    const body = {
      symbol: '005930',
      type: 'SINGLE',
      quantity: '1',
      orderType: 'MARKET',
      expireDate: '2027-01-31',
      first: { orderSide: 'SELL', triggerPrice: '65000' },
    } as const;
    await c.createConditionalOrder(body);
    await c.getConditionalOrders({ status: 'OPEN', limit: 50 });
    await expect(c.cancelConditionalOrder('c1')).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ method: 'POST', url: `${BASE}/api/v1/conditional-orders` });
    expect(JSON.parse(calls[0].body!)).toEqual(body);
    expect(calls[1].url).toBe(`${BASE}/api/v1/conditional-orders?status=OPEN&limit=50`);
    expect(calls[2]).toMatchObject({ method: 'DELETE', url: `${BASE}/api/v1/conditional-orders/c1` });
    expect(calls[2].body).toBeUndefined();
    expect(calls[2].headers['X-Tossinvest-Account']).toBe('7');
  });

  it('transactions: types comma-joined with dates and limit', async () => {
    const calls = mockFetch(() => ok({ transactions: [], nextCursor: null, hasNext: false }));
    await client().c.getTransactions({ transactionTypes: ['BUY', 'SELL'], from: '2026-11-01', to: '2026-11-30', limit: 50 });
    expect(calls[0].url).toBe(`${BASE}/api/v1/transactions?transactionTypes=BUY%2CSELL&from=2026-11-01&to=2026-11-30&limit=50`);
  });

  it('market-info, ranking, indicator and sector queries use the native names', async () => {
    const calls = mockFetch(() => ok({}));
    const { c } = client();
    await c.getExchangeRate({ baseCurrency: 'USD', quoteCurrency: 'KRW' });
    await c.getUsMarketCalendar('2026-12-04');
    await c.getRankings({ type: 'TOP_GAINERS', marketCountry: 'US', duration: '1w', excludeInvestmentCaution: true, count: 10 });
    await c.getMarketIndicatorCandles({ symbol: 'KR_BOND_10Y', interval: '1d', count: 5 });
    await c.getMarketIndicatorInvestorTrading({ symbol: 'KOSPI', interval: '1mo' });
    await c.getSectorStocks({ sectorId: 'S-1', marketCountry: 'KR' });
    await c.listStocks({ market: 'NASDAQ', securityType: 'ETF', commonShare: false });
    expect(calls.map((x) => x.url.replace(BASE, ''))).toEqual([
      '/api/v1/exchange-rate?baseCurrency=USD&quoteCurrency=KRW',
      '/api/v1/market-calendar/US?date=2026-12-04',
      '/api/v1/rankings?type=TOP_GAINERS&marketCountry=US&duration=1w&excludeInvestmentCaution=true&count=10',
      '/api/v1/market-indicators/KR_BOND_10Y/candles?interval=1d&count=5',
      '/api/v1/market-indicators/KOSPI/investor-trading?interval=1mo',
      '/api/v1/sectors/S-1/stocks?marketCountry=KR',
      '/api/v1/stocks/all?market=NASDAQ&securityType=ETF&commonShare=false',
    ]);
  });

  it('every other operation hits its documented method + path (+ account header where required)', async () => {
    const calls = mockFetch(() => ok({}));
    const { c } = client();
    const cases: Array<[() => Promise<unknown>, string, string, boolean]> = [
      [() => c.getOrderbook('005930'), 'GET', '/api/v1/orderbook?symbol=005930', false],
      [() => c.getTrades({ symbol: 'AAPL', count: 5 }), 'GET', '/api/v1/trades?symbol=AAPL&count=5', false],
      [() => c.getPriceLimit('005930'), 'GET', '/api/v1/price-limits?symbol=005930', false],
      [() => c.getStocks(['005930', 'AAPL']), 'GET', '/api/v1/stocks?symbols=005930%2CAAPL', false],
      [() => c.getStockWarnings('BRK.B'), 'GET', '/api/v1/stocks/BRK.B/warnings', false],
      [() => c.getStockInvestorTrading({ symbol: '005930' }), 'GET', '/api/v1/stocks/005930/investor-trading', false],
      [() => c.getStockProgramTrades({ symbol: '005930', count: 5 }), 'GET', '/api/v1/stocks/005930/program-trades?count=5', false],
      [() => c.getStockCreditTrades({ symbol: '005930' }), 'GET', '/api/v1/stocks/005930/credit-trades', false],
      [() => c.getStockSecuritiesLending({ symbol: '005930' }), 'GET', '/api/v1/stocks/005930/securities-lending', false],
      [() => c.getKrMarketCalendar(), 'GET', '/api/v1/market-calendar/KR', false],
      [() => c.getInvestorTradingRankings({ count: 20 }), 'GET', '/api/v1/rankings/investor-trading?count=20', false],
      [() => c.getMarketIndicatorPrices(['KOSPI', 'KR_BOND_3Y']), 'GET', '/api/v1/market-indicators/prices?symbols=KOSPI%2CKR_BOND_3Y', false],
      [() => c.listSectors(), 'GET', '/api/v1/sectors', false],
      [() => c.getSectorRankings({ type: 'TOP_GAINERS', marketCountry: 'US', duration: '1mo' }), 'GET', '/api/v1/sectors/rankings?type=TOP_GAINERS&marketCountry=US&duration=1mo', false],
      [() => c.getSector({ sectorId: '12', marketCountry: 'KR' }), 'GET', '/api/v1/sectors/12?marketCountry=KR', false],
      [() => c.getSectorEtfs({ sectorId: '12', marketCountry: 'US' }), 'GET', '/api/v1/sectors/12/etfs?marketCountry=US', false],
      [() => c.getSellableQuantity({ symbol: 'AAPL' }), 'GET', '/api/v1/sellable-quantity?symbol=AAPL', true],
      [() => c.getOrders({ status: 'OPEN', symbol: 'AAPL', from: '2026-12-01' }), 'GET', '/api/v1/orders?status=OPEN&symbol=AAPL&from=2026-12-01', true],
      [() => c.getOrder('o1'), 'GET', '/api/v1/orders/o1', true],
      [() => c.getConditionalOrder('c1'), 'GET', '/api/v1/conditional-orders/c1', true],
      [
        () => c.modifyConditionalOrder('c1', { type: 'SINGLE', quantity: '1', orderType: 'MARKET', expireDate: '2027-01-01', first: { orderSide: 'SELL', triggerPrice: '1' } }),
        'POST',
        '/api/v1/conditional-orders/c1/modify',
        true,
      ],
    ];
    for (const [call] of cases) await call();
    cases.forEach(([, method, p, account], i) => {
      expect(calls[i].method).toBe(method);
      expect(calls[i].url).toBe(`${BASE}${p}`);
      expect(calls[i].headers['X-Tossinvest-Account']).toBe(account ? '7' : undefined);
    });
  });

  it('GET /oauth2/jwks: no Authorization header, no token fetched, AUTH group, payload returned as is', async () => {
    const jwks = { keys: [{ kty: 'RSA', e: 'AQAB', use: 'sig', kid: 'k1', alg: 'RS256', n: 'mjtJ' }] };
    const calls = mockFetch(() => ({ body: jwks, headers: { 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '4' } }));
    let tokenAsked = false;
    const c = new TossClient({}, { rateLimit: false, tokenSource: { getToken: async () => ((tokenAsked = true), 't'), refresh: async () => 't' } });
    await expect(c.getJwks()).resolves.toEqual(jwks);
    expect(calls[0]).toMatchObject({ method: 'GET', url: `${BASE}/oauth2/jwks` });
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(tokenAsked).toBe(false);
    expect(c.lastRateLimit).toMatchObject({ group: 'AUTH', limit: 5, remaining: 4 });
  });

  it('records X-RateLimit-* headers', async () => {
    mockFetch(() => ok([], { 'X-RateLimit-Limit': '15', 'X-RateLimit-Remaining': '14', 'X-RateLimit-Reset': '0.07' }));
    const { c } = client();
    await c.getTrades({ symbol: 'AAPL', count: 5 });
    expect(c.lastRateLimit).toMatchObject({ group: 'MARKET_DATA', limit: 15, remaining: 14, reset: 0.07 });
  });
});

describe('toss error mapping and retries', () => {
  it('error envelope → TossApiError (an ExchangeError) with code, status, requestId, data', async () => {
    mockFetch(() => fail(400, 'invalid-request', '주문 가격이 호가 단위에 맞지 않습니다.', { data: { field: 'price', tickSize: '100' } }));
    const err = await client().c.createOrder({ symbol: '005930', side: 'BUY', orderType: 'LIMIT', quantity: '1', price: '50050' }).catch((e) => e);
    expect(err).toBeInstanceOf(TossApiError);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err).toMatchObject({ exchange: 'toss', code: 'invalid-request', status: 400, requestId: 'req-1', data: { field: 'price', tickSize: '100' } });
    expect(err.message).toBe('[toss] invalid-request 주문 가격이 호가 단위에 맞지 않습니다. (HTTP 400, requestId req-1)');
    // the HTTP status reaches the shared ExchangeError field (core serializeError / auth hints read it)
    expect(serializeError(err)).toMatchObject({ exchange: 'toss', code: 'invalid-request', status: 400 });
  });

  it('requestId falls back to the X-Request-Id / referenceId / x-amz-cf-id headers when the body has none', async () => {
    mockFetch(() => ({ status: 404, body: { error: { code: 'order-not-found', message: '' } }, headers: { 'X-Request-Id': 'hdr-1' } }));
    await expect(client().c.getOrder('o1')).rejects.toMatchObject({ code: 'order-not-found', requestId: 'hdr-1' });
    expect(requestIdFromHeaders(new Headers({ referenceId: '0.2de4' }))).toBe('0.2de4');
    expect(requestIdFromHeaders(new Headers({ 'x-amz-cf-id': 'cf' }))).toBe('cf');
    expect(requestIdFromHeaders(new Headers({ 'x-request-id': 'a', 'x-amz-cf-id': 'cf' }))).toBe('a');
    expect(requestIdFromHeaders(undefined)).toBeUndefined();
  });

  it('edge responses use referenceId; edge-blocked 401 is not retried', async () => {
    const calls = mockFetch(() => ({ status: 401, body: { error: { referenceId: '0.3ce4', code: 'edge-blocked', message: 'Authorization 헤더가 전달되지 않았습니다.' } } }));
    const { c, tokens } = client();
    await expect(c.getPrices(['005930'])).rejects.toMatchObject({ code: 'edge-blocked', status: 401, requestId: '0.3ce4' });
    expect(calls).toHaveLength(1);
    expect(tokens.refreshed).toEqual([]);
  });

  it('non-JSON error bodies keep the status as code', async () => {
    mockFetch(() => ({ status: 502, body: '<html>bad gateway</html>' }));
    await expect(client({ maxRetries: 0 }).c.getPrices(['A'])).rejects.toMatchObject({ code: 'http-502', status: 502 });
  });

  it('token-revoked → refresh with the rejected token → one retry with the new token', async () => {
    const calls = mockFetch((_c, i) => (i === 0 ? fail(401, 'token-revoked') : ok([])));
    const { c, tokens } = client();
    await c.getPrices(['005930']);
    expect(tokens.refreshed).toEqual(['tok1']);
    expect(calls.map((x) => x.headers.Authorization)).toEqual(['Bearer tok1', 'Bearer tok2']);
  });

  it('a second token 401 after the refresh is thrown', async () => {
    const calls = mockFetch(() => fail(401, 'expired-token'));
    const { c } = client();
    await expect(c.getAccounts()).rejects.toMatchObject({ code: 'expired-token', isTokenError: true });
    expect(calls).toHaveLength(2);
  });

  it('429 is retried with backoff for any method', async () => {
    const calls = mockFetch((_c, i) => (i < 2 ? fail(429, 'rate-limit-exceeded') : ok({ orderId: 'o1' })));
    await expect(client().c.cancelOrder('o1')).resolves.toEqual({ orderId: 'o1' });
    expect(calls).toHaveLength(3);
  });

  it('429 waits for Retry-After (never less than the backoff) before retrying', async () => {
    vi.useFakeTimers();
    try {
      const calls = mockFetch((_c, i) =>
        i === 0
          ? { status: 429, body: { error: { requestId: 'r', code: 'rate-limit-exceeded', message: '' } }, headers: { 'Retry-After': '3', 'X-RateLimit-Limit': '6', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '0.2' } }
          : ok([]),
      );
      const { c } = client();
      let done = false;
      const p = c.getBuyingPower({ currency: 'KRW' }).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(done).toBe(false);
      expect(calls).toHaveLength(1);
      expect(c.lastRateLimit).toMatchObject({ group: 'ORDER_INFO', limit: 6, remaining: 0, reset: 0.2 }); // recorded from the 429
      await vi.advanceTimersByTimeAsync(200);
      await p;
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 429 asking for longer than maxRetryWaitMs is thrown at once, with retryAfter', async () => {
    const calls = mockFetch(() => ({ status: 429, body: { error: { code: 'rate-limit-exceeded', message: '' } }, headers: { 'Retry-After': '45' } }));
    await expect(client({ maxRetryWaitMs: 10_000 }).c.getAccounts()).rejects.toMatchObject({ code: 'rate-limit-exceeded', retryAfter: 45, isRateLimited: true });
    expect(calls).toHaveLength(1);
  });

  it('retry delay math: backoff 1s → 2s → 4s + ≤25% jitter capped at 8s; Retry-After wins when longer', () => {
    expect([0, 1, 2, 3, 4].map((a) => backoffDelay(a, 1000, () => 0))).toEqual([1000, 2000, 4000, 8000, 8000]);
    expect(backoffDelay(0, 1000, () => 0.999)).toBe(1249);
    expect(retryDelay(0, 1000, undefined, () => 0)).toBe(1000);
    expect(retryDelay(0, 1000, 3, () => 0)).toBe(3000);
    expect(retryDelay(2, 1000, 1, () => 0)).toBe(4000);
    expect(retryDelay(0, 1000, 0.5, () => 0)).toBe(1000);
    expect(retryAfterSeconds('2')).toBe(2);
    expect(retryAfterSeconds(' 1.5 ')).toBe(1.5);
    expect(retryAfterSeconds('Wed, 21 Oct 2026 07:28:05 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(5);
    expect(retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT', Date.parse('Wed, 21 Oct 2026 07:29:00 GMT'))).toBe(0);
    expect(retryAfterSeconds('soon')).toBeUndefined();
    expect(retryAfterSeconds(null)).toBeUndefined();
  });

  it('429 gives up after maxRetries', async () => {
    const calls = mockFetch(() => fail(429, 'edge-rate-limit-exceeded'));
    const err = await client({ maxRetries: 1 }).c.getPrices(['A']).catch((e) => e);
    expect(err.isRateLimited).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('5xx is retried for GET but never for POST', async () => {
    let calls = mockFetch((_c, i) => (i === 0 ? fail(500, 'internal-error') : ok([])));
    await client().c.getAccounts();
    expect(calls).toHaveLength(2);
    vi.unstubAllGlobals();
    calls = mockFetch(() => fail(500, 'internal-error'));
    await expect(client().c.createOrder({ symbol: 'AAPL', side: 'BUY', orderType: 'MARKET', orderAmount: '10' })).rejects.toMatchObject({
      code: 'internal-error',
    });
    expect(calls).toHaveLength(1);
  });

  it('network errors are retried for GET only', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (n++ === 0) throw new TypeError('fetch failed');
        return new Response(JSON.stringify({ result: [] }), { status: 200 });
      }),
    );
    await expect(client().c.getAccounts()).resolves.toEqual([]);
    expect(n).toBe(2);
  });

  it('a 2xx body carrying an error envelope still throws', async () => {
    mockFetch(() => ({ status: 200, body: { error: { code: 'maintenance', message: '점검 중' } } }));
    await expect(client().c.getAccounts()).rejects.toMatchObject({ code: 'maintenance', status: 200 });
  });
});

describe('toss candle pagination', () => {
  const bar = (t: string) => ({ timestamp: t, openPrice: '1', highPrice: '1', lowPrice: '1', closePrice: '1', volume: '1', currency: 'KRW' });

  it('walks nextBefore (inclusive), dedupes the overlap, keeps newest-first, caps at total', async () => {
    const pages = [
      { candles: [bar('2026-03-25T00:00:00+09:00'), bar('2026-03-24T00:00:00+09:00')], nextBefore: '2026-03-24T00:00:00+09:00' },
      { candles: [bar('2026-03-24T00:00:00+09:00'), bar('2026-03-23T00:00:00+09:00'), bar('2026-03-20T00:00:00+09:00')], nextBefore: '2026-03-20T00:00:00+09:00' },
    ];
    const calls = mockFetch((_c, i) => ok(pages[i]));
    const res = await client().c.getCandlesPaged({ symbol: '005930', interval: '1d', total: 4, delayMs: 0 });
    expect(res.candles.map((c) => c.timestamp.slice(0, 10))).toEqual(['2026-03-25', '2026-03-24', '2026-03-23', '2026-03-20']);
    expect(res.nextBefore).toBe('2026-03-20T00:00:00+09:00');
    expect(calls[0].url).toContain('count=4');
    expect(calls[1].url).toContain('before=2026-03-24T00%3A00%3A00%2B09%3A00');
    expect(calls[1].url).toContain('count=3'); // 2 remaining + 1 overlapping bar
  });

  it('stops at the end of history (nextBefore null) and when a page adds nothing new', async () => {
    const calls = mockFetch(() => ok({ candles: [bar('2026-03-20T00:00:00+09:00')], nextBefore: null }));
    const res = await client().c.getCandlesPaged({ symbol: '005930', interval: '1d', total: 500, delayMs: 0 });
    expect(res).toEqual({ candles: [bar('2026-03-20T00:00:00+09:00')], nextBefore: null });
    expect(calls).toHaveLength(1);

    vi.unstubAllGlobals();
    const stuck = mockFetch(() => ok({ candles: [bar('2026-03-20T00:00:00+09:00')], nextBefore: '2026-03-20T00:00:00+09:00' }));
    await client().c.getCandlesPaged({ symbol: '005930', interval: '1d', total: 5, delayMs: 0 });
    expect(stuck).toHaveLength(2);
  });
});

describe('toss spec conformance (openapi.json v1.2.32, 43 operations)', () => {
  it('every documented operationId has a TossClient method of the same name (token issuance: issueToken / TossTokenManager)', () => {
    const operationIds = [
      'getOrderbook', 'getPrices', 'getTrades', 'getPriceLimit', 'getCandles', 'getStocks', 'listStocks',
      'getStockWarnings', 'getStockInvestorTrading', 'getStockProgramTrades', 'getStockShortSelling',
      'getStockCreditTrades', 'getStockSecuritiesLending', 'getExchangeRate', 'getKrMarketCalendar',
      'getUsMarketCalendar', 'getRankings', 'getInvestorTradingRankings', 'getMarketIndicatorPrices',
      'getMarketIndicatorCandles', 'getMarketIndicatorInvestorTrading', 'listSectors', 'getSectorRankings', 'getSector',
      'getSectorStocks', 'getSectorEtfs', 'getAccounts', 'getHoldings', 'getTransactions', 'getOrders', 'createOrder',
      'getOrder', 'modifyOrder', 'cancelOrder', 'createConditionalOrder', 'getConditionalOrders', 'getConditionalOrder',
      'cancelConditionalOrder', 'modifyConditionalOrder', 'getBuyingPower', 'getSellableQuantity', 'getCommissions',
    ];
    expect(operationIds).toHaveLength(42);
    const missing = operationIds.filter((id) => typeof (TossClient.prototype as unknown as Record<string, unknown>)[id] !== 'function');
    expect(missing).toEqual([]);
  });
});

describe('toss path tables', () => {
  it('maps paths to rate-limit groups', () => {
    expect(rateLimitGroupFor('GET', '/api/v1/prices')).toBe('MARKET_DATA');
    expect(rateLimitGroupFor('GET', '/api/v1/candles')).toBe('MARKET_DATA_CHART');
    expect(rateLimitGroupFor('GET', '/api/v1/stocks/all')).toBe('STOCK_ALL');
    expect(rateLimitGroupFor('GET', '/api/v1/stocks/005930/warnings')).toBe('STOCK');
    expect(rateLimitGroupFor('GET', '/api/v1/stocks/005930/credit-trades')).toBe('STOCK_TRADING_TREND');
    expect(rateLimitGroupFor('GET', '/api/v1/market-indicators/KOSPI/candles')).toBe('MARKET_INDICATOR_CHART');
    expect(rateLimitGroupFor('GET', '/api/v1/market-indicators/prices')).toBe('MARKET_INDICATOR');
    expect(rateLimitGroupFor('GET', '/api/v1/sectors/rankings')).toBe('SECTOR_RANKING');
    expect(rateLimitGroupFor('GET', '/api/v1/orders/x')).toBe('ORDER_HISTORY');
    expect(rateLimitGroupFor('POST', '/api/v1/orders/x/cancel')).toBe('ORDER');
    expect(rateLimitGroupFor('DELETE', '/api/v1/conditional-orders/x')).toBe('CONDITIONAL_ORDER');
    expect(rateLimitGroupFor('GET', '/api/v1/conditional-orders')).toBe('CONDITIONAL_ORDER_HISTORY');
    expect(rateLimitGroupFor('GET', '/api/v1/sellable-quantity?symbol=A')).toBe('ORDER_INFO');
    expect(rateLimitGroupFor('POST', '/oauth2/token')).toBe('AUTH');
    expect(rateLimitGroupFor('GET', '/oauth2/jwks')).toBe('AUTH');
  });

  it('knows which paths need the account header', () => {
    for (const p of ['/api/v1/holdings', '/api/v1/orders/abc', '/api/v1/conditional-orders', '/api/v1/commissions', '/api/v1/transactions?limit=1']) {
      expect(pathNeedsAccount(p)).toBe(true);
    }
    for (const p of ['/api/v1/accounts', '/api/v1/prices', '/api/v1/stocks/005930/warnings', '/api/v1/ordersX']) {
      expect(pathNeedsAccount(p)).toBe(false);
    }
  });
});

describe.skipIf(!process.env.LIVE)('toss live (unauthenticated — no keys involved)', () => {
  it('maps the real edge error envelope (401 edge-blocked, referenceId)', async () => {
    const c = new TossClient({}, { rateLimit: false, maxRetries: 0 });
    const err = await c.request<never>('GET', '/api/v1/prices', { query: { symbols: '005930' }, auth: false }).catch((e: TossApiError) => e);
    expect(err).toBeInstanceOf(TossApiError);
    expect(err).toMatchObject({ code: 'edge-blocked', status: 401 });
    expect(err.requestId).toBeTruthy();
  });

  it('GET /oauth2/jwks (the one public endpoint): RS256 RSA keys with kid', async () => {
    const c = new TossClient({}, { maxRetries: 0 });
    const jwks = await c.getJwks();
    expect(jwks.keys.length).toBeGreaterThan(0);
    for (const k of jwks.keys) {
      expect(k).toMatchObject({ kty: 'RSA', alg: 'RS256', e: expect.any(String), n: expect.stringMatching(/^[A-Za-z0-9_-]+$/), kid: expect.any(String) });
    }
    expect(c.lastRateLimit).toMatchObject({ group: 'AUTH', limit: expect.any(Number) });
  });

  it('BFF 404 for an unknown path carries a requestId', async () => {
    const c = new TossClient({}, { rateLimit: false, maxRetries: 0 });
    const err = await c.request<never>('GET', '/oauth2/jwks.json', { auth: false }).catch((e: TossApiError) => e);
    expect(err).toMatchObject({ code: 'not-found', status: 404 });
    expect(err.requestId).toBeTruthy();
  });
});
