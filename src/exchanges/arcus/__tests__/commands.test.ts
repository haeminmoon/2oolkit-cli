import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchange } from '..';
import { describeKey } from '../commands/apikey';
import { buildEntryTpsl, buildModifyParams, buildPlaceOrder, buildTpslLegs, normalizeOrderJson, scheduleDeadlineUs, toTif, toTpslType, wsOutcome } from '../commands/order';
import { buildCloseOrder } from '../commands/position';
import { ndjsonLine } from '../commands/stream';
import { unitsToQuantums, usdToQuantums } from '../commands/wallet';
import { summarizeMarkets } from '../commands/market';
import { effectiveMarginFraction, floorSizeToStep, marketProtectivePrice, roundPriceToTick, tickForPrice, triggerProtectivePrice } from '../margin';
import { buildGetMessage, buildSubscribeMessage, buildUnsubscribeMessage } from '../ws';
import type { ArcusMarketInfo } from '../types';

const BTC = { tickSize: '0.1', tickTiers: [{ upToPrice: '500000', tick: '0.1' }, { upToPrice: '1000000', tick: '0.2' }, { tick: '5' }] };

describe('arcus order flag builders', () => {
  it('maps limit flags to client params', () => {
    expect(buildPlaceOrder({ symbol: 'BTC-USD', side: 'buy', type: 'limit', qty: '0.001', price: '45000.5', tif: 'post-only', clientId: 'Bid-1', reduceOnly: true, goodTil: 1800000000000 })).toEqual({
      market: 'BTC-USD',
      side: 'BUY',
      type: 'LIMIT',
      quantity: '0.001',
      price: '45000.5',
      timeInForce: 'ALO',
      reduceOnly: true,
      clientId: 'Bid-1',
      goodTilTimeUs: '1800000000000000',
    });
  });

  it('requires a price and a trigger for trigger orders', () => {
    expect(() => buildPlaceOrder({ symbol: 'BTC-USD', side: 'buy', type: 'limit', qty: '1' })).toThrow(/--price/);
    expect(() => buildPlaceOrder({ symbol: 'BTC-USD', side: 'buy', type: 'market', qty: '1', price: '1', tpslType: 'stop-loss' })).toThrow(/--trigger-price/);
    expect(buildPlaceOrder({ symbol: 'BTC-USD', side: 'buy', type: 'market', qty: '1', price: '61000', tpslType: 'sl', triggerPrice: '60000' })).toMatchObject({ tpslType: 'STOP_LOSS', stopPrice: '60000' });
    // --position-tpsl / --parent-order-id map to isPositionTPSL / parentOrderId (docs: both require tpslType).
    expect(
      buildPlaceOrder({ symbol: 'BTC-USD', side: 'sell', type: 'limit', qty: '0.01', price: '70000', tpslType: 'tp', triggerPrice: '69000', reduceOnly: true, parentOrderId: 'abc123', positionTpsl: true }),
    ).toMatchObject({ tpslType: 'TAKE_PROFIT', stopPrice: '69000', parentOrderId: 'abc123', isPositionTPSL: true, reduceOnly: true });
  });

  it('normalizes TIF and TPSL aliases', () => {
    expect(toTif('gtc')).toBe('GTT');
    expect(toTif('ioc')).toBe('IOC');
    expect(toTpslType('take-profit')).toBe('TAKE_PROFIT');
    expect(() => toTif('day')).toThrow();
  });

  it('builds TP/SL legs with protective prices within the 10% trigger band', () => {
    const legs = buildTpslLegs({ symbol: 'BTC-USD', side: 'SELL', qty: '0', tp: '70000', sl: '55000', slLimit: '54900' }, BTC);
    expect(legs).toEqual([
      { market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '0', price: '66500', timeInForce: 'IOC', reduceOnly: true, tpslType: 'TAKE_PROFIT', stopPrice: '70000' },
      { market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '0', price: '54900', timeInForce: 'GTT', reduceOnly: true, tpslType: 'STOP_LOSS', stopPrice: '55000' },
    ]);
  });

  it('bundles an entry with opposite-side children (entryTpsl)', () => {
    const entry = buildPlaceOrder({ symbol: 'BTC-USD', side: 'buy', type: 'limit', qty: '0.1', price: '60000' });
    const batch = buildEntryTpsl(entry, { tp: '70000', sl: '55000' }, BTC);
    expect(batch.grouping).toBe('entryTpsl');
    expect(batch.orders).toHaveLength(3);
    expect(batch.orders.slice(1).every((o) => o.side === 'SELL' && o.quantity === '0.1' && o.reduceOnly)).toBe(true);
  });

  it('normalizes JSON batch items (aliases, lowercase enums)', () => {
    expect(normalizeOrderJson({ symbol: 'ETH-USD', side: 'sell', type: 'limit', qty: '1', price: '2000', tif: 'alo', clientId: 'a' }, { accountIndex: 3 })).toEqual({
      market: 'ETH-USD',
      side: 'SELL',
      type: 'LIMIT',
      quantity: '1',
      price: '2000',
      timeInForce: 'ALO',
      clientId: 'a',
      accountIndex: 3,
    });
    expect(() => normalizeOrderJson({ market: 'ETH-USD', side: 'buy', quantity: '1' })).toThrow(/price/);
  });

  it('fills modify echo fields from the resting order (GTC → GTT, absent reduceOnly → false)', () => {
    const resting = { marketDisplayName: 'QQQ-USD', price: '657.58', originalSize: '53.5', side: 'BUY' as const, timeInForce: 'GTC' as const, goodTilTime: '1799834587549303' };
    expect(buildModifyParams({ orderId: 'dd20', price: '657.6' }, resting)).toEqual({
      market: 'QQQ-USD',
      orderId: 'dd20',
      quantity: '53.5',
      price: '657.6',
      side: 'BUY',
      timeInForce: 'GTT',
      reduceOnly: false,
      goodTilTimeUs: '1799834587549303',
    });
    expect(() => buildModifyParams({ orderId: 'x' }, resting)).toThrow(/nothing to modify/);
    expect(() => buildModifyParams({ orderId: 'x', price: '1' })).toThrow(/modify needs/);
  });

  it('computes dead-man deadlines in µs within 5 s – 5 min', () => {
    expect(scheduleDeadlineUs({ in: 60 }, 1_000_000)).toBe(1_060_000_000);
    expect(scheduleDeadlineUs({ disarm: true })).toBeUndefined();
    expect(() => scheduleDeadlineUs({ in: 2 })).toThrow(/5 s/);
    expect(() => scheduleDeadlineUs({ in: 60, disarm: true })).toThrow(/exactly one/);
  });

  it('builds a reduce-only close for longs and shorts', () => {
    expect(buildCloseOrder({ marketDisplayName: 'BTC-USD', size: '-0.25', side: 'SHORT' }, '51000')).toEqual({
      market: 'BTC-USD',
      side: 'BUY',
      type: 'MARKET',
      quantity: '0.25',
      price: '51000',
      timeInForce: 'IOC',
      reduceOnly: true,
    });
    expect(() => buildCloseOrder({ marketDisplayName: 'BTC-USD', size: '0.1', side: 'LONG' }, '1', '0.2')).toThrow(/exceeds/);
  });
});

describe('arcus wallet amounts', () => {
  it('converts USD to quote quantums (1e9) and asset units to base quantums', () => {
    expect(usdToQuantums('12.5')).toBe('12500000000');
    expect(() => usdToQuantums('0.0000000001')).toThrow();
    expect(unitsToQuantums('7', '0.0000001')).toBe('70000000');
    expect(() => unitsToQuantums('0.00000001', '0.0000001')).toThrow();
  });
});

describe('arcus margin helpers', () => {
  it('resolves tick tiers and snaps prices onto them', () => {
    expect(tickForPrice(BTC, '499999')).toBe('0.1');
    expect(tickForPrice(BTC, '500000')).toBe('0.2');
    expect(tickForPrice(BTC, '2000000')).toBe('5');
    expect(roundPriceToTick(BTC, '600000.3', 'floor')).toBe('600000.2');
    expect(roundPriceToTick(BTC, '60000.04', 'ceil')).toBe('60000.1');
    expect(floorSizeToStep({ stepSize: '0.00000001' }, '0.123456789')).toBe('0.12345678');
  });

  it('effective IMF = max(1/leverage, IMF, off-hours IMF) (QQQ case)', () => {
    expect(effectiveMarginFraction(25, '0.04', '0.06')).toBe('0.06');
    expect(effectiveMarginFraction(5, '0.04', '0.06')).toBe('0.2');
    expect(effectiveMarginFraction(10, 'bad', null)).toBe('0.1');
  });

  it('clamps market protective prices to mark ±9%', () => {
    expect(marketProtectivePrice({ market: BTC, side: 'BUY', markPrice: '50000', bestAsk: '50010', slippagePct: 1 })).toBe('50510.1');
    // a dislocated ask far above mark gets clamped to mark × 1.09
    expect(marketProtectivePrice({ market: BTC, side: 'BUY', markPrice: '50000', bestAsk: '60000', slippagePct: 5 })).toBe('54500');
    expect(marketProtectivePrice({ market: BTC, side: 'SELL', markPrice: '50000', bestBid: '49990' })).toBe('49490.1');
    expect(() => marketProtectivePrice({ market: BTC, side: 'SELL', markPrice: '0' })).toThrow(/mark price/);
    expect(triggerProtectivePrice({ market: BTC, side: 'BUY', stopPrice: '56000' })).toBe('58800');
  });
});

describe('arcus misc', () => {
  it('WS message builders drop undefined fields', () => {
    expect(buildSubscribeMessage('l2Orderbook', 'BTC-USD', { nLevels: 20, sigFigs: undefined })).toEqual({ type: 'subscribe', channel: 'l2Orderbook', id: 'BTC-USD', nLevels: 20 });
    expect(buildUnsubscribeMessage('orders', '0xabc', { accountIndex: 1, market: 'BTC-USD' })).toEqual({ type: 'unsubscribe', channel: 'orders', id: '0xabc', accountIndex: 1, market: 'BTC-USD' });
    expect(buildGetMessage(2, 'l2orderbook', { market: 'BTC-USD' })).toEqual({ type: 'get', id: 2, request: { type: 'l2orderbook', payload: { market: 'BTC-USD' } } });
  });

  it('NDJSON keeps raw text (int64 ns stays exact)', () => {
    expect(ndjsonLine('{"epoch":1796378553010632588}\n')).toBe('{"epoch":1796378553010632588}');
  });

  it('describes key registration problems', () => {
    expect(describeKey(undefined, 0).registered).toBe(false);
    const entry = { apiKey: 'a', address: 'b', accountIndex: 1, status: 'ACTIVE', validUntil: 2_000_000_000_000, createdAt: 1 };
    expect(describeKey(entry, 0, 1_900_000_000_000).problem).toMatch(/cannot trade index 0/);
    expect(describeKey({ ...entry, allSubaccounts: true, accountIndex: undefined }, 4, 1_999_900_000_000).problem).toMatch(/expires/);
  });

  it('summarizes markets for table output', () => {
    const m = { marketDisplayName: 'BTC-USD', marketId: 1, status: 'ONLINE', baseAsset: 'BTC', quoteAsset: 'USD', tickSize: '0.1', stepSize: '1e-8', initialMarginFraction: '0.025' } as ArcusMarketInfo;
    expect(summarizeMarkets([m])[0]).toMatchObject({ market: 'BTC-USD', id: 1, maxLev: 40 });
  });
});

describe('arcus CLI dry runs (no network, no credentials)', () => {
  let out: string[];
  beforeEach(() => {
    out = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
    process.env.TOOLKIT_HOME = '/nonexistent-2oolkit-test-home';
  });
  afterEach(() => vi.restoreAllMocks());

  async function run(...args: string[]) {
    const program = new Command('2oolkit').exitOverride();
    exchange.register(program.command('arcus'));
    await program.parseAsync(['node', '2oolkit', 'arcus', ...args]);
    return out.join('\n');
  }

  it('order create prints the request and sends nothing without --yes', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const text = await run('order', 'create', '-s', 'BTC-USD', '--side', 'sell', '-q', '0.5', '-p', '70000', '--reduce-only', '--json');
    const preview = JSON.parse(text);
    expect(preview).toMatchObject({ dryRun: true, action: 'order.place', request: { market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '0.5', price: '70000', reduceOnly: true } });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('affiliate writes preview the request (code upper-cased) and send nothing', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const create = JSON.parse(await run('affiliate', 'create-code', 'my_code', '--kickback-bps', '1000', '--json'));
    expect(create).toMatchObject({ dryRun: true, action: 'affiliate.createCode', request: { code: 'MY_CODE', kickbackBps: 1000 } });
    out = [];
    const redeem = JSON.parse(await run('affiliate', 'redeem-invite', 'AB12CD', '--json'));
    expect(redeem).toMatchObject({ action: 'affiliate.redeemInvite', request: { inviteCode: 'AB12CD' } });
    out = [];
    const claim = JSON.parse(await run('affiliate', 'claim-commission', '--cutoff-fill-id', '9', '--json'));
    expect(claim).toMatchObject({ action: 'affiliate.claim', request: { cutoffFillId: 9 } });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('order modify reads the resting order (public GET, no auth header) and echoes its immutable fields', async () => {
    process.env.ARCUS_ADDRESS = '0x1111111111111111111111111111111111111111';
    const seen: Array<{ url: string; method: string; headers?: Record<string, string> }> = [];
    vi.stubGlobal('fetch', async (url: string, init: { method: string; headers?: Record<string, string> }) => {
      seen.push({ url, method: init.method, headers: init.headers });
      const body = { orderId: '12345', marketDisplayName: 'BTC-USD', side: 'BUY', price: '40000', originalSize: '0.001', timeInForce: 'GTC', goodTilTime: '4102444800000000', reduceOnly: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const preview = JSON.parse(await run('order', 'modify', '12345', '-p', '41000', '--json'));
      expect(preview.request).toEqual({ market: 'BTC-USD', orderId: '12345', quantity: '0.001', price: '41000', side: 'BUY', timeInForce: 'GTT', reduceOnly: false, goodTilTimeUs: '4102444800000000' });
      expect(seen).toHaveLength(1);
      expect(seen[0].url).toBe('https://api.arcus.xyz/v1/order/12345?address=0x1111111111111111111111111111111111111111&accountIndex=0');
      expect(seen[0].headers?.['X-API-Key']).toBeUndefined();
    } finally {
      delete process.env.ARCUS_ADDRESS;
      vi.unstubAllGlobals();
    }
  });

  it('order cancel by client id needs the market', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await run('order', 'cancel', '--client-id', 'abc', '--json');
    expect(errSpy.mock.calls.flat().join(' ')).toMatch(/needs -s/);
    process.exitCode = 0;
  });

  it('position set-leverage and order cancel-all previews', async () => {
    const lev = JSON.parse(await run('position', 'set-leverage', 'ETH-USD', '5', '--cross', '--account-index', '3', '--json'));
    expect(lev.request).toEqual({ market: 'ETH-USD', leverage: 5, isolated: false, accountIndex: 3 });
    out = [];
    const all = JSON.parse(await run('order', 'cancel-all', '-s', 'BTC-USD', '--json'));
    expect(all).toMatchObject({ action: 'order.cancelAll', request: { market: 'BTC-USD' } });
  });
});

describe('arcus --ws: what the WebSocket order API answered', () => {
  it('a refusal is an error with the exchange’s own reason, never a result that reads like a placed order', () => {
    const done = { method: 'post', id: 1, status: 200, result: { orderId: 'o-1' } };
    const accepted = { method: 'post', id: 2, status: 202, result: { orderId: 'o-2' } };
    expect(wsOutcome(done)).toBe(done);
    expect(wsOutcome(accepted)).toBe(accepted);
    const refused = { method: 'post', id: 3, status: 422, error: { type: 'INSUFFICIENT_MARGIN', message: 'not enough margin for this order' } };
    expect(() => wsOutcome(refused)).toThrow(/not enough margin for this order/);
    try {
      wsOutcome(refused);
    } catch (err) {
      expect(err).toMatchObject({ exchange: 'arcus', code: 'INSUFFICIENT_MARGIN', status: 422, data: refused });
    }
    expect(() => wsOutcome({ method: 'post', id: 4, status: 503 })).toThrow(/the WebSocket order API answered 503/);
  });
});
