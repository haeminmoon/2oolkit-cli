import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBithumbLegacyMarket,
  buildBithumbOrder,
  buildBithumbStopLimit,
  buildBithumbTwap,
  buildBithumbWithdraw,
  checkBithumbOrderFields,
  checkHistoryWindow,
  checkStateFlags,
  parseBithumbBatch,
  parseBithumbInterval,
  parseListStates,
  registerBithumbCommands,
  splitBithumbMarket,
} from '../commands';
import { streamCodes } from '../cli/stream';
import { buildBithumbSubscription } from '../ws';

describe('bithumb order builder', () => {
  it('limit / market / best mappings', () => {
    expect(buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'limit', qty: '0.001', price: '80000000', tif: 'post_only' })).toStrictEqual({
      market: 'KRW-BTC',
      side: 'bid',
      order_type: 'limit',
      price: '80000000',
      volume: '0.001',
      time_in_force: 'post_only',
    });
    expect(buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'market', amount: '10000' })).toStrictEqual({
      market: 'KRW-BTC',
      side: 'bid',
      order_type: 'price',
      price: '10000',
    });
    expect(buildBithumbOrder({ market: 'KRW-BTC', side: 'sell', type: 'market', qty: '0.5', clientId: 'x_1-2' })).toMatchObject({
      order_type: 'market',
      volume: '0.5',
      client_order_id: 'x_1-2',
    });
    expect(buildBithumbOrder({ market: 'KRW-BTC', side: 'sell', type: 'best', qty: '0.5', tif: 'fok' })).toMatchObject({ order_type: 'best', time_in_force: 'fok' });
  });

  it('validates per the docs', () => {
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'best', amount: '1', tif: 'post_only' })).toThrow(/ioc or --tif fok/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'best', amount: '1' })).toThrow(/ioc or --tif fok/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'sell', type: 'market', qty: '1', tif: 'ioc' })).toThrow(/--tif/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'limit', qty: '1' })).toThrow(/--price/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'market', qty: '1' })).toThrow(/--amount/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'market', amount: '1', clientId: 'bad id!' })).toThrow(/client order id/);
    expect(() => buildBithumbOrder({ market: 'KRW-BTC', side: 'buy', type: 'market', amount: '1', clientId: 'x'.repeat(37) })).toThrow(/1-36/);
  });

  it('intervals (no seconds / years on Bithumb)', () => {
    expect(parseBithumbInterval('240m')).toEqual({ unit: 'minutes', minutes: 240 });
    expect(parseBithumbInterval('1M')).toEqual({ unit: 'months' });
    expect(() => parseBithumbInterval('1s')).toThrow();
    expect(() => parseBithumbInterval('1y')).toThrow();
  });
});

describe('bithumb batch / legacy / twap / withdraw builders', () => {
  it('parseBithumbBatch normalizes and validates', () => {
    expect(parseBithumbBatch([{ market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: 84000000, volume: '0.001', time_in_force: 'ioc' }])).toEqual([
      { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '84000000', volume: '0.001', time_in_force: 'ioc' },
    ]);
    expect(() => parseBithumbBatch([])).toThrow(/non-empty/);
    expect(() => parseBithumbBatch(Array(31).fill({ market: 'KRW-BTC', side: 'bid', order_type: 'limit' }))).toThrow(/at most 30/);
    expect(() => parseBithumbBatch([{ market: 'KRW-BTC', side: 'buy', order_type: 'limit' }])).toThrow(/side/);
    expect(() => parseBithumbBatch([{ market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '1e5' }])).toThrow(/decimal/);
  });

  it('legacy market split and stop-limit params', () => {
    expect(splitBithumbMarket('krw-btc')).toEqual({ order_currency: 'BTC', payment_currency: 'KRW' });
    expect(() => splitBithumbMarket('BTC')).toThrow(/KRW-BTC/);
    expect(buildBithumbStopLimit({ market: 'KRW-XRP', side: 'buy', watchPrice: '800', price: '801', qty: '5' })).toEqual({
      order_currency: 'XRP',
      payment_currency: 'KRW',
      watch_price: '800',
      price: '801',
      units: '5',
      type: 'bid',
    });
  });

  it('twap', () => {
    expect(buildBithumbTwap({ market: 'KRW-BTC', side: 'sell', qty: '0.1', duration: 300, frequency: '15' })).toEqual({
      market: 'KRW-BTC',
      side: 'ask',
      volume: '0.1',
      duration: '300',
      frequency: '15',
    });
    expect(() => buildBithumbTwap({ market: 'KRW-BTC', side: 'buy', amount: '1', duration: 299, frequency: '15' })).toThrow(/300-43200/);
    expect(() => buildBithumbTwap({ market: 'KRW-BTC', side: 'buy', qty: '1', duration: 300, frequency: '15' })).toThrow(/--amount/);
  });

  it('withdraw follows the docs required-field table per withdrawal type', () => {
    const base = { currency: 'BTC', netType: 'BTC', amount: '1', address: 'a' };
    // internal transfer: no exchange / receiver fields
    expect(buildBithumbWithdraw(base)).toEqual({ currency: 'BTC', net_type: 'BTC', amount: '1', address: 'a' });
    // CODE ID Connect / WHITELIST: exchange_name only
    expect(buildBithumbWithdraw({ ...base, exchangeName: 'Upbit', secondaryAddress: 'tag' })).toEqual({
      currency: 'BTC',
      net_type: 'BTC',
      amount: '1',
      address: 'a',
      secondary_address: 'tag',
      exchange_name: 'Upbit',
    });
    // CODE personal
    expect(
      buildBithumbWithdraw({ ...base, exchangeName: 'Upbit', receiverType: 'personal', receiverKoName: '홍길동', receiverEnName: 'Gildong Hong' }),
    ).toMatchObject({ receiver_type: 'personal', receiver_ko_name: '홍길동', receiver_en_name: 'Gildong Hong' });
    // CODE corporation
    expect(
      buildBithumbWithdraw({
        ...base,
        exchangeName: 'Upbit',
        receiverType: 'corporation',
        receiverKoName: '대표',
        receiverEnName: 'Rep',
        receiverCorpKoName: '법인',
        receiverCorpEnName: 'Corp',
      }),
    ).toMatchObject({ receiver_corp_ko_name: '법인', receiver_corp_en_name: 'Corp' });
    expect(() => buildBithumbWithdraw({ ...base, exchangeName: 'Upbit', receiverType: 'corporation', receiverKoName: '대표', receiverEnName: 'Rep' })).toThrow(/corp/);
    expect(() => buildBithumbWithdraw({ ...base, receiverType: 'personal', receiverKoName: 'a', receiverEnName: 'b' })).toThrow(/--exchange-name/);
    expect(() => buildBithumbWithdraw({ ...base, exchangeName: 'Upbit', receiverType: 'personal', receiverKoName: 'a' })).toThrow(/receiver-en-name/);
    expect(() => buildBithumbWithdraw({ ...base, receiverKoName: 'a' })).toThrow(/--receiver-type/);
    expect(() =>
      buildBithumbWithdraw({ ...base, exchangeName: 'X', receiverType: 'personal', receiverKoName: 'a', receiverEnName: 'b', receiverCorpKoName: 'c' }),
    ).toThrow(/corporation/);
  });

  it('order field rules (docs input rules + time_in_force notes)', () => {
    const ok = [
      { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '1', volume: '1', time_in_force: 'post_only' },
      { market: 'KRW-BTC', side: 'bid', order_type: 'price', price: '5000' },
      { market: 'KRW-BTC', side: 'ask', order_type: 'market', volume: '1' },
      { market: 'KRW-BTC', side: 'bid', order_type: 'best', price: '5000', time_in_force: 'ioc' },
      { market: 'KRW-BTC', side: 'ask', order_type: 'best', volume: '1', time_in_force: 'fok' },
    ] as const;
    for (const o of ok) expect(() => checkBithumbOrderFields(o)).not.toThrow();
    const bad: Array<[Record<string, string>, RegExp]> = [
      [{ side: 'bid', order_type: 'limit', price: '1' }, /price and volume/],
      [{ side: 'ask', order_type: 'price', price: '1' }, /side bid/],
      [{ side: 'bid', order_type: 'price', price: '1', volume: '1' }, /no volume/],
      [{ side: 'bid', order_type: 'market', volume: '1' }, /side ask/],
      [{ side: 'ask', order_type: 'market', volume: '1', time_in_force: 'ioc' }, /only valid for limit and best/],
      [{ side: 'bid', order_type: 'best', price: '1', time_in_force: 'post_only' }, /ioc or fok/],
      [{ side: 'bid', order_type: 'best', volume: '1', time_in_force: 'ioc' }, /best buy/],
      [{ side: 'ask', order_type: 'best', price: '1', time_in_force: 'ioc' }, /best sell/],
    ];
    for (const [o, re] of bad) expect(() => checkBithumbOrderFields({ market: 'KRW-BTC', ...o } as never)).toThrow(re);
  });

  it('batch: per-entry rules, unknown fields, duplicate client_order_id', () => {
    expect(() => parseBithumbBatch([{ market: 'KRW-BTC', side: 'bid', order_type: 'market', volume: '1' }])).toThrow(/orders\[0\].*side ask/);
    expect(() => parseBithumbBatch([{ market: 'KRW-BTC', side: 'bid', order_type: 'price', price: '1', ord_type: 'price' }])).toThrow(/ord_type is not/);
    const o = { market: 'KRW-BTC', side: 'bid', order_type: 'price', price: '5000', client_order_id: 'a-1' };
    expect(() => parseBithumbBatch([o, { ...o }])).toThrow(/orders\[1\].*repeats/);
    expect(() => parseBithumbBatch([{ ...o, client_order_id: 7 }])).toThrow(/must be a string/);
  });

  it('order list states: documented values, watch never mixed', () => {
    expect(parseListStates('done, cancel')).toEqual(['done', 'cancel']);
    expect(parseListStates('watch')).toEqual(['watch']);
    expect(() => parseListStates('wait,watch')).toThrow(/watch cannot be mixed/);
    expect(() => parseListStates('open')).toThrow(/wait, watch, done, cancel/);
  });

  it('state/states exclusivity and the 7-day history window', () => {
    expect(() => checkStateFlags('done', ['cancel'])).toThrow(/not both/);
    expect(() => checkStateFlags(undefined, ['done'])).not.toThrow();
    const day = 86_400_000;
    expect(() => checkHistoryWindow('0', String(7 * day))).not.toThrow();
    expect(() => checkHistoryWindow('0', String(7 * day + 1))).toThrow(/7 days/);
    expect(() => checkHistoryWindow(String(day), '0')).toThrow(/before/);
    expect(() => checkHistoryWindow('0', undefined)).not.toThrow();
  });

  it('legacy market by quantity and upper-cased WS codes', () => {
    expect(buildBithumbLegacyMarket({ market: 'krw-btc', side: 'buy', qty: '0.001' })).toEqual({
      endpoint: '/trade/market_buy',
      params: { units: '0.001', order_currency: 'BTC', payment_currency: 'KRW' },
    });
    expect(buildBithumbLegacyMarket({ market: 'KRW-XRP', side: 'sell', qty: '10' }).endpoint).toBe('/trade/market_sell');
    expect(streamCodes('krw-btc, krw-eth.3')).toEqual(['KRW-BTC', 'KRW-ETH.3']);
  });

  it('ws subscription uses camelCase snapshot flags', () => {
    expect(buildBithumbSubscription([{ type: 'orderbook', codes: ['KRW-BTC'], level: 100, isOnlySnapshot: true, isOnlyRealtime: undefined }], { ticket: 't', format: 'SIMPLE' })).toEqual([
      { ticket: 't' },
      { type: 'orderbook', codes: ['KRW-BTC'], level: 100, isOnlySnapshot: true },
      { format: 'SIMPLE' },
    ]);
  });
});

describe('bithumb CLI dry runs (flags → exact payload, nothing sent)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    process.exitCode = 0;
  });

  async function run(args: string[]): Promise<any> {
    vi.stubEnv('BITHUMB_ACCESS_KEY', 'ak');
    vi.stubEnv('BITHUMB_SECRET_KEY', 'sk');
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network must not be used in a dry run'))));
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
    const program = new Command('2oolkit').exitOverride();
    registerBithumbCommands(program.command('bithumb'));
    await program.parseAsync(['node', '2oolkit', 'bithumb', ...args, '--json']);
    return JSON.parse(out.join('\n'));
  }

  it('order create-batch / legacy-market / cancel by client id', async () => {
    const orders = [
      { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: 84000000, volume: '0.001', client_order_id: 'b-1' },
      { market: 'KRW-BTC', side: 'ask', order_type: 'best', volume: '0.001', time_in_force: 'ioc' },
    ];
    expect((await run(['order', 'create-batch', '--orders', JSON.stringify(orders)])).request).toStrictEqual({
      batch_orders: [
        { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '84000000', volume: '0.001', client_order_id: 'b-1' },
        { market: 'KRW-BTC', side: 'ask', order_type: 'best', volume: '0.001', time_in_force: 'ioc' },
      ],
    });
    expect(await run(['order', 'legacy-market', '-s', 'KRW-BTC', '--side', 'buy', '-q', '0.001'])).toMatchObject({
      action: 'order.legacy-market',
      request: { endpoint: '/trade/market_buy', units: '0.001', order_currency: 'BTC', payment_currency: 'KRW' },
    });
    expect((await run(['order', 'cancel', '--client-id', 'my-1'])).request).toStrictEqual({ client_order_id: 'my-1' });
    expect((await run(['order', 'create', '-s', 'KRW-BTC', '--side', 'buy', '-t', 'best', '--amount', '10000', '--tif', 'fok', '--client-id', 'c_1'])).request).toStrictEqual({
      market: 'KRW-BTC',
      side: 'bid',
      order_type: 'best',
      price: '10000',
      time_in_force: 'fok',
      client_order_id: 'c_1',
    });
  });

  it('twap create, withdraw (travel rule), KRW transfers, deposit address', async () => {
    expect((await run(['twap', 'create', '-s', 'KRW-BTC', '--side', 'sell', '-q', '0.5', '--duration', '3600', '--frequency', '60'])).request).toStrictEqual({
      market: 'KRW-BTC',
      side: 'ask',
      volume: '0.5',
      duration: '3600',
      frequency: '60',
    });
    const w = ['wallet', 'withdraw', '-c', 'XRP', '--net-type', 'XRP', '--amount', '10', '--address', 'r1', '--secondary-address', '123'];
    expect((await run([...w, '--exchange-name', 'Upbit', '--receiver-type', 'personal', '--receiver-ko-name', '홍길동', '--receiver-en-name', 'Gildong Hong'])).request).toStrictEqual({
      currency: 'XRP',
      net_type: 'XRP',
      amount: '10',
      address: 'r1',
      secondary_address: '123',
      exchange_name: 'Upbit',
      receiver_type: 'personal',
      receiver_ko_name: '홍길동',
      receiver_en_name: 'Gildong Hong',
    });
    expect((await run(['wallet', 'withdraw-krw', '--amount', '10000'])).request).toStrictEqual({ amount: '10000', two_factor_type: 'kakao' });
    expect((await run(['wallet', 'deposit-krw', '--amount', '5000'])).request).toStrictEqual({ amount: '5000', two_factor_type: 'kakao' });
    expect((await run(['wallet', 'create-deposit-address', '-c', 'BTC', '--net-type', 'BTC'])).request).toStrictEqual({ currency: 'BTC', net_type: 'BTC' });
  });

  it('order create / cancel-many / stop-limit', async () => {
    expect((await run(['order', 'create', '-s', 'KRW-ETH', '--side', 'sell', '-t', 'limit', '-q', '1', '-p', '4000000'])).request).toStrictEqual({
      market: 'KRW-ETH',
      side: 'ask',
      order_type: 'limit',
      price: '4000000',
      volume: '1',
    });
    expect((await run(['order', 'cancel-many', '--ids', 'C1,C2'])).request).toEqual({ order_ids: ['C1', 'C2'] });
    const stop = await run(['order', 'stop-limit', '-s', 'KRW-BTC', '--side', 'buy', '--watch-price', '70000000', '-p', '70100000', '-q', '0.001']);
    expect(stop).toMatchObject({ dryRun: true, action: 'order.stop-limit' });
  });

  it('pair flag is -s/--symbol (no --market alias); client ids are --client-id', async () => {
    expect((await run(['order', 'legacy-cancel', '--id', 'C1', '--symbol', 'KRW-XRP', '--side', 'sell'])).request).toStrictEqual({
      type: 'ask',
      order_id: 'C1',
      order_currency: 'XRP',
      payment_currency: 'KRW',
    });
    expect((await run(['order', 'create', '--symbol', 'KRW-BTC', '--side', 'sell', '-t', 'market', '-q', '0.1', '--client-id', 'x-1'])).request).toStrictEqual({
      market: 'KRW-BTC',
      side: 'ask',
      order_type: 'market',
      volume: '0.1',
      client_order_id: 'x-1',
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(run(['order', 'create', '-s', 'KRW-BTC', '--market', 'KRW-BTC', '--side', 'buy', '-t', 'market', '--amount', '5000'])).rejects.toThrow(/unknown option '--market'/);
  });

  it('twap cancel and wallet cancel-withdrawal', async () => {
    expect((await run(['twap', 'cancel', 'A1'])).request).toEqual({ algo_order_id: 'A1' });
    expect((await run(['wallet', 'cancel-withdrawal', '200377211'])).request).toEqual({ withdrawal_id: '200377211' });
  });

  it('raw: non-GET JWT and legacy /trade calls are gated', async () => {
    expect((await run(['raw', 'DELETE', '/v2/order', '--params', '{"order_id":"C1"}', '--private'])).request).toEqual({
      method: 'DELETE',
      path: '/v2/order',
      params: { order_id: 'C1' },
      private: true,
    });
    expect((await run(['raw', 'POST', 'trade/market_buy', '--legacy', '--params', '{"units":"0.001"}'])).request).toEqual({
      endpoint: '/trade/market_buy',
      params: { units: '0.001' },
    });
  });
});

describe('bithumb CLI reads (flags → exact request, fetch stubbed)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    process.exitCode = 0;
  });

  async function read(args: string[]): Promise<{ urls: string[]; bodies: Array<string | undefined>; err: string }> {
    vi.stubEnv('BITHUMB_ACCESS_KEY', 'ak');
    vi.stubEnv('BITHUMB_SECRET_KEY', 'sk');
    const urls: string[] = [];
    const bodies: Array<string | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, req: RequestInit) => {
        urls.push(`${req.method ?? 'GET'} ${url.replace('https://api.bithumb.com', '')}`);
        bodies.push(req.body as string | undefined);
        return Response.json({});
      }),
    );
    const errs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation((s: string) => void errs.push(String(s)));
    const program = new Command('2oolkit').exitOverride();
    registerBithumbCommands(program.command('bithumb'));
    await program.parseAsync(['node', '2oolkit', 'bithumb', ...args, '--json']);
    return { urls, bodies, err: errs.join('\n') };
  }

  it('order list / open / closed / get-many map to the native names', async () => {
    expect((await read(['order', 'list', '-s', 'KRW-BTC', '--states', 'done,cancel', '--uuids', 'u1,u2', '--page', '2', '--limit', '50', '--order-by', 'asc'])).urls).toEqual([
      'GET /v1/orders?market=KRW-BTC&states[]=done&states[]=cancel&uuids[]=u1&uuids[]=u2&page=2&limit=50&order_by=asc',
    ]);
    expect((await read(['order', 'open', '--symbol', 'KRW-ETH', '--state', 'watch', '--limit', '10', '--cursor', 'k=='])).urls).toEqual([
      'GET /v2/orders/pending?market=KRW-ETH&state=watch&limit=10&next_key=k%3D%3D',
    ]);
    expect((await read(['order', 'closed', '--states', 'done', '--start', '1775401200000', '--end', '1775487600000'])).urls).toEqual([
      'GET /v2/orders/history?states[]=done&start_time=1775401200000&end_time=1775487600000',
    ]);
    const many = await read(['order', 'get-many', '--client-ids', 'a,b', '--order-by', 'desc']);
    expect(many.urls).toEqual(['POST /v2/orders/search']);
    expect(JSON.parse(many.bodies[0]!)).toEqual({ client_order_ids: ['a', 'b'], order_by: 'desc' });
  });

  it('read-side validation stops before any request', async () => {
    const both = await read(['order', 'list', '--state', 'wait', '--states', 'done']);
    expect(both.urls).toEqual([]);
    expect(both.err).toMatch(/not both/);
    const wide = await read(['order', 'closed', '--start', '1775401200000', '--end', String(1775401200000 + 8 * 86_400_000)]);
    expect(wide.urls).toEqual([]);
    expect(wide.err).toMatch(/7 days/);
    const tooMany = await read(['order', 'list', '--uuids', Array.from({ length: 101 }, (_, i) => `u${i}`).join(',')]);
    expect(tooMany.urls).toEqual([]);
    expect(tooMany.err).toMatch(/at most 100/);
  });

  it('wallet / twap / account reads', async () => {
    expect((await read(['wallet', 'deposits', '-c', 'BTC', '--state', 'DEPOSIT_ACCEPTED', '--txids', 't1'])).urls).toEqual([
      'GET /v1/deposits?currency=BTC&state=DEPOSIT_ACCEPTED&txids[]=t1',
    ]);
    expect((await read(['wallet', 'krw-withdrawals', '--state', 'DONE', '--limit', '5'])).urls).toEqual(['GET /v1/withdraws/krw?state=DONE&limit=5']);
    expect((await read(['wallet', 'withdrawal', '-c', 'BTC', '--uuid', 'w1'])).urls).toEqual(['GET /v1/withdraw?currency=BTC&uuid=w1']);
    expect((await read(['twap', 'list', '-s', 'KRW-BTC', '--uuids', 'T1,T2', '--state', 'done', '--limit', '50'])).urls).toEqual([
      'GET /v1/twap?market=KRW-BTC&uuids[]=T1&uuids[]=T2&state=done&limit=50',
    ]);
    const tx = await read(['account', 'transactions', 'KRW-BTC', '--type', '1', '--count', '50']);
    expect(tx.urls).toEqual(['POST /info/user_transactions']);
    expect(tx.bodies[0]).toBe('endpoint=%2Finfo%2Fuser_transactions&count=50&searchGb=1&order_currency=BTC&payment_currency=KRW');
    expect((await read(['account', 'legacy-ticker', 'KRW-ETH'])).bodies[0]).toBe('endpoint=%2Finfo%2Fticker&order_currency=ETH&payment_currency=KRW');
    expect((await read(['market', 'legacy-candles', 'KRW-BTC', '-i', '12h', '--count', '5'])).urls).toEqual(['GET /public/candlestick/BTC_KRW/12h?count=5']);
  });

  it('raw: legacy /info reads go straight through; JWT GETs are signed only with --private', async () => {
    const legacy = await read(['raw', 'POST', '/info/orders', '--legacy', '--params', '{"order_currency":"BTC","payment_currency":"KRW"}']);
    expect(legacy.urls).toEqual(['POST /info/orders']);
    expect(legacy.bodies[0]).toBe('endpoint=%2Finfo%2Forders&order_currency=BTC&payment_currency=KRW');
    expect((await read(['raw', 'GET', '/v1/ticker', '--params', '{"markets":"KRW-BTC"}'])).urls).toEqual(['GET /v1/ticker?markets=KRW-BTC']);
  });
});
