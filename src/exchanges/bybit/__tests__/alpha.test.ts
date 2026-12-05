import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BybitClient } from '../client';
import {
  buildPredictionBuy,
  buildPredictionEstimate,
  buildPredictionSell,
  buildTradeExecute,
  buildTradeOrderList,
  buildTradeQuote,
  parsePredictionSide,
  parseQuoteMode,
  parseTokenRefs,
  parseTradeOrderStatuses,
  parseTradeType,
  registerAlpha,
} from '../commands/alpha';

function mockFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result: { ok: true }, retExtInfo: {}, time: 1 }), { status: 200 });
    }),
  );
  return calls;
}

const client = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });

async function dryRun(argv: string[]): Promise<any> {
  const program = new Command('x');
  program.exitOverride();
  registerAlpha(program);
  const out: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((s) => void out.push(String(s)));
  try {
    await program.parseAsync(['node', 'x', 'alpha', ...argv, '--json']);
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(out.join('\n'));
}

const tok = { chainCode: 'SOL', tokenAddress: 'So11111111111111111111111111111111111111112' };
const exec = {
  fromTokenCode: 'CEX_1',
  fromTokenAmount: '100',
  toTokenCode: 'DEX_123',
  slippage: '0.01',
  quoteData: 'eyJhbGciOiJIUzI1NiJ9',
  gas: '0.0003',
  quoteMode: 0 as const,
  correctingCode: 'a1b2c3d4e5f6',
};

describe('bybit alpha client', () => {
  afterEach(() => vi.unstubAllGlobals());

  // [method, params, HTTP method, path, body (POST) or query (GET)]
  const cases: Array<[string, any, 'GET' | 'POST', string, unknown]> = [
    ['getAssetList', undefined, 'POST', '/v5/alpha/trade/asset-list', {}],
    ['getAssetDetail', tok, 'POST', '/v5/alpha/trade/asset-detail', tok],
    ['getBizTokenList', { tokenTag: 2 }, 'POST', '/v5/alpha/trade/biz-token-list', { tokenTag: 2 }],
    ['getBizTokenDetails', tok, 'POST', '/v5/alpha/trade/biz-token-details', tok],
    ['getBizTokenPriceList', { tokenAddressInfo: [tok] }, 'POST', '/v5/alpha/trade/biz-token-price-list', { tokenAddressInfo: [tok] }],
    [
      'getTradeOrderList',
      { tradeType: 1, tokenCode: 'DEX_1', orderStatus: [1, 3], days: 7, limit: 20, pageIndex: 1, direction: 'next' },
      'POST',
      '/v5/alpha/trade/order-list',
      { tradeType: 1, tokenCode: 'DEX_1', orderStatus: [1, 3], days: 7, limit: 20, pageIndex: 1, direction: 'next' },
    ],
    ['getTradePayTokenList', tok, 'POST', '/v5/alpha/trade/pay-token-list', tok],
    [
      'getTradeQuote',
      { tradeType: 1, fromTokenCode: 'CEX_1', fromTokenAmount: '100', toTokenCode: 'DEX_123', quoteMode: 1 },
      'POST',
      '/v5/alpha/trade/quote',
      { tradeType: 1, fromTokenCode: 'CEX_1', fromTokenAmount: '100', toTokenCode: 'DEX_123', quoteMode: 1 },
    ],
    ['purchase', { ...exec, tenant: 't1' }, 'POST', '/v5/alpha/trade/purchase', { ...exec, tenant: 't1' }],
    ['redeem', exec, 'POST', '/v5/alpha/trade/redeem', exec],
    ['getPredictionEngineStatus', undefined, 'GET', '/v5/alpha/prediction/engine-status', ''],
    ['getPredictionPayTokenList', undefined, 'GET', '/v5/alpha/prediction/pay-token-list', ''],
    ['getPredictionEventDetail', { slug: 'fifa', hasMoreMarkets: true }, 'POST', '/v5/alpha/prediction/event-detail', { slug: 'fifa', hasMoreMarkets: true }],
    [
      'getPredictionSideMarketList',
      { eventId: 'e1', sortBy: 'endDate', marketType: 2, limit: 10, pageIndex: 2 },
      'POST',
      '/v5/alpha/prediction/side-market-list',
      { eventId: 'e1', sortBy: 'endDate', marketType: 2, limit: 10, pageIndex: 2 },
    ],
    ['getPredictionOrderBook', { tokenIds: ['a', 'b'] }, 'POST', '/v5/alpha/prediction/order-book', { tokenIds: ['a', 'b'] }],
    ['getPredictionTokenPrice', { tokenIds: ['a'] }, 'POST', '/v5/alpha/prediction/token-price', { tokenIds: ['a'] }],
    ['getPredictionPriceHistory', { tokenId: 'a', interval: '1D' }, 'POST', '/v5/alpha/prediction/price-history', { tokenId: 'a', interval: '1D' }],
    [
      'getPredictionOrderEstimate',
      { tokenId: 'a', side: 1, eventId: 'e1', amount: '100', orderType: 1, payTokenCode: 'USDC' },
      'POST',
      '/v5/alpha/prediction/order-estimate',
      { tokenId: 'a', side: 1, eventId: 'e1', amount: '100', orderType: 1, payTokenCode: 'USDC' },
    ],
    [
      'predictionBuy',
      { tokenId: 'a', amount: '100', payTokenCode: 'USDC', orderType: 1, slippage: '0.05', eventId: 'e1' },
      'POST',
      '/v5/alpha/prediction/buy',
      { tokenId: 'a', amount: '100', payTokenCode: 'USDC', orderType: 1, slippage: '0.05', eventId: 'e1' },
    ],
    [
      'predictionSell',
      { tokenId: 'a', size: '10', orderType: 1, slippage: '0.05', eventId: 'e1', toTokenCode: 'USDC' },
      'POST',
      '/v5/alpha/prediction/sell',
      { tokenId: 'a', size: '10', orderType: 1, slippage: '0.05', eventId: 'e1', toTokenCode: 'USDC' },
    ],
    [
      'getPredictionOrderList',
      { status: 2, tokenId: 'a', eventId: 'e1', side: 2, days: 30, limit: 5, pageIndex: 1 },
      'POST',
      '/v5/alpha/prediction/order-list',
      { status: 2, tokenId: 'a', eventId: 'e1', side: 2, days: 30, limit: 5, pageIndex: 1 },
    ],
    ['getPredictionPositionList', { eventId: 'e1', limit: 5 }, 'POST', '/v5/alpha/prediction/position-list', { eventId: 'e1', limit: 5 }],
    ['getPredictionPositionHistory', { result: 1, days: 90 }, 'POST', '/v5/alpha/prediction/position-history', { result: 1, days: 90 }],
    ['getPredictionPortfolioSummary', { eventType: 1 }, 'POST', '/v5/alpha/prediction/portfolio-summary', { eventType: 1 }],
    [
      'getPredictionSportsMatchList',
      { eventType: 1, status: 2, startTime: 1780000000000, endTime: 1790000000000, stageCode: 'R16', limit: 10, pageIndex: 1 },
      'POST',
      '/v5/alpha/prediction/sports/match-list',
      { eventType: 1, status: 2, startTime: 1780000000000, endTime: 1790000000000, stageCode: 'R16', limit: 10, pageIndex: 1 },
    ],
    ['getPredictionSportsGroupStageDetail', { eventType: 1, groupName: 'A' }, 'POST', '/v5/alpha/prediction/sports/group-stage-detail', { eventType: 1, groupName: 'A' }],
    ['getPredictionSportsTimelineStages', { eventType: 1 }, 'GET', '/v5/alpha/prediction/sports/timeline-stages', 'eventType=1'],
  ];

  it.each(cases)('%s → %s %s, signed', async (method, params, httpMethod, path, payload) => {
    const calls = mockFetch();
    await (client().alpha as any)[method](params);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(init.method).toBe(httpMethod);
    const h = init.headers as Record<string, string>;
    let signed: string;
    if (httpMethod === 'GET') {
      expect(url).toBe(`https://api.bybit.com${path}${payload ? `?${payload}` : ''}`);
      expect(init.body).toBeUndefined();
      signed = payload as string;
    } else {
      expect(url).toBe(`https://api.bybit.com${path}`);
      expect(JSON.parse(init.body as string)).toEqual(payload);
      signed = init.body as string;
    }
    expect(h['X-BAPI-SIGN']).toBe(createHmac('sha256', 'test-secret').update(`${h['X-BAPI-TIMESTAMP']}k5000${signed}`).digest('hex'));
  });

  it('covers every BybitAlphaApi method', () => {
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(client().alpha)).filter((m) => !['constructor', 'post', 'get'].includes(m));
    expect(methods.sort()).toEqual(cases.map((c) => c[0]).sort());
  });

  it('rejects invalid params before sending', async () => {
    const calls = mockFetch();
    const a = client().alpha;
    await expect(a.getBizTokenPriceList({ tokenAddressInfo: Array.from({ length: 21 }, () => tok) })).rejects.toThrow(/1-20/);
    await expect(a.getPredictionOrderBook({ tokenIds: [] })).rejects.toThrow(/1-20/);
    await expect(a.getTradeOrderList({ limit: 101, pageIndex: 1 })).rejects.toThrow(/1-100/);
    await expect(a.purchase({ ...exec, quoteData: '' })).rejects.toThrow(/quoteData/);
    await expect(a.getPredictionEventDetail({})).rejects.toThrow(/eventId or slug/);
    await expect(a.getPredictionOrderEstimate({ tokenId: 'a', side: 1, eventId: 'e', amount: '1', orderType: 1 })).rejects.toThrow(/payTokenCode/);
    await expect(a.predictionSell({ tokenId: 'a', size: '', orderType: 1, slippage: '0.05', eventId: 'e' })).rejects.toThrow(/size/);
    expect(calls).toHaveLength(0);
  });
});

describe('bybit alpha CLI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parsers', () => {
    expect(parseTradeType('redeem')).toBe(2);
    expect(parseQuoteMode('success-rate')).toBe(2);
    expect(parsePredictionSide('no')).toBe(2);
    expect(() => parsePredictionSide('long')).toThrow(/must be one of/);
    expect(parseTradeOrderStatuses('processing,3')).toEqual([1, 3]);
    expect(parseTokenRefs('eth:0xAbC,SOL:So1')).toEqual([
      { chainCode: 'ETH', tokenAddress: '0xAbC' },
      { chainCode: 'SOL', tokenAddress: 'So1' },
    ]);
    expect(() => parseTokenRefs('0xabc')).toThrow(/CHAIN:ADDRESS/);
  });

  it('builders', () => {
    expect(buildTradeQuote({ type: 2, from: 'DEX_1', amount: '5', to: 'CEX_1' })).toEqual({ tradeType: 2, fromTokenCode: 'DEX_1', fromTokenAmount: '5', toTokenCode: 'CEX_1' });
    const quote = { ...exec, slippage: '0.004', quoteMode: 1, toTokenAmount: '1', expireTime: 1 };
    // quote fields fill the body, the user's tolerance wins over the quote's estimated slippage, flags win over the quote
    expect(buildTradeExecute({ quote, slippage: '0.02', gas: '0.001' })).toEqual({ ...exec, slippage: '0.02', quoteMode: 1, gas: '0.001' });
    expect(() => buildTradeExecute({ slippage: '0.01', from: 'CEX_1' })).toThrow(/--amount, --to, --quote-data, --gas, --quote-mode, --correcting-code/);
    expect(() => buildTradeExecute({ slippage: '0.01', quote: [] })).toThrow(/--quote/);
    expect(buildTradeOrderList({})).toEqual({ limit: 20, pageIndex: 1 });
    expect(buildPredictionEstimate({ tokenId: 'a', side: 1, eventId: 'e', amount: '10' })).toEqual({ tokenId: 'a', side: 1, eventId: 'e', amount: '10', orderType: 1, payTokenCode: 'USDC' });
    expect(buildPredictionEstimate({ tokenId: 'a', side: 2, eventId: 'e', amount: '3' })).toEqual({ tokenId: 'a', side: 2, eventId: 'e', amount: '3', orderType: 1 });
    expect(buildPredictionBuy({ tokenId: 'a', eventId: 'e', amount: '10', slippage: '0.05' })).toEqual({ tokenId: 'a', amount: '10', payTokenCode: 'USDC', orderType: 1, slippage: '0.05', eventId: 'e' });
    expect(buildPredictionSell({ tokenId: 'a', eventId: 'e', size: '3', slippage: '0.05' })).toEqual({ tokenId: 'a', size: '3', orderType: 1, slippage: '0.05', eventId: 'e' });
  });

  it('write commands preview the exact body without sending', async () => {
    const calls = mockFetch();
    const q = JSON.stringify({ ...exec, slippage: '0.004' });
    expect((await dryRun(['trade', 'purchase', '--slippage', '0.01', '--quote', q])).request).toEqual(exec);
    const r = await dryRun([
      'trade', 'redeem', '--slippage', '0.01', '--from', 'DEX_123', '--amount', '5', '--to', 'CEX_1', '--quote-data', 'qd', '--gas', '0.1', '--quote-mode', 'price', '--correcting-code', 'cc',
    ]);
    expect(r).toMatchObject({ dryRun: true, action: 'alpha.trade.redeem' });
    expect(r.request).toEqual({ fromTokenCode: 'DEX_123', fromTokenAmount: '5', toTokenCode: 'CEX_1', slippage: '0.01', quoteData: 'qd', gas: '0.1', quoteMode: 1, correctingCode: 'cc' });
    expect((await dryRun(['prediction', 'buy', '--token-id', 't', '--event-id', 'e', '--amount', '25', '--slippage', '0.05'])).request).toEqual({
      tokenId: 't',
      amount: '25',
      payTokenCode: 'USDC',
      orderType: 1,
      slippage: '0.05',
      eventId: 'e',
    });
    expect((await dryRun(['prediction', 'sell', '--token-id', 't', '--event-id', 'e', '-q', '4', '--slippage', '0.05', '--to-token', 'USDC'])).request).toEqual({
      tokenId: 't',
      size: '4',
      orderType: 1,
      slippage: '0.05',
      eventId: 'e',
      toTokenCode: 'USDC',
    });
    expect(calls).toHaveLength(0);
  });
});
