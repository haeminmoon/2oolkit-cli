import Decimal from 'decimal.js';
import type { PerpetualFunding, PlatformStats, StatsListing, SwapFunding } from './types';

/**
 * Pure helpers over the legacy public stats payload (`GET /metadata/v2/stats`).
 * Values stay decimal strings; nothing is recomputed except Unix-second timestamps rendered as ISO.
 */

/** Case-insensitive exact match on `ticker` (`BTC-PERP`, `XAU-SWAP`). */
export function findListing(stats: PlatformStats, ticker: string): StatsListing | undefined {
  const t = ticker.trim().toUpperCase();
  return stats.listings.find((l) => l.ticker.toUpperCase() === t);
}

/** Tickers that start with the given text — used to suggest `BTC-PERP` when someone types `BTC`. */
export function suggestTickers(stats: PlatformStats, ticker: string, max = 5): string[] {
  const t = ticker.trim().toUpperCase();
  return stats.listings
    .map((l) => l.ticker)
    .filter((x) => x.toUpperCase().startsWith(t) || x.toUpperCase().startsWith(`${t}-`))
    .slice(0, max);
}

export function isPerpetualFunding(l: StatsListing): l is StatsListing & { funding: PerpetualFunding } {
  return l.contract_type === 'perpetual' && l.funding !== null;
}

export function isSwapFunding(l: StatsListing): l is StatsListing & { funding: SwapFunding } {
  return l.contract_type === 'swap' && l.funding !== null;
}

/** Platform-wide metrics without the listings array. */
export function platformSummary(stats: PlatformStats): Omit<PlatformStats, 'listings'> & { listings_count: number } {
  const { listings, ...rest } = stats;
  return { ...rest, listings_count: listings.length };
}

export interface FundingRow {
  ticker: string;
  contract_type: string;
  interval_seconds: number | null;
  next_funding: string | null;
  /** Perpetuals: rate per interval (positive = longs pay). */
  interval_rate?: string;
  annualized_rate?: string;
  next_interval_rate?: string;
  /** Swaps: rates of the upcoming payment, falling back to the last one. */
  interval_long_rate?: string;
  interval_short_rate?: string;
  annualized_long_rate?: string;
  annualized_short_rate?: string;
}

export function fundingRow(l: StatsListing): FundingRow {
  const row: FundingRow = {
    ticker: l.ticker,
    contract_type: l.contract_type,
    interval_seconds: l.funding?.interval_seconds ?? null,
    next_funding: isoFromSeconds(l.funding?.next_timestamp ?? null),
  };
  if (isPerpetualFunding(l)) {
    row.interval_rate = l.funding.last.interval_rate;
    row.annualized_rate = l.funding.last.annualized_rate;
    if (l.funding.next) row.next_interval_rate = l.funding.next.interval_rate;
  } else if (isSwapFunding(l)) {
    const r = l.funding.next ?? l.funding.last;
    if (r) {
      row.interval_long_rate = r.interval_long_rate;
      row.interval_short_rate = r.interval_short_rate;
      row.annualized_long_rate = r.annualized_long_rate;
      row.annualized_short_rate = r.annualized_short_rate;
    }
  }
  return row;
}

export interface ListingRow {
  ticker: string;
  contract_type: string;
  name?: string;
  mark_price: string;
  volume_24h: string;
  long_oi: string;
  short_oi: string;
  funding_interval_rate?: string;
  funding_interval_s: number | null;
  base_spread_bps?: string;
  bid?: string;
  ask?: string;
}

/** One flat row per listing for tables. */
export function listingRow(l: StatsListing): ListingRow {
  const f = fundingRow(l);
  return {
    ticker: l.ticker,
    contract_type: l.contract_type,
    name: l.name,
    mark_price: l.mark_price,
    volume_24h: l.volume_24h,
    long_oi: l.open_interest.long_open_interest,
    short_oi: l.open_interest.short_open_interest,
    funding_interval_rate: f.interval_rate ?? (f.interval_long_rate !== undefined ? `L ${f.interval_long_rate} / S ${f.interval_short_rate}` : undefined),
    funding_interval_s: f.interval_seconds,
    base_spread_bps: l.base_spread_bps,
    bid: l.quotes?.base?.bid,
    ask: l.quotes?.base?.ask,
  };
}

const QUOTE_SIZES = ['base', 'size_1k', 'size_100k', 'size_1m'] as const;

/** Indicative bid/ask at each published size (base = minimum order size, then $1k, $100k, $1M notional). */
export function quoteRows(l: StatsListing): Array<{ size: string; bid: string; ask: string; updated_at: string }> {
  const q = l.quotes;
  if (!q) return [];
  return QUOTE_SIZES.flatMap((size) => {
    const v = q[size];
    return v ? [{ size, bid: v.bid, ask: v.ask, updated_at: q.updated_at }] : [];
  });
}

export type QuoteSize = (typeof QUOTE_SIZES)[number];

/** One published quote size, with its spread as a fraction of its own mid. */
export interface QuoteSpreadSize {
  size: QuoteSize;
  bid: string;
  ask: string;
  /** (ask − bid) / mid × 10 000. */
  spread_bps: string;
  /** (ask − bid) / (ask + bid): half the spread over the mid. bid ≈ mark × (1 − half_spread), ask ≈ mark × (1 + half_spread). */
  half_spread: string;
}

export interface QuoteSpread {
  ticker: string;
  /** The payload's mark price (priced at another moment than the quotes). */
  mark_price: string;
  /** As published: the smallest quote's spread in basis points of `mark_price`. */
  base_spread_bps?: string;
  /** When the quotes were fetched. They may be cached for up to 600 s (docs); 40-80 s old was seen on 2026-12-12. */
  updated_at?: string;
  /** The sizes that are published (none while a swap market is closed). */
  sizes: QuoteSpreadSize[];
}

/**
 * The spread of each published quote of a listing, for estimating a bid and ask around a live mark price (the price
 * socket has no bid or ask): `estimateQuote(mark, spread.sizes[0].half_spread)`. Measured on 2026-12-12, the mid of a
 * quote was within ±3.2 bp of the socket's mark at the quote's `updated_at`, on both sides. The quotes are indicative;
 * a market order fills at the firm quote the OLP makes then.
 */
export function quoteSpread(l: StatsListing): QuoteSpread {
  const q = l.quotes;
  const sizes: QuoteSpreadSize[] = [];
  for (const size of QUOTE_SIZES) {
    const v = q?.[size];
    const row = v ? spreadOf(size, v.bid, v.ask) : undefined;
    if (row) sizes.push(row);
  }
  return { ticker: l.ticker, mark_price: l.mark_price, base_spread_bps: l.base_spread_bps, updated_at: q?.updated_at, sizes };
}

/** quoteSpread of every listing. */
export function quoteSpreads(stats: PlatformStats): QuoteSpread[] {
  return stats.listings.map(quoteSpread);
}

/** A plain unsigned decimal string, as the API writes prices (no sign, exponent, hex or spaces). */
const PLAIN_DECIMAL = /^\d+(\.\d+)?$/;

/** bid = mark × (1 − halfSpread), ask = mark × (1 + halfSpread), as decimal strings. */
export function estimateQuote(markPrice: string, halfSpread: string): { bid: string; ask: string } {
  const ok = typeof markPrice === 'string' && typeof halfSpread === 'string' && PLAIN_DECIMAL.test(markPrice) && PLAIN_DECIMAL.test(halfSpread);
  const mark = ok ? new Decimal(markPrice) : undefined;
  const h = ok ? new Decimal(halfSpread) : undefined;
  if (!mark || !h || mark.lte(0) || h.gte(1)) throw new Error(`estimateQuote needs a mark price above 0 and a half spread from 0 to below 1, as decimal strings; got ${JSON.stringify(markPrice)}, ${JSON.stringify(halfSpread)}`);
  return { bid: plain(mark.times(new Decimal(1).minus(h))), ask: plain(mark.times(new Decimal(1).plus(h))) };
}

function spreadOf(size: QuoteSize, bid: unknown, ask: unknown): QuoteSpreadSize | undefined {
  if (typeof bid !== 'string' || typeof ask !== 'string' || !PLAIN_DECIMAL.test(bid) || !PLAIN_DECIMAL.test(ask)) return undefined; // nothing to measure
  const b = new Decimal(bid);
  const a = new Decimal(ask);
  if (b.lte(0) || a.lt(b)) return undefined;
  const width = a.minus(b);
  return { size, bid, ask, spread_bps: plain(width.times(20_000).div(a.plus(b))), half_spread: plain(width.div(a.plus(b))) };
}

/** 12 significant digits, never in exponent notation. */
function plain(d: Decimal): string {
  return d.toSignificantDigits(12).toFixed();
}

export function isoFromSeconds(s: number | null | undefined): string | null {
  return typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString() : null;
}
