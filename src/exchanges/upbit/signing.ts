import { createHash, createHmac, randomUUID } from 'crypto';

/**
 * Upbit request signing (https://docs.upbit.com/kr/reference/auth).
 *
 *   Authorization: Bearer <JWT>
 *   JWT payload  = { access_key, nonce: uuid, query_hash?, query_hash_alg?: 'SHA512' }
 *
 * query_hash = SHA512 hex of the *unencoded* query string:
 *   - GET/DELETE: the query exactly as sent, in the same order, but not URL-encoded.
 *     Array params repeat the key with `[]`: `uuids[]=a&uuids[]=b`;
 *     comma-list params (`pairs`, `quote_currencies`) stay `pairs=KRW-BTC,KRW-ETH`.
 *   - POST: the JSON body's key/value pairs rendered as `k=v&k2=v2` in body order. Array/object values
 *     (lending `collaterals`) are rendered as JSON without spaces:
 *     `collaterals=[{"currency":"KRW","amount":"1500000"}]` (https://docs.upbit.com/kr/reference/new-lending).
 * The URL itself is percent-encoded except for the `[]` of array keys (docs "인코딩" rule).
 */

export type UpbitParamValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Array<string | number | boolean>
  | Array<Record<string, unknown>>
  | Record<string, unknown>;
export type UpbitParams = Record<string, UpbitParamValue>;

export type UpbitJwtAlg = 'HS256' | 'HS384' | 'HS512';

function arrayKey(key: string): string {
  return key.endsWith('[]') ? key : `${key}[]`;
}

function queryEntries(params: UpbitParams): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) out.push([arrayKey(key), typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)]);
    } else if (typeof value === 'object') {
      out.push([key, JSON.stringify(value)]);
    } else {
      out.push([key, String(value)]);
    }
  }
  return out;
}

/** The query-string hash source for GET/DELETE (unencoded, insertion order, `key[]` for arrays). */
export function upbitHashSource(params: UpbitParams): string {
  return queryEntries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** Alias of {@link upbitHashSource}: hash source of a GET/DELETE query. */
export const upbitQueryHashSource = upbitHashSource;

/**
 * The hash source for a POST JSON body: `k=v` pairs in body order, unencoded; arrays and objects are
 * serialised with JSON.stringify (no spaces), as the lending pages require.
 */
export function upbitBodyHashSource(body: UpbitParams): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    parts.push(`${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
  }
  return parts.join('&');
}

/** The query string sent on the wire: values percent-encoded, `[]` of array keys left literal. */
export function encodeUpbitQuery(params: UpbitParams): string {
  return queryEntries(params)
    .map(([k, v]) => {
      const key = k.endsWith('[]') ? `${encodeURIComponent(k.slice(0, -2))}[]` : encodeURIComponent(k);
      return `${key}=${encodeURIComponent(v)}`;
    })
    .join('&');
}

/** Drop undefined/null values and empty arrays (the body/query that is sent and hashed must match). */
export function compactParams<T extends UpbitParams>(params: T): T {
  const out: UpbitParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out as T;
}

export function sha512Hex(input: string): string {
  return createHash('sha512').update(input, 'utf-8').digest('hex');
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** HS256/384/512 JWT (header `{alg, typ: 'JWT'}`), secret used as raw UTF-8 bytes (not base64-decoded). */
export function signUpbitJwt(payload: Record<string, unknown>, secret: string, alg: UpbitJwtAlg = 'HS256'): string {
  const header = base64url(JSON.stringify({ alg, typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const digest = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[alg];
  const signature = createHmac(digest, secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export interface UpbitTokenInput {
  accessKey: string;
  secretKey: string;
  /** GET/DELETE query params. Omit/empty → no query_hash. */
  params?: UpbitParams;
  /** POST JSON body (hashed with {@link upbitBodyHashSource}). Takes precedence over `params`. */
  body?: UpbitParams;
  alg?: UpbitJwtAlg;
  /** Injectable for tests. Defaults to a random UUID per call (Upbit rejects reused nonces). */
  nonce?: string;
}

/** Payload as Upbit expects it. Exposed so tests can assert exact claims. */
export function upbitJwtPayload(input: Omit<UpbitTokenInput, 'secretKey' | 'alg'>): Record<string, unknown> {
  const payload: Record<string, unknown> = { access_key: input.accessKey, nonce: input.nonce ?? randomUUID() };
  const source = input.body ? upbitBodyHashSource(input.body) : input.params ? upbitHashSource(input.params) : '';
  if (source) {
    payload.query_hash = sha512Hex(source);
    payload.query_hash_alg = 'SHA512';
  }
  return payload;
}

export function createUpbitToken(input: UpbitTokenInput): string {
  return signUpbitJwt(upbitJwtPayload(input), input.secretKey, input.alg);
}
