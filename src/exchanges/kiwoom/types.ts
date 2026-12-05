/** Shared Kiwoom types (kept separate so generated files and the client don't import each other in a cycle). */

export type KiwoomEnv = 'real' | 'mock';

/**
 * A TR response body. Every Kiwoom response carries `return_code` (0 = OK) and `return_msg`; the rest
 * are documented per TR. Numeric values arrive as strings, often sign-prefixed and zero-padded
 * ("+0000070100", "-196888"); the sign of a price is the change direction, not a negative price.
 */
export interface KiwoomPayload {
  return_code?: number | string;
  return_msg?: string;
  [field: string]: unknown;
}

export interface KiwoomCallOptions {
  /** Continuation request header `cont-yn` ('Y' to fetch the next page). */
  contYn?: 'Y' | 'N';
  /** Continuation request header `next-key` (from the previous page's response header). */
  nextKey?: string;
  /** Follow `cont-yn`/`next-key` and concatenate list fields across pages. */
  all?: boolean;
  /** Page cap when `all` is set (default 100). */
  maxPages?: number;
  /** Stop paging once the primary list holds at least this many rows (rows are not trimmed). */
  maxRows?: number;
}

/** One page of a TR plus the continuation response headers. */
export interface KiwoomPage<T extends KiwoomPayload = KiwoomPayload> {
  apiId: string;
  data: T;
  /** Response header `cont-yn` === 'Y': more data is available. */
  contYn: boolean;
  /** Response header `next-key`: pass back with `contYn: 'Y'` to continue. */
  nextKey: string;
}

/** Result of following continuation headers. */
export interface KiwoomPagedResult<T extends KiwoomPayload = KiwoomPayload> extends KiwoomPage<T> {
  /** Pages fetched. */
  pages: number;
}
