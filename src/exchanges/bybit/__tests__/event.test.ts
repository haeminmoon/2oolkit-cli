import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BybitClient } from '../client';
import { buildEventCancelRequest, buildEventQuoteRequest, eventBookHandler, eventPrivateTopics } from '../commands/event';
import {
  EVENT_PRIVATE_TOPICS,
  applyEventOrderbookPush,
  eventOrderbookTopic,
  eventPublicTradeTopic,
  getEventOrderbookLevels,
  validateSubmitEventQuote,
  type EventOrderbookPush,
} from '../event';
import { exchange } from '../index';

function mockFetch(responses: Array<{ status?: number; body: unknown }> = []) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift() ?? { body: { retCode: 0, retMsg: 'OK', result: { list: [] }, retExtInfo: {}, time: 0 } };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }),
  );
  return calls;
}

const client = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });
const header = (init: RequestInit, k: string) => (init.headers as Record<string, string>)[k];
const signed = (init: RequestInit, payload: string) =>
  createHmac('sha256', 'test-secret').update(`${header(init, 'X-BAPI-TIMESTAMP')}k5000${payload}`).digest('hex');

async function dryRun(args: string[]): Promise<any> {
  const calls = mockFetch();
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.join(' ')));
  const err = vi.spyOn(console, 'error').mockImplementation((...a) => void out.push(a.join(' ')));
  try {
    const program = new Command('2oolkit').exitOverride();
    exchange.register(program.command('bybit'));
    await program.parseAsync(['node', '2oolkit', 'bybit', ...args, '--json']);
  } finally {
    log.mockRestore();
    err.mockRestore();
    process.exitCode = 0;
  }
  expect(calls).toEqual([]);
  return JSON.parse(out.join('\n'));
}

const SYM = 'ETHUSDT-28AUG26-2450-2570-OUT';

describe('bybit event: builders and validation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('quote / cancel builders', () => {
    expect(buildEventQuoteRequest({ symbol: SYM.toLowerCase(), clientId: 'q-1', payoutRatio: '1.95', amount: '500', cancelAfterMs: 0 })).toEqual({
      symbol: SYM,
      orderLinkId: 'q-1',
      grossPayoutRatio: '1.95',
      amount: '500',
      cancelAfterMs: 0,
    });
    expect(buildEventQuoteRequest({ symbol: SYM, clientId: 'q', payoutRatio: '2', amount: '5', params: { extra: 1 } })).toEqual({
      symbol: SYM,
      orderLinkId: 'q',
      grossPayoutRatio: '2',
      amount: '5',
      extra: 1,
    });
    expect(() => buildEventQuoteRequest({ symbol: SYM, clientId: 'q', payoutRatio: '2', amount: '5', cancelAfterMs: -1 })).toThrow(/≥ 0/);
    expect(buildEventCancelRequest({ clientId: 'q-1' })).toEqual({ orderLinkId: 'q-1' });
    expect(buildEventCancelRequest({ orderId: 'o1' })).toEqual({ orderId: 'o1' });
    expect(() => buildEventCancelRequest({})).toThrow(/--order-id or --client-id/);
  });

  it('validateSubmitEventQuote', () => {
    const q = { symbol: SYM, orderLinkId: 'q', grossPayoutRatio: '1.5', amount: '100' };
    expect(() => validateSubmitEventQuote(q)).not.toThrow();
    expect(() => validateSubmitEventQuote({ ...q, amount: '0' })).toThrow(/amount must be > 0/);
    expect(() => validateSubmitEventQuote({ ...q, grossPayoutRatio: 'abc' })).toThrow(/grossPayoutRatio must be a decimal/);
    expect(() => validateSubmitEventQuote({ ...q, orderLinkId: '' })).toThrow(/orderLinkId/);
    expect(() => validateSubmitEventQuote({ ...q, cancelAfterMs: 1.5 })).toThrow(/cancelAfterMs/);
  });

  it('rejects before sending', async () => {
    const calls = mockFetch();
    const c = client();
    await expect(c.event.cancelQuote({})).rejects.toThrow(/orderId or orderLinkId/);
    await expect(c.event.cancelAllQuotes({ symbol: '' })).rejects.toThrow(/symbol/);
    await expect(c.event.getOpenOrders({ limit: 51 })).rejects.toThrow(/1-50/);
    await expect(c.event.getPositions({ limit: 0 })).rejects.toThrow(/1-50/);
    await expect(c.event.getOrderHistory({ limit: 101 })).rejects.toThrow(/1-100/);
    await expect(c.event.getExecutions({ symbol: '' })).rejects.toThrow(/symbol/);
    await expect(c.event.getSettlements({ symbol: '' })).rejects.toThrow(/symbol/);
    await expect(c.event.getOrderbook({ symbol: '' })).rejects.toThrow(/symbol/);
    expect(calls).toEqual([]);
  });

  it('topics and private topic list', () => {
    expect(eventOrderbookTopic(SYM.toLowerCase())).toBe(`orderbook.25.${SYM}`);
    expect(eventPublicTradeTopic(SYM)).toBe(`publicTrade.${SYM}`);
    expect(eventPrivateTopics()).toEqual([...EVENT_PRIVATE_TOPICS]);
    expect(eventPrivateTopics('order,position.event')).toEqual(['order', 'position.event']);
    expect(() => eventPrivateTopics('wallet')).toThrow(/topic must be one of/);
  });
});

describe('bybit event: local payout-ratio book (docs snapshot/delta rules)', () => {
  const push = (type: 'snapshot' | 'delta', r: [string, string][], u: number, ts = 1): EventOrderbookPush => ({
    topic: `orderbook.25.${SYM}`,
    type,
    ts,
    data: { s: SYM, r, u, seq: u * 10 },
  });

  it('snapshot → delta (delete / insert / update) → u=1 reset; pre-snapshot deltas ignored', () => {
    expect(applyEventOrderbookPush(undefined, push('delta', [['2', '1']], 5))).toBeUndefined();
    let book = applyEventOrderbookPush(undefined, push('snapshot', [['3.5', '14900'], ['2.28', '500'], ['2.07', '500']], 702));
    book = applyEventOrderbookPush(book, push('delta', [['2.28', '0'], ['2.5', '10'], ['2.07', '600']], 703));
    expect(getEventOrderbookLevels(book!)).toEqual([
      ['3.5', '14900'],
      ['2.5', '10'],
      ['2.07', '600'],
    ]);
    expect(book!.u).toBe(703);
    book = applyEventOrderbookPush(book, push('delta', [['9', '1']], 1));
    expect(getEventOrderbookLevels(book!)).toEqual([['9', '1']]);
    // numeric (not lexical) ordering, depth cut
    book = applyEventOrderbookPush(book, push('snapshot', [['10.1', '1'], ['9.9', '1'], ['2', '1']], 2));
    expect(getEventOrderbookLevels(book!, 2)).toEqual([
      ['10.1', '1'],
      ['9.9', '1'],
    ]);
  });

  it('stream handler emits the merged top levels', () => {
    const out: any[] = [];
    const h = eventBookHandler(2);
    h(push('delta', [['1', '1']], 3), (o) => out.push(o));
    h(push('snapshot', [['3', '1'], ['2', '1'], ['1', '1']], 4, 99), (o) => out.push(o));
    expect(out).toEqual([{ topic: `orderbook.25.${SYM}`, ts: 99, u: 4, seq: 40, levels: [['3', '1'], ['2', '1']] }]);
  });
});

describe('bybit event: transport (mocked fetch)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('market endpoints are public (unsigned GET)', async () => {
    const c = new BybitClient();
    let calls = mockFetch();
    await c.event.getInstrumentsInfo({ status: 'Trading', limit: 2, cursor: '0%2C2' });
    expect(calls[0].url).toBe('https://api.bybit.com/v5/event/instruments-info?cursor=0%2C2&limit=2&status=Trading');
    expect(header(calls[0].init, 'X-BAPI-SIGN')).toBeUndefined();
    calls = mockFetch([{ body: { retCode: 0, retMsg: 'OK', result: { s: SYM, r: [['2', '1']], ts: 1, u: 1, seq: 1, cts: 1 }, retExtInfo: {}, time: 1 } }]);
    expect((await c.event.getOrderbook({ symbol: SYM })).r).toEqual([['2', '1']]);
    expect(calls[0].url).toBe(`https://api.bybit.com/v5/event/orderbook?symbol=${SYM}`);
    expect(header(calls[0].init, 'X-BAPI-SIGN')).toBeUndefined();
  });

  it('every write: signed POST with the exact body', async () => {
    const c = client();
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [
        () => c.event.submitQuote({ symbol: SYM, orderLinkId: 'q1', grossPayoutRatio: '1.9', amount: '500', cancelAfterMs: 60000 }),
        '/v5/event/quotes',
        `{"symbol":"${SYM}","orderLinkId":"q1","grossPayoutRatio":"1.9","amount":"500","cancelAfterMs":60000}`,
      ],
      [() => c.event.cancelQuote({ orderLinkId: 'q1' }), '/v5/event/cancel', '{"orderLinkId":"q1"}'],
      [() => c.event.cancelAllQuotes({ symbol: SYM }), '/v5/event/cancel-all', `{"symbol":"${SYM}"}`],
    ];
    for (const [call, path, body] of cases) {
      const calls = mockFetch();
      await call();
      const { url, init } = calls[0];
      expect(url).toBe(`https://api.bybit.com${path}`);
      expect(init.method).toBe('POST');
      expect(init.body).toBe(body);
      expect(header(init, 'X-BAPI-SIGN')).toBe(signed(init, body));
    }
  });

  it('private reads: signed GET with the sorted query', async () => {
    const c = client();
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => c.event.getOpenOrders({ symbol: SYM, limit: 50 }), `/v5/event/order-realtime?limit=50&symbol=${SYM}`],
      [() => c.event.getOrderHistory({ orderLinkId: 'q1', startTime: 1, endTime: 2 }), '/v5/event/order-list?endTime=2&orderLinkId=q1&startTime=1'],
      [() => c.event.getExecutions({ symbol: SYM, orderId: 'o1' }), `/v5/event/trades?orderId=o1&symbol=${SYM}`],
      [() => c.event.getPositions({ baseCoin: 'BTC', settleCoin: 'USDT' }), '/v5/event/positions?baseCoin=BTC&settleCoin=USDT'],
      [() => c.event.getSettlements({ symbol: SYM, cursor: 'abc' }), `/v5/event/settlements?cursor=abc&symbol=${SYM}`],
    ];
    for (const [call, pathAndQuery] of cases) {
      const calls = mockFetch();
      await call();
      const { url, init } = calls[0];
      expect(url).toBe(`https://api.bybit.com${pathAndQuery}`);
      expect(init.method).toBe('GET');
      expect(header(init, 'X-BAPI-SIGN')).toBe(signed(init, pathAndQuery.split('?')[1]));
    }
  });
});

describe('bybit event: CLI dry run (flags → payload, nothing sent)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('event quote / cancel / cancel-all previews', async () => {
    const q = await dryRun(['event', 'quote', '-s', SYM.toLowerCase(), '--client-id', 'q-1', '--payout-ratio', '1.95', '--amount', '500', '--cancel-after-ms', '30000']);
    expect(q).toMatchObject({ dryRun: true, exchange: 'bybit', action: 'event.quote' });
    expect(q.request).toEqual({ symbol: SYM, orderLinkId: 'q-1', grossPayoutRatio: '1.95', amount: '500', cancelAfterMs: 30000 });
    expect((await dryRun(['event', 'cancel', '--order-id', 'o1'])).request).toEqual({ orderId: 'o1' });
    expect((await dryRun(['event', 'cancel-all', '-s', SYM])).request).toEqual({ symbol: SYM });
  });
});
