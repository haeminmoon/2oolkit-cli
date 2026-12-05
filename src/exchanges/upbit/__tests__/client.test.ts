import { createHash } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { HttpError } from '../../../core/http';
import { normalizePath, parseRemainingReq, UpbitClient } from '../client';
import { parseJsonLossless } from '../json';
import { roundUpbitPrice, upbitTickSize } from '../ticks';

/** Offline request-building tests: fetch is stubbed, nothing leaves the process. */
interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function stubFetch(response: unknown = {}, init: { status?: number; headers?: Record<string, string> } = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, req: RequestInit) => {
      calls.push({ url, method: req.method ?? 'GET', headers: req.headers as Record<string, string>, body: req.body as string | undefined });
      const body = typeof response === 'string' ? response : JSON.stringify(response);
      return new Response(body, { status: init.status ?? 200, headers: init.headers });
    }),
  );
  return calls;
}

function jwtPayload(authorization: string) {
  const token = authorization.replace('Bearer ', '');
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

const sha512 = (s: string) => createHash('sha512').update(s).digest('hex');
const client = new UpbitClient({ accessKey: 'ak', secretKey: 'sk' });

afterEach(() => vi.unstubAllGlobals());

describe('upbit client — quotation requests', () => {
  it('builds candle paths and drops converting_price_unit outside daily candles', async () => {
    const calls = stubFetch([]);
    await client.getCandles('minutes', { market: 'KRW-BTC', minutes: 15, count: 3, convertingPriceUnit: 'KRW' });
    await client.getCandles('days', { market: 'BTC-ETH', convertingPriceUnit: 'KRW' });
    await client.getCandles('seconds', { market: 'KRW-BTC', to: '2026-12-01T00:00:00+09:00' });
    expect(calls[0].url).toBe('https://api.upbit.com/v1/candles/minutes/15?market=KRW-BTC&count=3');
    expect(calls[1].url).toBe('https://api.upbit.com/v1/candles/days?market=BTC-ETH&converting_price_unit=KRW');
    expect(calls[2].url).toBe('https://api.upbit.com/v1/candles/seconds?market=KRW-BTC&to=2026-12-01T00%3A00%3A00%2B09%3A00');
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('orderbook passes level and count; instruments joins markets', async () => {
    const calls = stubFetch([]);
    await client.getOrderbook(['KRW-BTC', 'KRW-ETH'], '10000', 5);
    await client.getOrderbookInstruments(['KRW-BTC']);
    expect(calls[0].url).toBe('https://api.upbit.com/v1/orderbook?markets=KRW-BTC%2CKRW-ETH&level=10000&count=5');
    expect(calls[1].url).toBe('https://api.upbit.com/v1/orderbook/instruments?markets=KRW-BTC');
  });

  it('keeps 17-digit trade sequential_ids exact', async () => {
    stubFetch('[{"market":"KRW-BTC","trade_price":68983000,"sequential_id":17963781707020002}]');
    const trades = await client.getTrades({ market: 'KRW-BTC', count: 1 });
    expect(trades[0].sequential_id).toBe('17963781707020002');
    expect(trades[0].trade_price).toBe(68983000);
  });

  it('uses regional hosts', async () => {
    const calls = stubFetch([]);
    await new UpbitClient({}, { region: 'sg' }).getTicker(['SGD-BTC']);
    await new UpbitClient({}, 'https://example.test/v1/').getTicker(['KRW-BTC']);
    expect(calls[0].url).toBe('https://sg-api.upbit.com/v1/ticker?markets=SGD-BTC');
    expect(calls[1].url).toBe('https://example.test/v1/ticker?markets=KRW-BTC');
    expect(new UpbitClient({}, { region: 'th' }).wsBaseUrl).toBe('wss://th-api.upbit.com');
  });
});

describe('upbit client — signed requests', () => {
  it('POST /orders sends JSON and hashes the same pairs', async () => {
    const calls = stubFetch({ uuid: 'u' });
    const order = { market: 'KRW-BTC', side: 'bid', ord_type: 'limit', volume: '0.001', price: '50000000' } as const;
    await client.createOrder(order);
    const c = calls[0];
    expect(c.method).toBe('POST');
    expect(c.url).toBe('https://api.upbit.com/v1/orders');
    expect(c.body).toBe(JSON.stringify(order));
    expect(c.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(jwtPayload(c.headers.Authorization).query_hash).toBe(sha512('market=KRW-BTC&side=bid&ord_type=limit&volume=0.001&price=50000000'));
  });

  it('GET with array params sends key[]= literally and hashes the unencoded query', async () => {
    const calls = stubFetch([]);
    await client.getOpenOrders({ market: 'KRW-BTC', states: ['wait', 'watch'], limit: 10 });
    expect(calls[0].url).toBe('https://api.upbit.com/v1/orders/open?market=KRW-BTC&states[]=wait&states[]=watch&limit=10');
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(sha512('market=KRW-BTC&states[]=wait&states[]=watch&limit=10'));
  });

  it('closed orders: time window is encoded on the wire but hashed raw', async () => {
    const calls = stubFetch([]);
    await client.getClosedOrders({ startTime: '2025-06-24T13:56:53+09:00', limit: 1000 });
    expect(calls[0].url).toBe('https://api.upbit.com/v1/orders/closed?start_time=2025-06-24T13%3A56%3A53%2B09%3A00&limit=1000');
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(sha512('start_time=2025-06-24T13:56:53+09:00&limit=1000'));
  });

  it('maps every endpoint to the documented method and path', async () => {
    const calls = stubFetch({});
    await client.getAccounts();
    await client.testOrder({ market: 'KRW-BTC', side: 'ask', ord_type: 'market', volume: '1' });
    await client.getOrdersByIds({ uuids: ['a', 'b'], orderBy: 'asc' });
    await client.cancelOrdersByIds({ identifiers: ['x'] });
    await client.batchCancelOrders({ quoteCurrencies: 'KRW', cancelSide: 'bid', count: 300 });
    await client.cancelAndNewOrder({ prev_order_uuid: 'u', new_ord_type: 'limit', new_volume: 'remain_only', new_price: '1' });
    await client.getWithdrawChance('BTC', 'BTC');
    await client.withdrawCoin({ currency: 'XRP', net_type: 'XRP', amount: '10', address: 'r', secondary_address: '1' });
    await client.withdrawKrw({ amount: '10000', two_factor_type: 'kakao' });
    await client.cancelWithdrawal('w1');
    await client.listWithdrawals({ txids: ['t1'], state: 'DONE' });
    await client.getDepositChance('BTC', 'BTC');
    await client.createDepositAddress('BTC', 'BTC');
    await client.getDepositAddress('BTC', 'BTC');
    await client.depositKrw({ amount: '10000', two_factor_type: 'naver' });
    await client.listDeposits({ currency: 'BTC', from: 'u1' });
    await client.verifyTravelRuleByTxid({ vasp_uuid: 'v', txid: 't', currency: 'BTC', net_type: 'BTC' });
    await client.getWalletStatus();
    await client.listApiKeys();
    await client.listPocketApiKeys({ uuids: ['p1'], includeExpired: true });
    await client.universalTransfer({ to: 'p2', currency: 'KRW', amount: '1000' });
    await client.listSubPocketTransfers({ direction: 'in', states: ['done'] });
    const got = calls.map((c) => `${c.method} ${c.url.replace('https://api.upbit.com', '')}`);
    expect(got).toEqual([
      'GET /v1/accounts',
      'POST /v1/orders/test',
      'GET /v1/orders/uuids?uuids[]=a&uuids[]=b&order_by=asc',
      'DELETE /v1/orders/uuids?identifiers[]=x',
      'DELETE /v1/orders/open?quote_currencies=KRW&cancel_side=bid&count=300',
      'POST /v1/orders/cancel_and_new',
      'GET /v1/withdraws/chance?currency=BTC&net_type=BTC',
      'POST /v1/withdraws/coin',
      'POST /v1/withdraws/krw',
      'DELETE /v1/withdraws/coin?uuid=w1',
      'GET /v1/withdraws?state=DONE&txids[]=t1',
      'GET /v1/deposits/chance/coin?currency=BTC&net_type=BTC',
      'POST /v1/deposits/generate_coin_address',
      'GET /v1/deposits/coin_address?currency=BTC&net_type=BTC',
      'POST /v1/deposits/krw',
      'GET /v1/deposits?currency=BTC&from=u1',
      'POST /v1/travel_rule/deposit/txid',
      'GET /v1/status/wallet',
      'GET /v1/api_keys',
      'GET /v1/pockets/api_keys?uuids[]=p1&include_expired=true',
      'POST /v1/pockets/universal_transfers',
      'GET /v1/pockets/transfers?direction=in&states[]=done',
    ]);
    // every private call is signed; bodies hash in body order
    expect(calls.every((c) => c.headers.Authorization?.startsWith('Bearer '))).toBe(true);
    const withdraw = calls[7];
    expect(jwtPayload(withdraw.headers.Authorization).query_hash).toBe(sha512('currency=XRP&net_type=XRP&amount=10&address=r&secondary_address=1'));
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBeUndefined();
  });

  it('maps the remaining read/write endpoints (pockets, order lookups, addresses, travel rule)', async () => {
    const calls = stubFetch({});
    await client.listPockets();
    await client.getSubPocketBalance('p2');
    await client.listUniversalTransfers({ from: 'p1', to: 'p2', states: ['done', 'failed'], startTime: 1750741013000, limit: 100, orderBy: 'asc' });
    await client.subPocketTransfer({ to: 'p1', currency: 'XRP', amount: '10.00', identifier: 'unique_transfer_id_20260531_01' });
    await client.getOrderChance('KRW-BTC');
    await client.getOrder({ identifier: 'my-1' });
    await client.cancelOrder({ uuid: 'u1' });
    await client.listWithdrawalAddresses();
    await client.getWithdrawal({ txid: 't1', currency: 'BTC' });
    await client.listDepositAddresses();
    await client.getDeposit({ uuid: 'd1' });
    await client.listTravelRuleVasps();
    await client.verifyTravelRuleByUuid({ deposit_uuid: 'd1', vasp_uuid: 'v1' });
    await client.getOrderbookSupportedLevels(['KRW-BTC']);
    await client.getMarkets(false);
    await client.getTickerAll(['KRW', 'BTC']);
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.upbit.com', '')}`)).toEqual([
      'GET /v1/pockets',
      'GET /v1/pockets/assets?uuid=p2',
      'GET /v1/pockets/universal_transfers?from=p1&to=p2&states[]=done&states[]=failed&start_time=1750741013000&limit=100&order_by=asc',
      'POST /v1/pockets/transfers',
      'GET /v1/orders/chance?market=KRW-BTC',
      'GET /v1/order?identifier=my-1',
      'DELETE /v1/order?uuid=u1',
      'GET /v1/withdraws/coin_addresses',
      'GET /v1/withdraw?txid=t1&currency=BTC',
      'GET /v1/deposits/coin_addresses',
      'GET /v1/deposit?uuid=d1',
      'GET /v1/travel_rule/vasps',
      'POST /v1/travel_rule/deposit/uuid',
      'GET /v1/orderbook/supported_levels?markets=KRW-BTC',
      'GET /v1/market/all?is_details=false',
      'GET /v1/ticker/all?quote_currencies=KRW%2CBTC',
    ]);
    expect(calls[3].body).toBe('{"to":"p1","currency":"XRP","amount":"10.00","identifier":"unique_transfer_id_20260531_01"}');
    expect(jwtPayload(calls[3].headers.Authorization).query_hash).toBe(sha512('to=p1&currency=XRP&amount=10.00&identifier=unique_transfer_id_20260531_01'));
    expect(jwtPayload(calls[2].headers.Authorization).query_hash).toBe(
      sha512('from=p1&to=p2&states[]=done&states[]=failed&start_time=1750741013000&limit=100&order_by=asc'),
    );
    expect(calls.slice(0, 13).every((c) => c.headers.Authorization?.startsWith('Bearer '))).toBe(true);
    expect(calls.slice(13).every((c) => c.headers.Authorization === undefined)).toBe(true);
  });

  it('turns { error: { name, message } } into ExchangeError with the name as code', async () => {
    stubFetch({ error: { name: 'insufficient_funds_bid', message: '매수가능 금액이 부족합니다.' } }, { status: 400 });
    const err = await client.createOrder({ market: 'KRW-BTC', side: 'bid', ord_type: 'price', price: '5000' }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('insufficient_funds_bid');
  });

  it('records the Remaining-Req header', async () => {
    stubFetch([], { headers: { 'Remaining-Req': 'group=default; min=1800; sec=29' } });
    const c = new UpbitClient({ accessKey: 'ak', secretKey: 'sk' });
    await c.getAccounts();
    expect(c.lastRateLimit).toEqual({ group: 'default', sec: 29, raw: 'group=default; min=1800; sec=29' });
  });

  it('refuses private calls without keys', () => {
    expect(() => new UpbitClient().authHeader()).toThrow(/accessKey and secretKey/);
  });

  it('raw request: normalizes paths and signs on demand', async () => {
    const calls = stubFetch({});
    await client.request('GET', '/v1/ticker/', { markets: 'KRW-BTC' });
    await client.request('DELETE', 'order', { uuid: 'u' }, { auth: true });
    expect(calls[0].url).toBe('https://api.upbit.com/v1/ticker?markets=KRW-BTC');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[1].url).toBe('https://api.upbit.com/v1/order?uuid=u');
    expect(jwtPayload(calls[1].headers.Authorization).query_hash).toBe(sha512('uuid=u'));
  });
});

describe('upbit client — lending (코인빌리기)', () => {
  it('maps every lending endpoint to the documented method, path, query and body', async () => {
    const calls = stubFetch({ request_uuid: 'r', state: 'processing' }, { status: 202 });
    const collaterals = [
      { currency: 'KRW', amount: '1500000' },
      { currency: 'ETH', amount: '0.20000000' },
    ];
    const application = { borrow_currency: 'BTC', borrow_amount: '0.01000000', collaterals, identifier: 'borrow_btc_20260808_001' };
    expect(await client.createLending(application)).toEqual({ request_uuid: 'r', state: 'processing' });
    await client.testLending(application);
    await client.getLendingChance();
    await client.getLendingRequest({ identifier: 'borrow_btc_001' });
    await client.getLending('p1');
    await client.borrowMore({ uuid: 'p1', borrow_amount: '0.001' });
    await client.adjustCollateral({ uuid: 'p1', type: 'add', collaterals: [{ currency: 'KRW', amount: '500000' }] });
    await client.repayLending({ uuid: 'p1', repayment_mode: 'full' });
    await client.repayLendingWithCollateral({ uuid: 'p1', identifier: 'x' });
    await client.listOngoingLendings({ borrowedCurrency: 'BTC', limit: 100, cursor: 'c' });
    await client.listClosedLendings({ startTime: '2025-06-24T13:56:53+09:00', endTime: 1750741013000, limit: 1 });
    await client.listLendingTransactions({ lendingUuid: 'p1', includeEntries: true, orderBy: 'asc' });
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.upbit.com', '')}`)).toEqual([
      'POST /v1/lendings',
      'POST /v1/lendings/test',
      'GET /v1/lendings/chance',
      'GET /v1/lendings/request?identifier=borrow_btc_001',
      'GET /v1/lending?uuid=p1',
      'POST /v1/lendings/borrow_more',
      'POST /v1/lendings/adjust_collateral',
      'POST /v1/lendings/repay',
      'POST /v1/lendings/repay_with_collateral',
      'GET /v1/lendings/ongoing?borrowed_currency=BTC&limit=100&cursor=c',
      'GET /v1/lendings/closed?start_time=2025-06-24T13%3A56%3A53%2B09%3A00&end_time=1750741013000&limit=1',
      'GET /v1/lendings/transactions?lending_uuid=p1&include_entries=true&order_by=asc',
    ]);
    // The JSON body is sent as-is and the hash covers collaterals as compact JSON (lending docs).
    expect(JSON.parse(calls[0].body!)).toEqual(application);
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(
      sha512(
        'borrow_currency=BTC&borrow_amount=0.01000000&collaterals=[{"currency":"KRW","amount":"1500000"},{"currency":"ETH","amount":"0.20000000"}]&identifier=borrow_btc_20260808_001',
      ),
    );
    expect(calls[6].body).toBe('{"uuid":"p1","type":"add","collaterals":[{"currency":"KRW","amount":"500000"}]}');
    expect(jwtPayload(calls[6].headers.Authorization).query_hash).toBe(sha512('uuid=p1&type=add&collaterals=[{"currency":"KRW","amount":"500000"}]'));
    expect(jwtPayload(calls[7].headers.Authorization).query_hash).toBe(sha512('uuid=p1&repayment_mode=full'));
    expect(jwtPayload(calls[10].headers.Authorization).query_hash).toBe(
      sha512('start_time=2025-06-24T13:56:53+09:00&end_time=1750741013000&limit=1'),
    );
    expect(jwtPayload(calls[2].headers.Authorization).query_hash).toBeUndefined();
  });

  it('raw POST through request() hashes nested bodies the same way', async () => {
    const calls = stubFetch({});
    await client.request('POST', '/v1/lendings/test', { borrow_currency: 'BTC', borrow_amount: '1', collaterals: [{ currency: 'KRW', amount: '1' }] }, { auth: true });
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(
      sha512('borrow_currency=BTC&borrow_amount=1&collaterals=[{"currency":"KRW","amount":"1"}]'),
    );
  });
});

describe('upbit client — documented examples and transport details', () => {
  it('global auth example: GET /v1/orders/open?market=SGD-BTC&states[]=wait&states[]=watch on sg-api', async () => {
    const calls = stubFetch([]);
    await new UpbitClient({ accessKey: 'ak', secretKey: 'sk' }, { region: 'sg' }).getOpenOrders({ market: 'SGD-BTC', states: ['wait', 'watch'] });
    expect(calls[0].url).toBe('https://sg-api.upbit.com/v1/orders/open?market=SGD-BTC&states[]=wait&states[]=watch');
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(sha512('market=SGD-BTC&states[]=wait&states[]=watch'));
  });

  it('global auth example: POST /v1/orders body hashed in body order', async () => {
    const calls = stubFetch({});
    const body = { market: 'SGD-BTC', side: 'bid', volume: '0.01', price: '100.0', ord_type: 'limit' } as const;
    await new UpbitClient({ accessKey: 'ak', secretKey: 'sk' }, { region: 'sg' }).createOrder(body);
    expect(calls[0].body).toBe('{"market":"SGD-BTC","side":"bid","volume":"0.01","price":"100.0","ord_type":"limit"}');
    expect(jwtPayload(calls[0].headers.Authorization).query_hash).toBe(sha512('market=SGD-BTC&side=bid&volume=0.01&price=100.0&ord_type=limit'));
  });

  it('withdraw chance: net_type is omitted for KRW', async () => {
    const calls = stubFetch({});
    await client.getWithdrawChance('KRW');
    expect(calls[0].url).toBe('https://api.upbit.com/v1/withdraws/chance?currency=KRW');
  });

  it('ExchangeError carries the HTTP status; Quotation errors keep the numeric name', async () => {
    stubFetch({ error: { name: 'out_of_scope', message: '권한이 부족합니다.' } }, { status: 401 });
    const err = await client.getAccounts().catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('out_of_scope');
    expect(err.status).toBe(401);
    stubFetch({ error: { name: 404, message: 'Code not found' } }, { status: 404 });
    const q = await client.getTicker(['KRW-NOPE']).catch((e) => e);
    expect(q).toMatchObject({ code: 404, status: 404 });
  });

  it('non-JSON error bodies stay HttpError (e.g. 429 text)', async () => {
    stubFetch('Too many API requests.', { status: 429 });
    const err = await client.getTicker(['KRW-BTC']).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(429);
    expect(err.body).toBe('Too many API requests.');
  });

  it('parses every response losslessly (unsafe integers become exact strings)', async () => {
    stubFetch('{"uuid":"u","trades":[{"sequential_id":17510687993360001,"price":"1"}],"trades_count":1}');
    const order = (await client.getOrder({ uuid: 'u' })) as any;
    expect(order.trades[0].sequential_id).toBe('17510687993360001');
    expect(order.trades_count).toBe(1);
  });
});

describe('upbit helpers', () => {
  it('normalizePath', () => {
    expect(normalizePath('/v1/orders')).toBe('/orders');
    expect(normalizePath('//v1//orders//')).toBe('/orders');
    expect(normalizePath('ticker')).toBe('/ticker');
  });

  it('parseRemainingReq', () => {
    expect(parseRemainingReq('group=order; min=10; sec=0')).toMatchObject({ group: 'order', sec: 0 });
  });

  it('parseJsonLossless only stringifies unsafe integers', () => {
    expect(parseJsonLossless('{"a":17963781707020002,"b":1.5,"c":"17963781707020002x","d":9007199254740991,"e":-12345678901234567}')).toEqual({
      a: '17963781707020002',
      b: 1.5,
      c: '17963781707020002x',
      d: 9007199254740991,
      e: '-12345678901234567',
    });
    expect(parseJsonLossless('{"s":"a \\" 12345678901234567890"}')).toEqual({ s: 'a " 12345678901234567890' });
  });

  it('tick sizes follow the published KRW/BTC/USDT tables', () => {
    expect(upbitTickSize('2500000')).toBe('1000');
    expect(upbitTickSize('999999')).toBe('500');
    expect(upbitTickSize('1500')).toBe('1');
    expect(upbitTickSize('15')).toBe('0.1');
    expect(upbitTickSize('0.05')).toBe('0.0001');
    expect(upbitTickSize('0.000001')).toBe('0.00000001');
    expect(upbitTickSize('0.1', 'BTC')).toBe('0.00000001');
    expect(upbitTickSize('12.3', 'USDT')).toBe('0.01');
    expect(roundUpbitPrice('15.07')).toBe('15.0');
    expect(roundUpbitPrice('15.07', 'KRW', 'up')).toBe('15.1');
    expect(roundUpbitPrice('123456', 'KRW', 'nearest')).toBe('123500');
  });
});
