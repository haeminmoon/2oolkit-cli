import { verifyTypedData, Wallet } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { ExchangeError } from '../../../core/errors';
import { GrvtClient } from '../client';
import { registerGrvtCommands } from '../commands';
import { MemorySessionStore, parseSessionCookie, isSessionFresh } from '../session';
import { grvtDomain, orderTypedData } from '../signing';
import type { GrvtOrder } from '../types';

/** Offline: fetch is mocked, nothing leaves the process. */

const KEY = '0xbfe25ff07bd38cb3fbc28a2a296d41aabd68a78c929d257935906489fc9c6d89'; // published GRVT SDK test key
const SUB = '8289849667772468';
const MAIN = '0x0c3e7b0a6c8a1b2d3e4f5a6b7c8d9e0f1a2b3c4d';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function loginResponse(cookie = 'abc123'): Response {
  const expires = new Date(Date.now() + 3600_000).toUTCString();
  return new Response(JSON.stringify({ status: 'success', location: '', funding_account_address: MAIN }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'set-cookie': `gravity=${cookie}; Path=/; Expires=${expires}; HttpOnly; Secure`,
      'x-grvt-account-id': 'ACC-TOKEN',
    },
  });
}

/** Route mocked responses by URL suffix; record every call. */
function mockFetch(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const key = Object.keys(routes).find((k) => url.endsWith(k));
    if (!key) throw new Error(`unmocked ${url}`);
    return routes[key](call);
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const BTC = {
  instrument: 'BTC_USDT_Perp',
  instrument_hash: '0x030501',
  base: 'BTC',
  quote: 'USDT',
  kind: 'PERPETUAL',
  base_decimals: 9,
  quote_decimals: 6,
  tick_size: '0.1',
  min_size: '0.001',
};

afterEach(() => vi.unstubAllGlobals());

describe('grvt session', () => {
  it('parses the gravity cookie and its expiry', () => {
    const now = 1_700_000_000_000;
    expect(parseSessionCookie(['other=1', 'gravity=xyz; Path=/; Max-Age=600'], now)).toEqual({ cookie: 'xyz', expiresAt: now + 600_000 });
    expect(parseSessionCookie(['gravity=q; Expires=Wed, 21 Oct 2026 07:28:00 GMT']).expiresAt).toBe(Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'));
    expect(parseSessionCookie(['foo=bar'])).toEqual({});
  });

  it('renews at 80% of the lifetime', () => {
    const s = { cookie: 'c', issuedAt: 0, expiresAt: 100_000 };
    expect(isSessionFresh(s, 70_000)).toBe(true);
    expect(isSessionFresh(s, 81_000)).toBe(false);
  });

  it('logs in once, sends cookie + X-Grvt-Account-Id, and reuses a stored session', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/positions': () => json({ result: [{ instrument: 'BTC_USDT_Perp', size: '0.1' }] }),
    });
    const store = new MemorySessionStore();
    const client = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB }, { sessionStore: store });
    expect(await client.getPositions()).toEqual([{ instrument: 'BTC_USDT_Perp', size: '0.1' }]);

    const login = calls[0];
    expect(login.url).toBe('https://edge.grvt.io/auth/api_key/login');
    expect(login.body).toEqual({ api_key: 'k' });
    const pos = calls[1];
    expect(pos.url).toBe('https://trades.grvt.io/full/v1/positions');
    expect(pos.method).toBe('POST');
    expect(pos.headers.Cookie).toBe('gravity=abc123');
    expect(pos.headers['X-Grvt-Account-Id']).toBe('ACC-TOKEN');
    expect(pos.body).toEqual({ sub_account_id: SUB });

    const again = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB }, { sessionStore: store });
    await again.getPositions({ kind: ['perp'] });
    expect(calls.filter((c) => c.url.endsWith('/login'))).toHaveLength(1);
    expect(calls[2].body).toEqual({ sub_account_id: SUB, kind: ['PERPETUAL'] });
    expect(await again.getMainAccountId()).toBe(MAIN);
  });

  it('logs in again and retries once on 401', async () => {
    let n = 0;
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(`c${++n}`),
      '/full/v1/open_orders': (c) =>
        c.headers.Cookie === 'gravity=c1' ? json({ code: 1000, message: 'You need to authenticate', status: 401 }, 401) : json({ result: [] }),
    });
    const client = new GrvtClient({ apiKey: 'k', subAccountId: SUB });
    expect(await client.getOpenOrders()).toEqual([]);
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['login', 'open_orders', 'login', 'open_orders']);
  });

  it('maps { code, message, status } errors to ExchangeError', async () => {
    mockFetch({
      '/full/v1/instrument': () => json({ code: 1004, message: 'Data Not Found', status: 404 }, 404),
    });
    const err = await new GrvtClient().getInstrument('NOPE').catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe(1004);
    expect(err.message).toMatch(/Data Not Found/);
  });

  it('reports a failed login clearly', async () => {
    mockFetch({ '/auth/api_key/login': () => new Response('Invalid Credentials', { status: 401 }) });
    const err = await new GrvtClient({ apiKey: 'bad', subAccountId: SUB }).getOpenOrders().catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.message).toMatch(/login failed: Invalid Credentials/);
  });
});

describe('grvt client requests', () => {
  it('public market data goes to the market-data gateway, unauthenticated', async () => {
    const calls = mockFetch({
      '/full/v1/kline': () => json({ result: [{ open: '1' }], next: 'cur' }),
      '/full/v1/book': () => json({ result: { bids: [], asks: [] } }),
    });
    const c = new GrvtClient({}, { env: 'testnet' });
    expect(await c.getCandles({ instrument: 'BTC_USDT_Perp', interval: '1m', startTime: 1_000, limit: 2 })).toEqual({ result: [{ open: '1' }], next: 'cur' });
    expect(calls[0].url).toBe('https://market-data.testnet.grvt.io/full/v1/kline');
    expect(calls[0].body).toEqual({ instrument: 'BTC_USDT_Perp', interval: 'CI_1_M', type: 'TRADE', start_time: '1000000000', limit: 2 });
    expect(calls[0].headers.Cookie).toBeUndefined();
    await c.getOrderbook('BTC_USDT_Perp', 50);
    expect(calls[1].body).toEqual({ instrument: 'BTC_USDT_Perp', depth: 50 });
  });

  it('createOrder: metadata.broker is what the caller names, and absent for the words that mean none', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/instrument': () => json({ result: BTC }),
      '/full/v1/create_order': (c) => json({ result: { ...(c.body as { order: GrvtOrder }).order, order_id: '0x01' } }),
    });
    for (const [broker, sent] of [[undefined, undefined], ['none', undefined], [' Off ', undefined], ['', undefined], ['ORIGAMI', 'ORIGAMI']] as const) {
      const c = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB }, { env: 'testnet', broker });
      await c.createOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000', postOnly: true });
      const orders = calls.filter((x) => x.url.endsWith('/create_order'));
      expect((orders[orders.length - 1].body as { order: GrvtOrder }).order.metadata.broker, JSON.stringify(broker)).toBe(sent);
    }
  });

  it('createOrder: fetches instrument metadata, signs EIP-712 (testnet chain 326) and posts { order }', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/instrument': () => json({ result: BTC }),
      '/full/v1/create_order': (c) => json({ result: { ...(c.body as { order: GrvtOrder }).order, order_id: '0x01' } }),
    });
    const client = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB }, { env: 'testnet' });
    const res = await client.createOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000', postOnly: true });
    expect(res.order_id).toBe('0x01');

    const posted = (calls.find((c) => c.url.endsWith('/create_order'))!.body as { order: GrvtOrder }).order;
    expect(posted.metadata).not.toHaveProperty('broker'); // no tag unless the account names one
    expect(posted.signature).toMatchObject({ signer: new Wallet(KEY).address.toLowerCase(), chain_id: '326', v: expect.any(Number) });
    expect(posted.signature!.r).toMatch(/^0x[0-9a-f]{64}$/);
    const typed = orderTypedData(posted, { BTC_USDT_Perp: BTC });
    const sig = posted.signature as { r: string; s: string; v: number };
    expect(verifyTypedData(grvtDomain(326), typed.types, typed.message, sig).toLowerCase()).toBe(new Wallet(KEY).address.toLowerCase());

    // Second order reuses cached instrument metadata.
    await client.createOrder({ instrument: 'BTC_USDT_Perp', side: 'sell', size: '0.01', type: 'market', reduceOnly: true });
    expect(calls.filter((c) => c.url.endsWith('/full/v1/instrument'))).toHaveLength(1);
  });

  it('bulkOrders posts to /full/v2/bulk_orders with each order signed', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/instrument': () => json({ result: BTC }),
      '/full/v2/bulk_orders': () => json({ orders: [], cancel_acks: [] }),
    });
    const client = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB });
    await client.replaceOrder({ orderId: '0xdead', order: { instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '59000' } });
    const body = calls.find((c) => c.url.endsWith('/bulk_orders'))!.body as Record<string, unknown> & { orders: GrvtOrder[] };
    expect(body.sub_account_id).toBe(SUB);
    expect(body.order_i_ds).toEqual(['0xdead']);
    expect(body.client_order_i_ds).toEqual([]);
    expect(body.orders[0].signature!.r).toMatch(/^0x/);
    expect(body.orders[0].signature!.chain_id).toBe('325');
  });

  it('transfer resolves the main account, signs with currency metadata', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/currency': () => json({ result: [{ id: 3, symbol: 'USDT', balance_decimals: 6 }] }),
      '/full/v1/transfer': () => json({ result: { ack: true, tx_id: '1' } }),
    });
    const client = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB });
    expect(await client.transfer({ currency: 'USDT', amount: '10', fromSubAccountId: '0', toSubAccountId: SUB })).toEqual({ ack: true, tx_id: '1' });
    const body = calls.find((c) => c.url.endsWith('/full/v1/transfer'))!.body as Record<string, unknown> & { signature: { r: string } };
    expect(body).toMatchObject({ from_account_id: MAIN, to_account_id: MAIN, from_sub_account_id: '0', to_sub_account_id: SUB, currency: 'USDT', num_tokens: '10', transfer_type: 'STANDARD' });
    expect(body.signature.r).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('setPositionConfig and cancelOnDisconnect payloads', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/instrument': () => json({ result: BTC }),
      '/full/v1/set_position_config': () => json({ ack: true }),
      '/full/v1/cancel_on_disconnect': () => json({ result: { ack: true } }),
    });
    const client = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB });
    expect(await client.setPositionConfig({ instrument: 'BTC_USDT_Perp', marginType: 'CROSS', leverage: '10' })).toEqual({ ack: true });
    expect(calls.at(-1)!.body).toMatchObject({ sub_account_id: SUB, instrument: 'BTC_USDT_Perp', margin_type: 'CROSS', leverage: '10', signature: { chain_id: '325' } });
    await client.cancelOnDisconnect({ countdownTimeMs: 30_000 });
    expect(calls.at(-1)!.body).toEqual({ sub_account_id: SUB, countdown_time: '30000' });
  });

  it('requires credentials only where needed', async () => {
    await expect(new GrvtClient().getOpenOrders()).rejects.toThrow(/subAccountId/);
    await expect(new GrvtClient({ subAccountId: SUB }).getOpenOrders()).rejects.toThrow(/apiKey/);
    expect(() => new GrvtClient({ apiKey: 'k' }).signer()).toThrow(/apiSecret/);
  });
});

describe('grvt CLI', () => {
  function program() {
    const p = new Command('2oolkit').exitOverride();
    registerGrvtCommands(p.command('grvt'));
    return p;
  }

  it('registers every command without option conflicts and renders help', () => {
    const p = program();
    const walk = (c: Command): number => 1 + c.commands.reduce((n, sub) => n + walk(sub), 0);
    const grvt = p.commands[0];
    for (const g of grvt.commands) {
      expect(g.helpInformation()).toContain('Usage');
      for (const sub of g.commands) expect(sub.helpInformation()).toContain('Usage');
    }
    expect(walk(grvt)).toBeGreaterThan(80);
  });

  it('write commands are dry runs without --yes and never touch the network', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network must not be used in a dry run');
    });
    vi.stubGlobal('fetch', fetchSpy);
    const home = process.env.TOOLKIT_HOME;
    process.env.TOOLKIT_HOME = '/nonexistent-grvt-test-home';
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    try {
      await program().parseAsync(
        ['grvt', 'order', 'create', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '60000', '--sub-account', SUB, '--no-check', '--json'],
        { from: 'user' },
      );
      await program().parseAsync(['grvt', 'wallet', 'withdraw', '--currency', 'USDT', '--amount', '30', '--to', '0x1111111111111111111111111111111111111111', '--json'], {
        from: 'user',
      });
    } finally {
      log.mockRestore();
      // put back, not deleted: without it a later test would read the real home folder
      if (home === undefined) delete process.env.TOOLKIT_HOME;
      else process.env.TOOLKIT_HOME = home;
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    const first = JSON.parse(logs[0]);
    expect(first).toMatchObject({ dryRun: true, action: 'order.create', request: { order: { sub_account_id: SUB, legs: [{ limit_price: '60000' }] } } });
    expect(JSON.parse(logs[1])).toMatchObject({ dryRun: true, action: 'wallet.withdraw', request: { currency: 'USDT', num_tokens: '30' } });
  });

  it('metadata.broker: none by default; the broker setting or --broker names one; `none` still means none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network must not be used in a dry run');
      }),
    );
    const home = process.env.TOOLKIT_HOME;
    process.env.TOOLKIT_HOME = '/nonexistent-grvt-test-home';
    const argv = ['grvt', 'order', 'create', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '60000', '--sub-account', SUB, '--no-check', '--json'];
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    const brokerOf = async (...extra: string[]): Promise<unknown> => {
      logs.length = 0;
      await program().parseAsync([...argv, ...extra], { from: 'user' });
      return JSON.parse(logs[0]).request.order.metadata.broker;
    };
    try {
      expect(await brokerOf()).toBeUndefined(); // no tag of 2oolkit's: an order carries one only when the account names it
      expect(await brokerOf('--broker', 'ORIGAMI')).toBe('ORIGAMI');
      process.env.GRVT_BROKER = 'COIN_ROUTES';
      expect(await brokerOf()).toBe('COIN_ROUTES');
      expect(await brokerOf('--broker', 'none')).toBeUndefined();
      process.env.GRVT_BROKER = 'none'; // what an account wrote to switch the tag off, when one was attached by default
      expect(await brokerOf()).toBeUndefined();
    } finally {
      log.mockRestore();
      vi.unstubAllGlobals();
      // put back, not deleted: without it a later test would read the real home folder
      if (home === undefined) delete process.env.TOOLKIT_HOME;
      else process.env.TOOLKIT_HOME = home;
      delete process.env.GRVT_BROKER;
    }
  });
});
