import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'crypto';
import { SIGNING_SCHEME } from './constants';

/**
 * Omni API request signing (https://docs.variational.io/api-documentation/authentication).
 *
 * An API key is an Ed25519 key pair. The public key (`0x` + 64 lowercase hex) is the key id sent in
 * `x-variational-key`; the private half is a 32-byte seed. The signature is Ed25519 over the UTF-8 bytes of
 *
 *   variational-omni-api/v1\n<environment>\n<public key>\n<timestamp ms>\n<METHOD>\n<path and query>\n<sha256(body) hex>
 *
 * with no trailing newline. Path and query are signed exactly as sent (not decoded, not re-sorted); a request
 * without a body hashes the empty string. Uses Node's crypto only, like the official TypeScript example.
 */

/** Fixed DER prefix that wraps a raw 32-byte Ed25519 seed as PKCS#8. */
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Parse the private key as hex (optional `0x`): a 32-byte seed, or a 64-byte `seed || publicKey`
 * secret key as produced by NaCl-style libraries (only the seed is kept).
 */
export function parseSeed(secret: string): Buffer {
  const hex = secret.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]+$/.test(hex) || (hex.length !== 64 && hex.length !== 128)) {
    throw new Error('Variational private key must be a 32-byte Ed25519 seed in hex (64 hex chars, optional 0x prefix)');
  }
  return Buffer.from(hex.slice(0, 64), 'hex');
}

/** Node key object from a 32-byte seed. */
export function privateKeyFromSeed(seed: Uint8Array): KeyObject {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
}

/** The key id: `0x` + the raw 32-byte public key in lowercase hex. */
export function publicKeyFromPrivate(key: KeyObject): string {
  const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
  return '0x' + der.subarray(der.length - 32).toString('hex');
}

/** Convenience: public key id for a hex seed. */
export function derivePublicKey(secret: string): string {
  return publicKeyFromPrivate(privateKeyFromSeed(parseSeed(secret)));
}

/** SHA-256 of the exact body bytes as 64 lowercase hex chars (empty string when there is no body). */
export function bodyHash(body: string | Uint8Array = ''): string {
  return createHash('sha256').update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body).digest('hex');
}

/** The seven lines that are signed, joined by `\n` with no newline at the end. */
export function canonicalString(p: {
  environment: string;
  publicKey: string;
  timestampMs: number | string;
  method: string;
  pathAndQuery: string;
  body?: string | Uint8Array;
}): string {
  return [
    SIGNING_SCHEME,
    p.environment,
    p.publicKey,
    String(p.timestampMs),
    p.method.toUpperCase(),
    p.pathAndQuery,
    bodyHash(p.body ?? ''),
  ].join('\n');
}

/** `0x` + 128 hex chars: Ed25519 over the canonical string (Ed25519 hashes internally — no pre-hash). */
export function signCanonical(canonical: string, key: KeyObject): string {
  return '0x' + sign(null, Buffer.from(canonical, 'utf8'), key).toString('hex');
}

export interface SignedHeaders {
  'x-variational-key': string;
  'x-request-timestamp-ms': string;
  'x-variational-signature': string;
}

/** The three authentication headers for one request. */
export function signRequest(p: {
  key: KeyObject;
  publicKey: string;
  environment: string;
  method: string;
  pathAndQuery: string;
  body?: string | Uint8Array;
  timestampMs: number;
}): SignedHeaders {
  const canonical = canonicalString(p);
  return {
    'x-variational-key': p.publicKey,
    'x-request-timestamp-ms': String(p.timestampMs),
    'x-variational-signature': signCanonical(canonical, p.key),
  };
}
