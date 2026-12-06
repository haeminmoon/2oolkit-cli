import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchange } from '..';
import { buildRankingParams, candleRows, orderbookRows } from '../commands/market';
import { buildRawRequest } from '../commands/raw';
import { parseDate, parseDateTime } from '../commands/shared';
import { parseDeclarationArg } from '../commands/stream';
import { mockFetch, ok } from './helpers';

let home: string;
let out: string[];
let err: string[];
const saved: Record<string, string | undefined> = {};
const ENV = ['TOOLKIT_HOME', 'TOSS_CLIENT_ID', 'TOSS_CLIENT_SECRET', 'TOSS_ACCOUNT_SEQ', 'TOSS_API_BASE_URL'];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'toss-test-'));
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.TOOLKIT_HOME = home; // never touch the real ~/.2oolkit
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  vi.spyOn(console, 'table').mockImplementation((rows: unknown) => void out.push(JSON.stringify(rows)));
  vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => (err.push(String(s)), true)) as typeof process.stderr.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  process.exitCode = undefined;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

async function cli(...args: string[]): Promise<number> {
  const program = new Command('2oolkit').exitOverride();
  exchange.register(program.command('toss'));
  await program.parseAsync(['node', '2oolkit', 'toss', ...args]);
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return Number(code);
}

const json = () => JSON.parse(out.join('\n'));

describe('toss CLI write commands (dry run → exact request)', () => {
  it('order create maps flags to the order body and previews the account header', async () => {
    const calls = mockFetch(() => ok({}));
    expect(await cli('order', 'create', '-s', '005930', '--side', 'buy', '-t', 'limit', '-q', '10', '-p', '70000', '--tif', 'opg', '--client-id', 'k-1', '--json')).toBe(0);
    expect(json()).toMatchObject({
      dryRun: true,
      exchange: 'toss',
      action: 'order.create',
      note: 'notional 700000 KRW',
      request: {
        method: 'POST',
        path: '/api/v1/orders',
        headers: { 'X-Tossinvest-Account': expect.stringMatching(/^auto/) },
        body: { symbol: '005930', side: 'BUY', orderType: 'LIMIT', quantity: '10', price: '70000', timeInForce: 'OPG', clientOrderId: 'k-1' },
      },
    });
    expect(calls).toHaveLength(0); // dry run: nothing sent
  });

  it('uses --account, then the configured accountSeq, in the preview', async () => {
    await cli('order', 'cancel', 'ORD-1', '-a', '12', '--json');
    expect(json().request).toEqual({ method: 'POST', path: '/api/v1/orders/ORD-1/cancel', headers: { 'X-Tossinvest-Account': '12' }, body: {} });
    out = [];
    process.env.TOSS_ACCOUNT_SEQ = '4';
    await cli('order', 'modify', 'ORD-1', '-t', 'limit', '-p', '71000', '-q', '5', '-s', '005930', '--json');
    expect(json().request).toEqual({
      method: 'POST',
      path: '/api/v1/orders/ORD-1/modify',
      headers: { 'X-Tossinvest-Account': '4' },
      body: { orderType: 'LIMIT', price: '71000', quantity: '5' },
    });
  });

  it('US amount order and fractional market sell', async () => {
    await cli('order', 'create', '-s', 'AAPL', '--side', 'buy', '-t', 'market', '--amount', '100.5', '--json');
    expect(json().request.body).toEqual({ symbol: 'AAPL', side: 'BUY', orderType: 'MARKET', orderAmount: '100.5' });
    out = [];
    await cli('order', 'create', '-s', 'AAPL', '--side', 'sell', '-t', 'market', '-q', '0.25', '--json');
    expect(json().request.body).toEqual({ symbol: 'AAPL', side: 'SELL', orderType: 'MARKET', quantity: '0.25' });
  });

  it('invalid combinations fail locally with exit code 1', async () => {
    expect(await cli('order', 'create', '-s', '005930', '--side', 'buy', '-t', 'market', '--amount', '10000')).toBe(1);
    expect(err.join('\n')).toMatch(/US stocks only/);
    err = [];
    expect(await cli('order', 'create', '-s', '005930', '--side', 'buy', '-t', 'limit', '-q', '2000', '-p', '70000')).toBe(1);
    expect(err.join('\n')).toMatch(/--confirm-high-value/);
  });

  it('conditional create (OTO defaults) / cancel previews', async () => {
    await cli('cond', 'create', '-s', '005930', '--kind', 'oto', '-t', 'limit', '-q', '2', '--expire', '2027-03-31',
      '--trigger-price', '60000', '-p', '60000', '--second-trigger-price', '66000', '--second-price', '66000', '--json');
    expect(json().request.body).toEqual({
      symbol: '005930',
      type: 'OTO',
      quantity: '2',
      orderType: 'LIMIT',
      expireDate: '2027-03-31',
      first: { orderSide: 'BUY', triggerPrice: '60000', orderPrice: '60000' },
      second: { orderSide: 'SELL', triggerPrice: '66000', orderPrice: '66000' },
    });
    out = [];
    await cli('conditional', 'cancel', 'gaZIG-dY', '--json');
    expect(json().request).toMatchObject({ method: 'DELETE', path: '/api/v1/conditional-orders/gaZIG-dY' });
  });

  it('raw: GET goes straight through, non-GET is a dry run, token endpoint is refused', async () => {
    await cli('raw', 'delete', '/api/v1/conditional-orders/c1', '-a', '3', '--json');
    expect(json()).toMatchObject({ dryRun: true, action: 'raw.delete', request: { method: 'DELETE', headers: { 'X-Tossinvest-Account': '3' } } });
    expect(buildRawRequest('get', 'api/v1/prices', { params: { symbols: '005930' } })).toEqual({
      method: 'GET',
      path: '/api/v1/prices',
      auth: true,
      account: false,
      query: { symbols: '005930' },
      body: undefined,
    });
    expect(buildRawRequest('POST', '/api/v1/orders', {}).account).toBe(true);
    expect(buildRawRequest('GET', '/api/v1/accounts', { private: true }).account).toBe(true);
    expect(() => buildRawRequest('POST', '/oauth2/token', {})).toThrow(/token issuance/);
    expect(() => buildRawRequest('GET', 'https://evil.test/x', {})).toThrow(/relative/);
  });

  it('raw: DELETE --params go to the query string (and the preview); GET /oauth2/jwks is sent without auth', async () => {
    expect(buildRawRequest('DELETE', '/api/v1/conditional-orders/c1', { params: { a: 1 } })).toMatchObject({ query: { a: 1 }, body: undefined, account: true });
    expect(() => buildRawRequest('DELETE', '/x', { params: [1] })).toThrow(/JSON object/);
    await cli('raw', 'DELETE', '/api/v1/conditional-orders/c1', '--params', '{"a":"1"}', '-a', '3', '--json');
    expect(json().request).toEqual({ method: 'DELETE', path: '/api/v1/conditional-orders/c1', headers: { 'X-Tossinvest-Account': '3' }, query: { a: '1' } });
    expect(buildRawRequest('GET', '/oauth2/jwks', { private: true })).toMatchObject({ auth: false, account: false });
    out = [];
    const calls = mockFetch(() => ({ body: { keys: [] } }));
    expect(await cli('raw', 'GET', '/oauth2/jwks', '--json')).toBe(0); // no credentials configured: none needed
    expect(calls[0].url).toBe('https://openapi.tossinvest.com/oauth2/jwks');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(json()).toEqual({ keys: [] });
  });

  it('auth refresh is a dry run without --yes and needs no credentials for it', async () => {
    expect(await cli('auth', 'refresh', '--json')).toBe(0);
    expect(json()).toMatchObject({ dryRun: true, action: 'auth.refresh' });
  });
});

describe('toss CLI reads', () => {
  it('missing credentials → friendly error with the config hint, nothing sent', async () => {
    const calls = mockFetch(() => ok([]));
    expect(await cli('market', 'price', '005930')).toBe(1);
    expect(err.join('\n')).toMatch(/missing credentials: clientId \(env TOSS_CLIENT_ID\), clientSecret \(env TOSS_CLIENT_SECRET\)/);
    expect(err.join('\n')).toMatch(/2oolkit config set toss clientId/);
    expect(calls).toHaveLength(0);
  });

  it('with credentials: issues a token into <home>/cache/toss-token.json (0600) and prints the payload', async () => {
    process.env.TOSS_CLIENT_ID = 'cid-cli';
    process.env.TOSS_CLIENT_SECRET = 'sec';
    const calls = mockFetch((call) =>
      call.url.endsWith('/oauth2/token')
        ? { body: { access_token: 'AT', token_type: 'Bearer', expires_in: 86400 } }
        : ok([{ symbol: '005930', lastPrice: '70000', currency: 'KRW', timestamp: null }]),
    );
    expect(await cli('market', 'price', '005930,AAPL', '--json')).toBe(0);
    expect(json()).toEqual([{ symbol: '005930', lastPrice: '70000', currency: 'KRW', timestamp: null }]);
    expect(calls[1].url).toBe('https://openapi.tossinvest.com/api/v1/prices?symbols=005930%2CAAPL');
    expect(calls[1].headers.Authorization).toBe('Bearer AT');
    const file = path.join(home, 'cache', 'toss-token.json');
    if (process.platform !== 'win32') expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
    out = [];
    expect(await cli('auth', 'status', '--json')).toBe(0);
    expect(json()).toMatchObject({ cached: true, valid: true, tokenType: 'Bearer' });
    expect(JSON.stringify(json())).not.toContain('"AT"');
  });

  it('auth jwks needs no credentials: GET /oauth2/jwks without Authorization, table shows key sizes', async () => {
    const n = Buffer.alloc(256, 0xff).toString('base64url'); // 2048-bit modulus
    const calls = mockFetch(() => ({ body: { keys: [{ kty: 'RSA', e: 'AQAB', use: 'sig', kid: 'k1', alg: 'RS256', n }] } }));
    expect(await cli('auth', 'jwks')).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://openapi.tossinvest.com/oauth2/jwks');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(out.join('\n')).toContain('"modulusBits":2048');
    out = [];
    expect(await cli('auth', 'jwks', '--json')).toBe(0);
    expect(json()).toEqual({ keys: [{ kty: 'RSA', e: 'AQAB', use: 'sig', kid: 'k1', alg: 'RS256', n }] });
  });

  it('a 429 that outlasts the retries shows the Retry-After in the hint', async () => {
    process.env.TOSS_CLIENT_ID = 'cid-cli429';
    process.env.TOSS_CLIENT_SECRET = 'sec';
    mockFetch((call) =>
      call.url.endsWith('/oauth2/token')
        ? { body: { access_token: 'AT3', token_type: 'Bearer', expires_in: 86400 } }
        : { status: 429, body: { error: { requestId: 'r429', code: 'rate-limit-exceeded', message: '요청 한도를 초과했습니다.' } }, headers: { 'Retry-After': '90' } },
    );
    expect(await cli('account', 'list')).toBe(1);
    expect(err.join('\n')).toMatch(/rate-limit-exceeded 요청 한도를 초과했습니다\. \(HTTP 429, requestId r429\)/);
    expect(err.join('\n')).toMatch(/Try: retry after 90s; slow down/);
  });

  it('maps fixable API errors to hints (account-not-found)', async () => {
    process.env.TOSS_CLIENT_ID = 'cid-cli2';
    process.env.TOSS_CLIENT_SECRET = 'sec';
    mockFetch((call) =>
      call.url.endsWith('/oauth2/token')
        ? { body: { access_token: 'AT2', token_type: 'Bearer', expires_in: 86400 } }
        : { status: 404, body: { error: { requestId: 'r9', code: 'account-not-found', message: '계좌를 찾을 수 없습니다.' } } },
    );
    expect(await cli('account', 'holdings', '-a', '99')).toBe(1);
    expect(err.join('\n')).toMatch(/account-not-found/);
    expect(err.join('\n')).toMatch(/Try: 2oolkit toss account list/);
  });

  it('table mode shows rows (holdings + totals, orders) and echoes the cursor to stderr', async () => {
    process.env.TOSS_CLIENT_ID = 'cid-cli3';
    process.env.TOSS_CLIENT_SECRET = 'sec';
    process.env.TOSS_ACCOUNT_SEQ = '1';
    const amount = (krw: string, usd: string | null) => ({ krw, usd });
    const order = { orderId: 'o1', symbol: 'AAPL', side: 'BUY', orderType: 'LIMIT', timeInForce: 'DAY', status: 'FILLED', price: '200', quantity: '1', orderAmount: null, currency: 'USD', orderedAt: 't', canceledAt: null, execution: { filledQuantity: '1', averageFilledPrice: '200', filledAmount: '200', commission: '0.1', tax: '0', filledAt: 't', settlementDate: 'd' } };
    const calls = mockFetch((call) => {
      if (call.url.endsWith('/oauth2/token')) return { body: { access_token: 'AT3', token_type: 'Bearer', expires_in: 86400 } };
      if (call.url.includes('/holdings')) {
        return ok({
          totalPurchaseAmount: amount('700000', '180'),
          marketValue: { amount: amount('710000', '200'), amountAfterCost: amount('709000', '199') },
          profitLoss: { amount: amount('10000', '20'), amountAfterCost: amount('9000', '19'), rate: '0.03', rateAfterCost: '0.02' },
          dailyProfitLoss: { amount: amount('1000', '2'), rate: '0.001' },
          items: [{ symbol: '005930', name: '삼성전자', marketCountry: 'KR', currency: 'KRW', quantity: '10', lastPrice: '71000', averagePurchasePrice: '70000', marketValue: { purchaseAmount: '700000', amount: '710000', amountAfterCost: '709000' }, profitLoss: { amount: '10000', amountAfterCost: '9000', rate: '0.0142', rateAfterCost: '0.0128' }, dailyProfitLoss: { amount: '1000', rate: '0.0014' }, cost: { commission: '100', tax: null } }],
        });
      }
      return ok({ orders: [order], nextCursor: 'CUR2', hasNext: true });
    });
    expect(await cli('account', 'holdings')).toBe(0);
    const rows = JSON.parse(out[0]);
    expect(rows.map((r: { symbol: string }) => r.symbol)).toEqual(['005930', 'TOTAL KRW', 'TOTAL USD']);
    expect(calls[1].headers['X-Tossinvest-Account']).toBe('1');
    out = [];
    expect(await cli('order', 'list', '--status', 'closed', '--limit', '1')).toBe(0);
    expect(JSON.parse(out[0])[0]).toMatchObject({ orderId: 'o1', status: 'FILLED', filled: '1', avgPrice: '200' });
    expect(err.join('')).toContain('next cursor: CUR2');
    expect(calls[2].url).toContain('/api/v1/orders?status=CLOSED&limit=1');
  });

  it('flag parsers reject out-of-range values before any request', async () => {
    await expect(cli('market', 'trades', '005930', '--count', '51')).rejects.toThrow(/between 1 and 50/);
    await expect(cli('market', 'candles', '005930', '-i', '5m')).rejects.toThrow(/interval/);
    await expect(cli('account', 'transactions', '--types', 'BUY,BOGUS')).rejects.toThrow(/transaction type/);
  });
});

describe('toss CLI helpers', () => {
  it('rankings reject realtime for gainers/losers', () => {
    expect(() => buildRankingParams({ type: 'TOP_LOSERS', market: 'KR', duration: 'realtime' })).toThrow(/realtime/);
    expect(buildRankingParams({ type: 'MARKET_TRADING_AMOUNT', market: 'US', duration: 'realtime', excludeCaution: true, count: 10 })).toEqual({
      type: 'MARKET_TRADING_AMOUNT',
      marketCountry: 'US',
      duration: 'realtime',
      excludeInvestmentCaution: true,
      count: 10,
    });
  });

  it('dates: YYYY-MM-DD / ISO-with-offset pass through, others become KST', () => {
    expect(parseDate('2026-12-01')).toBe('2026-12-01');
    expect(parseDate('1764601200000')).toBe('2025-12-02');
    expect(parseDateTime('2026-03-25T09:00:00+09:00')).toBe('2026-03-25T09:00:00+09:00');
    expect(parseDateTime('2026-03-25T00:00:00Z')).toBe('2026-03-25T00:00:00Z');
    expect(parseDateTime('1774396800')).toBe('2026-03-25T09:00:00+09:00');
  });

  it('table views', () => {
    const ob = { timestamp: null, currency: 'KRW', asks: [{ price: '101', volume: '1' }, { price: '102', volume: '2' }], bids: [{ price: '100', volume: '3' }] };
    expect(orderbookRows(ob).map((r) => r.price)).toEqual(['102', '101', '100']);
    expect(candleRows({ candles: [{ timestamp: 't', openPrice: '1', highPrice: '2', lowPrice: '0', closePrice: '1', volume: '9', currency: 'USD' }], nextBefore: null })).toEqual([
      { time: 't', open: '1', high: '2', low: '0', close: '1', volume: '9', currency: 'USD' },
    ]);
  });

  it('stream declarations', () => {
    expect(parseDeclarationArg('[{"id":"x"},{"type":"trade:us","codes":["AAPL"]}]')).toEqual([{ type: 'trade:us', codes: ['AAPL'] }]);
    expect(() => parseDeclarationArg('[{"type":"ticker:us","codes":["AAPL"]}]')).toThrow(/unknown stream type/);
    expect(() => parseDeclarationArg('[{"id":"x"}]')).toThrow(/at least one/);
  });
});
