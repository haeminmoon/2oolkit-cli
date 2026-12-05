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

export function isoFromSeconds(s: number | null | undefined): string | null {
  return typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString() : null;
}
