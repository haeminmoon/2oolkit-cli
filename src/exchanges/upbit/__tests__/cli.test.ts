import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildUpbitOrder, buildUpbitReplace, buildUpbitWithdraw, registerUpbitCommands, toUpbitCancelSide, withDepth } from '../commands';
import { buildUpbitListSubscriptions, buildUpbitSubscription } from '../ws';

describe('upbit order builder (extended)', () => {
  it('limit with post_only keeps docs field order and drops unset fields', () => {
    expect(buildUpbitOrder({ market: 'KRW-BTC', side: 'buy', type: 'limit', qty: '0.001', price: '50000000', tif: 'post_only' })).toStrictEqual({
      market: 'KRW-BTC',
      side: 'bid',
      ord_type: 'limit',
      volume: '0.001',
      price: '50000000',
      time_in_force: 'post_only',
    });
  });

  it('best buy uses price (amount) with tif; best sell uses volume', () => {
    expect(buildUpbitOrder({ market: 'KRW-BTC', side: 'buy', type: 'best', amount: '10000', tif: 'ioc' })).toMatchObject({ ord_type: 'best', price: '10000' });
    expect(buildUpbitOrder({ market: 'KRW-BTC', side: 'sell', type: 'best', qty: '0.1', tif: 'fok' })).toMatchObject({ ord_type: 'best', volume: '0.1' });
  });

  it('rejects invalid combinations before anything is sent', () => {
    const base = { market: 'KRW-BTC', side: 'buy' as const };
    expect(() => buildUpbitOrder({ ...base, type: 'market', amount: '1', tif: 'post_only' })).toThrow(/post_only/);
    expect(() => buildUpbitOrder({ ...base, type: 'limit', qty: '1', price: '1', tif: 'post_only', smp: 'cancel_maker' })).toThrow(/smp none/);
    expect(() => buildUpbitOrder({ ...base, type: 'market', amount: '1', tif: 'ioc' })).toThrow(/market orders do not take --tif/);
    expect(() => buildUpbitOrder({ ...base, type: 'market', amount: '1', price: '1' })).toThrow(/--price/);
    expect(() => buildUpbitOrder({ ...base, type: 'limit', qty: '1' })).toThrow(/--price/);
    expect(() => buildUpbitOrder({ market: 'KRW-BTC', side: 'sell', type: 'market', amount: '1' })).toThrow(/--qty/);
  });

  it('allows smp none with post_only and passes identifier', () => {
    expect(
      buildUpbitOrder({ market: 'KRW-BTC', side: 'sell', type: 'limit', qty: '1', price: '2', tif: 'post_only', smp: 'none', identifier: 'id-1' }),
    ).toMatchObject({ smp_type: 'none', identifier: 'id-1' });
  });
});

describe('upbit cancel-and-new builder', () => {
  it('limit replacement with remain_only', () => {
    expect(buildUpbitReplace({ uuid: 'u1', type: 'limit', remainOnly: true, price: '100' })).toStrictEqual({
      prev_order_uuid: 'u1',
      new_ord_type: 'limit',
      new_volume: 'remain_only',
      new_price: '100',
    });
  });

  it('infers market direction from --amount / --qty', () => {
    expect(buildUpbitReplace({ identifier: 'c1', type: 'market', amount: '5000' })).toMatchObject({ new_ord_type: 'price', new_price: '5000' });
    expect(buildUpbitReplace({ identifier: 'c1', type: 'market', qty: '1' })).toMatchObject({ new_ord_type: 'market', new_volume: '1' });
    expect(buildUpbitReplace({ uuid: 'u', type: 'best', qty: '1', tif: 'ioc', newIdentifier: 'n' })).toMatchObject({
      new_ord_type: 'best',
      new_time_in_force: 'ioc',
      new_identifier: 'n',
    });
  });

  it('validates', () => {
    expect(() => buildUpbitReplace({ type: 'limit', qty: '1', price: '1' })).toThrow(/--uuid or --identifier/);
    expect(() => buildUpbitReplace({ uuid: 'u', identifier: 'i', type: 'limit', qty: '1', price: '1' })).toThrow(/only one/);
    expect(() => buildUpbitReplace({ uuid: 'u', type: 'best', amount: '1' })).toThrow(/tif/);
    expect(() => buildUpbitReplace({ uuid: 'u', type: 'market', amount: '1', qty: '1' })).toThrow(/not both/);
  });
});

describe('upbit misc builders', () => {
  it('cancel side, withdraw body, orderbook depth', () => {
    expect(toUpbitCancelSide('buy')).toBe('bid');
    expect(toUpbitCancelSide('all')).toBe('all');
    expect(buildUpbitWithdraw({ currency: 'XRP', netType: 'XRP', amount: '10', address: 'r', secondaryAddress: '123', internal: true })).toEqual({
      currency: 'XRP',
      net_type: 'XRP',
      amount: '10',
      address: 'r',
      secondary_address: '123',
      transaction_type: 'internal',
    });
    expect(withDepth(['KRW-BTC', 'KRW-ETH.3'], 5)).toEqual(['KRW-BTC.5', 'KRW-ETH.3']);
  });

  it('websocket subscription messages', () => {
    expect(
      buildUpbitSubscription([{ type: 'orderbook', codes: ['KRW-BTC.5'], level: 10000, is_only_realtime: undefined }], { ticket: 't', format: 'SIMPLE' }),
    ).toEqual([{ ticket: 't' }, { type: 'orderbook', codes: ['KRW-BTC.5'], level: 10000 }, { format: 'SIMPLE' }]);
    expect(buildUpbitListSubscriptions({ ticket: 't' })).toEqual([{ ticket: 't' }, { method: 'LIST_SUBSCRIPTIONS' }]);
  });
});

describe('upbit CLI dry runs (flags → exact payload, nothing sent)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function run(args: string[]): Promise<unknown> {
    vi.stubEnv('UPBIT_ACCESS_KEY', 'ak');
    vi.stubEnv('UPBIT_SECRET_KEY', 'sk');
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network must not be used in a dry run'))));
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
    const program = new Command('2oolkit').exitOverride();
    registerUpbitCommands(program.command('upbit'));
    await program.parseAsync(['node', '2oolkit', 'upbit', ...args, '--json']);
    return JSON.parse(out.join('\n'));
  }

  it('order create', async () => {
    const res = (await run(['order', 'create', '-s', 'KRW-ETH', '--side', 'sell', '-t', 'limit', '-q', '1.5', '-p', '4000000', '--smp', 'reduce'])) as any;
    expect(res).toMatchObject({ dryRun: true, action: 'order.create' });
    expect(res.request).toStrictEqual({ market: 'KRW-ETH', side: 'ask', ord_type: 'limit', volume: '1.5', price: '4000000', smp_type: 'reduce' });
  });

  it('order create: market buy spends --amount (ord_type price), --client-id → identifier', async () => {
    const res = (await run(['order', 'create', '-s', 'KRW-BTC', '--side', 'buy', '-t', 'market', '--amount', '10000', '--client-id', 'my-1'])) as any;
    expect(res.request).toStrictEqual({ market: 'KRW-BTC', side: 'bid', ord_type: 'price', price: '10000', identifier: 'my-1' });
  });

  it('order cancel / cancel-many / replace map client ids to identifier fields', async () => {
    expect(((await run(['order', 'cancel', '--client-id', 'c1'])) as any).request).toStrictEqual({ identifier: 'c1' });
    expect(((await run(['order', 'cancel-many', '--client-ids', 'a,b'])) as any).request).toStrictEqual({ identifiers: ['a', 'b'] });
    const replace = (await run(['order', 'replace', '--client-id', 'old', '-t', 'best', '--amount', '5000', '--tif', 'ioc', '--new-client-id', 'new'])) as any;
    expect(replace.request).toStrictEqual({
      prev_order_identifier: 'old',
      new_ord_type: 'best',
      new_price: '5000',
      new_time_in_force: 'ioc',
      new_identifier: 'new',
    });
  });

  it('order cancel-all: --pairs with --excluded-pairs is allowed (exclusion wins server-side)', async () => {
    const res = (await run(['order', 'cancel-all', '--pairs', 'KRW-BTC,KRW-ETH', '--excluded-pairs', 'KRW-ETH', '--order-by', 'asc'])) as any;
    expect(res.request).toStrictEqual({ order_by: 'asc', pairs: 'KRW-BTC,KRW-ETH', excluded_pairs: 'KRW-ETH' });
  });

  it('order cancel-all previews the native query', async () => {
    const res = (await run(['order', 'cancel-all', '--quote', 'KRW', '--side', 'buy', '--count', '50'])) as any;
    expect(res.request).toStrictEqual({ quote_currencies: 'KRW', cancel_side: 'bid', count: 50 });
  });

  it('wallet withdraw-krw and subaccount transfer', async () => {
    expect(((await run(['wallet', 'withdraw-krw', '--amount', '10000', '--two-factor', 'hana'])) as any).request).toEqual({
      amount: '10000',
      two_factor_type: 'hana',
    });
    expect(((await run(['subaccount', 'sub-transfer', '-c', 'BTC', '--amount', '0.1'])) as any).request).toEqual({ currency: 'BTC', amount: '0.1' });
  });

  it('lending borrow / borrow-more / add-collateral / repay / repay-with-collateral previews', async () => {
    const borrow = (await run(['lending', 'borrow', '-c', 'BTC', '--amount', '0.01000000', '--collaterals', 'KRW:1500000,eth:0.20000000', '--client-id', 'b_1'])) as any;
    expect(borrow).toMatchObject({ dryRun: true, action: 'lending.borrow' });
    expect(borrow.request).toStrictEqual({
      borrow_currency: 'BTC',
      borrow_amount: '0.01000000',
      collaterals: [
        { currency: 'KRW', amount: '1500000' },
        { currency: 'ETH', amount: '0.20000000' },
      ],
      identifier: 'b_1',
    });
    expect(((await run(['lending', 'borrow-more', 'p1', '--amount', '0.001'])) as any).request).toStrictEqual({ uuid: 'p1', borrow_amount: '0.001' });
    expect(((await run(['lending', 'add-collateral', 'p1', '--collaterals', 'KRW:500000', '--client-id', 'x.1'])) as any).request).toStrictEqual({
      uuid: 'p1',
      type: 'add',
      collaterals: [{ currency: 'KRW', amount: '500000' }],
      identifier: 'x.1',
    });
    expect(((await run(['lending', 'repay', 'p1', '--full'])) as any).request).toStrictEqual({ uuid: 'p1', repayment_mode: 'full' });
    expect(((await run(['lending', 'repay', 'p1', '--amount', '0.5'])) as any).request).toStrictEqual({ uuid: 'p1', repayment_amount: '0.5' });
    expect(((await run(['lending', 'repay-with-collateral', 'p1'])) as any).request).toStrictEqual({ uuid: 'p1' });
  });

  it('raw POST is gated', async () => {
    const res = (await run(['raw', 'post', 'v1/orders', '--params', '{"market":"KRW-BTC"}', '--private'])) as any;
    expect(res.request).toEqual({ method: 'POST', path: '/v1/orders', params: { market: 'KRW-BTC' }, private: true });
  });
});

describe('upbit CLI validation (rejected before any request)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    process.exitCode = 0;
  });

  /** Runs a command; returns stderr text, whether fetch was called, and the URL/body of each request. */
  async function attempt(args: string[], response: unknown = {}): Promise<{ stderr: string; requests: Array<{ url: string; method: string; body?: string }> }> {
    vi.stubEnv('UPBIT_ACCESS_KEY', 'ak');
    vi.stubEnv('UPBIT_SECRET_KEY', 'sk');
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        requests.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined });
        return new Response(JSON.stringify(response), { status: 200 });
      }),
    );
    const err: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((s: string) => void err.push(String(s)));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const program = new Command('2oolkit').exitOverride().configureOutput({ writeErr: (s) => void err.push(s), writeOut: () => undefined });
    registerUpbitCommands(program.command('upbit'));
    try {
      await program.parseAsync(['node', '2oolkit', 'upbit', ...args]);
    } catch (e) {
      err.push((e as Error).message);
    }
    return { stderr: err.join('\n'), requests };
  }

  it('cancel-all: --pairs and --quote cannot be combined; at most 20 pairs', async () => {
    let r = await attempt(['order', 'cancel-all', '--pairs', 'KRW-BTC', '--quote', 'KRW']);
    expect(r.stderr).toMatch(/--pairs or --quote/);
    r = await attempt(['order', 'cancel-all', '--pairs', Array.from({ length: 21 }, (_, i) => `KRW-C${i}`).join(',')]);
    expect(r.stderr).toMatch(/at most 20/);
    expect(r.requests).toHaveLength(0);
  });

  it('order open / closed: --state and --states cannot be combined; states are validated', async () => {
    expect((await attempt(['order', 'open', '--state', 'wait', '--states', 'wait,watch'])).stderr).toMatch(/--state or --states/);
    expect((await attempt(['order', 'closed', '--states', 'done,nope'])).stderr).toMatch(/states must be one of/);
    const ok = await attempt(['order', 'open', '-s', 'KRW-BTC', '--states', 'wait,watch'], []);
    expect(ok.requests[0].url).toBe('https://api.upbit.com/v1/orders/open?market=KRW-BTC&states[]=wait&states[]=watch');
  });

  it('withdraw-chance: --net-type required except for KRW', async () => {
    expect((await attempt(['wallet', 'withdraw-chance', '-c', 'BTC'])).stderr).toMatch(/--net-type is required/);
    const krw = await attempt(['wallet', 'withdraw-chance', '-c', 'KRW']);
    expect(krw.requests[0].url).toBe('https://api.upbit.com/v1/withdraws/chance?currency=KRW');
  });

  it('withdrawals reject --uuids with --txids; deposits allow it', async () => {
    expect((await attempt(['wallet', 'withdrawals', '--uuids', 'a', '--txids', 't'])).stderr).toMatch(/cannot be combined/);
    const dep = await attempt(['wallet', 'deposits', '--uuids', 'a', '--txids', 't'], []);
    expect(dep.requests[0].url).toBe('https://api.upbit.com/v1/deposits?uuids[]=a&txids[]=t');
  });

  it('client ids: orders ≤ 64 chars; pocket transfers / lending [A-Za-z0-9_.-]{1,64}', async () => {
    expect((await attempt(['order', 'create', '-s', 'KRW-BTC', '--side', 'buy', '-t', 'limit', '-q', '1', '-p', '1', '--client-id', 'x'.repeat(65)])).stderr).toMatch(
      /1-64 characters/,
    );
    expect((await attempt(['subaccount', 'transfer', '--to', 'p', '-c', 'KRW', '--amount', '1', '--client-id', 'bad id'])).stderr).toMatch(/A-Z a-z 0-9/);
    expect((await attempt(['lending', 'repay', 'p1', '--full', '--client-id', 'a/b'])).stderr).toMatch(/A-Z a-z 0-9/);
  });

  it('lending: repay needs exactly one of --amount / --full; bad collaterals rejected', async () => {
    expect((await attempt(['lending', 'repay', 'p1'])).stderr).toMatch(/--amount <qty>.*--full/);
    expect((await attempt(['lending', 'repay', 'p1', '--full', '--amount', '1'])).stderr).toMatch(/not both/);
    expect((await attempt(['lending', 'borrow', '-c', 'BTC', '--amount', '1', '--collaterals', 'KRW=1'])).stderr).toMatch(/CUR:AMOUNT|KRW:1500000/);
    expect((await attempt(['lending', 'request'])).stderr).toMatch(/--request-uuid or --client-id/);
  });

  it('lending test is a read: POST /v1/lendings/test is sent with the JSON body (validation only)', async () => {
    const r = await attempt(['lending', 'test', '-c', 'BTC', '--amount', '0.01', '--collaterals', 'KRW:1500000']);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]).toMatchObject({ method: 'POST', url: 'https://api.upbit.com/v1/lendings/test' });
    expect(JSON.parse(r.requests[0].body!)).toEqual({ borrow_currency: 'BTC', borrow_amount: '0.01', collaterals: [{ currency: 'KRW', amount: '1500000' }] });
  });

  it('stream orderbook --depth accepts only 1, 5, 15, 30', async () => {
    expect((await attempt(['stream', 'orderbook', 'KRW-BTC', '--depth', '7'])).stderr).toMatch(/depth must be one of: 1, 5, 15, 30/);
  });
});
