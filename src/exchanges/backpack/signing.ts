import nacl from 'tweetnacl';
import { ExchangeError } from '../../core/errors';
import { DEFAULT_WINDOW, WS_SUBSCRIBE_INSTRUCTION } from './constants';

/**
 * Backpack request signing (docs → Authentication → "Build the signing string"):
 *
 *   1) `instruction=<instruction>`
 *   2) `&key=value` for each body field / query parameter, keys in alphabetical order.
 *      Booleans are `true`/`false`; decimals are signed exactly as sent. Absent/null fields and fields holding an
 *      object or array are left out. A multi-valued query parameter (`marketType=SPOT&marketType=PERP`) adds each
 *      value in query-string order.
 *   3) `&timestamp=<ms>&window=<ms>` (window defaults to 5000 even when `X-Window` is not sent).
 *
 * The string is signed with the Ed25519 key whose base64 public key is `X-API-Key`; the base64 signature goes in
 * `X-Signature`.
 *
 * Query values: the server signs them exactly as they appear in the URL, without percent-decoding them (live probes
 * 2026-12-05: `sources=Manual%2CAutoLend` in the URL verifies against a string containing `Manual%2CAutoLend` and
 * fails against `Manual,AutoLend`; `sources=Manual,AutoLend` in the URL verifies against `Manual,AutoLend`). So the
 * signed GET query string is built from the very pairs that are signed (`queryPairs` + `queryString`), never
 * re-encoded afterwards. Commas stay literal, as in the docs; other reserved characters are percent-encoded in both.
 *
 * Body values are the JSON values (the docs' cancel example signs `orderId=28` for `"orderId": "28"`).
 *
 * Batch orders (`POST /api/v1/orders`): steps 1–2 per order with `orderExecute`, joined by `&` in batch order, then
 * the timestamp/window once at the end.
 */

export type SignPair = [key: string, value: string];

export interface SignedHeaders {
  'X-API-Key': string;
  'X-Signature': string;
  'X-Timestamp': string;
  'X-Window': string;
}

/** Byte-wise key order (what a Rust BTreeMap gives); identical to "alphabetical" for Backpack's camelCase keys. */
function compareKeys(a: SignPair, b: SignPair): number {
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

function formatScalar(key: string, v: unknown): string {
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new ExchangeError('backpack', undefined, `${key} must be a finite number`);
    // Non-integers would risk exponent notation / float drift: decimals must travel as strings.
    if (!Number.isInteger(v)) throw new ExchangeError('backpack', undefined, `${key} must be sent as a decimal string, got number ${v}`);
    return String(v);
  }
  throw new ExchangeError('backpack', undefined, `${key}: unsupported value type ${typeof v}`);
}

/**
 * Percent-encode a query key or value the way it is sent. Commas stay literal (`sources=Manual,AutoLend`, as the
 * docs write multi-source filters); everything `encodeURIComponent` escapes otherwise is escaped.
 */
export function encodeQueryComponent(value: string): string {
  return encodeURIComponent(value).replace(/%2C/gi, ',');
}

/**
 * Query parameters → sorted pairs, keys and values already encoded for the URL (see the header comment: the server
 * signs the query bytes as sent). Arrays become one pair per element; the sort is stable, so the values of a
 * multi-valued parameter keep their order.
 */
export function queryPairs(params: Record<string, unknown>): SignPair[] {
  const pairs: SignPair[] = [];
  const add = (key: string, v: unknown) => pairs.push([encodeQueryComponent(key), encodeQueryComponent(formatScalar(key, v))]);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) if (v !== undefined && v !== null) add(key, v);
    } else {
      add(key, value);
    }
  }
  return pairs.sort(compareKeys);
}

/** The URL query string for signed pairs: byte for byte the `key=value` part of the signing string. */
export function queryString(pairs: SignPair[]): string {
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

/** JSON body fields → sorted pairs, leaving out null/undefined and object/array values (e.g. `recipientInformation`). */
export function bodyPairs(body: Record<string, unknown>): SignPair[] {
  const pairs: SignPair[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null || typeof value === 'object') continue;
    pairs.push([key, formatScalar(key, value)]);
  }
  return pairs.sort(compareKeys);
}

function instructionBlock(instruction: string, pairs: SignPair[]): string {
  return [`instruction=${instruction}`, ...pairs.map(([k, v]) => `${k}=${v}`)].join('&');
}

/** The exact string to sign for one request. */
export function buildSigningString(instruction: string, pairs: SignPair[], timestamp: number, window: number = DEFAULT_WINDOW): string {
  return `${instructionBlock(instruction, pairs)}&timestamp=${timestamp}&window=${window}`;
}

/** The exact string to sign for `POST /api/v1/orders` (batch). */
export function buildBatchSigningString(orders: Array<Record<string, unknown>>, timestamp: number, window: number = DEFAULT_WINDOW): string {
  const blocks = orders.map((o) => instructionBlock('orderExecute', bodyPairs(o)));
  return `${blocks.join('&')}&timestamp=${timestamp}&window=${window}`;
}

/** The string signed for a private WebSocket subscription. */
export function buildWsSigningString(timestamp: number, window: number = DEFAULT_WINDOW): string {
  return `instruction=${WS_SUBSCRIBE_INSTRUCTION}&timestamp=${timestamp}&window=${window}`;
}

// ─── Keys ────────────────────────────────────────────────────────────────

/**
 * Decode the API secret into a 64-byte tweetnacl secret key.
 * Backpack issues a base64 32-byte Ed25519 seed; a 64-byte (seed ‖ public key) value is also accepted.
 */
export function secretKeyFromBase64(secret: string): Uint8Array {
  const raw = Buffer.from(secret.trim(), 'base64');
  if (raw.length === 32) return nacl.sign.keyPair.fromSeed(new Uint8Array(raw)).secretKey;
  if (raw.length === 64) return nacl.sign.keyPair.fromSeed(new Uint8Array(raw.subarray(0, 32))).secretKey;
  throw new ExchangeError(
    'backpack',
    undefined,
    `secretKey must be a base64 Ed25519 seed (32 bytes) or keypair (64 bytes); decoded ${raw.length} bytes`,
  );
}

/** Base64 public (verifying) key for a secret — this is what `X-API-Key` must be. */
export function publicKeyFromSecret(secret: string | Uint8Array): string {
  const sk = typeof secret === 'string' ? secretKeyFromBase64(secret) : secret;
  return Buffer.from(sk.subarray(32)).toString('base64');
}

/** Ed25519-sign a UTF-8 message, base64 signature. */
export function signMessage(message: string, secret: string | Uint8Array): string {
  const sk = typeof secret === 'string' ? secretKeyFromBase64(secret) : secret;
  return Buffer.from(nacl.sign.detached(new Uint8Array(Buffer.from(message, 'utf8')), sk)).toString('base64');
}

/** Verify a base64 signature against a base64 public key (used by tests and `account api-key`). */
export function verifySignature(message: string, signature: string, publicKey: string): boolean {
  return nacl.sign.detached.verify(
    new Uint8Array(Buffer.from(message, 'utf8')),
    new Uint8Array(Buffer.from(signature, 'base64')),
    new Uint8Array(Buffer.from(publicKey, 'base64')),
  );
}

export function signedHeaders(apiKey: string, secret: string | Uint8Array, message: string, timestamp: number, window: number): SignedHeaders {
  return {
    'X-API-Key': apiKey,
    'X-Signature': signMessage(message, secret),
    'X-Timestamp': String(timestamp),
    'X-Window': String(window),
  };
}
