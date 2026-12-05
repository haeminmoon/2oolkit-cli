/**
 * Arcus signing primitives (pure, no network).
 *
 * - API keys are Ed25519: the 64-hex public key IS the API key, the secret is the 32-byte seed (64 hex).
 * - Scheme 1 (typed canonical payload): placeOrder / cancelOrder / modifyOrder (+ batches, per element),
 *   TransferV1 (op 6) and WithdrawV1 (op 5). The signed message is a compact, key-sorted JSON object of
 *   engine-native integers, built here as a literal string so key order and integer formatting are exact.
 * - Scheme 2 (legacy message): cancelAllOrders, scheduleCancel, setLeverage, adjustIsolatedMargin,
 *   settleLoan, referral endpoints, WS authenticate: ed25519(timestamp + action + canonicalJson(body)).
 * - Wallet (secp256k1 EIP-712): createApiKey, revokeApiKey, withdraw, transfer (default mode).
 *
 * Key handling and derivation:
 * raw seed → PKCS8 DER → node:crypto, and wallet-derived keys = HMAC-SHA256(walletKeyBytes, label).
 * Docs: https://docs.arcus.xyz/api-reference/authentication
 */
import * as crypto from 'crypto';
import Decimal from 'decimal.js';
import { Wallet } from 'ethers';
import type { TypedDataDomain, TypedDataField } from '../../core/types';
import { ActionableError } from '../../core/errors';
import {
  ALL_SUBACCOUNTS,
  DEFAULT_KEY_LABEL,
  EIP712_DOMAIN_NAME,
  MAX_ACCOUNT_INDEX,
  ORDERSIGN_OP,
  ORDERSIGN_SIDE,
  ORDERSIGN_TIF,
  type OrderSide,
  type TimeInForce,
} from './constants';
import type { EthSignature } from './types';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

// ─── Ed25519 keys ────────────────────────────────────────────────────────────

function hex64(value: string, label: string): string {
  const hex = value.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new ActionableError(`${label} must be 64 hex characters (32 bytes)`);
  return hex.toLowerCase();
}

/** Normalizes an API key (Ed25519 public key) to lowercase 64-hex without 0x. */
export function normalizeApiKey(apiKey: string): string {
  return hex64(apiKey, 'API key (Ed25519 public key)');
}

/** Raw 32-byte Ed25519 seed (64 hex) → node KeyObject. */
export function ed25519PrivateKey(seedHex: string): crypto.KeyObject {
  const seed = Buffer.from(hex64(seedHex, 'Arcus secret key (Ed25519 seed)'), 'hex');
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

/** Public key (= API key) of a private KeyObject, as lowercase hex. */
export function ed25519PublicKeyHex(privateKey: crypto.KeyObject): string {
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer;
  return spki.subarray(spki.length - 32).toString('hex');
}

/** API key (64-hex public key) derived from a 64-hex seed. */
export function apiKeyFromSecret(seedHex: string): string {
  return ed25519PublicKeyHex(ed25519PrivateKey(seedHex));
}

/** Ed25519-sign a UTF-8 message → lowercase 128-hex signature (the `X-Signature` format). */
export function signEd25519(key: crypto.KeyObject | string, message: string): string {
  const k = typeof key === 'string' ? ed25519PrivateKey(key) : key;
  return crypto.sign(null, Buffer.from(message, 'utf-8'), k).toString('hex');
}

/** Verifies an Ed25519 signature against a 64-hex public key. */
export function verifyEd25519(apiKey: string, message: string, signatureHex: string): boolean {
  const pub = crypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(normalizeApiKey(apiKey), 'hex')]),
    format: 'der',
    type: 'spki',
  });
  return crypto.verify(null, Buffer.from(message, 'utf-8'), pub, Buffer.from(signatureHex, 'hex'));
}

export interface ApiKeyPair {
  /** 64-hex Ed25519 public key — the API key. */
  publicKey: string;
  /** 64-hex Ed25519 seed — keep secret. */
  secretKey: string;
}

/** Fresh random Ed25519 key pair. Register `publicKey` with createApiKey. */
export function generateApiKeyPair(): ApiKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
  return { publicKey: spki.subarray(spki.length - 32).toString('hex'), secretKey: pkcs8.subarray(pkcs8.length - 32).toString('hex') };
}

/**
 * Deterministically derives an Ed25519 API key pair from the wallet private key.
 * seed = HMAC-SHA256(key = wallet private key bytes, message = label). Same (wallet, label) → same key on any
 * machine, so the only secret to keep is the wallet key; bump the label (v1 → v2) to rotate.
 * Safe: whoever holds the wallet key can already create/revoke API keys.
 */
export function deriveApiKeyPair(walletPrivateKey: string, label: string = DEFAULT_KEY_LABEL): ApiKeyPair {
  const hex = hex64(walletPrivateKey, 'wallet private key');
  const seed = crypto.createHmac('sha256', Buffer.from(hex, 'hex')).update(label).digest();
  return { publicKey: ed25519PublicKeyHex(ed25519PrivateKey(seed.toString('hex'))), secretKey: seed.toString('hex') };
}

/** Checksummed address of a wallet private key. */
export function walletAddress(walletPrivateKey: string): string {
  return new Wallet(`0x${hex64(walletPrivateKey, 'wallet private key')}`).address;
}

// ─── Validation / conversion helpers ─────────────────────────────────────────

/** Lowercase `0x` + 40 hex — the canonical `ad` of every signed payload. */
export function normalizeAddress(address: string): string {
  const a = address.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(a)) throw new ActionableError(`address must be a 40-hex Ethereum address, got "${address}"`);
  return `0x${a}`;
}

/** clientId: 1–36 chars of [A-Za-z0-9_-] (docs). Signed verbatim — case is preserved. */
export function validateClientId(clientId: string): string {
  if (!/^[A-Za-z0-9_-]{1,36}$/.test(clientId)) {
    throw new ActionableError(`clientId must be 1-36 characters of [A-Za-z0-9_-], got "${clientId}"`);
  }
  return clientId;
}

export function validateAccountIndex(index: number, opts: { allowAll?: boolean } = {}): number {
  if (Number.isInteger(index) && index >= 0 && index <= MAX_ACCOUNT_INDEX) return index;
  if (opts.allowAll && index === ALL_SUBACCOUNTS) return index;
  throw new ActionableError(`accountIndex must be an integer 0-9${opts.allowAll ? ' or 255 (all subaccounts)' : ''}, got ${index}`);
}

export function validateEpochUs(value: string, label: string): string {
  if (!/^[0-9]{15,17}$/.test(value)) throw new ActionableError(`${label} must be an epoch-microseconds integer string, got "${value}"`);
  return value;
}

export function validateQuantums(value: string, label = 'amount'): string {
  if (!/^[0-9]+$/.test(value) || /^0+$/.test(value)) {
    throw new ActionableError(`${label} must be a positive base-10 integer string of quantums, got "${value}"`);
  }
  return value;
}

/** Human decimal → engine integer (ticks / quantums). Rejects values that are not an exact multiple. */
export function toEngineInt(value: string, unit: string, label: string): string {
  const n = new Decimal(value).div(new Decimal(unit));
  if (!n.isInteger()) throw new ActionableError(`${label} ${value} is not a multiple of ${unit}`);
  if (n.isNegative()) throw new ActionableError(`${label} ${value} must not be negative`);
  return n.toFixed(0);
}

/** Monotonic nanosecond clock (ms resolution, +1 ns on collisions) — `ct` doubles as a replay nonce. */
export class NsClock {
  private last = 0n;
  constructor(private readonly nowMs: () => number = Date.now) {}
  next(): string {
    let ns = BigInt(this.nowMs()) * 1_000_000n;
    if (ns <= this.last) ns = this.last + 1n;
    this.last = ns;
    return ns.toString();
  }
}

/** Default order expiry in epoch µs: now + `days` days. */
export function defaultGoodTilTimeUs(days: number, nowMs: number = Date.now()): string {
  return `${nowMs + days * 86_400_000}000`;
}

// ─── Scheme 1: typed canonical payloads ──────────────────────────────────────

export interface OrderSignFields {
  /** Master address; lowercased here. */
  address: string;
  accountIndex: number;
  clientId?: string;
  /** X-Timestamp, ns decimal string. */
  ct: string;
  marketId: number;
}

export interface PlaceSignFields extends OrderSignFields {
  /** Order expiry, epoch µs string; signed as ns (× 1000). */
  goodTilTimeUs: string;
  /** 1 = place, 4 = untriggered TPSL. */
  op: 1 | 4;
  priceTicks: string;
  quantityQuantums: string;
  reduceOnly: boolean;
  side: OrderSide;
  timeInForce: TimeInForce;
}

/** `{"ad","ai",["c"],"ct","g","m","op","p","q","r","s","t","v":1}` */
export function placeOrderPayload(f: PlaceSignFields): string {
  return (
    `{"ad":"${normalizeAddress(f.address)}","ai":${f.accountIndex},` +
    (f.clientId ? `"c":"${f.clientId}",` : '') +
    `"ct":${f.ct},"g":${f.goodTilTimeUs}000,"m":${f.marketId},"op":${f.op},` +
    `"p":${f.priceTicks},"q":${f.quantityQuantums},"r":${f.reduceOnly ? 1 : 0},` +
    `"s":${ORDERSIGN_SIDE[f.side]},"t":${ORDERSIGN_TIF[f.timeInForce]},"v":1}`
  );
}

export interface CancelSignFields extends OrderSignFields {
  orderId?: string;
}

/** `{"ad","ai",["c"],"ct",["id"],"m","op":2,"v":1}` — exactly one of id / c. */
export function cancelOrderPayload(f: CancelSignFields): string {
  return (
    `{"ad":"${normalizeAddress(f.address)}","ai":${f.accountIndex},` +
    (f.clientId ? `"c":"${f.clientId}",` : '') +
    `"ct":${f.ct},` +
    (f.orderId ? `"id":"${f.orderId}",` : '') +
    `"m":${f.marketId},"op":${ORDERSIGN_OP.CANCEL},"v":1}`
  );
}

export interface ModifySignFields extends OrderSignFields {
  orderId?: string;
  goodTilTimeUs: string;
  priceTicks: string;
  quantityQuantums: string;
  reduceOnly: boolean;
  side: OrderSide;
  timeInForce: TimeInForce;
}

/** `{"ad","ai",["c"],"ct","g",["id"],"m","op":3,"p","q","r","s","t","v":1}` */
export function modifyOrderPayload(f: ModifySignFields): string {
  return (
    `{"ad":"${normalizeAddress(f.address)}","ai":${f.accountIndex},` +
    (f.clientId ? `"c":"${f.clientId}",` : '') +
    `"ct":${f.ct},"g":${f.goodTilTimeUs}000,` +
    (f.orderId ? `"id":"${f.orderId}",` : '') +
    `"m":${f.marketId},"op":${ORDERSIGN_OP.MODIFY},` +
    `"p":${f.priceTicks},"q":${f.quantityQuantums},"r":${f.reduceOnly ? 1 : 0},` +
    `"s":${ORDERSIGN_SIDE[f.side]},"t":${ORDERSIGN_TIF[f.timeInForce]},"v":1}`
  );
}

/** TransferV1: `{"ad","af","at","ct","n","op":6,"q","v":1}` (q = quote quantums, unquoted; n verbatim). */
export function transferPayload(f: { address: string; fromAccountIndex: number; toAccountIndex: number; ct: string; nonce: string; amount: string }): string {
  return (
    `{"ad":"${normalizeAddress(f.address)}","af":${f.fromAccountIndex},"at":${f.toAccountIndex},` +
    `"ct":${f.ct},"n":${JSON.stringify(f.nonce)},"op":${ORDERSIGN_OP.TRANSFER},"q":${f.amount},"v":1}`
  );
}

/** WithdrawV1: `{"ad","ai","ct","n","op":5,"q",["sa"],"v":1}` — `sa` only when spotAssetId > 0. */
export function withdrawPayload(f: { address: string; accountIndex: number; ct: string; nonce: string; amount: string; spotAssetId?: number }): string {
  return (
    `{"ad":"${normalizeAddress(f.address)}","ai":${f.accountIndex},"ct":${f.ct},"n":${JSON.stringify(f.nonce)},` +
    `"op":${ORDERSIGN_OP.WITHDRAW},"q":${f.amount},` +
    (f.spotAssetId && f.spotAssetId > 0 ? `"sa":${f.spotAssetId},` : '') +
    `"v":1}`
  );
}

// ─── Scheme 2: legacy message ────────────────────────────────────────────────

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeysDeep(v);
    }
    return out;
  }
  return value;
}

/** JSON with keys sorted at every level and no whitespace. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

/** `timestamp + action + canonicalJson(body)`; a signed GET has no body → `timestamp + action`. */
export function legacyMessage(timestamp: string, action: string, body?: Record<string, unknown>): string {
  return timestamp + action + (body === undefined ? '' : canonicalJson(body));
}

/** Scheme-2 action for a REST path: its final camelCase segment (`/v1/affiliate/claimStatus` → `claimStatus`). */
export function actionFromPath(path: string): string {
  const clean = path.split('?')[0].replace(/\/+$/, '');
  return clean.slice(clean.lastIndexOf('/') + 1);
}

// ─── Wallet (EIP-712) ────────────────────────────────────────────────────────

export interface TypedData {
  domain: TypedDataDomain;
  types: Record<string, TypedDataField[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

/**
 * createApiKey typed data. With a nonce: the combined type (…validUntil, nonce, accountIndex) — the docs'
 * recommended replay-protected form. Without: index 0 → index-less legacy type, non-zero (incl. 255) → the
 * accountIndex-bearing type.
 */
export function createApiKeyTypedData(p: {
  chainId: number;
  apiWalletName: string;
  publicKey: string;
  validUntil: number;
  accountIndex: number;
  nonce?: string;
}): TypedData {
  const fields: TypedDataField[] = [
    { name: 'apiWalletName', type: 'string' },
    { name: 'apiWalletPublicKey', type: 'string' },
    { name: 'validUntil', type: 'uint256' },
  ];
  const message: Record<string, unknown> = { apiWalletName: p.apiWalletName, apiWalletPublicKey: p.publicKey, validUntil: p.validUntil };
  if (p.nonce !== undefined) {
    fields.push({ name: 'nonce', type: 'string' }, { name: 'accountIndex', type: 'uint8' });
    message.nonce = p.nonce;
    message.accountIndex = p.accountIndex;
  } else if (p.accountIndex !== 0) {
    fields.push({ name: 'accountIndex', type: 'uint8' });
    message.accountIndex = p.accountIndex;
  }
  return { domain: { name: EIP712_DOMAIN_NAME.apiKey, version: '1', chainId: p.chainId }, types: { CreateApiKey: fields }, primaryType: 'CreateApiKey', message };
}

/** revokeApiKey typed data — like createApiKey without validUntil. */
export function revokeApiKeyTypedData(p: { chainId: number; apiWalletName: string; publicKey: string; accountIndex: number; nonce?: string }): TypedData {
  const fields: TypedDataField[] = [
    { name: 'apiWalletName', type: 'string' },
    { name: 'apiWalletPublicKey', type: 'string' },
  ];
  const message: Record<string, unknown> = { apiWalletName: p.apiWalletName, apiWalletPublicKey: p.publicKey };
  if (p.nonce !== undefined) {
    fields.push({ name: 'nonce', type: 'string' }, { name: 'accountIndex', type: 'uint8' });
    message.nonce = p.nonce;
    message.accountIndex = p.accountIndex;
  } else if (p.accountIndex !== 0) {
    fields.push({ name: 'accountIndex', type: 'uint8' });
    message.accountIndex = p.accountIndex;
  }
  return { domain: { name: EIP712_DOMAIN_NAME.apiKey, version: '1', chainId: p.chainId }, types: { RevokeApiKey: fields }, primaryType: 'RevokeApiKey', message };
}

/** withdraw typed data: `Withdraw` (USDG) or `SpotAssetWithdraw` under the "Arcus Spot Withdraw" domain. */
export function withdrawTypedData(p: {
  chainId: number;
  verifyingContract: string;
  ethereumAddress: string;
  accountIndex: number;
  amount: string;
  nonce: string;
  spotAssetId?: number;
}): TypedData {
  const spot = !!p.spotAssetId && p.spotAssetId > 0;
  const domain = { name: spot ? EIP712_DOMAIN_NAME.spotWithdraw : EIP712_DOMAIN_NAME.withdraw, version: '1', chainId: p.chainId, verifyingContract: p.verifyingContract };
  if (spot) {
    return {
      domain,
      types: {
        SpotAssetWithdraw: [
          { name: 'ethereumAddress', type: 'address' },
          { name: 'accountIndex', type: 'uint8' },
          { name: 'spotAssetId', type: 'uint16' },
          { name: 'amount', type: 'uint256' },
          { name: 'nonce', type: 'string' },
        ],
      },
      primaryType: 'SpotAssetWithdraw',
      message: { ethereumAddress: p.ethereumAddress, accountIndex: p.accountIndex, spotAssetId: p.spotAssetId, amount: p.amount, nonce: p.nonce },
    };
  }
  return {
    domain,
    types: {
      Withdraw: [
        { name: 'ethereumAddress', type: 'address' },
        { name: 'accountIndex', type: 'uint8' },
        { name: 'amount', type: 'uint256' },
        { name: 'nonce', type: 'string' },
      ],
    },
    primaryType: 'Withdraw',
    message: { ethereumAddress: p.ethereumAddress, accountIndex: p.accountIndex, amount: p.amount, nonce: p.nonce },
  };
}

export function transferTypedData(p: {
  chainId: number;
  verifyingContract: string;
  ethereumAddress: string;
  fromAccountIndex: number;
  toAccountIndex: number;
  amount: string;
  nonce: string;
}): TypedData {
  return {
    domain: { name: EIP712_DOMAIN_NAME.transfer, version: '1', chainId: p.chainId, verifyingContract: p.verifyingContract },
    types: {
      Transfer: [
        { name: 'ethereumAddress', type: 'address' },
        { name: 'fromAccountIndex', type: 'uint8' },
        { name: 'toAccountIndex', type: 'uint8' },
        { name: 'amount', type: 'uint256' },
        { name: 'nonce', type: 'string' },
      ],
    },
    primaryType: 'Transfer',
    message: { ethereumAddress: p.ethereumAddress, fromAccountIndex: p.fromAccountIndex, toAccountIndex: p.toAccountIndex, amount: p.amount, nonce: p.nonce },
  };
}

/** 65-byte `0x…` signature → `{ r, s, v }` with v normalized to 27/28 (0x1b / 0x1c). */
export function splitEthSignature(sig: string): EthSignature {
  const r = sig.slice(0, 66);
  const s = `0x${sig.slice(66, 130)}`;
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { r, s, v: `0x${v.toString(16)}` };
}

/** Signs EIP-712 typed data with the wallet key and splits the result for the request body. */
export async function signTypedData(walletPrivateKey: string, td: TypedData): Promise<EthSignature> {
  const wallet = new Wallet(`0x${hex64(walletPrivateKey, 'wallet private key')}`);
  return splitEthSignature(await wallet.signTypedData(td.domain, td.types, td.message));
}
