/**
 * Minimal Solana plumbing for Pacifica's on-chain USDC deposit (and the testnet USDP faucet), written
 * against the official Python SDK `rest/deposit.py` and the Pacifica MCP server's `tools/deposit.ts`
 * (which use solders / @solana/web3.js + Anchor). Only what those two instructions need: PDA / ATA
 * derivation, legacy message compilation (same account ordering as web3.js `Transaction.compileMessage`),
 * signing and JSON-RPC submission. No new dependencies: ed25519 point decompression uses BigInt.
 */
import { createHash } from 'crypto';
import bs58 from 'bs58';
import Decimal from 'decimal.js';
import { request } from '../../core/http';
import {
  DEPOSIT_DISCRIMINATOR,
  MINT_TEST_USDC_DISCRIMINATOR,
  PACIFICA_PROGRAM_IDS,
  PACIFICA_USDC_MINTS,
  USDC_DECIMALS,
  type PacificaEnv,
} from './constants';
import type { PacificaSigner } from './signing';

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
export const COMPUTE_BUDGET_PROGRAM_ID = 'ComputeBudget111111111111111111111111111111';

// ─── ed25519 curve check (for PDA derivation) ───────────────────────────

const P = 2n ** 255n - 19n;

function mod(a: bigint, m = P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m = P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

const D = mod(-121665n * modPow(121666n, P - 2n));

/**
 * True when 32 bytes decode to a valid ed25519 point (RFC 8032 decoding, as noble's
 * `ExtendedPoint.fromHex` used by web3.js `PublicKey.isOnCurve`).
 */
export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  const signBit = (bytes[31] & 0x80) !== 0;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const x2 = mod(u * modPow(v, P - 2n));
  if (x2 === 0n) return !signBit; // x = 0 with the sign bit set is rejected
  return modPow(x2, (P - 1n) / 2n) === 1n; // Euler's criterion: x² must be a quadratic residue
}

// ─── Addresses ──────────────────────────────────────────────────────────

export function decodePubkey(value: string): Uint8Array {
  const bytes = bs58.decode(value);
  if (bytes.length !== 32) throw new Error(`Invalid Solana address "${value}"`);
  return bytes;
}

/** web3.js `PublicKey.findProgramAddressSync`. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): [string, number] {
  const program = decodePubkey(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256');
    for (const s of seeds) {
      if (s.length > 32) throw new Error('PDA seed longer than 32 bytes');
      h.update(s);
    }
    h.update(Uint8Array.of(bump));
    h.update(program);
    h.update(Buffer.from('ProgramDerivedAddress'));
    const candidate = new Uint8Array(h.digest());
    if (!isOnCurve(candidate)) return [bs58.encode(candidate), bump];
  }
  throw new Error('Unable to find a viable program address');
}

/** Associated token account of `owner` for `mint` (classic SPL token program). */
export function associatedTokenAddress(owner: string, mint: string): string {
  return findProgramAddress([decodePubkey(owner), decodePubkey(TOKEN_PROGRAM_ID), decodePubkey(mint)], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}

// ─── Instructions & messages ────────────────────────────────────────────

export interface AccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

export interface Instruction {
  programId: string;
  keys: AccountMeta[];
  data: Uint8Array;
}

function shortVec(n: number): number[] {
  const out: number[] = [];
  let v = n;
  for (;;) {
    let elem = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(elem);
      return out;
    }
    elem |= 0x80;
    out.push(elem);
  }
}

const LOCALE_SORT: Intl.CollatorOptions = {
  localeMatcher: 'best fit',
  usage: 'sort',
  sensitivity: 'variant',
  ignorePunctuation: false,
  numeric: false,
  caseFirst: 'lower',
};

/** Serialize a legacy message with web3.js's account ordering (signers, writables, then pubkey locale order). */
export function compileLegacyMessage(feePayer: string, instructions: Instruction[], recentBlockhash: string): Uint8Array {
  const metas: AccountMeta[] = [];
  const programIds: string[] = [];
  for (const ix of instructions) {
    for (const k of ix.keys) metas.push({ ...k });
    if (!programIds.includes(ix.programId)) programIds.push(ix.programId);
  }
  for (const id of programIds) metas.push({ pubkey: id, isSigner: false, isWritable: false });

  const unique: AccountMeta[] = [];
  for (const m of metas) {
    const existing = unique.find((u) => u.pubkey === m.pubkey);
    if (existing) {
      existing.isWritable = existing.isWritable || m.isWritable;
      existing.isSigner = existing.isSigner || m.isSigner;
    } else unique.push(m);
  }
  unique.sort((x, y) => {
    if (x.isSigner !== y.isSigner) return x.isSigner ? -1 : 1;
    if (x.isWritable !== y.isWritable) return x.isWritable ? -1 : 1;
    return x.pubkey.localeCompare(y.pubkey, 'en', LOCALE_SORT);
  });
  const payerIdx = unique.findIndex((u) => u.pubkey === feePayer);
  if (payerIdx > -1) unique.splice(payerIdx, 1);
  unique.unshift({ pubkey: feePayer, isSigner: true, isWritable: true });

  let numSigners = 0;
  let numReadonlySigned = 0;
  let numReadonlyUnsigned = 0;
  const signed: string[] = [];
  const unsigned: string[] = [];
  for (const m of unique) {
    if (m.isSigner) {
      signed.push(m.pubkey);
      numSigners++;
      if (!m.isWritable) numReadonlySigned++;
    } else {
      unsigned.push(m.pubkey);
      if (!m.isWritable) numReadonlyUnsigned++;
    }
  }
  const keys = signed.concat(unsigned);

  const bytes: number[] = [numSigners, numReadonlySigned, numReadonlyUnsigned, ...shortVec(keys.length)];
  for (const k of keys) bytes.push(...decodePubkey(k));
  bytes.push(...decodePubkey(recentBlockhash));
  bytes.push(...shortVec(instructions.length));
  for (const ix of instructions) {
    bytes.push(keys.indexOf(ix.programId));
    bytes.push(...shortVec(ix.keys.length));
    for (const k of ix.keys) bytes.push(keys.indexOf(k.pubkey));
    bytes.push(...shortVec(ix.data.length));
    bytes.push(...ix.data);
  }
  return Uint8Array.from(bytes);
}

/** Wire format with one signer (the fee payer). */
export function serializeTransaction(message: Uint8Array, signature: Uint8Array): Uint8Array {
  if (signature.length !== 64) throw new Error('signature must be 64 bytes');
  const out = new Uint8Array(1 + 64 + message.length);
  out[0] = 1;
  out.set(signature, 1);
  out.set(message, 65);
  return out;
}

function u64le(value: bigint): Uint8Array {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value);
  return new Uint8Array(b);
}

/** USDC decimal string → base units (6 decimals), rejecting extra precision. */
export function usdcToBaseUnits(amount: string): bigint {
  const d = new Decimal(amount);
  if (!d.isFinite() || d.lte(0)) throw new Error('amount must be a positive number');
  if (d.decimalPlaces() > USDC_DECIMALS) throw new Error(`amount has more than ${USDC_DECIMALS} decimals`);
  return BigInt(d.mul(new Decimal(10).pow(USDC_DECIMALS)).toFixed(0));
}

export interface PacificaOnchainConfig {
  programId: string;
  usdcMint: string;
}

export function onchainConfig(env: PacificaEnv, overrides: Partial<PacificaOnchainConfig> = {}): PacificaOnchainConfig {
  return {
    programId: overrides.programId ?? PACIFICA_PROGRAM_IDS[env],
    usdcMint: overrides.usdcMint ?? PACIFICA_USDC_MINTS[env],
  };
}

export function centralStateAddress(programId: string): string {
  return findProgramAddress([Buffer.from('central_state')], programId)[0];
}

export interface DepositAccounts {
  depositor: string;
  depositorUsdcAccount: string;
  centralState: string;
  pacificaVault: string;
  usdcMint: string;
  eventAuthority: string;
  programId: string;
}

export function depositAccounts(depositor: string, cfg: PacificaOnchainConfig): DepositAccounts {
  const centralState = centralStateAddress(cfg.programId);
  return {
    depositor,
    depositorUsdcAccount: associatedTokenAddress(depositor, cfg.usdcMint),
    centralState,
    pacificaVault: associatedTokenAddress(centralState, cfg.usdcMint),
    usdcMint: cfg.usdcMint,
    eventAuthority: findProgramAddress([Buffer.from('__event_authority')], cfg.programId)[0],
    programId: cfg.programId,
  };
}

/** Anchor `deposit(amount: u64)`; account order from the program IDL. */
export function depositInstruction(a: DepositAccounts, baseUnits: bigint): Instruction {
  const w = (pubkey: string, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
  const r = (pubkey: string): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
  return {
    programId: a.programId,
    keys: [
      w(a.depositor, true),
      w(a.depositorUsdcAccount),
      w(a.centralState),
      w(a.pacificaVault),
      r(TOKEN_PROGRAM_ID),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
      r(a.usdcMint),
      r(SYSTEM_PROGRAM_ID),
      r(a.eventAuthority),
      r(a.programId),
    ],
    data: Uint8Array.from([...DEPOSIT_DISCRIMINATOR, ...u64le(baseUnits)]),
  };
}

/** Anchor `mint_test_usdc(amount: u64)` — testnet program only. */
export function mintTestUsdcInstruction(user: string, cfg: PacificaOnchainConfig, baseUnits: bigint): Instruction {
  const userAccount = findProgramAddress([Buffer.from('user_account'), decodePubkey(user)], cfg.programId)[0];
  return {
    programId: cfg.programId,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: userAccount, isSigner: false, isWritable: true },
      { pubkey: associatedTokenAddress(user, cfg.usdcMint), isSigner: false, isWritable: true },
      { pubkey: cfg.usdcMint, isSigner: false, isWritable: true },
      { pubkey: centralStateAddress(cfg.programId), isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([...MINT_TEST_USDC_DISCRIMINATOR, ...u64le(baseUnits)]),
  };
}

/** ComputeBudget `SetComputeUnitPrice(micro_lamports)` (priority fee). */
export function computeUnitPriceInstruction(microLamports: bigint): Instruction {
  return { programId: COMPUTE_BUDGET_PROGRAM_ID, keys: [], data: Uint8Array.from([3, ...u64le(microLamports)]) };
}

// ─── JSON-RPC ───────────────────────────────────────────────────────────

let rpcId = 0;

export async function solanaRpc<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const res = await request<{ result?: T; error?: { code: number; message: string; data?: unknown } }>(rpcUrl, {
    method: 'POST',
    body: { jsonrpc: '2.0', id: ++rpcId, method, params },
  });
  if (res?.error) {
    const e = new Error(`Solana RPC ${method} failed: ${res.error.message} (${res.error.code})`);
    (e as Error & { data?: unknown }).data = res.error.data;
    throw e;
  }
  return res.result as T;
}

export interface SendTransactionResult {
  signature: string;
  confirmationStatus?: string;
  slot?: number;
}

/**
 * Build, sign (signer = fee payer) and submit a transaction; poll `getSignatureStatuses` until
 * `confirmed` unless `confirm` is false.
 */
export async function signAndSend(opts: {
  rpcUrl: string;
  signer: PacificaSigner;
  instructions: Instruction[];
  confirm?: boolean;
  timeoutMs?: number;
}): Promise<SendTransactionResult> {
  const { value } = await solanaRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(opts.rpcUrl, 'getLatestBlockhash', [
    { commitment: 'confirmed' },
  ]);
  const message = compileLegacyMessage(opts.signer.publicKey, opts.instructions, value.blockhash);
  const signature = await opts.signer.sign(message);
  const wire = serializeTransaction(message, signature);
  const txSig = await solanaRpc<string>(opts.rpcUrl, 'sendTransaction', [
    Buffer.from(wire).toString('base64'),
    { encoding: 'base64', preflightCommitment: 'confirmed' },
  ]);
  if (opts.confirm === false) return { signature: txSig };
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = await solanaRpc<{ value: Array<{ slot: number; confirmationStatus?: string; err: unknown } | null> }>(
      opts.rpcUrl,
      'getSignatureStatuses',
      [[txSig]],
    );
    const s = st.value[0];
    if (s?.err) throw new Error(`Transaction ${txSig} failed: ${JSON.stringify(s.err)}`);
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
      return { signature: txSig, confirmationStatus: s.confirmationStatus, slot: s.slot };
    }
  }
  return { signature: txSig, confirmationStatus: 'unconfirmed (timed out waiting; check an explorer)' };
}
