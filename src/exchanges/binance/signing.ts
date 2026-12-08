import { createHmac, createPrivateKey, sign as cryptoSign, type KeyObject } from 'crypto';
import { hideFromInspection } from '../../core/inspect';

/**
 * Binance request signing (Spot "Request Security", Futures "SIGNED Endpoint Security").
 *
 * REST: the signature payload is the exact query string (+ body) that is sent — parameters percent-encoded,
 *       joined with `&`, in the order sent. `signature` is appended last.
 *       HMAC-SHA256 → lowercase hex; RSA (RSASSA-PKCS1-v1_5 / SHA-256) and Ed25519 → base64, then
 *       percent-encoded inside the query string.
 * WebSocket API: params (except `signature`) sorted by name, `k=v` joined with `&`, not percent-encoded,
 *       signed as UTF-8 bytes; the base64/hex signature goes into the JSON params as-is.
 */

export type BinanceKeyType = 'hmac' | 'rsa' | 'ed25519';

export interface BinanceSignerOptions {
  /** HMAC secret key (HMAC API keys). */
  secretKey?: string;
  /** PEM (PKCS#8) private key for RSA or Ed25519 API keys, or a pre-built KeyObject. */
  privateKey?: string | KeyObject;
  /** Passphrase for an encrypted PEM private key. */
  privateKeyPassphrase?: string;
}

export class BinanceSigner {
  readonly keyType: BinanceKeyType;
  private readonly secret?: string;
  private readonly key?: KeyObject;

  constructor(opts: BinanceSignerOptions) {
    hideFromInspection(this, 'secret', 'key'); // not listed by console.log / JSON.stringify
    if (opts.privateKey) {
      this.key = toKeyObject(opts.privateKey, opts.privateKeyPassphrase);
      const t = this.key.asymmetricKeyType;
      if (t !== 'rsa' && t !== 'ed25519') throw new Error(`binance: unsupported private key type "${t}" (expected RSA or Ed25519)`);
      this.keyType = t;
    } else if (opts.secretKey) {
      this.secret = opts.secretKey;
      this.keyType = 'hmac';
    } else {
      throw new Error('binance: a secretKey (HMAC) or privateKey (RSA/Ed25519) is required for signed requests');
    }
  }

  /** Sign a payload string. HMAC → hex, RSA/Ed25519 → base64 (not URL-encoded). */
  sign(payload: string): string {
    const data = Buffer.from(payload, 'utf-8');
    if (this.keyType === 'hmac') return createHmac('sha256', this.secret!).update(data).digest('hex');
    if (this.keyType === 'rsa') return cryptoSign('sha256', data, this.key!).toString('base64');
    return cryptoSign(null, data, this.key!).toString('base64');
  }
}

function toKeyObject(key: string | KeyObject, passphrase?: string): KeyObject {
  if (typeof key !== 'string') return key;
  let pem = key.trim().replace(/\\n/g, '\n');
  if (!pem.startsWith('-----BEGIN')) {
    // bare base64 PKCS#8 body (e.g. pasted into an env var without the armor lines)
    // (64-char lines; no trailing newline, else a body of exactly 64·n chars — every Ed25519 key — gets an empty line)
    const body = pem.replace(/\s+/g, '').replace(/(.{64})(?=.)/g, '$1\n');
    pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
  }
  try {
    return createPrivateKey(passphrase ? { key: pem, passphrase } : { key: pem });
  } catch (err) {
    throw new Error(`binance: invalid private key (${(err as Error).message}). Expected a PKCS#8 PEM RSA or Ed25519 key.`);
  }
}

export type BinanceParams = Record<string, unknown>;

/** Serialize one parameter value the way Binance expects: arrays/objects as compact JSON, booleans as `true`/`false`. */
export function serializeValue(value: unknown): string {
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return JSON.stringify(value);
  return String(value);
}

/**
 * Percent-encode params in insertion order, skipping undefined/null. Arrays and objects (e.g. `symbols`,
 * `batchOrders`, `orderIdList`, `filter`) are sent as compact JSON.
 */
export function encodeParams(params: BinanceParams): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(serializeValue(v))}`);
  }
  return parts.join('&');
}

/** `<encoded params>&signature=<encoded signature>` — the full query string of a SIGNED REST request. */
export function signQuery(signer: BinanceSigner, params: BinanceParams): string {
  const payload = encodeParams(params);
  const signature = signer.sign(payload);
  return `${payload}${payload ? '&' : ''}signature=${encodeURIComponent(signature)}`;
}

/**
 * Signature over a request that carries parameters in both the query string and an
 * `application/x-www-form-urlencoded` body: the payload is `query + body` concatenated **without a separator**
 * (USDⓈ-M "SIGNED Endpoint Examples … Example 3: mixed query string and request body"). `query` and `body` are
 * the already-encoded strings exactly as sent; the signature is appended to the body.
 */
export function signQueryAndBody(signer: BinanceSigner, query: string, body: string): { query: string; body: string } {
  const signature = signer.sign(query + body);
  return { query, body: `${body}${body ? '&' : ''}signature=${encodeURIComponent(signature)}` };
}

/** WebSocket API signature payload: params sorted by name, unencoded `k=v` pairs (objects as compact JSON). */
export function wsSignaturePayload(params: BinanceParams): string {
  return Object.keys(params)
    .filter((k) => k !== 'signature' && params[k] !== undefined && params[k] !== null)
    .sort()
    .map((k) => `${k}=${serializeValue(params[k])}`)
    .join('&');
}

/** Returns `params` plus `signature`, signed per the WebSocket API rules. */
export function signWsParams(signer: BinanceSigner, params: BinanceParams): BinanceParams {
  return { ...params, signature: signer.sign(wsSignaturePayload(params)) };
}

/**
 * Serialize a user-data-stream `filter` object for signing: keys sorted alphabetically, no whitespace
 * (`{"e":["executionReport"],"s":["BTCUSDT"]}`), as the WebSocket API requires.
 */
export function canonicalFilter(filter: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const k of Object.keys(filter).sort()) out[k] = filter[k];
  return out;
}
