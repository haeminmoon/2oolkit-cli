import Decimal from 'decimal.js';
import { KLINE_INTERVALS } from './constants';
import type { AccountInfo, GetMarginInfoResponse, KlineInterval, MarginInfo, Position } from './types';

// ─── Time ─────────────────────────────────────────────────────────────

/** Epoch ms → nanosecond timestamp string (Flipster's Timestamp type). */
export function msToNs(ms: number): string {
  return (BigInt(Math.trunc(ms)) * 1_000_000n).toString();
}

/** Nanosecond timestamp string → epoch ms (truncated). */
export function nsToMs(ns: string | number | bigint): number {
  return Number(BigInt(ns) / 1_000_000n);
}

// ─── Kline intervals ──────────────────────────────────────────────────

const MINUTES_TO_INTERVAL: Record<number, KlineInterval> = {
  1: '1',
  3: '3',
  5: '5',
  15: '15',
  30: '30',
  60: '60',
  120: '120',
  180: '180',
  240: '240',
  360: '360',
  720: '720',
  1440: '1D',
  10080: '1W',
};

/** Minutes → native interval. 1M has no fixed minute count — pass '1M' directly. */
export function convertMinutesToInterval(minutes: number): KlineInterval {
  const interval = MINUTES_TO_INTERVAL[minutes];
  if (!interval) throw new Error(`Unsupported minute interval: ${minutes}`);
  return interval;
}

/** Approximate interval length in ms (1M = 30 days) — used to derive a default start time. */
export function intervalToMs(interval: KlineInterval): number {
  if (interval === '1D') return 86_400_000;
  if (interval === '1W') return 7 * 86_400_000;
  if (interval === '1M') return 30 * 86_400_000;
  return Number(interval) * 60_000;
}

/**
 * Accepts the native interval (`1`…`720`, `1D`, `1W`, `1M`) or a friendly one
 * (`1m`, `15m`, `1h`, `4h`, `12h`, `1d`, `1w`). Note `1M` is one month; minutes use a lowercase `m`.
 */
export function parseKlineInterval(value: string): KlineInterval {
  if ((KLINE_INTERVALS as readonly string[]).includes(value)) return value as KlineInterval;
  const m = /^(\d+)([mhdw])$/.exec(value);
  if (m) {
    const n = Number(m[1]);
    const minutes = { m: n, h: n * 60, d: n * 1440, w: n * 10080 }[m[2] as 'm' | 'h' | 'd' | 'w'];
    const interval = MINUTES_TO_INTERVAL[minutes];
    if (interval) return interval;
  }
  throw new Error(`interval must be one of ${KLINE_INTERVALS.join(', ')} (or 1m/15m/1h/4h/12h/1d/1w), got "${value}"`);
}

// ─── Precision helpers (amount/price digits) ──────────────────────────

/** Decimal places of a step such as tickSize: "0.01" → 2, "0.0001" → 4, "1" → 0, "0.50" → 1. */
export function stepDecimals(step: string | null | undefined): number {
  if (!step) return 0;
  const [, decimal] = step.split('.');
  if (!decimal) return 0;
  return decimal.replace(/0+$/, '').length;
}

/** Price digits from a contract's tickSize. */
export function getPriceDigitFromTickSize(tickSize: string | null | undefined): number {
  return stepDecimals(tickSize);
}

/** Quantity digits from a contract's unitOrderQty. */
export function getAmountDigitFromUnitOrderQty(unitOrderQty: string | null | undefined): number {
  return stepDecimals(unitOrderQty);
}

/**
 * Snap a decimal string to a multiple of `step` (tickSize / unitOrderQty) without float math.
 * mode: 'floor' (default — never exceed the intended size), 'ceil', or 'round' (half-up).
 */
export function snapToStep(value: string, step: string, mode: 'floor' | 'ceil' | 'round' = 'floor'): string {
  const v = new Decimal(value);
  const s = new Decimal(step);
  if (s.lte(0)) throw new Error(`step must be positive, got "${step}"`);
  const rounding = mode === 'floor' ? Decimal.ROUND_FLOOR : mode === 'ceil' ? Decimal.ROUND_CEIL : Decimal.ROUND_HALF_UP;
  const units = v.div(s).toDecimalPlaces(0, rounding);
  return units.mul(s).toFixed(stepDecimals(step));
}

// ─── Account equity (production observation) ──────────────────────────

export interface AccountEquity {
  /** max(walletTotal, marginsTotal) over the candidates that are > 0. */
  total: string;
  /** [A] /account: totalWalletBalance + totalUnrealizedPnl (null if unavailable). */
  walletTotal: string | null;
  /** [B] /account/margin: Σ marginBalance + Σ reservedForIsolatedMargin + isolated uPnL (null if unavailable). */
  marginsTotal: string | null;
  /** Σ marginBalance (cross equity). */
  cross: string;
  /** Σ reservedForIsolatedMargin. */
  isolatedMargin: string;
  /** Σ unrealizedPnl of open ISOLATED positions. */
  isolatedUpnl: string;
  /** Σ crossMarginAvailable — the usable "available balance" (/account availableBalance omits collateral). */
  crossAvailable: string;
}

/** Margin rows from either the documented `{ margins }` shape or the bare array production returns. */
export function marginRows(res: GetMarginInfoResponse | null | undefined): MarginInfo[] {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  return Array.isArray(res.margins) ? res.margins : [];
}

function dec(v: unknown): Decimal | null {
  if (v === null || v === undefined || v === '') return null;
  try {
    const d = new Decimal(v as Decimal.Value);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/**
 * Total account value as shown in the Flipster app.
 *
 * Flipster books the same account value in different fields over time (production observation,
 * 2026-08: a bonus credit moved from the margin rows into /account within a day), so this
 * computes two formulas and takes the larger:
 *   [A] /account:        totalWalletBalance + totalUnrealizedPnl
 *   [B] /account/margin: Σ marginBalance (cross) + Σ reservedForIsolatedMargin + isolated uPnL
 * Each one can miss value the other sees but never overstates it; max() matched the app total on two
 * days of measurements. `totalMarginBalance` is NOT used: it actually returns the isolated available.
 *
 * `positions` is only needed when isolated margin is reserved; pass `null` when the position read
 * failed — formula [B] is then dropped (a null uPnL must not be read as 0).
 */
export function computeAccountEquity(
  account: AccountInfo | null | undefined,
  margins: GetMarginInfoResponse | null | undefined,
  positions: Position[] | null | undefined,
): AccountEquity | null {
  let walletTotal: Decimal | null = null;
  if (account) {
    const w = dec(account.totalWalletBalance);
    const u = dec(account.totalUnrealizedPnl);
    if (w && w.gte(0)) walletTotal = w.plus(u ?? 0);
  }

  let cross = new Decimal(0);
  let isolatedMargin = new Decimal(0);
  let crossAvailable = new Decimal(0);
  let isolatedUpnl = new Decimal(0);
  let sane = false;
  for (const r of marginRows(margins)) {
    const mb = dec(r.marginBalance);
    if (mb) {
      cross = cross.plus(mb);
      sane = true;
    }
    const iso = dec(r.reservedForIsolatedMargin);
    if (iso) isolatedMargin = isolatedMargin.plus(iso);
    const ca = dec(r.crossMarginAvailable);
    if (ca) crossAvailable = crossAvailable.plus(ca);
  }
  let isoOk = sane;
  if (sane && isolatedMargin.gt(0)) {
    if (!positions) isoOk = false;
    else {
      for (const p of positions) {
        if (p.marginType !== 'ISOLATED') continue;
        const qty = dec(p.positionQty);
        if (!qty || qty.isZero()) continue;
        const u = dec(p.unrealizedPnl);
        if (!u) {
          isoOk = false;
          break;
        }
        isolatedUpnl = isolatedUpnl.plus(u);
      }
    }
  }
  const marginsTotal = isoOk ? cross.plus(isolatedMargin).plus(isolatedUpnl) : null;

  const candidates = [walletTotal, marginsTotal].filter((v): v is Decimal => v !== null && v.gt(0));
  if (candidates.length === 0) return null;
  return {
    total: Decimal.max(...candidates).toString(),
    walletTotal: walletTotal?.toString() ?? null,
    marginsTotal: marginsTotal?.toString() ?? null,
    cross: cross.toString(),
    isolatedMargin: isolatedMargin.toString(),
    isolatedUpnl: isolatedUpnl.toString(),
    crossAvailable: crossAvailable.toString(),
  };
}
