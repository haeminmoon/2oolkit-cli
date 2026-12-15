import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { HttpError } from '../../../core/http';
import { cleanOrderbook, QfexClient, toIsoSeconds } from '../client';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

let calls: Call[];
let responses: Array<{ status: number; body: unknown; contentType?: string }>;

function respond(status: number, body: unknown) {
  responses.push({ status, body });
}

beforeEach(() => {
  calls = [];
  responses = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body as string | undefined });
      const r = responses.shift() ?? { status: 200, body: {} };
      const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      return new Response(r.status === 204 ? null : text, { status: r.status });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
/** A builder code is a UUID: the made-up one above serves where a test needs a well-formed code. */
const BUILDER = ACCOUNT;
const priv = (extra: object = {}) => new QfexClient({ apiKey: 'qfex_pub_x', secretKey: 'sec', ...extra }, { getRetries: 2 });

describe('qfex REST client', () => {
  it('public endpoints are unsigned, unwrap {data} and drop $schema', async () => {
    respond(200, { $schema: 'https://api.qfex.com/x.json', type: 'refdata', data: [{ symbol: 'AAPL-USD' }] });
    const data = await new QfexClient().getRefdata('AAPL-USD');
    expect(data).toEqual([{ symbol: 'AAPL-USD' }]);
    expect(calls[0].url).toBe('https://api.qfex.com/refdata?ticker=AAPL-USD');
    expect(Object.keys(calls[0].headers).some((h) => h.startsWith('x-qfex'))).toBe(false);
  });

  it('uat env and api_version pinning', async () => {
    respond(200, { data: [] });
    await new QfexClient({}, { env: 'uat', apiVersion: '2026-10-29' }).getContracts();
    expect(calls[0].url).toBe('https://api.qfex.io/md/contracts?api_version=2026-10-29');
  });

  it('private requests carry the 4 HMAC headers (+ subaccount header when configured)', async () => {
    respond(200, { positions: null, balance: { deposit: 1 } });
    respond(200, { positions: [], balance: {} });
    await priv().getPositions();
    await priv({ accountId: ACCOUNT.toUpperCase() }).getPositions();
    const h = calls[0].headers;
    expect(h['x-qfex-public-key']).toBe('qfex_pub_x');
    expect(h['x-qfex-nonce']).toMatch(/^[0-9a-f]{32}$/);
    expect(h['x-qfex-timestamp']).toMatch(/^\d{10}$/);
    expect(h['x-qfex-hmac-signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(h['x-qfex-requested-account-id']).toBeUndefined();
    expect(calls[1].headers['x-qfex-requested-account-id']).toBe(ACCOUNT);
  });

  it('rejects a malformed account id instead of silently using the primary account', () => {
    expect(() => new QfexClient({ apiKey: 'k', secretKey: 's', accountId: 'not-a-uuid' })).toThrow(/UUID/);
  });

  it('builder code: none unless the caller names one', () => {
    // nothing is attached by default: a trade session carries a builder code only when the account uses one
    expect(new QfexClient().builderCode).toBeUndefined();
    expect(new QfexClient({ apiKey: 'k', secretKey: 's' }).builderCode).toBeUndefined();
    // what an account may still hold from when a code was attached by default and it switched that off
    expect(new QfexClient({}, { builderCode: 'none' }).builderCode).toBeUndefined();
    expect(new QfexClient({}, { builderCode: null }).builderCode).toBeUndefined();
    expect(new QfexClient({}, { builderCode: '' }).builderCode).toBeUndefined();
    expect(new QfexClient({}, { builderCode: BUILDER }).builderCode).toBe(BUILDER);
  });

  it('getPositions: unfunded account 500 "position balance not found" → empty positions, zero balance', async () => {
    respond(500, { title: 'Internal Server Error', status: 500, detail: 'position balance not found' });
    const res = await priv().getPositions();
    expect(res.positions).toEqual([]);
    expect(res.balance.available_balance).toBe(0);
    expect(calls).toHaveLength(1); // a deterministic 500 is not retried
  });

  it('problem+json errors → ExchangeError with HTTP status; 401 text stays HttpError', async () => {
    respond(400, { title: 'Bad Request', status: 400, detail: 'interval must be greater than 0' });
    await expect(new QfexClient().getExchangeMetrics({ from: 0 })).rejects.toThrow(ExchangeError);
    respond(401, 'invalid HMAC signature');
    const err = await priv()
      .getFees()
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(401);
  });

  it('retries idempotent GETs on 503 with a fresh signature, never POSTs', async () => {
    respond(503, 'busy');
    respond(200, { fees: { 'AAPL-USD': { maker_fee: 0.0001, taker_fee: 0.0005 } } });
    const fees = await priv().getFees();
    expect(fees['AAPL-USD'].taker_fee).toBe(0.0005);
    expect(calls).toHaveLength(2);
    expect(calls[0].headers['x-qfex-nonce']).not.toBe(calls[1].headers['x-qfex-nonce']);

    calls = [];
    respond(503, 'busy');
    await expect(priv().setLeverage('AAPL-USD', '10')).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('transfer: src/dst in the query, exact amount in the body, 204 handled, no subaccount header', async () => {
    respond(204, null);
    const c = priv({ accountId: ACCOUNT });
    const res = await c.transfer({ srcAccountId: ACCOUNT, dstAccountId: '22222222-2222-4222-8222-222222222222', amount: '100.10' });
    expect(res).toEqual({ ok: true });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(
      `https://api.qfex.com/user/transfer?src_account_id=${ACCOUNT}&dst_account_id=22222222-2222-4222-8222-222222222222`,
    );
    expect(calls[0].body).toBe('{"amount":100.10}');
    expect(calls[0].headers['x-qfex-requested-account-id']).toBeUndefined();
    await expect(c.transfer({ srcAccountId: ACCOUNT, dstAccountId: ACCOUNT, amount: 1 })).rejects.toThrow(/differ/);
    await expect(c.transfer({ srcAccountId: ACCOUNT, dstAccountId: 'b', amount: 0 })).rejects.toThrow(/positive/);
  });

  it('leverage / margin mode / builder code / subaccount bodies', async () => {
    respond(200, { leverage: 10 });
    respond(200, { symbol: 'AAPL-USD', margin_mode: 'isolated' });
    respond(200, { builder_code: 'x' });
    respond(200, { account_id: ACCOUNT });
    const c = priv();
    await c.setLeverage('AAPL-USD', '10');
    await c.setMarginMode('AAPL-USD', 'isolated');
    await c.createBuilderCode({ qfexFeeShareBps: 7000, builderFeeShareBps: 3000 });
    await c.createSubaccount('desk-1');
    expect(calls.map((x) => [x.url.replace('https://api.qfex.com', ''), x.body])).toEqual([
      ['/user/leverage', '{"symbol":"AAPL-USD","leverage":10}'],
      ['/user/margin-mode', '{"symbol":"AAPL-USD","margin_mode":"isolated"}'],
      ['/user/builder-code', '{"qfex_fee_share_bps":7000,"builder_fee_share_bps":3000}'],
      ['/user/subaccounts', '{"name":"desk-1"}'],
    ]);
    expect(() => c.createBuilderCode({ qfexFeeShareBps: 4000, builderFeeShareBps: 0 })).toThrow(/5000/);
  });

  it('funding service: banker host, network query, withdraw body', async () => {
    respond(200, { address: '0xabc', network: 'TRON', asset: 'USDT' });
    respond(200, '');
    const c = priv();
    await c.getDepositAddress('TRON');
    await c.withdraw({ amount: '25', address: '0xdef', network: 'ARBITRUM_ONE' });
    expect(calls[0].url).toBe('https://banker.qfex.com/address?network=TRON');
    expect(calls[1].url).toBe('https://banker.qfex.com/withdraw');
    expect(calls[1].body).toBe('{"amount":25,"address":"0xdef","network":"ARBITRUM_ONE"}');
    await expect(c.withdraw({ amount: '0.5', address: '0xdef', network: 'ARBITRUM_ONE' })).rejects.toThrow(/>= 1/);
  });

  it('query mapping for history endpoints', async () => {
    respond(200, { data: [], count: 0 });
    respond(200, { data: [], count: 0 });
    respond(200, { data: [], count: 0 });
    const c = priv();
    await c.getUserTrades({ symbol: 'AAPL-USD', exchangeOrderId: 'o1', orderType: 'LIMIT', orderDirection: 'BUY', start: '2026-12-01T00:00:00Z', limit: 5, offset: 10 });
    await c.getHistoricOrders({ clientOrderId: 'c1', orderStatus: 'FILLED', orderSide: 'SELL' });
    await c.getExecutions({ executionType: 'funding,fee_rebate', startTime: '2026-11-01T00:00:00Z', sortDir: 'asc' });
    expect(calls[0].url).toBe(
      'https://api.qfex.com/user/trade?exchange_order_id=o1&start=2026-12-01T00%3A00%3A00Z&symbol=AAPL-USD&ordertype=LIMIT&orderdirection=BUY&limit=5&offset=10',
    );
    expect(calls[1].url).toBe('https://api.qfex.com/user/historic-orders?client_order_id=c1&order_side=SELL&order_status=FILLED');
    expect(calls[2].url).toBe('https://api.qfex.com/executions?execution_type=funding%2Cfee_rebate&start_time=2026-11-01T00%3A00%3A00Z&sort_dir=asc');
  });

  it('candles: ISO seconds range, unwraps candles; exchange metrics interval in nanoseconds', async () => {
    respond(200, { candles: [{ startedAt: 'x' }] });
    respond(200, { data: [] });
    const c = new QfexClient();
    const out = await c.getCandles('AAPL-USD', { resolution: '5MINS', from: Date.UTC(2026, 11, 4, 9, 0, 0, 123), to: '2026-12-04T10:00:00Z' });
    expect(out).toEqual([{ startedAt: 'x' }]);
    expect(calls[0].url).toBe('https://api.qfex.com/candles/AAPL-USD?resolution=5MINS&fromISO=2026-12-04T09%3A00%3A00Z&toISO=2026-12-04T10%3A00%3A00Z');
    await c.getExchangeMetrics({ from: '2026-12-04T00:00:00Z', to: '2026-12-04T06:00:00Z', intervalMinutes: 60 });
    expect(calls[1].url).toContain('interval=3600000000000');
  });

  it('getBbo strips zero padding; cleanOrderbook sorts', async () => {
    respond(200, { ticker_id: 'AAPL-USD', timestamp: 1, bids: [['100.1', '0'], ['100', '2'], ['100.05', '1']], asks: [['100.3', '0'], ['100.2', '3']] });
    const bbo = await new QfexClient().getBbo('AAPL-USD');
    expect(bbo).toMatchObject({ bid: '100.05', bidSize: '1', ask: '100.2', askSize: '3', mid: '100.125', spread: '0.15' });
    expect(cleanOrderbook({ ticker_id: 'X', timestamp: 0, bids: null, asks: null })).toEqual({ ticker_id: 'X', timestamp: 0, bids: [], asks: [] });
  });

  it('raw: any path/host, signing on request', async () => {
    respond(200, { ok: 1, $schema: 'x' });
    const out = await priv().raw('GET', 'user/volume', { query: { range: '1m' }, auth: true });
    expect(out).toEqual({ ok: 1 });
    expect(calls[0].url).toBe('https://api.qfex.com/user/volume?range=1m');
    expect(calls[0].headers['x-qfex-public-key']).toBe('qfex_pub_x');
  });

  it('private calls without keys fail before any network call', async () => {
    await expect(new QfexClient().getFees()).rejects.toThrow(/apiKey and secretKey/);
    expect(calls).toHaveLength(0);
  });

  it('user trades: both documented time pairs (start/end and start_time/end_time)', async () => {
    respond(200, { data: [], count: 0 });
    await priv().getUserTrades({ startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-02T00:00:00Z' });
    expect(calls[0].url).toBe('https://api.qfex.com/user/trade?start_time=2026-12-01T00%3A00%3A00Z&end_time=2026-12-02T00%3A00%3A00Z');
  });

  it('CSV exports come back verbatim (never JSON-parsed); problem+json errors still map to ExchangeError with status', async () => {
    respond(200, '123');
    respond(200, 'trade_id,symbol\nt1,AAPL-USD\n');
    respond(200, '');
    const c = priv();
    expect(await c.exportTradesCsv()).toBe('123');
    expect(await c.exportHistoricOrdersCsv()).toBe('trade_id,symbol\nt1,AAPL-USD\n');
    expect(await c.exportHistoricTwapsCsv('AAPL-USD')).toBe('');
    expect(calls.map((x) => x.url)).toEqual([
      'https://api.qfex.com/trades-csv',
      'https://api.qfex.com/historic-orders-csv',
      'https://api.qfex.com/historic-twaps-csv?symbol=AAPL-USD',
    ]);
    respond(422, { title: 'Unprocessable Entity', status: 422, detail: 'bad symbol' });
    const err = await c.exportHistoricTwapsCsv('X').catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err).toMatchObject({ code: 422, status: 422 });
    expect(err.message).toContain('bad symbol');
  });

  it('funding (banker) and withdrawable balance act on the primary account: no subaccount header even when configured', async () => {
    const c = priv({ accountId: ACCOUNT });
    respond(200, { withdrawable_balance: 10, as_of: 'x' });
    respond(200, { addresses: [] });
    respond(200, { address: 'T1', network: 'TRON', asset: 'USDT' });
    await c.getWithdrawableBalance();
    await c.getWithdrawalAddresses();
    await c.rotateDepositAddress('TRON');
    for (const call of calls) expect(call.headers['x-qfex-requested-account-id']).toBeUndefined();
    expect(calls[0].url).toBe('https://api.qfex.com/user/withdrawable-balance');
    expect(calls[2]).toMatchObject({ method: 'POST', url: 'https://banker.qfex.com/address/rotate?network=TRON', body: '{}' });
    expect(() => c.getDepositAddress('ETH' as never)).toThrow(/ARBITRUM_ONE or TRON/);
    // account-scoped endpoints still carry it
    respond(200, { positions: [], balance: {} });
    await c.getPositions();
    expect(calls[3].headers['x-qfex-requested-account-id']).toBe(ACCOUNT);
  });

  it('USD funding: deposit reference, bank account (snake_case body), delete, fiat withdraw', async () => {
    const c = priv();
    respond(200, { deposit_message: 'REF-1' });
    respond(201, { id: '33333333-3333-4333-8333-333333333333' });
    respond(200, '');
    respond(200, '');
    expect(await c.getFiatDepositReference('fednow')).toEqual({ deposit_message: 'REF-1' });
    const bank = {
      firstName: 'Jane',
      lastName: 'Doe',
      routingNumber: '123456789',
      bankName: 'Example Bank',
      accountNumber: '000123456789',
      type: 'checking' as const,
      streetLine1: '100 Main Street',
      streetLine2: 'Apt 4',
      country: 'usa',
      state: 'NY',
      city: 'New York',
      postalCode: '10001',
    };
    expect(await c.createBankAccount(bank)).toEqual({ id: '33333333-3333-4333-8333-333333333333' });
    expect(await c.deleteBankAccount('33333333-3333-4333-8333-333333333333')).toEqual({ ok: true });
    expect(await c.fiatWithdraw({ amount: '100.25', paymentRail: 'wire', bankAccountId: '33333333-3333-4333-8333-333333333333' })).toEqual({ ok: true });
    expect(calls.map((x) => [x.method, x.url, x.body])).toEqual([
      ['GET', 'https://banker.qfex.com/fiat-address?currency=usd&payment_rail=fednow', undefined],
      [
        'POST',
        'https://banker.qfex.com/bank-account?currency=usd',
        '{"first_name":"Jane","last_name":"Doe","routing_number":"123456789","bank_name":"Example Bank","account_number":"000123456789","type":"checking","street_line_1":"100 Main Street","street_line_2":"Apt 4","country":"USA","state":"NY","city":"New York","postal_code":"10001"}',
      ],
      ['DELETE', 'https://banker.qfex.com/bank-account/33333333-3333-4333-8333-333333333333', undefined],
      ['POST', 'https://banker.qfex.com/fiat-withdraw', '{"amount":100.25,"currency":"usd","payment_rail":"wire","account_id":"33333333-3333-4333-8333-333333333333"}'],
    ]);
  });

  it('USD funding validation (documented rules) fails before any request', async () => {
    const c = priv();
    const bank = {
      firstName: 'J',
      lastName: 'D',
      routingNumber: '1',
      bankName: 'B',
      accountNumber: '2',
      type: 'checking' as const,
      streetLine1: '100 Main',
      country: 'USA',
      city: 'C',
      postalCode: '1',
    };
    expect(() => c.createBankAccount(bank)).toThrow(/state is required/);
    expect(() => c.createBankAccount({ ...bank, state: 'NY', streetLine1: 'Main Street' })).toThrow(/street number/);
    expect(() => c.createBankAccount({ ...bank, state: 'NY', country: 'US' })).toThrow(/alpha-3/);
    expect(() => c.createBankAccount({ ...bank, state: 'NY', type: 'brokerage' as never })).toThrow(/checking or savings/);
    expect(() => c.createBankAccount({ ...bank, country: 'GBR', bankName: ' ' })).toThrow(/bank_name is required/);
    await expect(c.fiatWithdraw({ amount: '9.99', paymentRail: 'wire', bankAccountId: ACCOUNT })).rejects.toThrow(/>= 10/);
    await expect(c.fiatWithdraw({ amount: '10', paymentRail: 'fednow' as never, bankAccountId: ACCOUNT })).rejects.toThrow(/ach_push or wire/);
    await expect(c.fiatWithdraw({ amount: '10', paymentRail: 'wire', bankAccountId: 'acct-1' })).rejects.toThrow(/UUID/);
    expect(() => c.getFiatDepositReference('swift' as never)).toThrow(/payment_rail/);
    await expect(c.deleteBankAccount('../x')).rejects.toThrow(/UUID/);
    expect(calls).toHaveLength(0);
  });

  it('builder program: fills / user-volume queries (signed, primary account), wallet message (public), wallet key body', async () => {
    const c = priv({ accountId: ACCOUNT });
    respond(200, { data: [], next_cursor: 'n1' });
    respond(200, { data: [] });
    respond(200, { $schema: 'x', message: 'www.qfex.com wants you to sign in…' });
    respond(201, { user_id: 'u', account_id: 'u', public_key: 'qfex_pub_u', secret_key: 'qfex_secret_u' });
    await c.getBuilderFills({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z', userId: ACCOUNT, limit: 500, cursor: 'c1' });
    await c.getBuilderUserVolume({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' });
    expect(await new QfexClient().getBuilderWalletMessage({ address: '0x' + '1'.repeat(40), builderCode: BUILDER, domain: 'app.example.com' })).toEqual({
      message: 'www.qfex.com wants you to sign in…',
    });
    const message = 'm'.repeat(64);
    const signature = '0x' + 'ab'.repeat(65);
    await c.createBuilderWalletApiKey({ message, signature });
    expect(calls[0].url).toBe(
      `https://api.qfex.com/builder/fills?start=2026-12-01T00%3A00%3A00Z&end=2026-12-02T00%3A00%3A00Z&user_id=${ACCOUNT}&limit=500&cursor=c1`,
    );
    expect(calls[1].url).toBe('https://api.qfex.com/builder/user-volume?start=2026-12-01T00%3A00%3A00Z&end=2026-12-02T00%3A00%3A00Z');
    expect(calls[2].url).toBe(
      `https://api.qfex.com/builder/web3/message?domain=app.example.com&address=0x${'1'.repeat(40)}&builder_code=${BUILDER}`,
    );
    expect(Object.keys(calls[2].headers).some((h) => h.startsWith('x-qfex'))).toBe(false);
    expect(calls[3]).toMatchObject({ method: 'POST', url: 'https://api.qfex.com/builder/web3/api-key', body: JSON.stringify({ message, signature }) });
    expect(calls[3].headers['x-qfex-public-key']).toBe('qfex_pub_x');
    for (const i of [0, 1, 3]) expect(calls[i].headers['x-qfex-requested-account-id']).toBeUndefined();
  });

  it('builder validation follows the OpenAPI bounds/patterns', () => {
    const c = priv();
    const w = { start: 'a', end: 'b' };
    expect(() => c.getBuilderFills({ ...w, limit: 501 })).toThrow(/1-500/);
    expect(() => c.getBuilderFills({ ...w, userId: 'u1' })).toThrow(/UUID/);
    expect(() => c.getBuilderFills({ start: 'a' } as never)).toThrow(/required/);
    expect(() => c.getBuilderWalletMessage({ address: '0x12', builderCode: BUILDER })).toThrow(/address/);
    expect(() => c.getBuilderWalletMessage({ address: '0x' + '1'.repeat(40), builderCode: 'nope' })).toThrow(/builder_code/);
    expect(() => c.getBuilderWalletMessage({ address: '0x' + '1'.repeat(40), builderCode: BUILDER, domain: 'https://x.com/path' })).toThrow(/hostname/);
    expect(() => c.createBuilderWalletApiKey({ message: 'short', signature: '0x' + 'ab'.repeat(65) })).toThrow(/64-20480/);
    expect(() => c.createBuilderWalletApiKey({ message: 'm'.repeat(64), signature: '0x' + 'ab'.repeat(64) })).toThrow(/65-byte/);
  });

  it('affiliate challenges: owned list and owner leaderboard (signed GETs, UUID path)', async () => {
    respond(200, { challenges: [] });
    respond(200, { challenge_id: ACCOUNT, data: [] });
    const c = priv();
    await c.getOwnedAffiliateChallenges();
    await c.getAffiliateChallengeLeaderboard(ACCOUNT);
    expect(calls.map((x) => [x.method, x.url])).toEqual([
      ['GET', 'https://api.qfex.com/affiliate-challenges/owned'],
      ['GET', `https://api.qfex.com/affiliate-challenges/${ACCOUNT}/owner-leaderboard`],
    ]);
    expect(calls[1].headers['x-qfex-hmac-signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(() => c.getAffiliateChallengeLeaderboard('../owned')).toThrow(/UUID/);
  });

  it('market holidays market enum; subaccount name ≤ 64 chars', async () => {
    expect(() => new QfexClient().getMarketHolidays({ from: '2026-01-01', to: '2026-12-31', market: 'uk_equities' as never })).toThrow(/us_equities/);
    await expect(priv().createSubaccount('x'.repeat(65))).rejects.toThrow(/64/);
    expect(calls).toHaveLength(0);
  });

  it('toIsoSeconds drops milliseconds', () => {
    expect(toIsoSeconds(Date.UTC(2026, 0, 2, 3, 4, 5, 678))).toBe('2026-01-02T03:04:05Z');
    expect(toIsoSeconds('2026-01-02')).toBe('2026-01-02');
  });
});
