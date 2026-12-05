import { encode } from '@msgpack/msgpack';
import DecimalJs from 'decimal.js';
import { getBytes, keccak256, recoverAddress, Signature, SigningKey, TypedDataEncoder, Wallet } from 'ethers';
import type { TypedDataField } from '../../core/types';
import { L1_DOMAIN } from './constants';

/** decimal.js with enough precision for any price/size arithmetic (default precision is 20 digits). */
export const Decimal = DecimalJs.clone({ precision: 60, toExpNeg: -60, toExpPos: 60 });
export type Decimal = DecimalJs;

/**
 * Hyperliquid has two signing schemes (docs: Signing; Python SDK `hyperliquid/utils/signing.py`):
 *
 * 1. L1 actions (orders, cancels, leverage, TWAP, vault/sub-account transfers, …) — "phantom agent":
 *      hash = keccak256( msgpack(action) ‖ nonce(u64 BE) ‖ 0x00 | 0x01‖vaultAddress(20B) [‖ 0x00‖expiresAfter(u64 BE)] )
 *      EIP-712 sign Agent{ source: 'a' (mainnet) | 'b' (testnet), connectionId: hash } in domain Exchange/1/1337.
 *    msgpack is field-order sensitive: actions must be built with keys in the server's struct order
 *    (the builders in client.ts do this) and numbers as trimmed decimal strings.
 *
 * 2. User-signed actions (transfers, withdrawals, agent / builder approvals, abstraction) — EIP-712
 *    `HyperliquidTransaction:<Name>` in domain HyperliquidSignTransaction/1/<signatureChainId>.
 */

export interface HyperliquidSignature {
  r: string;
  s: string;
  v: number;
}

const AGENT_TYPES: Record<string, TypedDataField[]> = {
  Agent: [
    { name: 'source', type: 'string' },
    { name: 'connectionId', type: 'bytes32' },
  ],
};

// ─── Number formatting ──────────────────────────────────────────────────────────────────

/**
 * Wire format for prices and sizes: plain decimal, no exponent, trailing zeros removed
 * ("30000.00" → "30000", "0.10" → "0.1"). Mirrors the SDK's float_to_wire, which also rejects
 * more than 8 decimals. Signatures cover these exact strings.
 */
export function toWire(value: string | number, name = 'value'): string {
  let d: DecimalJs;
  try {
    d = new Decimal(typeof value === 'number' ? value.toString() : value.trim());
  } catch {
    throw new Error(`${name} must be a decimal number, got "${value}"`);
  }
  if (!d.isFinite()) throw new Error(`${name} must be finite, got "${value}"`);
  if (d.decimalPlaces() > 8) throw new Error(`${name} has more than 8 decimals: "${value}"`);
  if (d.isZero()) return '0';
  return d.toFixed();
}

/** Decimal amount → integer with `decimals` implied decimals (e.g. USD → 6-decimal int for `ntli`/`usd`). */
export function toScaledInt(value: string | number, decimals: number, name = 'amount'): number {
  const d = new Decimal(typeof value === 'number' ? value.toString() : value.trim()).mul(new Decimal(10).pow(decimals));
  if (!d.isInteger()) throw new Error(`${name} supports at most ${decimals} decimals, got "${value}"`);
  const n = d.toNumber();
  if (!Number.isSafeInteger(n)) throw new Error(`${name} is out of range: "${value}"`);
  return n;
}

export const toUsdInt = (value: string | number, name = 'amount') => toScaledInt(value, 6, name);

export function isCloid(value: string): boolean {
  return /^0x[0-9a-fA-F]{32}$/.test(value);
}

export function isAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

export function normalizeAddress(value: string, name = 'address'): string {
  const v = value.trim();
  if (!isAddress(v)) throw new Error(`${name} must be a 42-character 0x address, got "${value}"`);
  return v.toLowerCase();
}

export function normalizePrivateKey(value: string): string {
  const v = value.trim();
  const k = v.startsWith('0x') ? v : `0x${v}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error('private key must be 32 bytes hex (64 hex chars, optional 0x prefix)');
  return k;
}

export function addressFromPrivateKey(privateKey: string): string {
  return new Wallet(normalizePrivateKey(privateKey)).address;
}

// ─── L1 actions (phantom agent) ─────────────────────────────────────────────────────────

/** keccak256 of msgpack(action) ‖ nonce ‖ vault marker [‖ expiresAfter]. Returns 0x-hex. */
export function actionHash(action: unknown, nonce: number, vaultAddress?: string | null, expiresAfter?: number | null): string {
  const actionBytes = encode(action, { ignoreUndefined: true });
  const parts: Uint8Array[] = [actionBytes, u64(nonce)];
  if (vaultAddress) {
    parts.push(Uint8Array.of(1), getBytes(normalizeAddress(vaultAddress, 'vaultAddress')));
  } else {
    parts.push(Uint8Array.of(0));
  }
  if (expiresAfter !== undefined && expiresAfter !== null) {
    parts.push(Uint8Array.of(0), u64(expiresAfter));
  }
  return keccak256(concat(parts));
}

export function constructPhantomAgent(hash: string, isMainnet: boolean): { source: string; connectionId: string } {
  return { source: isMainnet ? 'a' : 'b', connectionId: hash };
}

export interface SignL1Params {
  privateKey: string;
  action: unknown;
  nonce: number;
  isMainnet: boolean;
  vaultAddress?: string | null;
  expiresAfter?: number | null;
}

/** EIP-712 digest for an L1 action (exposed for tests / recovery). */
export function l1Digest(p: Omit<SignL1Params, 'privateKey'>): string {
  const agent = constructPhantomAgent(actionHash(p.action, p.nonce, p.vaultAddress, p.expiresAfter), p.isMainnet);
  return TypedDataEncoder.hash(L1_DOMAIN, AGENT_TYPES, agent);
}

export function signL1Action(p: SignL1Params): HyperliquidSignature {
  return signDigest(p.privateKey, l1Digest(p));
}

export function recoverL1Signer(p: Omit<SignL1Params, 'privateKey'>, sig: HyperliquidSignature): string {
  return recoverAddress(l1Digest(p), Signature.from(sig));
}

// ─── User-signed actions ────────────────────────────────────────────────────────────────

export interface UserSignedType {
  primaryType: string;
  fields: TypedDataField[];
}

const f = (name: string, type: string): TypedDataField => ({ name, type });

/**
 * EIP-712 field lists per action type (Python SDK signing.py; docs: Exchange endpoint). `sendToEvmWithData`, `cDeposit`
 * and `cWithdraw` are not in the Python SDK: their field lists come from the docs-linked TypeScript SDK
 * (nktkas/hyperliquid) and are confirmed by a testnet signer-recovery probe (see COVERAGE.md → Verification).
 */
export const USER_SIGNED_TYPES: Record<string, UserSignedType> = {
  usdSend: {
    primaryType: 'HyperliquidTransaction:UsdSend',
    fields: [f('hyperliquidChain', 'string'), f('destination', 'string'), f('amount', 'string'), f('time', 'uint64')],
  },
  spotSend: {
    primaryType: 'HyperliquidTransaction:SpotSend',
    fields: [f('hyperliquidChain', 'string'), f('destination', 'string'), f('token', 'string'), f('amount', 'string'), f('time', 'uint64')],
  },
  withdraw3: {
    primaryType: 'HyperliquidTransaction:Withdraw',
    fields: [f('hyperliquidChain', 'string'), f('destination', 'string'), f('amount', 'string'), f('time', 'uint64')],
  },
  usdClassTransfer: {
    primaryType: 'HyperliquidTransaction:UsdClassTransfer',
    fields: [f('hyperliquidChain', 'string'), f('amount', 'string'), f('toPerp', 'bool'), f('nonce', 'uint64')],
  },
  sendAsset: {
    primaryType: 'HyperliquidTransaction:SendAsset',
    fields: [
      f('hyperliquidChain', 'string'),
      f('destination', 'string'),
      f('sourceDex', 'string'),
      f('destinationDex', 'string'),
      f('token', 'string'),
      f('amount', 'string'),
      f('fromSubAccount', 'string'),
      f('nonce', 'uint64'),
    ],
  },
  approveAgent: {
    primaryType: 'HyperliquidTransaction:ApproveAgent',
    fields: [f('hyperliquidChain', 'string'), f('agentAddress', 'address'), f('agentName', 'string'), f('nonce', 'uint64')],
  },
  approveBuilderFee: {
    primaryType: 'HyperliquidTransaction:ApproveBuilderFee',
    fields: [f('hyperliquidChain', 'string'), f('maxFeeRate', 'string'), f('builder', 'address'), f('nonce', 'uint64')],
  },
  userDexAbstraction: {
    primaryType: 'HyperliquidTransaction:UserDexAbstraction',
    fields: [f('hyperliquidChain', 'string'), f('user', 'address'), f('enabled', 'bool'), f('nonce', 'uint64')],
  },
  userSetAbstraction: {
    primaryType: 'HyperliquidTransaction:UserSetAbstraction',
    fields: [f('hyperliquidChain', 'string'), f('user', 'address'), f('abstraction', 'string'), f('nonce', 'uint64')],
  },
  sendToEvmWithData: {
    primaryType: 'HyperliquidTransaction:SendToEvmWithData',
    fields: [
      f('hyperliquidChain', 'string'),
      f('token', 'string'),
      f('amount', 'string'),
      f('sourceDex', 'string'),
      f('destinationRecipient', 'string'),
      f('addressEncoding', 'string'),
      f('destinationChainId', 'uint32'),
      f('gasLimit', 'uint64'),
      f('data', 'bytes'),
      f('nonce', 'uint64'),
    ],
  },
  // Staking / multi-sig: not wrapped by the CLI (out of scope) but registered so `raw --private` signs them correctly.
  cDeposit: {
    primaryType: 'HyperliquidTransaction:CDeposit',
    fields: [f('hyperliquidChain', 'string'), f('wei', 'uint64'), f('nonce', 'uint64')],
  },
  cWithdraw: {
    primaryType: 'HyperliquidTransaction:CWithdraw',
    fields: [f('hyperliquidChain', 'string'), f('wei', 'uint64'), f('nonce', 'uint64')],
  },
  tokenDelegate: {
    primaryType: 'HyperliquidTransaction:TokenDelegate',
    fields: [f('hyperliquidChain', 'string'), f('validator', 'address'), f('wei', 'uint64'), f('isUndelegate', 'bool'), f('nonce', 'uint64')],
  },
  convertToMultiSigUser: {
    primaryType: 'HyperliquidTransaction:ConvertToMultiSigUser',
    fields: [f('hyperliquidChain', 'string'), f('signers', 'string'), f('nonce', 'uint64')],
  },
};

/** Action types that are user-signed (everything else on /exchange is an L1 action). */
export function isUserSignedAction(type: string): boolean {
  return type in USER_SIGNED_TYPES;
}

export function userSignedDomain(signatureChainId: string) {
  return {
    name: 'HyperliquidSignTransaction',
    version: '1',
    chainId: BigInt(signatureChainId),
    verifyingContract: '0x0000000000000000000000000000000000000000',
  };
}

/**
 * EIP-712 digest for a user-signed action. `action` must carry `type`, `signatureChainId` and
 * `hyperliquidChain`; only the fields declared for its type are hashed.
 */
export function userSignedDigest(action: Record<string, unknown>, type?: UserSignedType): string {
  const t = type ?? USER_SIGNED_TYPES[String(action.type)];
  if (!t) throw new Error(`unknown user-signed action type: ${String(action.type)}`);
  const chainId = action.signatureChainId;
  if (typeof chainId !== 'string') throw new Error('user-signed action requires signatureChainId');
  const message: Record<string, unknown> = {};
  for (const field of t.fields) {
    const v = action[field.name];
    if (v === undefined) throw new Error(`user-signed action ${String(action.type)} is missing "${field.name}"`);
    message[field.name] = v;
  }
  return TypedDataEncoder.hash(userSignedDomain(chainId), { [t.primaryType]: t.fields }, message);
}

export function signUserSignedAction(privateKey: string, action: Record<string, unknown>, type?: UserSignedType): HyperliquidSignature {
  return signDigest(privateKey, userSignedDigest(action, type));
}

export function recoverUserSignedSigner(action: Record<string, unknown>, sig: HyperliquidSignature, type?: UserSignedType): string {
  return recoverAddress(userSignedDigest(action, type), Signature.from(sig));
}

// ─── helpers ────────────────────────────────────────────────────────────────────────────

function signDigest(privateKey: string, digest: string): HyperliquidSignature {
  const sig = new SigningKey(normalizePrivateKey(privateKey)).sign(digest);
  return { r: sig.r, s: sig.s, v: sig.v };
}

function u64(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`expected a non-negative integer, got ${n}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
