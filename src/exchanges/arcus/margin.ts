/**
 * Price/size grid and margin helpers, using decimal.js instead of floats.
 */
import Decimal from 'decimal.js';
import { ActionableError } from '../../core/errors';
import type { ArcusMarketInfo, TickTier } from './types';

export type RoundingMode = 'round' | 'floor' | 'ceil';

/**
 * A decimal string, a number, or a decimal.js instance (anything with `toFixed()`). Kept free of decimal.js
 * types so the published ESM and CJS declarations resolve the same way.
 */
export type DecimalInput = string | number | { toFixed(): string };

const dec = (v: DecimalInput): Decimal => new Decimal(typeof v === 'object' ? v.toFixed() : v);

const ROUNDING: Record<RoundingMode, Decimal.Rounding> = {
  round: Decimal.ROUND_HALF_UP,
  floor: Decimal.ROUND_DOWN,
  ceil: Decimal.ROUND_UP,
};

/**
 * Tick that applies at `price` given the market's `tickTiers` (bands are exclusive upper bounds; the
 * top band has no `upToPrice`). Falls back to the top-level tickSize when there are no tiers.
 */
export function tickForPrice(market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>, price: DecimalInput): string {
  const p = dec(price);
  const tiers: TickTier[] = market.tickTiers ?? [];
  let tick = market.tickSize;
  for (const tier of tiers) {
    tick = tier.tick;
    if (tier.upToPrice === undefined || p.lt(tier.upToPrice)) break;
  }
  return tick;
}

/**
 * Snap a price onto the accepted grid for its band. The result is always a multiple of the top-level
 * tickSize too (tier ticks are multiples of it), so it signs cleanly.
 */
export function roundPriceToTick(market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>, price: DecimalInput, mode: RoundingMode = 'round'): string {
  const p = dec(price);
  if (!p.isFinite() || p.lte(0)) throw new ActionableError(`invalid price to round: ${price.toString()}`);
  const tick = tickForPrice(market, p);
  return p.div(tick).toDecimalPlaces(0, ROUNDING[mode]).times(tick).toFixed();
}

/** Floor a size to a multiple of stepSize. */
export function floorSizeToStep(market: Pick<ArcusMarketInfo, 'stepSize'>, size: DecimalInput): string {
  const s = dec(size);
  if (!s.isFinite() || s.lt(0)) throw new ActionableError(`invalid size to floor: ${size.toString()}`);
  return s.div(market.stepSize).toDecimalPlaces(0, Decimal.ROUND_DOWN).times(market.stepSize).toFixed();
}

/** Decimal places implied by a tick/step string (`"0.001"` → 3). */
export function decimalsOf(unit: string): number {
  return new Decimal(unit).decimalPlaces();
}

/**
 * Effective initial margin fraction = max(1/leverage, initialMarginFraction, offHoursInitialMarginFraction).
 *
 * Production observation: stocks/indices raise the margin fraction outside regular trading hours and
 * apply it to positions already open (an index market: 4% in regular hours, 6% off-hours). Size against the
 * maximum of the three regardless of the current session. Missing/invalid fractions are ignored.
 */
export function effectiveMarginFraction(
  leverage: number,
  initialMarginFraction?: string | number | null,
  offHoursInitialMarginFraction?: string | number | null,
): string {
  const frac = (v: string | number | null | undefined): Decimal => {
    if (v === null || v === undefined || v === '') return new Decimal(0);
    try {
      const d = new Decimal(v);
      return d.isFinite() && d.gt(0) && d.lt(1) ? d : new Decimal(0);
    } catch {
      return new Decimal(0);
    }
  };
  const byLeverage = leverage > 0 ? new Decimal(1).div(leverage) : new Decimal(1);
  return Decimal.max(byLeverage, frac(initialMarginFraction), frac(offHoursInitialMarginFraction)).toString();
}

/** Max leverage implied by a market's initial margin fraction (1 / IMF, floored). */
export function maxLeverage(market: Pick<ArcusMarketInfo, 'initialMarginFraction'>): number | undefined {
  if (!market.initialMarginFraction) return undefined;
  const imf = new Decimal(market.initialMarginFraction);
  if (imf.lte(0)) return undefined;
  return new Decimal(1).div(imf).floor().toNumber();
}

/**
 * Protective price for a MARKET order (used by placeMarketOrder). Start from the opposite best level
 * (falling back to mark), apply `slippagePct` (capped at 9%), then clamp to mark ±9% so the server's
 * mark ±10% rule (MarketPriceSlippageToleranceTooHigh) always holds even if BBO drifted from mark — in a
 * dislocated book the order degrades to an unfilled IOC instead of a 400. Rounded away from aggressive.
 */
export function marketProtectivePrice(p: {
  market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>;
  side: 'BUY' | 'SELL';
  markPrice: string | undefined;
  bestBid?: string | null;
  bestAsk?: string | null;
  slippagePct?: string | number;
}): string {
  const mark = new Decimal(p.markPrice || 0);
  if (!mark.isFinite() || mark.lte(0)) {
    throw new ActionableError('no mark price available for this market — refusing to price a MARKET order', 'pass an explicit --price');
  }
  const level = p.side === 'BUY' ? p.bestAsk : p.bestBid;
  let ref = level ? new Decimal(level) : mark;
  if (!ref.isFinite() || ref.lte(0)) ref = mark;
  const slip = Decimal.min(new Decimal(p.slippagePct ?? 1).abs(), 9).div(100);
  let raw = p.side === 'BUY' ? ref.times(slip.plus(1)) : ref.times(new Decimal(1).minus(slip));
  raw = p.side === 'BUY' ? Decimal.min(raw, mark.times('1.09')) : Decimal.max(raw, mark.times('0.91'));
  return roundPriceToTick(p.market, raw, p.side === 'BUY' ? 'floor' : 'ceil');
}

/**
 * Protective execution price for a TPSL MARKET leg: within 10% of the trigger (`stopPrice`), since the mark
 * is ≈ stopPrice when it fires. Sell legs go below the trigger, buy legs above; capped at 9%.
 */
export function triggerProtectivePrice(p: {
  market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>;
  side: 'BUY' | 'SELL';
  stopPrice: string;
  slippagePct?: string | number;
}): string {
  const stop = new Decimal(p.stopPrice);
  const slip = Decimal.min(new Decimal(p.slippagePct ?? 5).abs(), 9).div(100);
  const raw = p.side === 'BUY' ? stop.times(slip.plus(1)) : stop.times(new Decimal(1).minus(slip));
  return roundPriceToTick(p.market, raw, p.side === 'BUY' ? 'floor' : 'ceil');
}
