import Decimal from 'decimal.js';

/**
 * Bithumb KRW-market price units (tick sizes).
 * The official API docs do not publish this table; it is the table used in production for order pricing.
 * A wrong tick is rejected by the exchange with `invalid_price` / `invalid_price_bid|ask`, never silently rounded.
 * For BTC-quoted pairs use `market.bid.price_unit` from `getOrderChance()`.
 */
const KRW_TICKS: Array<[string, string]> = [
  ['1000000', '1000'],
  ['500000', '500'],
  ['100000', '100'],
  ['50000', '50'],
  ['10000', '10'],
  ['5000', '5'],
  ['100', '1'],
  ['10', '0.01'],
  ['1', '0.001'],
];

export function bithumbTickSize(price: string | number): string {
  const p = new Decimal(price);
  for (const [floor, tick] of KRW_TICKS) if (p.gte(floor)) return tick;
  return '0.0001';
}

/** Round a price to a multiple of `tick` (decimal-exact). */
export function roundToTick(price: string | number, tick: string | number, mode: 'down' | 'up' | 'nearest' = 'down'): string {
  const p = new Decimal(price);
  const t = new Decimal(tick);
  const rounding = mode === 'down' ? Decimal.ROUND_FLOOR : mode === 'up' ? Decimal.ROUND_CEIL : Decimal.ROUND_HALF_UP;
  return p.div(t).toDecimalPlaces(0, rounding).mul(t).toFixed(Math.max(0, t.decimalPlaces()));
}

/** Round a KRW price to Bithumb's tick (see bithumbTickSize). */
export function roundBithumbPrice(price: string | number, mode: 'down' | 'up' | 'nearest' = 'down'): string {
  return roundToTick(price, bithumbTickSize(price), mode);
}

/**
 * Price `percent`% away from `price`, rounded to the tick of the resulting price.
 * Decimal-exact (float-based offset pricing could land one tick low).
 */
export function bithumbOffsetPrice(price: string | number, percent: string | number, mode: 'down' | 'up' | 'nearest' = 'down'): string {
  const target = new Decimal(price).mul(new Decimal(percent).div(100).add(1)).toString();
  return roundToTick(target, bithumbTickSize(target), mode);
}
