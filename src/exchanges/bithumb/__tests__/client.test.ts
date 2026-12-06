import { createHash } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { BithumbClient, parseBithumbRateLimit, toBithumbError, unwrapLegacy } from '../client';
import { HttpError } from '../../../core/http';
import { bithumbOffsetPrice, bithumbTickSize, roundBithumbPrice } from '../ticks';

/** Offline request-building tests: fetch is stubbed, nothing leaves the process. */
interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function stubFetch(response: unknown = {}, status = 200, headers: Record<string, string> = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, req: RequestInit) => {
      calls.push({ url, method: req.method ?? 'GET', headers: req.headers as Record<string, string>, body: req.body as string | undefined });
      return new Response(typeof response === 'string' ? response : JSON.stringify(response), { status, headers });
    }),
  );
  return calls;
}

const sha512 = (s: string) => createHash('sha512').update(s).digest('hex');
const payloadOf = (auth: string) => JSON.parse(Buffer.from(auth.replace('Bearer ', '').split('.')[1], 'base64url').toString());
const client = new BithumbClient({ accessKey: 'ak', secretKey: 'sk' });

afterEach(() => vi.unstubAllGlobals());

describe('bithumb client — public requests', () => {
  it('uses Bithumb’s camelCase query names and versioned paths', async () => {
    const calls = stubFetch([]);
    await client.getMarkets(true);
    await client.getMarkets();
    await client.getCandles('days', { market: 'BTC-ETH', count: 2, convertingPriceUnit: 'KRW' });
    await client.getCandles('minutes', { market: 'KRW-BTC', minutes: 240, to: '2026-12-01 00:00:00' });
    await client.getCandles('weeks', { market: 'KRW-BTC', to: '2026-12-01T00:00:00', convertingPriceUnit: 'KRW' });
    await client.getCandles('months', { market: 'KRW-BTC', count: 200 });
    await client.getTicker(['KRW-BTC', 'KRW-ETH']);
    await client.getOrderbook(['KRW-BTC', 'BTC-ETH']);
    await client.getWarnings();
    await client.getNotices(3);
    await client.getFees();
    await client.getFees('BTC');
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.bithumb.com', '')}`)).toEqual([
      'GET /v1/market/all?isDetails=true',
      'GET /v1/market/all',
      'GET /v1/candles/days?market=BTC-ETH&count=2&convertingPriceUnit=KRW',
      'GET /v1/candles/minutes/240?market=KRW-BTC&to=2026-12-01%2000%3A00%3A00',
      // convertingPriceUnit is a day-candle parameter only
      'GET /v1/candles/weeks?market=KRW-BTC&to=2026-12-01T00%3A00%3A00',
      'GET /v1/candles/months?market=KRW-BTC&count=200',
      'GET /v1/ticker?markets=KRW-BTC%2CKRW-ETH',
      'GET /v1/orderbook?markets=KRW-BTC%2CBTC-ETH',
      'GET /v1/market/virtual_asset_warning',
      // notices are served by the feed host; the API host only redirects there, and a redirect is never followed
      'GET https://feed-api.bithumb.com/v1/notices?count=3',
      'GET /v2/fee/inout/ALL',
      'GET /v2/fee/inout/BTC',
    ]);
    expect(calls.every((c) => !c.headers.Authorization)).toBe(true);
    // with a base address of the caller's own, notices go there like everything else
    const own = stubFetch([]);
    await new BithumbClient({}, 'https://proxy.example.com').getNotices(1);
    expect(own[0].url).toBe('https://proxy.example.com/v1/notices?count=1');
  });

  it('trades: daysAgo name and exact sequential_id', async () => {
    const calls = stubFetch('[{"market":"KRW-BTC","sequential_id":17963787708210000,"trade_price":68710000}]');
    const [t] = await client.getTrades({ market: 'KRW-BTC', daysAgo: 1, cursor: '17963787708210000' });
    expect(calls[0].url).toBe('https://api.bithumb.com/v1/trades/ticks?market=KRW-BTC&cursor=17963787708210000&daysAgo=1');
    expect(t.sequential_id).toBe('17963787708210000');
  });
});

describe('bithumb client — signed requests', () => {
  it('POST /v2/orders: JSON body and matching query_hash', async () => {
    const calls = stubFetch({ order_id: 'C1' });
    const order = { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '80000000', volume: '0.001' } as const;
    await client.createOrder(order);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://api.bithumb.com/v2/orders');
    expect(calls[0].body).toBe(JSON.stringify(order));
    const p = payloadOf(calls[0].headers.Authorization);
    expect(p.query_hash).toBe(sha512('market=KRW-BTC&side=bid&order_type=limit&price=80000000&volume=0.001'));
    expect(typeof p.timestamp).toBe('number');
  });

  it('batch orders hash with indexed keys', async () => {
    const calls = stubFetch({ batch_orders_response: [] });
    await client.createOrders([
      { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '1', volume: '2' },
      { market: 'KRW-ETH', side: 'ask', order_type: 'market', volume: '3' },
    ]);
    expect(JSON.parse(calls[0].body!)).toEqual({
      batch_orders: [
        { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '1', volume: '2' },
        { market: 'KRW-ETH', side: 'ask', order_type: 'market', volume: '3' },
      ],
    });
    expect(payloadOf(calls[0].headers.Authorization).query_hash).toBe(
      sha512(
        'batch_orders[0][market]=KRW-BTC&batch_orders[0][side]=bid&batch_orders[0][order_type]=limit&batch_orders[0][price]=1&batch_orders[0][volume]=2' +
          '&batch_orders[1][market]=KRW-ETH&batch_orders[1][side]=ask&batch_orders[1][order_type]=market&batch_orders[1][volume]=3',
      ),
    );
  });

  it('maps every endpoint to the documented method and path', async () => {
    const calls = stubFetch({});
    await client.getAccounts();
    await client.getOrderChance('KRW-BTC');
    await client.getOrder({ clientOrderId: 'c1' });
    await client.listOrders({ market: 'KRW-BTC', states: ['done', 'cancel'], uuids: ['u1'], limit: 10 });
    await client.searchOrders({ orderIds: ['o1', 'o2'], orderBy: 'asc' });
    await client.getPendingOrders({ state: 'watch', nextKey: 'k' });
    await client.getOrderHistory({ states: ['done'], startTime: 1775401200000, limit: 1000 });
    await client.cancelOrder({ orderId: 'C0917' });
    await client.cancelOrders({ clientOrderIds: ['a', 'b'] });
    await client.createOrderV1({ market: 'KRW-BTC', side: 'ask', ord_type: 'market', volume: '1' });
    await client.cancelOrderV1('u1');
    await client.createTwapOrder({ market: 'KRW-BTC', side: 'bid', price: '100000', duration: '300', frequency: '15' });
    await client.listTwapOrders({ state: 'done' });
    await client.cancelTwapOrder('A1');
    await client.listWithdrawals({ currency: 'BTC', state: 'DONE' });
    await client.listKrwWithdrawals({ page: 2 });
    await client.getWithdrawal({ currency: 'BTC', txid: 't' });
    await client.getWithdrawChance('BTC', 'BTC');
    await client.withdrawCoin({ currency: 'BTC', net_type: 'BTC', amount: '0.1', address: 'a' });
    await client.cancelWithdrawal('200377211');
    await client.withdrawKrw({ amount: '10000', two_factor_type: 'kakao' });
    await client.listWithdrawalAddresses();
    await client.listDeposits({ txids: ['t1'] });
    await client.listKrwDeposits({ state: 'ACCEPTED' });
    await client.getDeposit({ currency: 'BTC', uuid: 'd' });
    await client.createDepositAddress('BTC', 'BTC');
    await client.listDepositAddresses();
    await client.getDepositAddress('XRP', 'XRP');
    await client.depositKrw({ amount: '5000', two_factor_type: 'kakao' });
    await client.getWalletStatus();
    await client.listApiKeys();
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.bithumb.com', '')}`)).toEqual([
      'GET /v1/accounts',
      'GET /v1/orders/chance?market=KRW-BTC',
      'GET /v1/order?client_order_id=c1',
      'GET /v1/orders?market=KRW-BTC&states[]=done&states[]=cancel&uuids[]=u1&limit=10',
      'POST /v2/orders/search',
      'GET /v2/orders/pending?state=watch&next_key=k',
      'GET /v2/orders/history?states[]=done&start_time=1775401200000&limit=1000',
      'DELETE /v2/order?order_id=C0917',
      'POST /v2/orders/cancel',
      'POST /v1/orders',
      'DELETE /v1/order?uuid=u1',
      'POST /v1/twap',
      'GET /v1/twap?state=done',
      'DELETE /v1/twap?algo_order_id=A1',
      'GET /v1/withdraws?currency=BTC&state=DONE',
      'GET /v1/withdraws/krw?page=2',
      'GET /v1/withdraw?currency=BTC&txid=t',
      'GET /v1/withdraws/chance?currency=BTC&net_type=BTC',
      'POST /v1/withdraws/coin',
      'DELETE /v1/withdraws/coin?withdrawal_id=200377211',
      'POST /v1/withdraws/krw',
      'GET /v1/withdraws/coin_addresses',
      'GET /v1/deposits?txids[]=t1',
      'GET /v1/deposits/krw?state=ACCEPTED',
      'GET /v1/deposit?currency=BTC&uuid=d',
      'POST /v1/deposits/generate_coin_address',
      'GET /v1/deposits/coin_addresses',
      'GET /v1/deposits/coin_address?currency=XRP&net_type=XRP',
      'POST /v1/deposits/krw',
      'GET /v1/status/wallet',
      'GET /v1/api_keys',
    ]);
    expect(calls.every((c) => c.headers.Authorization?.startsWith('Bearer '))).toBe(true);
    // search body hashes arrays as key[]
    expect(payloadOf(calls[4].headers.Authorization).query_hash).toBe(sha512('order_ids[]=o1&order_ids[]=o2&order_by=asc'));
    expect(payloadOf(calls[3].headers.Authorization).query_hash).toBe(sha512('market=KRW-BTC&states[]=done&states[]=cancel&uuids[]=u1&limit=10'));
    expect(payloadOf(calls[0].headers.Authorization).query_hash).toBeUndefined();
  });

  it('maps { error: { name, message } } to ExchangeError', async () => {
    stubFetch({ error: { name: 'invalid_price_bid', message: '주문가격 단위를 잘못 입력하셨습니다.' } }, 400);
    const err = await client.createOrder({ market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '1.5', volume: '1' }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('invalid_price_bid');
  });
});

describe('bithumb client — legacy API', () => {
  it('stop-limit: form body with endpoint first, HMAC headers, envelope unwrapped', async () => {
    const calls = stubFetch({ status: '0000', order_id: 'C0101000000000000001' });
    const res = await client.placeStopLimitOrder({
      order_currency: 'XRP',
      payment_currency: 'KRW',
      watch_price: '900',
      price: '899',
      units: '10',
      type: 'ask',
    });
    expect(res).toEqual({ order_id: 'C0101000000000000001' });
    const c = calls[0];
    expect(c.url).toBe('https://api.bithumb.com/trade/stop_limit');
    expect(c.method).toBe('POST');
    expect(c.body).toBe('endpoint=%2Ftrade%2Fstop_limit&order_currency=XRP&payment_currency=KRW&watch_price=900&price=899&units=10&type=ask');
    expect(c.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(c.headers['api-client-type']).toBe('2');
    expect(c.headers['Api-Key']).toBe('ak');
    expect(c.headers['Api-Nonce']).toMatch(/^\d{13}$/);
    expect(Buffer.from(c.headers['Api-Sign'], 'base64').toString()).toMatch(/^[0-9a-f]{128}$/);
  });

  it('user transactions unwrap data; non-0000 status throws', async () => {
    stubFetch({ status: '0000', data: [{ search: '1' }] });
    expect(await client.getUserTransactions({ order_currency: 'BTC', payment_currency: 'KRW', count: 50, searchGb: 0 })).toEqual([{ search: '1' }]);
    stubFetch({ status: '5600', message: '거래 진행중인 내역이 존재하지 않습니다.' });
    await expect(client.legacyCancelOrder({ type: 'bid', order_id: 'C1', order_currency: 'BTC', payment_currency: 'KRW' })).rejects.toMatchObject({
      code: '5600',
    });
    expect(() => unwrapLegacy({ status: '5300', message: 'Invalid Apikey' })).toThrow(/5300/);
  });
});

describe('bithumb ticks', () => {
  it('tick table and decimal rounding', () => {
    expect(bithumbTickSize('1500000')).toBe('1000');
    expect(bithumbTickSize('75000')).toBe('50');
    expect(bithumbTickSize('150')).toBe('1');
    expect(bithumbTickSize('15')).toBe('0.01');
    expect(bithumbTickSize('0.5')).toBe('0.0001');
    expect(roundBithumbPrice('1234567')).toBe('1234000');
    expect(roundBithumbPrice('12.345', 'up')).toBe('12.35');
    // 3,211,000 +1% = 3,243,110 → tick 1000 → 3,243,000 (down)
    expect(bithumbOffsetPrice('3211000', '1')).toBe('3243000');
    expect(bithumbOffsetPrice('100', '-0.5', 'nearest')).toBe('99.50');
  });
});

describe('bithumb 200-with-error envelope', () => {
  it('throws ExchangeError for {error} bodies with HTTP 200 (observed live on /v1/ticker)', async () => {
    stubFetch({ error: { name: 404, message: 'Code not found' } }, 200);
    await expect(client.getTicker(['KRW-NOPE'])).rejects.toMatchObject({ code: 404, exchange: 'bithumb' });
    stubFetch('{"error":{"name":400,"message":"Type mismatch error. Check the parameters type!"}}', 200);
    await expect(client.getTrades({ market: 'KRW-BTC' })).rejects.toBeInstanceOf(ExchangeError);
  });
});

describe('bithumb errors carry the HTTP status', () => {
  it('401 {error:{name}} without message (live shape of an unsigned /v1/accounts call)', async () => {
    stubFetch({ error: { name: 'invalid_jwt' } }, 401);
    const err = await client.getAccounts().catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err).toMatchObject({ code: 'invalid_jwt', status: 401, message: '[bithumb] invalid_jwt HTTP 401' });
  });

  it('404 order_not_found and 422 travel_rule_consent_required keep status and body', async () => {
    stubFetch({ error: { name: 'order_not_found', message: '주문을 찾지 못했습니다.' } }, 404);
    await expect(client.cancelOrder({ orderId: 'C1' })).rejects.toMatchObject({ code: 'order_not_found', status: 404 });
    const body = { error: { name: 'travel_rule_consent_required', message: '동의 필요', consent_url: 'https://www.bithumb.com/x' } };
    stubFetch(body, 422);
    await expect(client.withdrawCoin({ currency: 'BTC', net_type: 'BTC', amount: '1', address: 'a' })).rejects.toMatchObject({ status: 422, data: body });
  });

  it('lossless GET (text body) still maps a non-2xx JSON error', async () => {
    stubFetch('{"error":{"name":"400","message":"Type mismatch error"}}', 400);
    await expect(client.getTrades({ market: 'KRW-BTC' })).rejects.toMatchObject({ code: '400', status: 400, exchange: 'bithumb' });
  });

  it('legacy 401 {error:{name}} (no Api-* headers) and non-JSON bodies', () => {
    const e = toBithumbError(new HttpError(401, 'POST', 'https://api.bithumb.com/info/balance', { error: { name: 'invalid api key' } }));
    expect(e).toMatchObject({ code: 'invalid api key', status: 401 });
    const plain = new HttpError(502, 'GET', 'https://api.bithumb.com/v1/ticker', '<html>bad gateway</html>');
    expect(toBithumbError(plain)).toBe(plain);
  });
});

describe('bithumb rate-limit headers (undocumented, observed live)', () => {
  it('parses x-ratelimit-* and tracks them on success and on error', async () => {
    const headers = { 'x-ratelimit-remaining': '139', 'x-ratelimit-burst-capacity': '140', 'x-ratelimit-replenish-rate': '140', 'x-ratelimit-requested-tokens': '1' };
    const c = new BithumbClient({ accessKey: 'ak', secretKey: 'sk' });
    stubFetch([], 200, headers);
    await c.getAccounts();
    expect(c.lastRateLimit).toEqual({ remaining: 139, burstCapacity: 140, replenishRate: 140, requestedTokens: 1 });
    stubFetch({ error: { name: 'too_many_requests' } }, 429, { ...headers, 'x-ratelimit-remaining': '0' });
    await c.getAccounts().catch(() => undefined);
    expect(c.lastRateLimit?.remaining).toBe(0);
    expect(parseBithumbRateLimit(new Headers())).toBeUndefined();
  });
});

describe('bithumb legacy additions (what the JWT API lacks)', () => {
  it('market buy/sell by units: form body, endpoint first, HMAC headers', async () => {
    const calls = stubFetch({ status: '0000', order_id: 'C0101000000000000002', data: [] });
    await client.legacyMarketBuy({ order_currency: 'BTC', payment_currency: 'KRW', units: '0.001' });
    await client.legacyMarketSell({ order_currency: 'XRP', payment_currency: 'KRW', units: '10' });
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      ['https://api.bithumb.com/trade/market_buy', 'endpoint=%2Ftrade%2Fmarket_buy&units=0.001&order_currency=BTC&payment_currency=KRW'],
      ['https://api.bithumb.com/trade/market_sell', 'endpoint=%2Ftrade%2Fmarket_sell&units=10&order_currency=XRP&payment_currency=KRW'],
    ]);
    expect(calls.every((c) => c.headers['api-client-type'] === '2' && c.headers['Api-Key'] === 'ak')).toBe(true);
  });

  it('member ticker (/info/ticker) and account (/info/account)', async () => {
    const calls = stubFetch({ status: '0000', data: { units_traded: '0' } });
    expect(await client.getLegacyMemberTicker('BTC', 'KRW')).toEqual({ units_traded: '0' });
    await client.getLegacyAccount('BTC');
    expect(calls.map((c) => c.body)).toEqual([
      'endpoint=%2Finfo%2Fticker&order_currency=BTC&payment_currency=KRW',
      'endpoint=%2Finfo%2Faccount&order_currency=BTC',
    ]);
  });

  it('public candlestick: path, count, envelope unwrapped, 5500 → ExchangeError', async () => {
    const calls = stubFetch({ status: '0000', data: [[1796374800000, '1', '2', '3', '0.5', '10']] });
    expect(await client.getLegacyCandlestick('BTC', 'KRW', '6h', 2)).toEqual([[1796374800000, '1', '2', '3', '0.5', '10']]);
    expect(calls[0].url).toBe('https://api.bithumb.com/public/candlestick/BTC_KRW/6h?count=2');
    expect(calls[0].headers.Authorization).toBeUndefined();
    stubFetch({ status: '5500', message: '상장 코인이 아닙니다.' });
    await expect(client.getLegacyCandlestick('NOPE', 'KRW', '12h')).rejects.toMatchObject({ code: '5500' });
  });
});

describe('bithumb generic request()', () => {
  it('public legacy GET passes through with its envelope; private POST hashes nested batch bodies', async () => {
    const calls = stubFetch({ status: '0000', data: {} });
    expect(await client.request('GET', 'public/ticker/ALL_KRW')).toEqual({ status: '0000', data: {} });
    expect(calls[0].url).toBe('https://api.bithumb.com/public/ticker/ALL_KRW');
    await client.request('POST', '/v2/orders/batch', { batch_orders: [{ market: 'KRW-BTC', side: 'bid', order_type: 'price', price: '5000' }] }, { auth: true });
    expect(JSON.parse(calls[1].body!)).toEqual({ batch_orders: [{ market: 'KRW-BTC', side: 'bid', order_type: 'price', price: '5000' }] });
    expect(payloadOf(calls[1].headers.Authorization).query_hash).toBe(
      sha512('batch_orders[0][market]=KRW-BTC&batch_orders[0][side]=bid&batch_orders[0][order_type]=price&batch_orders[0][price]=5000'),
    );
  });

  it('requires both keys for signed calls', () => {
    expect(() => new BithumbClient({ accessKey: 'ak' }).authHeader()).toThrow(/accessKey and secretKey/);
  });
});
