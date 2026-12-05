import { createHmac } from 'crypto';
import { DEFAULT_EXPIRES_OFFSET_SEC } from './constants';

/**
 * Flipster HMAC-SHA256 request signing (https://api-docs.flipster.io/quick-tutorial).
 *
 *   message   = METHOD + path(+ "?" + query, exactly as sent) + expires + body(raw JSON, if any)
 *   signature = hex(HMAC_SHA256(secret, message))
 *
 * Headers: `api-key`, `api-expires` (absolute Unix seconds), `api-signature`.
 * The WebSocket handshake signs `GET` + `/api/v1/stream` + expires with no body.
 */
export function signFlipster(secret: string, method: string, pathWithQuery: string, expires: number | string, body = ''): string {
  const message = `${method.toUpperCase()}${pathWithQuery}${expires}${body}`;
  return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

export interface FlipsterAuthHeaders extends Record<string, string> {
  'api-key': string;
  'api-expires': string;
  'api-signature': string;
}

/** Build the three auth headers. `nowMs` defaults to Date.now(); `expires = floor(now/1000) + offset`. */
export function flipsterAuthHeaders(
  apiKey: string,
  secret: string,
  method: string,
  pathWithQuery: string,
  body = '',
  opts: { nowMs?: number; expiresOffsetSec?: number } = {},
): FlipsterAuthHeaders {
  const expires = Math.floor((opts.nowMs ?? Date.now()) / 1000) + (opts.expiresOffsetSec ?? DEFAULT_EXPIRES_OFFSET_SEC);
  return {
    'api-key': apiKey,
    'api-expires': String(expires),
    'api-signature': signFlipster(secret, method, pathWithQuery, expires, body),
  };
}

/**
 * RFC 3986 percent-encoding: encodeURIComponent plus `!'()*`. The WHATWG URL parser (used by fetch)
 * re-encodes `'` in a query string, so with plain encodeURIComponent a value containing `'` would be
 * signed as `'` but sent as `%27` and the signature would not match. Encoding the full reserved set up
 * front makes the signed string and the bytes on the wire identical.
 */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Query string with keys sorted (for a stable signed string),
 * undefined/null/'' skipped, keys and values RFC 3986-encoded. Returns '' or 'a=1&b=2' (no leading '?').
 */
export function buildSortedQuery(params?: Record<string, unknown>): string {
  if (!params) return '';
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(String(v))}`)
    .join('&');
}
