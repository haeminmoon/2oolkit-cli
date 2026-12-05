import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackpackApiError, BackpackClient } from '../client';
import { INSTRUCTIONS } from '../constants';
import { signMessage, verifySignature } from '../signing';

const SEED = 'nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=';
const PUB = '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=';
const NOW = 1614550000000;

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function mockFetch(responses: Array<{ status?: number; body?: unknown; text?: string }> = [{ body: {} }]) {
  const calls: Captured[] = [];
  let i = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined });
      const r = responses[Math.min(i++, responses.length - 1)];
      const text = r.text ?? (r.body === undefined ? '' : JSON.stringify(r.body));
      return new Response(text, { status: r.status ?? 200 });
    }),
  );
  return calls;
}

const client = (opts: { brokerId?: string; brokerKey?: string; window?: number } = {}) => new BackpackClient({ apiKey: PUB, secretKey: SEED }, { now: () => NOW, ...opts });

afterEach(() => vi.unstubAllGlobals());

describe('backpack signed requests', () => {
  it('GET puts the signed (sorted) pairs in the query (arrays repeated) and signs the same bytes', async () => {
    const calls = mockFetch([{ body: [] }]);
    await client().getFills({ symbol: 'SOL_USDC', marketType: ['SPOT', 'PERP'], from: 1, sortDirection: 'Desc' });
    const c = calls[0];
    expect(c.method).toBe('GET');
    expect(c.url).toBe('https://api.backpack.exchange/wapi/v1/history/fills?from=1&marketType=SPOT&marketType=PERP&sortDirection=Desc&symbol=SOL_USDC');
    expect(c.body).toBeUndefined();
    expect(c.headers['X-API-Key']).toBe(PUB);
    expect(c.headers['X-Timestamp']).toBe(String(NOW));
    expect(c.headers['X-Window']).toBe('5000');
    const expected = `instruction=fillHistoryQueryAll&from=1&marketType=SPOT&marketType=PERP&sortDirection=Desc&symbol=SOL_USDC&timestamp=${NOW}&window=5000`;
    expect(verifySignature(expected, c.headers['X-Signature'], PUB)).toBe(true);
  });

  it('a comma-separated value goes into the URL exactly as signed (was sent as %2C but signed as ",")', async () => {
    const calls = mockFetch([{ body: [] }]);
    await client().getBorrowLendHistory({ sources: 'Manual,AutoLend', symbol: 'USDC', limit: 5 });
    const c = calls[0];
    expect(c.url).toBe('https://api.backpack.exchange/wapi/v1/history/borrowLend?limit=5&sources=Manual,AutoLend&symbol=USDC');
    const query = c.url.split('?')[1];
    const expected = `instruction=borrowHistoryQueryAll&${query}&timestamp=${NOW}&window=5000`;
    expect(verifySignature(expected, c.headers['X-Signature'], PUB)).toBe(true);
  });

  it('every signed GET: the URL query equals the signed key=value part, whatever the characters', async () => {
    const calls = mockFetch([{ body: [] }]);
    await client().getWithdrawals({ clientId: 'a b&c=d+e%/?#', from: 1, limit: 2 });
    const c = calls[0];
    const query = c.url.split('?')[1];
    expect(query).toBe('clientId=a%20b%26c%3Dd%2Be%25%2F%3F%23&from=1&limit=2');
    expect(verifySignature(`instruction=withdrawalQueryAll&${query}&timestamp=${NOW}&window=5000`, c.headers['X-Signature'], PUB)).toBe(true);
    const built = client().buildSignedRequest('GET', '/wapi/v1/capital/withdrawals', { clientId: 'x,y', id: 3 });
    expect(built.signingString).toBe(`instruction=withdrawalQueryAll&${built.url.split('?')[1]}&timestamp=${NOW}&window=5000`);
  });

  it('DELETE /order sends a JSON body matching the doc example signature', async () => {
    const calls = mockFetch([{ body: { id: '28' } }]);
    await client().cancelOrder({ symbol: 'SOL_USDC', orderId: '28' });
    const c = calls[0];
    expect(c.method).toBe('DELETE');
    expect(c.url).toBe('https://api.backpack.exchange/api/v1/order');
    expect(JSON.parse(c.body!)).toEqual({ symbol: 'SOL_USDC', orderId: '28' });
    expect(c.headers['X-Signature']).toBe('CqlR1Dt/2GQq1X7E138yI1J0vI5dls1zl7UBPt0VoajleSZsvnM6DlfJ4TJE8HoAVa6el6o0xuTveyBeK7SACw==');
  });

  it('order lookups require exactly one of orderId / clientId', async () => {
    await expect(client().getOrder({ symbol: 'SOL_USDC', orderId: '1', clientId: 2 })).rejects.toThrow(/exactly one/);
    await expect(client().cancelOrder({ symbol: 'SOL_USDC' })).rejects.toThrow(/exactly one/);
  });

  it('executeOrder signs booleans and ints and adds X-Broker-Id when configured', async () => {
    const calls = mockFetch([{ body: { id: '1' } }]);
    await client({ brokerId: '1234', window: 10000 }).executeOrder({
      symbol: 'SOL_USDC_PERP',
      side: 'Ask',
      orderType: 'Limit',
      price: '150.5',
      quantity: '2',
      postOnly: true,
      clientId: 99,
    });
    const c = calls[0];
    expect(c.headers['X-Broker-Id']).toBe('1234');
    expect(c.headers['X-Window']).toBe('10000');
    expect(c.headers['Content-Type']).toBe('application/json; charset=utf-8');
    const expected = `instruction=orderExecute&clientId=99&orderType=Limit&postOnly=true&price=150.5&quantity=2&side=Ask&symbol=SOL_USDC_PERP&timestamp=${NOW}&window=10000`;
    expect(verifySignature(expected, c.headers['X-Signature'], PUB)).toBe(true);
  });

  it('X-Broker-Key goes on single orders only; brokerId must be a uint16', async () => {
    const calls = mockFetch([{ body: { id: '1' } }, { body: [] }]);
    const c = client({ brokerId: '7', brokerKey: 'bk' });
    await c.executeOrder({ symbol: 'SOL_USDC', side: 'Bid', orderType: 'Market', quantity: '1' });
    expect(calls[0].headers['X-Broker-Id']).toBe('7');
    expect(calls[0].headers['X-Broker-Key']).toBe('bk');
    await c.executeOrders([{ symbol: 'SOL_USDC', side: 'Bid', orderType: 'Market', quantity: '1' }]);
    expect(calls[1].headers['X-Broker-Id']).toBe('7');
    expect(calls[1].headers['X-Broker-Key']).toBeUndefined();
    const plain = mockFetch([{ body: { id: '1' } }]);
    await client().executeOrder({ symbol: 'SOL_USDC', side: 'Bid', orderType: 'Market', quantity: '1' });
    expect(plain[0].headers['X-Broker-Id']).toBeUndefined();
    expect(plain[0].headers['X-Broker-Key']).toBeUndefined();
    expect(() => new BackpackClient({}, { brokerId: 'abc' })).toThrow(/uint16/);
    expect(() => new BackpackClient({}, { brokerId: '65536' })).toThrow(/65535/);
  });

  it('batch orders sign the doc batch string', async () => {
    const calls = mockFetch([{ body: [] }]);
    const c = new BackpackClient({ apiKey: PUB, secretKey: SEED }, { now: () => 1750793021519 });
    await c.executeOrders([
      { symbol: 'SOL_USDC_PERP', side: 'Bid', orderType: 'Limit', price: '141', quantity: '12' },
      { symbol: 'SOL_USDC_PERP', side: 'Bid', orderType: 'Limit', price: '140', quantity: '11' },
    ]);
    expect(calls[0].url).toBe('https://api.backpack.exchange/api/v1/orders');
    expect(calls[0].headers['X-Signature']).toBe('vPFtn5Js/Bow3UsENNogoyaEcTqy8fxLH2ASbpAcTSClJf1v4VAj7+61T7IRwMt9kvGvGxhtlXqlvtCzzbFxAQ==');
    expect(JSON.parse(calls[0].body!)).toHaveLength(2);
    await expect(c.executeOrders([])).rejects.toThrow(/1\.\.50/);
  });

  it('withdrawal keeps recipientInformation in the body but out of the signature', async () => {
    const calls = mockFetch([{ body: { id: 1 } }]);
    await client().requestWithdrawal({
      address: 'addr',
      blockchain: 'Solana',
      quantity: '1.5',
      symbol: 'USDC',
      recipientInformation: { withdrawal_address_id: 3 },
    });
    expect(JSON.parse(calls[0].body!).recipientInformation).toEqual({ withdrawal_address_id: 3 });
    const expected = `instruction=withdraw&address=addr&blockchain=Solana&quantity=1.5&symbol=USDC&timestamp=${NOW}&window=5000`;
    expect(verifySignature(expected, calls[0].headers['X-Signature'], PUB)).toBe(true);
  });

  it('no-param signed GET signs only instruction/timestamp/window', async () => {
    const calls = mockFetch([{ body: {} }]);
    await client().getBalances();
    expect(calls[0].url).toBe('https://api.backpack.exchange/api/v1/capital');
    expect(calls[0].headers['X-Signature']).toBe('0Xe7TkJWz9DGQ5TNj1mBNbiF5PTPIVch/B+5PzBZ0QdWQq/pmWAyP+AluwN5pPyKjz3SUaeL78eiy+TCcakEAQ==');
  });

  it('requires credentials for signed calls and validates the window', async () => {
    await expect(new BackpackClient().getBalances()).rejects.toThrow(/apiKey and secretKey/);
    expect(() => new BackpackClient({}, { window: 600_001 })).toThrow(/window/);
  });

  it('raw request: unknown routes need an explicit instruction to be signed', async () => {
    mockFetch([{ body: [] }]);
    await expect(client().request('GET', '/wapi/v1/unknown', {}, { signed: true })).rejects.toThrow(/instruction/);
    const calls = mockFetch([{ body: [] }]);
    await client().request('GET', '/wapi/v1/history/position/123/events', {}, { instruction: 'positionHistoryQueryAll' });
    expect(calls[0].headers['X-Signature']).toBeDefined();
  });

  it('every documented instruction is mapped', () => {
    const documented = [
      'accountQuery', 'accountUpdate', 'balanceQuery', 'borrowHistoryQueryAll', 'borrowLendExecute', 'borrowLendPositionQuery',
      'borrowPositionHistoryQueryAll', 'collateralQuery', 'convertDust', 'depositAddressQuery', 'depositQueryAll',
      'dustHistoryQueryAll', 'fillHistoryQueryAll', 'fundingHistoryQueryAll', 'interestHistoryQueryAll', 'maxBorrowQuantity',
      'maxOrderQuantity', 'maxWithdrawalQuantity', 'orderCancel', 'orderCancelAll', 'orderExecute', 'orderHistoryQueryAll',
      'orderQuery', 'orderQueryAll', 'positionHistoryQueryAll', 'positionQuery', 'quoteAccept', 'quoteFillHistoryQueryAll',
      'quoteHistoryQueryAll', 'quoteSubmit', 'rfqCancel', 'rfqFillHistoryQueryAll', 'rfqHistoryQueryAll', 'rfqQuery', 'rfqSubmit',
      'settlementHistoryQueryAll', 'withdraw', 'withdrawalQueryAll',
    ];
    expect(new Set(Object.values(INSTRUCTIONS))).toEqual(new Set(documented));
  });
});

describe('backpack public requests and errors', () => {
  it('public GET has no auth headers and repeats array params', async () => {
    const calls = mockFetch([{ body: [] }]);
    await new BackpackClient().getMarkets({ marketType: ['SPOT', 'PERP'] });
    expect(calls[0].url).toBe('https://api.backpack.exchange/api/v1/markets?marketType=SPOT&marketType=PERP');
    expect(calls[0].headers?.['X-API-Key']).toBeUndefined();
  });

  it('drops empty query values from both the URL and the signature', async () => {
    const calls = mockFetch([{ body: [] }]);
    await client().getOpenOrders({ symbol: '' });
    expect(calls[0].url).toBe('https://api.backpack.exchange/api/v1/orders');
    expect(calls[0].headers['X-Signature']).toBe(
      signMessage(`instruction=orderQueryAll&timestamp=${NOW}&window=5000`, SEED),
    );
  });

  it('maps {code,message} errors to BackpackApiError with the HTTP status', async () => {
    mockFetch([{ status: 400, body: { code: 'INVALID_CLIENT_REQUEST', message: 'Time range between startTime and endTime is too long' } }]);
    const err = (await new BackpackClient().getKlines({ symbol: 'SOL_USDC', interval: '1m', startTime: 1 }).catch((e) => e)) as BackpackApiError;
    expect(err).toBeInstanceOf(BackpackApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe('INVALID_CLIENT_REQUEST');
    expect(err.message).toMatch(/too long/);
  });

  it('maps plain-text errors too', async () => {
    mockFetch([{ status: 400, text: 'failed to parse parameter `marketType`' }]);
    const err = (await new BackpackClient().getMarkets().catch((e) => e)) as BackpackApiError;
    expect(err).toBeInstanceOf(BackpackApiError);
    expect(err.message).toMatch(/marketType/);
  });

  it('getKlinesRange walks 2000-bar windows, dedupes and trims to maxBars', async () => {
    const calls = mockFetch([
      { body: [{ start: '2026-01-01 00:00:00' }, { start: '2026-01-01 00:01:00' }] },
      { body: [{ start: '2026-01-01 00:01:00' }, { start: '2026-01-01 00:02:00' }] },
    ]);
    const c = new BackpackClient({}, { now: () => 0 });
    const bars = await c.getKlinesRange({ symbol: 'SOL_USDC', interval: '1m', startTime: 0, endTime: 2500 * 60, maxBars: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('startTime=0&endTime=120000');
    expect(calls[1].url).toContain('startTime=120000&endTime=150000');
    expect(bars.map((b) => b.start)).toEqual(['2026-01-01 00:01:00', '2026-01-01 00:02:00']);
  });
});
