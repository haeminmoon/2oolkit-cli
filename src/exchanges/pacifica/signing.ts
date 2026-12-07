import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { DEFAULT_EXPIRY_WINDOW } from './constants';

/**
 * Pacifica request signing (docs: api-documentation/api/signing/implementation).
 *
 *   message   = compact JSON of { type, timestamp, expiry_window, data } with every object's keys
 *               sorted recursively (Python `json.dumps(sort_keys, separators=(",",":"))`)
 *   signature = base58(Ed25519(utf8(message)))
 *   body      = { account, agent_wallet?, signature, timestamp, expiry_window, ...data }
 *
 * Fields such as `two_factor`, `proof` or 2FA `code` are sent in the body but are NOT signed.
 * An agent wallet signs with its own key; `account` stays the owner and `agent_wallet` is its public key.
 */

/** Anything that can produce an Ed25519 signature for a public key (local key, HSM, remote signer…). */
export interface PacificaSigner {
  /** Base58 public key of the signing key. */
  readonly publicKey: string;
  /** Detached Ed25519 signature (64 bytes) of `message`. */
  sign(message: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

export interface Ed25519Keypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/**
 * Decode a Solana-style secret: base58 64-byte secret key (seed ‖ pubkey), base58 32-byte seed,
 * or a JSON byte array (Solana CLI keypair file). A 64-byte key whose public half doesn't match its
 * seed is rejected.
 */
export function keypairFromSecret(secret: string): Ed25519Keypair {
  const s = secret.trim();
  let bytes: Uint8Array;
  if (s.startsWith('[')) {
    let arr: number[];
    try {
      arr = JSON.parse(s) as number[];
    } catch {
      // JSON.parse quotes the text around a mistake: that text is the key
      throw new Error('Invalid keypair JSON: not a JSON array of bytes');
    }
    if (!Array.isArray(arr) || arr.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      throw new Error('Invalid keypair JSON: expected an array of bytes');
    }
    bytes = Uint8Array.from(arr);
  } else {
    try {
      bytes = bs58.decode(s);
    } catch {
      throw new Error('Invalid private key: not base58');
    }
  }
  if (bytes.length === 32) return nacl.sign.keyPair.fromSeed(bytes);
  if (bytes.length === 64) {
    const kp = nacl.sign.keyPair.fromSeed(bytes.slice(0, 32));
    if (!equalBytes(kp.publicKey, bytes.slice(32))) {
      throw new Error('Invalid private key: public key half does not match the seed');
    }
    return kp;
  }
  throw new Error(`Invalid private key: expected 32 or 64 bytes, got ${bytes.length}`);
}

/** Base58 public key for a secret (see keypairFromSecret for accepted formats). */
export function publicKeyFromSecret(secret: string): string {
  return bs58.encode(keypairFromSecret(secret).publicKey);
}

/** Local signer backed by a base58 secret key. */
export function createKeypairSigner(secret: string): PacificaSigner {
  const kp = keypairFromSecret(secret);
  return {
    publicKey: bs58.encode(kp.publicKey),
    sign: (message: Uint8Array) => nacl.sign.detached(message, kp.secretKey),
  };
}

/** New random keypair, as Solana-style base58 secret (64 bytes) + public key. */
export function generateKeypair(): { publicKey: string; privateKey: string } {
  const kp = nacl.sign.keyPair();
  return { publicKey: bs58.encode(kp.publicKey), privateKey: bs58.encode(kp.secretKey) };
}

/** Recursively sort object keys (arrays keep their order). */
export function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortJsonKeys(v);
    }
    return out;
  }
  return value;
}

/** Drop `undefined` entries recursively (null is kept: e.g. `order_expiry: null` is signed). */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripUndefined) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== undefined) out[k] = stripUndefined(v);
    return out as T;
  }
  return value;
}

/** The exact string that is signed. */
export function prepareMessage(type: string, timestamp: number, expiryWindow: number, data: Record<string, unknown>): string {
  return JSON.stringify(sortJsonKeys({ type, timestamp, expiry_window: expiryWindow, data }));
}

export interface SignedPayloadOptions {
  type: string;
  /** Operation payload (the signed `data`). */
  data: Record<string, unknown>;
  signer: PacificaSigner;
  /** Account the action applies to. Defaults to the signer's public key. */
  account?: string;
  /** Set when `signer` is an agent wallet bound to `account`. */
  agentWallet?: string;
  timestamp?: number;
  expiryWindow?: number;
}

export interface SignedPayload {
  message: string;
  signature: string;
  timestamp: number;
  expiryWindow: number;
  /** Request body: header fields + the original (unwrapped) data. */
  body: Record<string, unknown>;
}

export async function signPayload(opts: SignedPayloadOptions): Promise<SignedPayload> {
  const timestamp = opts.timestamp ?? Date.now();
  const expiryWindow = opts.expiryWindow ?? DEFAULT_EXPIRY_WINDOW;
  const data = stripUndefined(opts.data);
  const message = prepareMessage(opts.type, timestamp, expiryWindow, data);
  const sig = await opts.signer.sign(new TextEncoder().encode(message));
  const signature = bs58.encode(sig);
  const header: Record<string, unknown> = { account: opts.account ?? opts.signer.publicKey };
  if (opts.agentWallet) {
    // The body is flat: a data field named `agent_wallet` (agent revoke / IP whitelist) would overwrite the
    // signer's `agent_wallet` and the server would verify against the wrong key.
    if ('agent_wallet' in data && data.agent_wallet !== opts.agentWallet) {
      throw new Error(`${opts.type} carries agent_wallet in its data and must be signed with the account key, not an agent wallet`);
    }
    header.agent_wallet = opts.agentWallet;
  }
  header.signature = signature;
  header.timestamp = timestamp;
  header.expiry_window = expiryWindow;
  return { message, signature, timestamp, expiryWindow, body: { ...header, ...data } };
}

/** Verify a base58 signature over a message for a base58 public key. */
export function verifySignature(message: string, signature: string, publicKey: string): boolean {
  return nacl.sign.detached.verify(new TextEncoder().encode(message), bs58.decode(signature), bs58.decode(publicKey));
}

/** True when `value` is a base58 string decoding to 32 bytes (a Solana public key). */
export function isPublicKey(value: string): boolean {
  try {
    return bs58.decode(value).length === 32;
  } catch {
    return false;
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
