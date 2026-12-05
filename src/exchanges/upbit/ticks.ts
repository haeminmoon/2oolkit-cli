import Decimal from 'decimal.js';

/**
 * Upbit order price units (tick sizes) from the published market policies:
 *   https://docs.upbit.com/kr/docs/krw-market-info · btc-market-info · usdt-market-info
 * The authoritative per-pair value is `tick_size` from `getOrderbookInstruments()` (some pairs, e.g.
 * KRW-USDT/KRW-USDC, have exceptions); use these helpers when an offline estimate is enough.
 */

const KRW_TICKS: Array<[string, string]> = [
  ['1000000', '1000'],
  ['500000', '500'],
  ['100000', '100'],
  ['50000', '50'],
  ['10000', '10'],
  ['5000', '5'],
  ['100', '1'],
  ['10', '0.1'],
  ['1', '0.01'],
  ['0.1', '0.001'],
  ['0.01', '0.0001'],
  ['0.001', '0.00001'],
  ['0.0001', '0.000001'],
  ['0.00001', '0.0000001'],
];

const USDT_TICKS: Array<[string, string]> = [
  ['10', '0.01'],
  ['1', '0.001'],
  ['0.1', '0.0001'],
  ['0.01', '0.00001'],
  ['0.001', '0.000001'],
  ['0.0001', '0.0000001'],
];

/** Minimum order total per quote currency (same pages). */
export const UPBIT_MIN_ORDER_TOTAL: Record<'KRW' | 'BTC' | 'USDT', string> = { KRW: '5000', BTC: '0.00005', USDT: '0.5' };

/** Tick size for a price in the given quote market (KRW, BTC, USDT). Returns a decimal string. */
export function upbitTickSize(price: string | number, quote: string = 'KRW'): string {
  const p = new Decimal(price);
  const q = quote.toUpperCase();
  if (q === 'BTC') return '0.00000001';
  const table = q === 'USDT' ? USDT_TICKS : q === 'KRW' ? KRW_TICKS : undefined;
  if (!table) throw new Error(`upbit: no tick table for quote currency ${quote}`);
  for (const [floor, tick] of table) if (p.gte(floor)) return tick;
  return '0.00000001';
}

/** Round a price to a tick multiple. `down` for bids you don't want to overpay, `up` for asks. */
export function roundToTick(price: string | number, tick: string | number, mode: 'down' | 'up' | 'nearest' = 'down'): string {
  const p = new Decimal(price);
  const t = new Decimal(tick);
  const rounding = mode === 'down' ? Decimal.ROUND_FLOOR : mode === 'up' ? Decimal.ROUND_CEIL : Decimal.ROUND_HALF_UP;
  return p.div(t).toDecimalPlaces(0, rounding).mul(t).toFixed(Math.max(0, t.decimalPlaces()));
}

/** Round to the market's tick using the published table (see upbitTickSize). */
export function roundUpbitPrice(price: string | number, quote: string = 'KRW', mode: 'down' | 'up' | 'nearest' = 'down'): string {
  return roundToTick(price, upbitTickSize(price, quote), mode);
}
