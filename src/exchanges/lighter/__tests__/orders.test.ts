import { describe, expect, it } from 'vitest';
import {
  buildOcoGroup,
  buildOrderParams,
  buildTpSlGroup,
  describeOrder,
  fromScaledInt,
  leverageToMarginFraction,
  marketMeta,
  toScaledInt,
  worstPrice,
  type LighterMarketMeta,
} from '../orders';
import { generateLighterApiKey, LighterSigner } from '../signing';
import type { LighterMarketDetail } from '../types';

const NOW = 1_796_000_000_000;
const ETH: LighterMarketMeta = {
  marketId: 0,
  symbol: 'ETH',
  marketType: 'perp',
  status: 'active',
  sizeDecimals: 4,
  priceDecimals: 2,
  minBaseAmount: '0.0020',
  minQuoteAmount: '10.000000',
  maxLeverage: 50,
};
// every built order must also pass the signer's own Validate port
const signer = new LighterSigner({ privateKey: generateLighterApiKey().privateKey, chainId: 304, accountIndex: 1234, apiKeyIndex: 4 });

describe('units', () => {
  it('scales decimals exactly and rejects extra precision in strict mode', () => {
    expect(toScaledInt('0.01', 4)).toBe(100n);
    expect(toScaledInt('3100', 2)).toBe(310000n);
    expect(() => toScaledInt('3100.123', 2, 'strict', 'price')).toThrow(/more than 2 decimals/);
    expect(toScaledInt('3100.125', 2, 'round')).toBe(310013n);
    expect(toScaledInt('0.00019', 4, 'floor')).toBe(1n);
    expect(toScaledInt('3100.121', 2, 'ceil')).toBe(310013n);
    expect(() => toScaledInt('-1', 2)).toThrow(/non-negative/);
    // no float error: 0.1 + 0.2 style values stay exact
    expect(toScaledInt('0.3', 1)).toBe(3n);
    expect(fromScaledInt(310000n, 2)).toBe('3100.00');
  });

  it('derives market meta and max leverage from orderBookDetails', () => {
    const d = { symbol: 'BTC', market_id: 1, market_type: 'perp', status: 'active', size_decimals: 5, price_decimals: 1, min_base_amount: '0.0002', min_quote_amount: '10', min_initial_margin_fraction: 200 } as unknown as LighterMarketDetail;
    expect(marketMeta(d)).toMatchObject({ marketId: 1, sizeDecimals: 5, priceDecimals: 1, maxLeverage: 50 });
  });

  it('leverage → initial margin fraction (floor of 10000/leverage)', () => {
    expect(leverageToMarginFraction('10')).toBe(1000);
    expect(leverageToMarginFraction('3')).toBe(3333);
    expect(() => leverageToMarginFraction('0.5')).toThrow(/>= 1/);
  });

  it('worst price rounds against the taker', () => {
    expect(worstPrice(ETH, 'buy', '3000.01', '1')).toBe(303002n); // 3030.0101 → ceil → 3030.02
    expect(worstPrice(ETH, 'sell', '3000.01', '1')).toBe(297000n); // 2970.0099 → floor
    expect(() => worstPrice(ETH, 'buy', '3000', '100')).toThrow(/slippage/);
  });
});

describe('buildOrderParams', () => {
  const sign = (p: ReturnType<typeof buildOrderParams>) => signer.signCreateOrder(p, { nonce: 1, expiredAt: NOW + 600_000 });

  it('limit gtt: price, 28-day default expiry, minimums checked', () => {
    const p = buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.05', price: '2900', clientOrderIndex: 7 }, NOW);
    expect(p).toMatchObject({ marketIndex: 0, clientOrderIndex: 7, baseAmount: 500n, price: 290000n, isAsk: false, type: 0, timeInForce: 1, triggerPrice: 0 });
    expect(p.orderExpiry).toBe(NOW + 28 * 86_400_000);
    expect(() => sign(p)).not.toThrow();
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.001', price: '2900' }, NOW)).toThrow(/below the minimum 0.0020/);
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.003', price: '3000' }, NOW)).toThrow(/order value 9.00/);
  });

  it('limit post-only / ioc', () => {
    const po = buildOrderParams(ETH, { side: 'sell', type: 'limit', tif: 'post-only', size: '0.05', price: '3100' }, NOW);
    expect(po).toMatchObject({ isAsk: true, timeInForce: 2 });
    const ioc = buildOrderParams(ETH, { side: 'sell', type: 'limit', tif: 'ioc', size: '0.001', price: '3100' }, NOW);
    expect(ioc).toMatchObject({ timeInForce: 0, orderExpiry: 0 }); // IOC skips minimum check (taker)
    expect(() => sign(po)).not.toThrow();
    expect(() => sign(ioc)).not.toThrow();
  });

  it('market: IOC, expiry 0, worst price from refPrice and slippage (default 1%)', () => {
    const p = buildOrderParams(ETH, { side: 'buy', type: 'market', size: '0.05', refPrice: '3000' }, NOW);
    expect(p).toMatchObject({ type: 1, timeInForce: 0, orderExpiry: 0, price: 303000n });
    expect(() => sign(p)).not.toThrow();
    expect(buildOrderParams(ETH, { side: 'sell', type: 'market', size: '0.05', price: '2950' }, NOW).price).toBe(295000n);
    expect(() => buildOrderParams(ETH, { side: 'sell', type: 'market', size: '0.05' }, NOW)).toThrow(/worst price/);
    expect(() => buildOrderParams(ETH, { side: 'sell', type: 'market', size: '0.05', price: '1', tif: 'gtt' }, NOW)).toThrow(/IOC/);
  });

  it('stop-loss / take-profit market: trigger + worst price (default 3%), expiry required', () => {
    const sl = buildOrderParams(ETH, { side: 'sell', type: 'stop-loss', size: '0', reduceOnly: true, triggerPrice: '2800' }, NOW);
    expect(sl).toMatchObject({ type: 2, timeInForce: 0, baseAmount: 0n, triggerPrice: 280000n, price: 271600n, reduceOnly: true });
    expect(() => sign(sl)).not.toThrow();
    const tp = buildOrderParams(ETH, { side: 'buy', type: 'take-profit', size: '0.1', triggerPrice: '2500', price: '2510' }, NOW);
    expect(tp).toMatchObject({ type: 4, price: 251000n, triggerPrice: 250000n });
    expect(() => buildOrderParams(ETH, { side: 'sell', type: 'stop-loss', size: '0', triggerPrice: '2800' }, NOW)).toThrow(/rounds to 0/);
    expect(() => buildOrderParams(ETH, { side: 'sell', type: 'stop-loss', size: '1' }, NOW)).toThrow(/--trigger-price/);
  });

  it('stop-loss-limit / take-profit-limit rest on the book', () => {
    const p = buildOrderParams(ETH, { side: 'sell', type: 'take-profit-limit', size: '0.1', triggerPrice: '3500', price: '3490' }, NOW);
    expect(p).toMatchObject({ type: 5, timeInForce: 1, price: 349000n, triggerPrice: 350000n });
    expect(() => sign(p)).not.toThrow();
    expect(() => buildOrderParams(ETH, { side: 'sell', type: 'take-profit-limit', size: '0.1', triggerPrice: '3500', price: '3490', tif: 'ioc' }, NOW)).toThrow(/gtt or post-only/);
  });

  it('twap: GTT, worst price, end time ≤ 24 h', () => {
    const p = buildOrderParams(ETH, { side: 'buy', type: 'twap', size: '1', price: '3100', expiry: NOW + 3_600_000 }, NOW);
    expect(p).toMatchObject({ type: 6, timeInForce: 1, orderExpiry: NOW + 3_600_000 });
    expect(() => sign(p)).not.toThrow();
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'twap', size: '1', price: '3100', expiry: NOW + 2 * 86_400_000 }, NOW)).toThrow(/24 hours/);
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'twap', size: '1', price: '3100' }, NOW)).toThrow(/TWAP end time/);
  });

  it('expiry bounds and rounding mode', () => {
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.05', price: '2900', expiry: NOW + 60_000 }, NOW)).toThrow(/5 minutes/);
    expect(() => buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.05', price: '2900.555' }, NOW)).toThrow(/--round/);
    expect(buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.05009', price: '2900.555', rounding: 'round' }, NOW)).toMatchObject({ baseAmount: 500n, price: 290056n });
  });

  it('describes an order for previews', () => {
    const d = describeOrder(ETH, buildOrderParams(ETH, { side: 'buy', type: 'limit', size: '0.05', price: '2900', clientOrderIndex: 9 }, NOW));
    expect(d).toMatchObject({ market: 'ETH (0)', side: 'buy', type: 'limit', tif: 'gtt', size: '0.0500', price: '2900.00', signed: { BaseAmount: '500', Price: '290000', ClientOrderIndex: '9' } });
  });
});

describe('grouped orders', () => {
  it('OTOCO: market entry + TP + SL children (reduce-only, size 0, opposite side, shared expiry) passes the signer checks', () => {
    const g = buildTpSlGroup(ETH, { side: 'buy', size: '0.1', refPrice: '3000', takeProfit: '3300', stopLoss: '2800', clientOrderIndexes: [1, 2, 3] }, NOW);
    expect(g.groupingType).toBe(3);
    expect(g.orders.map((o) => [o.type, o.isAsk, String(o.baseAmount), o.reduceOnly])).toEqual([
      [1, false, '1000', false],
      [4, true, '0', true],
      [2, true, '0', true],
    ]);
    expect(g.orders[1].orderExpiry).toBe(g.orders[2].orderExpiry);
    expect(() => signer.signCreateGroupedOrders(g.groupingType, g.orders, { nonce: 1, expiredAt: NOW + 600_000 })).not.toThrow();
  });

  it('OTO with a limit entry shares the expiry with its child', () => {
    const g = buildTpSlGroup(ETH, { side: 'sell', size: '0.1', price: '3100', stopLoss: '3300', stopLossLimit: '3310' }, NOW);
    expect(g.groupingType).toBe(1);
    expect(g.orders[0].orderExpiry).toBe(g.orders[1].orderExpiry);
    expect(g.orders[1]).toMatchObject({ type: 3, isAsk: false, price: 331000n });
    expect(() => signer.signCreateGroupedOrders(g.groupingType, g.orders, { nonce: 1, expiredAt: NOW + 600_000 })).not.toThrow();
    expect(() => buildTpSlGroup(ETH, { side: 'sell', size: '0.1', price: '3100' }, NOW)).toThrow(/--tp and\/or --sl/);
  });

  it('OCO: TP + SL, same side and size, reduce-only', () => {
    const g = buildOcoGroup(ETH, { side: 'sell', size: '0.1', takeProfit: '3500', stopLoss: '2800', clientOrderIndexes: [11, 12] }, NOW);
    expect(g.groupingType).toBe(2);
    expect(g.orders.every((o) => o.isAsk && o.reduceOnly && o.baseAmount === 1000n)).toBe(true);
    expect(() => signer.signCreateGroupedOrders(g.groupingType, g.orders, { nonce: 1, expiredAt: NOW + 600_000 })).not.toThrow();
  });
});
