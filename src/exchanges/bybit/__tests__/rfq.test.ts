import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BybitClient } from '../client';
import {
  buildCancelQuoteRequest,
  buildCancelRfqRequest,
  buildCreateQuoteRequest,
  buildCreateRfqRequest,
  buildExecuteQuoteRequest,
  pageView,
  parseRfqHedge,
  parseRfqLeg,
  parseRfqQuoteLeg,
  rfqPrivateTopics,
} from '../commands/rfq';
import { exchange } from '../index';
import { RFQ_PRIVATE_TOPICS, RFQ_PUBLIC_TRADES_TOPIC, validateCreateRfq, validateCreateRfqQuote } from '../rfq';

function mockFetch(responses: Array<{ status?: number; body: unknown }> = []) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift() ?? { body: { retCode: 0, retMsg: 'OK', result: {}, retExtInfo: {}, time: 0 } };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }),
  );
  return calls;
}

const client = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });
const header = (init: RequestInit, k: string) => (init.headers as Record<string, string>)[k];
const signed = (init: RequestInit, payload: string) =>
  createHmac('sha256', 'test-secret').update(`${header(init, 'X-BAPI-TIMESTAMP')}k5000${payload}`).digest('hex');

/** Run the CLI without --yes: returns the dry-run preview (JSON) and asserts nothing was fetched. */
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

describe('bybit rfq: CLI builders', () => {
  it('leg / hedge / quote-leg specs', () => {
    expect(parseRfqLeg('option:btc-25jul25-100000-c:buy:100')).toEqual({ category: 'option', symbol: 'BTC-25JUL25-100000-C', side: 'Buy', qty: '100' });
    expect(parseRfqLeg('SPOT:BTCUSDT:sell:0.5')).toEqual({ category: 'spot', symbol: 'BTCUSDT', side: 'Sell', qty: '0.5' });
    expect(() => parseRfqLeg('inverse:BTCUSD:buy:1')).toThrow(/category must be one of: spot, linear, option/);
    expect(() => parseRfqLeg('linear:BTCUSDT:hold:1')).toThrow(/side must be one of/);
    expect(() => parseRfqLeg('linear:BTCUSDT:buy')).toThrow(/qty must be a positive decimal/);
    expect(() => parseRfqLeg('linear:BTCUSDT:buy:1:2')).toThrow(/CATEGORY:SYMBOL:SIDE:QTY/);
    expect(parseRfqHedge('btcusdt:sell:46:121500.0')).toEqual({ category: 'linear', symbol: 'BTCUSDT', side: 'Sell', qty: '46', price: '121500.0' });
    expect(parseRfqHedge('BTC-27JUN25:buy:1')).toEqual({ category: 'linear', symbol: 'BTC-27JUN25', side: 'Buy', qty: '1' });
    expect(parseRfqQuoteLeg('linear:btcusdt:100000')).toEqual({ category: 'linear', symbol: 'BTCUSDT', price: '100000' });
    expect(() => parseRfqQuoteLeg('linear:BTCUSDT:-1', '--sell')).toThrow(/--sell: price must be a positive decimal/);
  });

  it('create: --leg flags, hedge as a one-element array (request example), link id and conflicts', () => {
    expect(
      buildCreateRfqRequest({
        counterparties: ['SPMAKERTEST'],
        leg: ['option:BTC-25JUL25-100000-C:buy:100'],
        hedge: 'BTCUSDT:sell:46:121500.0',
        clientId: 'V2IntegrationRFQ',
        strategyType: 'custom',
      }),
    ).toEqual({
      counterparties: ['SPMAKERTEST'],
      rfqLinkId: 'V2IntegrationRFQ',
      strategyType: 'custom',
      list: [{ category: 'option', symbol: 'BTC-25JUL25-100000-C', side: 'Buy', qty: '100' }],
      hedge: [{ category: 'linear', symbol: 'BTCUSDT', side: 'Sell', qty: '46', price: '121500.0' }],
    });
    const legs = [{ category: 'linear', symbol: 'BTCUSDT', side: 'Buy', qty: '1' }];
    expect(buildCreateRfqRequest({ counterparties: ['A', 'B'], legs, anonymous: true, params: { strategyType: 'CarryTrade' } })).toEqual({
      counterparties: ['A', 'B'],
      anonymous: true,
      list: legs,
      strategyType: 'CarryTrade',
    });
    expect(() => buildCreateRfqRequest({ counterparties: ['A'] })).toThrow(/at least one --leg/);
    expect(() => buildCreateRfqRequest({ counterparties: [], leg: ['linear:BTCUSDT:buy:1'] })).toThrow(/--counterparties/);
    expect(() => buildCreateRfqRequest({ counterparties: ['A'], leg: ['linear:BTCUSDT:buy:1'], legs })).toThrow(/not both/);
    expect(() => buildCreateRfqRequest({ counterparties: ['A'], legs: {} })).toThrow(/JSON array/);
    expect(() => buildCreateRfqRequest({ counterparties: ['A'], leg: ['linear:BTCUSDT:buy:1'], clientId: 'has-dash' })).toThrow(/1-32 letters\/digits/);
  });

  it('quote / execute / cancel builders', () => {
    expect(buildCreateQuoteRequest({ rfqId: 'r1', buy: ['option:BTC-1:1000'], sell: ['option:BTC-1:900'], expireIn: 30, clientId: 'q1', anonymous: true })).toEqual({
      rfqId: 'r1',
      quoteLinkId: 'q1',
      anonymous: true,
      expireIn: 30,
      quoteBuyList: [{ category: 'option', symbol: 'BTC-1', price: '1000' }],
      quoteSellList: [{ category: 'option', symbol: 'BTC-1', price: '900' }],
    });
    expect(buildCreateQuoteRequest({ rfqId: 'r1', sell: ['linear:BTCUSDT:100'] })).toEqual({ rfqId: 'r1', quoteSellList: [{ category: 'linear', symbol: 'BTCUSDT', price: '100' }] });
    expect(() => buildCreateQuoteRequest({ rfqId: 'r1' })).toThrow(/--buy and\/or --sell/);
    expect(() => buildCreateQuoteRequest({ rfqId: 'r1', buy: ['linear:BTCUSDT:1'], expireIn: 5 })).toThrow(/10-120/);
    expect(buildExecuteQuoteRequest({ rfqId: 'r', quoteId: 'q', side: 'Sell', withHedge: true })).toEqual({ rfqId: 'r', quoteId: 'q', quoteSide: 'Sell', isHedge: true });
    expect(buildExecuteQuoteRequest({ rfqId: 'r', quoteId: 'q', side: 'Buy' })).toEqual({ rfqId: 'r', quoteId: 'q', quoteSide: 'Buy' });
    expect(buildCancelRfqRequest({ clientId: 'l1' })).toEqual({ rfqLinkId: 'l1' });
    expect(() => buildCancelRfqRequest({})).toThrow(/--rfq-id or --client-id/);
    expect(buildCancelQuoteRequest({ clientId: 'q1', rfqId: 'r1' })).toEqual({ quoteLinkId: 'q1', rfqId: 'r1' });
    expect(() => buildCancelQuoteRequest({})).toThrow(/--quote-id/);
  });

  it('private topics and table paging', () => {
    expect(rfqPrivateTopics()).toEqual([...RFQ_PRIVATE_TOPICS]);
    expect(rfqPrivateTopics('rfq.open.quotes')).toEqual(['rfq.open.quotes']);
    expect(() => rfqPrivateTopics('order')).toThrow(/topic must be one of/);
    expect(RFQ_PUBLIC_TRADES_TOPIC).toBe('rfq.open.public.trades');
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(pageView({}, { cursor: 'c%3D1', list: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(err).toHaveBeenCalledWith('next cursor: c%3D1');
    err.mockRestore();
    expect(pageView({ json: true }, { cursor: 'c', list: [] })).toEqual({ cursor: 'c', list: [] });
  });
});

describe('bybit rfq: client validation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('validateCreateRfq / validateCreateRfqQuote', () => {
    const leg = { category: 'linear' as const, symbol: 'BTCUSDT', side: 'Buy' as const, qty: '1' };
    expect(() => validateCreateRfq({ counterparties: ['A'], list: [leg] })).not.toThrow();
    expect(() => validateCreateRfq({ counterparties: ['A'], list: [leg, { ...leg, side: 'Sell' }] })).toThrow(/unique per category/);
    expect(() => validateCreateRfq({ counterparties: ['A'], list: [leg], hedge: { category: 'spot' as any, symbol: 'BTCUSDT', side: 'Buy', qty: '1' } })).toThrow(/hedge\[0\].category/);
    expect(() => validateCreateRfq({ counterparties: ['A'], list: [leg], rfqLinkId: 'x'.repeat(33) })).toThrow(/rfqLinkId/);
    expect(() => validateCreateRfqQuote({ rfqId: 'r', quoteBuyList: [{ category: 'linear', symbol: 'BTCUSDT', price: '' }] })).toThrow(/symbol and price/);
    expect(() => validateCreateRfqQuote({ rfqId: 'r', quoteBuyList: [] })).toThrow(/quoteBuyList and\/or quoteSellList/);
  });

  it('rejects before sending', async () => {
    const calls = mockFetch();
    const c = client();
    await expect(c.rfq.cancelRfq({})).rejects.toThrow(/rfqId or rfqLinkId/);
    await expect(c.rfq.cancelQuote({})).rejects.toThrow(/quoteId, quoteLinkId or rfqId/);
    await expect(c.rfq.executeQuote({ rfqId: 'r', quoteId: 'q', quoteSide: 'buy' as any })).rejects.toThrow(/Buy or Sell/);
    await expect(c.rfq.createQuote({ rfqId: 'r', expireIn: 121, quoteSellList: [{ category: 'linear', symbol: 'X', price: '1' }] })).rejects.toThrow(/10-120/);
    await expect(c.rfq.getRfqList({ limit: 101 })).rejects.toThrow(/1-100/);
    expect(calls).toEqual([]);
  });
});

describe('bybit rfq: transport (mocked fetch)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('every write: signed POST to the documented path with the exact body', async () => {
    const c = client();
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [
        () => c.rfq.createRfq({ counterparties: ['LP1'], rfqLinkId: 'r1', list: [{ category: 'option', symbol: 'BTC-1', side: 'Buy', qty: '1' }], hedge: [{ category: 'linear', symbol: 'BTCUSDT', side: 'Sell', qty: '1' }] }),
        '/v5/rfq/create-rfq',
        '{"counterparties":["LP1"],"rfqLinkId":"r1","list":[{"category":"option","symbol":"BTC-1","side":"Buy","qty":"1"}],"hedge":[{"category":"linear","symbol":"BTCUSDT","side":"Sell","qty":"1"}]}',
      ],
      [() => c.rfq.cancelRfq({ rfqId: 'r1' }), '/v5/rfq/cancel-rfq', '{"rfqId":"r1"}'],
      [() => c.rfq.cancelAllRfqs(), '/v5/rfq/cancel-all-rfq', '{}'],
      [
        () => c.rfq.createQuote({ rfqId: 'r1', expireIn: 60, quoteBuyList: [{ category: 'linear', symbol: 'BTCUSDT', price: '100' }] }),
        '/v5/rfq/create-quote',
        '{"rfqId":"r1","expireIn":60,"quoteBuyList":[{"category":"linear","symbol":"BTCUSDT","price":"100"}]}',
      ],
      [() => c.rfq.executeQuote({ rfqId: 'r1', quoteId: 'q1', quoteSide: 'Buy', isHedge: true }), '/v5/rfq/execute-quote', '{"rfqId":"r1","quoteId":"q1","quoteSide":"Buy","isHedge":true}'],
      [() => c.rfq.cancelQuote({ quoteLinkId: 'q1' }), '/v5/rfq/cancel-quote', '{"quoteLinkId":"q1"}'],
      [() => c.rfq.cancelAllQuotes(), '/v5/rfq/cancel-all-quotes', '{}'],
      [() => c.rfq.acceptOtherQuote({ rfqId: 'r1' }), '/v5/rfq/accept-other-quote', '{"rfqId":"r1"}'],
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

  it('every read: signed GET with the sorted query (public-trades and config are signed too)', async () => {
    const c = client();
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => c.rfq.getRfqConfig(), '/v5/rfq/config'],
      [() => c.rfq.getRfqRealtime({ traderType: 'request', rfqLinkId: 'l' }), '/v5/rfq/rfq-realtime?rfqLinkId=l&traderType=request'],
      [() => c.rfq.getRfqList({ status: 'Filled', limit: 10, cursor: 'page_token%3D1%26' }), '/v5/rfq/rfq-list?cursor=page_token%3D1%26&limit=10&status=Filled'],
      [() => c.rfq.getRfqDetailList({ startTime: 1, endTime: 2, traderType: 'quote' }), '/v5/rfq/rfq-detail-list?endTime=2&startTime=1&traderType=quote'],
      [() => c.rfq.getQuoteRealtime({ quoteId: 'q' }), '/v5/rfq/quote-realtime?quoteId=q'],
      [() => c.rfq.getQuoteList({ rfqId: 'r', status: 'Expired' }), '/v5/rfq/quote-list?rfqId=r&status=Expired'],
      [() => c.rfq.getTradeList({ quoteLinkId: 'ql', status: 'Failed' }), '/v5/rfq/trade-list?quoteLinkId=ql&status=Failed'],
      [() => c.rfq.getPublicTrades({ startTime: 1, endTime: 2, limit: 5 }), '/v5/rfq/public-trades?endTime=2&limit=5&startTime=1'],
    ];
    for (const [call, pathAndQuery] of cases) {
      const calls = mockFetch([{ body: { retCode: 0, retMsg: 'OK', result: { cursor: '', list: [] }, retExtInfo: {}, time: 1 } }]);
      await call();
      const { url, init } = calls[0];
      expect(url).toBe(`https://api.bybit.com${pathAndQuery}`);
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
      expect(header(init, 'X-BAPI-SIGN')).toBe(signed(init, pathAndQuery.split('?')[1] ?? ''));
    }
  });
});

describe('bybit rfq: CLI dry run (flags → payload, nothing sent)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rfq create / quote / execute / cancel previews', async () => {
    const create = await dryRun(['rfq', 'create', '--counterparties', 'LP1,LP2', '--leg', 'linear:BTCUSDT:buy:1', '--leg', 'spot:BTCUSDT:sell:1', '--hedge', 'BTCUSDT:sell:0.5', '--client-id', 'abc123']);
    expect(create).toMatchObject({ dryRun: true, exchange: 'bybit', action: 'rfq.create' });
    expect(create.request).toEqual({
      counterparties: ['LP1', 'LP2'],
      rfqLinkId: 'abc123',
      list: [
        { category: 'linear', symbol: 'BTCUSDT', side: 'Buy', qty: '1' },
        { category: 'spot', symbol: 'BTCUSDT', side: 'Sell', qty: '1' },
      ],
      hedge: [{ category: 'linear', symbol: 'BTCUSDT', side: 'Sell', qty: '0.5' }],
    });
    const quote = await dryRun(['rfq', 'quote', '--rfq-id', 'r1', '--buy', 'linear:BTCUSDT:100', '--sell', 'linear:BTCUSDT:99', '--expire-in', '30']);
    expect(quote.request).toEqual({
      rfqId: 'r1',
      expireIn: 30,
      quoteBuyList: [{ category: 'linear', symbol: 'BTCUSDT', price: '100' }],
      quoteSellList: [{ category: 'linear', symbol: 'BTCUSDT', price: '99' }],
    });
    expect((await dryRun(['rfq', 'execute', '--rfq-id', 'r1', '--quote-id', 'q1', '--side', 'sell', '--with-hedge'])).request).toEqual({
      rfqId: 'r1',
      quoteId: 'q1',
      quoteSide: 'Sell',
      isHedge: true,
    });
    expect((await dryRun(['rfq', 'cancel', '--rfq-id', 'r1'])).request).toEqual({ rfqId: 'r1' });
    expect((await dryRun(['rfq', 'cancel-quote', '--quote-id', 'q1'])).request).toEqual({ quoteId: 'q1' });
    expect((await dryRun(['rfq', 'cancel-all'])).action).toBe('rfq.cancel-all');
    expect((await dryRun(['rfq', 'cancel-all-quotes'])).action).toBe('rfq.cancel-all-quotes');
    expect((await dryRun(['rfq', 'accept-other-quote', 'r9'])).request).toEqual({ rfqId: 'r9' });
  });
});
