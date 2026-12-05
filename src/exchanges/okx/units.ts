import Decimal from 'decimal.js';
import type { OkxBar, OkxInstType, OkxInstrument, OkxSide, OkxTradeFee } from './types';

/**
 * Pure helpers for OKX quantities and prices (decimal math only — float division drifts off lotSz multiples
 * and OKX rejects the order with 51121).
 *
 * FUTURES/SWAP/OPTION quantities are contracts; 1 contract = ctVal × ctMult of ctValCcy.
 * SPOT/MARGIN have no ctVal, so one "contract" is one unit of base currency.
 */

type InstrumentLike = Pick<OkxInstrument, 'ctVal' | 'ctMult' | 'lotSz'> & Partial<Pick<OkxInstrument, 'minSz' | 'maxMktSz' | 'maxLmtSz' | 'tickSz' | 'instId' | 'groupId'>>;

function positive(v: string | undefined): boolean {
  if (v === undefined || v === '') return false;
  try {
    return new Decimal(v).gt(0);
  } catch {
    return false;
  }
}

/** Coin amount of one contract (ctVal × ctMult). "1" when the instrument has no ctVal (spot). */
export function getContractValue(instrument: Pick<OkxInstrument, 'ctVal' | 'ctMult'>): string {
  const ctVal = positive(instrument.ctVal) ? instrument.ctVal : '1';
  const ctMult = positive(instrument.ctMult) ? instrument.ctMult : '1';
  return new Decimal(ctVal).times(ctMult).toFixed();
}

/** Contracts → coin amount (exact). */
export function contractsToCoin(instrument: Pick<OkxInstrument, 'ctVal' | 'ctMult'>, sz: string | number): string {
  const n = new Decimal(sz === '' || sz === undefined ? 0 : sz);
  return n.times(getContractValue(instrument)).toFixed();
}

/** Coin amount → contracts, floored to a lotSz multiple. May return "0" when below one lot. */
export function coinToContracts(instrument: Pick<OkxInstrument, 'ctVal' | 'ctMult' | 'lotSz'>, qty: string | number): string {
  let n: Decimal;
  try {
    n = new Decimal(qty);
  } catch {
    throw new Error(`Invalid qty to convert: ${qty}`);
  }
  if (!n.isFinite() || n.isNegative()) throw new Error(`Invalid qty to convert: ${qty}`);
  return n
    .div(getContractValue(instrument))
    .div(instrument.lotSz)
    .toDecimalPlaces(0, Decimal.ROUND_DOWN)
    .times(instrument.lotSz)
    .toFixed();
}

/** Floor a contract size to a lotSz multiple. */
export function floorSzToLot(instrument: Pick<OkxInstrument, 'lotSz'>, sz: string | number): string {
  const n = new Decimal(sz);
  if (!n.isFinite() || n.isNegative()) throw new Error(`Invalid sz to floor: ${sz}`);
  return n.div(instrument.lotSz).toDecimalPlaces(0, Decimal.ROUND_DOWN).times(instrument.lotSz).toFixed();
}

/** Round a price to tickSz. floor/ceil are used to keep a slippage cap on the safe side. */
export function roundPriceToTick(
  instrument: Pick<OkxInstrument, 'tickSz'>,
  price: string | number,
  mode: 'round' | 'floor' | 'ceil' = 'round',
): string {
  const p = new Decimal(price);
  if (!p.isFinite() || p.lte(0)) throw new Error(`Invalid price to round: ${price}`);
  const rounding = mode === 'floor' ? Decimal.ROUND_DOWN : mode === 'ceil' ? Decimal.ROUND_UP : Decimal.ROUND_HALF_UP;
  return p.div(instrument.tickSz).toDecimalPlaces(0, rounding).times(instrument.tickSz).toFixed();
}

/** Order size step in coin (lotSz × contract value). e.g. DOGE-USDT-SWAP lotSz 0.01 × ctVal 1000 = "10". */
export function getQtyStepCoin(instrument: InstrumentLike): string {
  const step = contractsToCoin(instrument, instrument.lotSz);
  if (!positive(step)) throw new Error(`No qty step for ${instrument.instId ?? 'instrument'}`);
  return step;
}

/** Minimum order size in coin. */
export function getMinQtyCoin(instrument: InstrumentLike): string {
  return contractsToCoin(instrument, instrument.minSz ?? '0');
}

/** Max market order size in coin; "0" = no limit published. */
export function getMaxMarketQtyCoin(instrument: InstrumentLike): string {
  return positive(instrument.maxMktSz) ? contractsToCoin(instrument, instrument.maxMktSz!) : '0';
}

/** Max limit order size in coin; "0" = no limit published. */
export function getMaxLimitQtyCoin(instrument: InstrumentLike): string {
  return positive(instrument.maxLmtSz) ? contractsToCoin(instrument, instrument.maxLmtSz!) : '0';
}

/** Decimal places of a step/tick ("0.10" → 1, "1e-8" → 8, "10" → 0). */
export function countDecimals(value: string): number {
  if (!value) return 0;
  try {
    const d = new Decimal(value);
    return d.isFinite() ? d.decimalPlaces() : 0;
  } catch {
    return 0;
  }
}

/**
 * Instrument type from an instId: X-Y = SPOT (or MARGIN — same id), X-Y-SWAP = SWAP, X-Y-YYMMDD = FUTURES,
 * X-Y-YYMMDD-STRIKE-C|P = OPTION; any other id with 4+ parts is an event contract (EVENTS), e.g.
 * BTC-ABOVE-DAILY-261211-1600-54000, BTC-UPDOWN-5MIN-261205-0505-0510, XAU-UPDOWN-DAILY-2612050600-2612080600
 * (formats seen on GET /public/event-contract/markets, live 2026-12-05).
 */
export function instTypeOf(instId: string): OkxInstType {
  const parts = instId.toUpperCase().split('-');
  if (parts.length === 3 && parts[2] === 'SWAP') return 'SWAP';
  if (parts.length === 3) return 'FUTURES';
  if (parts.length === 5 && (parts[4] === 'C' || parts[4] === 'P')) return 'OPTION';
  if (parts.length >= 4) return 'EVENTS';
  return 'SPOT';
}

/** swapInstId('doge') → 'DOGE-USDT-SWAP'. */
export function swapInstId(coin: string, quote = 'USDT'): string {
  return `${coin.toUpperCase()}-${quote.toUpperCase()}-SWAP`;
}

/** Instruments whose sz is in contracts. */
export function isContractInstType(instType: string): boolean {
  return instType === 'SWAP' || instType === 'FUTURES' || instType === 'OPTION';
}

/**
 * long_short_mode posSide: opening follows the order side, closing is the opposite
 * (closing a long = sell with posSide long).
 */
export function hedgePosSide(side: OkxSide, isClose = false): 'long' | 'short' {
  const isLong = isClose ? side === 'sell' : side === 'buy';
  return isLong ? 'long' : 'short';
}

/** Order state is terminal (filled / canceled / mmp_canceled). */
export function isOrderFinal(order: { state: string }): boolean {
  return order.state === 'filled' || order.state === 'canceled' || order.state === 'mmp_canceled';
}

/**
 * Taker fee as a positive fraction (0.0005 = 0.05%) for an instrument, or null.
 * Looks up the instrument's groupId in feeGroup, falling back to takerU.
 */
export function takerFeeRateOf(fee: Pick<OkxTradeFee, 'feeGroup' | 'takerU'>, instrument: Pick<OkxInstrument, 'groupId'>): number | null {
  const group = (fee?.feeGroup ?? []).find((g) => g.groupId === instrument.groupId);
  const raw = group?.taker ?? (fee?.takerU || '');
  if (raw === '' || raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.abs(n) : null;
}

/** Minutes → OKX bar. ≥ 6h uses UTC-aligned bars (plain 6H/1D are aligned to UTC+8). */
export function convertMinutesToBar(minutes: number): OkxBar {
  const map: Record<number, OkxBar> = {
    1: '1m',
    3: '3m',
    5: '5m',
    15: '15m',
    30: '30m',
    60: '1H',
    120: '2H',
    240: '4H',
    360: '6Hutc',
    720: '12Hutc',
    1440: '1Dutc',
    10080: '1Wutc',
  };
  const bar = map[minutes];
  if (!bar) throw new Error(`Unsupported minute interval: ${minutes}`);
  return bar;
}

/** Limit price for a market order emulated as IOC: ref × (1 ± pct%), floored for buys / ceiled for sells. */
export function slippageLimitPrice(
  instrument: Pick<OkxInstrument, 'tickSz'>,
  side: OkxSide,
  refPrice: string | number,
  slippagePercent: string | number,
): string {
  const ref = new Decimal(refPrice);
  if (!ref.isFinite() || ref.lte(0)) throw new Error(`Invalid reference price: ${refPrice}`);
  // clamp: 0.01% – 10%
  const slip = Decimal.min(Decimal.max(new Decimal(slippagePercent).abs(), '0.01'), '10');
  const factor = side === 'buy' ? new Decimal(1).plus(slip.div(100)) : new Decimal(1).minus(slip.div(100));
  return roundPriceToTick(instrument, ref.times(factor).toFixed(), side === 'buy' ? 'floor' : 'ceil');
}
