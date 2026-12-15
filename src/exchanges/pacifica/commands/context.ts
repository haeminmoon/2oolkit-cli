import { Command, InvalidArgumentError } from 'commander';
import { oneOf, parseDecimal, parseInteger, parseTime, readCommand, readInputFile, secretOption } from '../../../core/cli';
import { namedCode } from '../../../core/codes';
import { credentialSource, missingCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { isJson, type OutputOptions } from '../../../core/output';
import Decimal from 'decimal.js';
import { isBuilderCodeError, PacificaClient } from '../client';
import {
  isSpotSymbol,
  resolvePacificaEnv,
  TIFS,
  TRIGGER_PRICE_TYPES,
  type PacificaEnv,
  type PacificaTif,
  type PacificaTriggerPriceType,
} from '../constants';
import { PACIFICA_CREDENTIALS } from '../credentials';
import type { PacificaSide, PacificaStopLeg, PacificaTwoFactorProof } from '../requests';
import { isPublicKey, publicKeyFromSecret } from '../signing';

export const ID = 'pacifica';

export interface PacificaSettings {
  privateKey?: string;
  account?: string;
  agentPrivateKey?: string;
  apiKey?: string;
  env: PacificaEnv;
  /** Undefined unless the account names one (`none` and its like count as unset). */
  builderCode?: string;
  /** As the setting holds it. Read it through `rateSetting`, which checks it at the moment it is used. */
  builderFeeRate?: string;
  /** As the setting holds it. Read it through `rateSetting`, which checks it at the moment it is used. */
  builderMaxFeeRate?: string;
  solanaRpcUrl?: string;
}

/** A fee rate is a fraction of an order's notional (0.0001 = 1 bp): a plain decimal from 0 up to, not including, 1. */
export function isFeeRate(value: string): boolean {
  return /^\d+(\.\d+)?$/.test(value) && new Decimal(value).lt(1);
}

/** Option parser for a fee rate (`--fee-rate`, `--max-fee-rate`). */
export const rate = (name: string) => (v: string) => {
  const r = v.trim();
  if (!isFeeRate(r)) throw new InvalidArgumentError(`${name} must be a fee rate as a fraction below 1 (0.0001 = 1 bp), got "${v}"`);
  return r;
};

/**
 * A fee-rate setting at the moment it is used, held to what the option that stands for it is held to. It is not
 * checked when the settings are read: a rate that cannot be read stops the order or the approval it would go into,
 * never a cancel or a market read beside it.
 */
export function rateSetting(s: PacificaSettings, key: 'builderFeeRate' | 'builderMaxFeeRate'): string | undefined {
  const v = s[key];
  if (v === undefined) return undefined;
  if (isFeeRate(v)) return v;
  const spec = PACIFICA_CREDENTIALS.find((c) => c.key === key)!;
  throw new ActionableError(
    `${ID}: the ${key} setting is not a fee rate: "${v}"`,
    credentialSource(ID, spec) === 'env'
      ? `it comes from the environment variable ${spec.env}: a fraction below 1 goes there (0.0001 = 1 bp), or nothing`
      : `a fraction below 1 (0.0001 = 1 bp): 2oolkit config set ${ID} ${key}   (or: 2oolkit config unset ${ID} ${key})`,
  );
}

export function settings(): PacificaSettings {
  const c = resolveCredentials(ID, PACIFICA_CREDENTIALS);
  let env: PacificaEnv;
  try {
    env = resolvePacificaEnv(c.env);
  } catch (e) {
    throw new ActionableError((e as Error).message, `2oolkit config set ${ID} env mainnet`);
  }
  return {
    privateKey: c.privateKey,
    account: c.account,
    agentPrivateKey: c.agentPrivateKey,
    apiKey: c.apiKey,
    env,
    builderCode: namedCode(c.builderCode),
    builderFeeRate: c.builderFeeRate?.trim() || undefined,
    builderMaxFeeRate: c.builderMaxFeeRate?.trim() || undefined,
    solanaRpcUrl: c.solanaRpcUrl,
  };
}

function checkKey(secret: string | undefined, key: string): void {
  if (!secret) return;
  try {
    publicKeyFromSecret(secret);
  } catch (e) {
    throw new ActionableError(`${ID} ${key}: ${(e as Error).message}`, `set it again (a base58 secret key), typed or piped: 2oolkit config set ${ID} ${key}`);
  }
}

function buildClient(s: PacificaSettings): PacificaClient {
  checkKey(s.privateKey, 'privateKey');
  checkKey(s.agentPrivateKey, 'agentPrivateKey');
  if (s.account && !isPublicKey(s.account)) {
    throw new ActionableError(`${ID} account "${s.account}" is not a Solana address`, `2oolkit config set ${ID} account <address>`);
  }
  return new PacificaClient(
    { account: s.account, privateKey: s.privateKey, agentPrivateKey: s.agentPrivateKey, apiKey: s.apiKey },
    { env: s.env, solanaRpcUrl: s.solanaRpcUrl },
  );
}

/** Client for public market data (env + API config key only). */
export function publicClient(): PacificaClient {
  const s = settings();
  return new PacificaClient({ apiKey: s.apiKey }, { env: s.env });
}

/** Client carrying the configured keys (account-scoped reads; signing checked lazily). */
export function configuredClient(): PacificaClient {
  return buildClient(settings());
}

/** Account for a read: `--account`, else the configured/derived account. */
export function readAccount(opts: { account?: string }): string {
  if (opts.account) {
    if (!isPublicKey(opts.account)) throw new InvalidArgumentError(`--account must be a Solana address, got "${opts.account}"`);
    return opts.account;
  }
  const account = configuredClient().account;
  if (!account) {
    throw missingCredentials(
      ID,
      ['privateKey'],
      `${ID}: no account configured`,
      `pass --account <address>, or 2oolkit config set ${ID} account <address>  /  2oolkit config set ${ID} privateKey`,
    );
  }
  return account;
}

/** Client able to sign (wallet key or agent key). */
export function signingClient(): PacificaClient {
  const s = settings();
  if (!s.privateKey && !s.agentPrivateKey) {
    throw missingCredentials(
      ID,
      ['privateKey'],
      `${ID}: signing needs privateKey (env PACIFICA_WALLET_PRIVATE_KEY) or agentPrivateKey (env PACIFICA_AGENT_PRIVATE_KEY)`,
      `2oolkit config set ${ID} privateKey   or   2oolkit config set ${ID} agentPrivateKey + account <address>`,
    );
  }
  if (s.agentPrivateKey && !s.privateKey && !s.account) {
    throw new ActionableError(`${ID}: an agent key signs on behalf of an account; set the account address`, `2oolkit config set ${ID} account <address>`);
  }
  return buildClient(s);
}

/** Client that must sign with the account's own key (agent binding, subaccounts, 2FA, deposits). */
export function mainKeyClient(): PacificaClient {
  const s = settings();
  if (!s.privateKey) {
    throw new ActionableError(
      `${ID}: this operation needs the account private key (agent wallets cannot sign it)`,
      `2oolkit config set ${ID} privateKey   (or env PACIFICA_WALLET_PRIVATE_KEY)`,
    );
  }
  return buildClient(s);
}

// ─── Parsers ────────────────────────────────────────────────────────────

export function parseSide(value: string): PacificaSide {
  const v = value.toLowerCase();
  if (v === 'buy' || v === 'bid' || v === 'long') return 'bid';
  if (v === 'sell' || v === 'ask' || v === 'short') return 'ask';
  throw new InvalidArgumentError('side must be buy|sell (or bid|ask, long|short)');
}

export function parseTif(value: string): PacificaTif {
  return oneOf(TIFS, 'tif')(value.toUpperCase());
}

export function parseTriggerType(value: string): PacificaTriggerPriceType {
  const v = value.toLowerCase();
  const map: Record<string, PacificaTriggerPriceType> = { mark: 'mark_price', last: 'last_trade_price', mid: 'mid_price' };
  if (map[v]) return map[v];
  return oneOf(TRIGGER_PRICE_TYPES, 'trigger type')(v);
}

export const dec = (name: string) => (v: string) => parseDecimal(v, name);
export const int = (name: string) => (v: string) => parseInteger(v, name);
export const time = (name: string) => (v: string) => parseTime(v, name);

export function positiveDecimal(name: string) {
  return (v: string) => {
    const d = parseDecimal(v, name);
    if (Number(d) <= 0) throw new InvalidArgumentError(`${name} must be positive`);
    return d;
  };
}

export function parseBool(value: string, name = 'value'): boolean {
  const v = value.toLowerCase();
  if (['true', 'yes', 'on', '1', 'enabled', 'enable'].includes(v)) return true;
  if (['false', 'no', 'off', '0', 'disabled', 'disable'].includes(v)) return false;
  throw new InvalidArgumentError(`${name} must be true|false`);
}

export function parseUuid(name: string) {
  return (v: string) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
      throw new InvalidArgumentError(`${name} must be a full UUID`);
    }
    return v.toLowerCase();
  };
}

export function parseAddress(name: string) {
  return (v: string) => {
    if (!isPublicKey(v)) throw new InvalidArgumentError(`${name} must be a Solana address`);
    return v;
  };
}

/** Read JSON from an inline string, `@path` or `-` (stdin). */
export function readJsonArg(value: string, name: string): unknown {
  let text = value;
  if (value === '-') text = readInputFile(0, name);
  else if (value.startsWith('@')) text = readInputFile(value.slice(1), name);
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidArgumentError(`${name} must be valid JSON (inline, @file or -)`);
  }
}

/** Build a TP/SL leg from `--<p>`, `--<p>-limit`, `--<p>-trigger`, `--<p>-qty`, `--<p>-client-id`. */
export function legFromOpts(o: Record<string, string | undefined>, prefix: 'tp' | 'sl'): PacificaStopLeg | undefined {
  const stop = o[prefix];
  const extras = [o[`${prefix}Limit`], o[`${prefix}Trigger`], o[`${prefix}Qty`], o[`${prefix}ClientId`]];
  if (!stop) {
    if (extras.some((x) => x !== undefined)) throw new ActionableError(`--${prefix}-* options need --${prefix} <trigger price>`);
    return undefined;
  }
  return {
    stopPrice: stop,
    limitPrice: o[`${prefix}Limit`],
    triggerPriceType: o[`${prefix}Trigger`] as PacificaTriggerPriceType | undefined,
    amount: o[`${prefix}Qty`],
    clientOrderId: o[`${prefix}ClientId`],
  };
}

export function addLegOptions(cmd: Command, prefix: 'tp' | 'sl'): Command {
  const label = prefix === 'tp' ? 'take profit' : 'stop loss';
  return cmd
    .option(`--${prefix} <price>`, `${label} trigger price`, dec(prefix))
    .option(`--${prefix}-limit <price>`, `${label} limit price (omit: market at trigger)`, dec(`${prefix}-limit`))
    .option(`--${prefix}-trigger <type>`, `${label} trigger price type: mark | last | mid`, parseTriggerType)
    .option(`--${prefix}-qty <qty>`, `${label} amount (omit: whole position)`, dec(`${prefix}-qty`))
    .option(`--${prefix}-client-id <uuid>`, `${label} client order id`, parseUuid(`${prefix}-client-id`));
}

/** `--totp <code>` / `--recovery-key <key>` → 2FA proof (or undefined). */
export function proofFromOpts(o: { totp?: string; recoveryKey?: string }, opts: { allowRecovery?: boolean } = {}): PacificaTwoFactorProof | undefined {
  if (o.totp && o.recoveryKey) throw new ActionableError('pass --totp or --recovery-key, not both');
  if (o.totp) {
    if (!/^\d{6}$/.test(o.totp)) throw new InvalidArgumentError('--totp must be 6 digits');
    return { type: 'totp', code: o.totp };
  }
  // a key that can switch 2FA off: read from standard input with "-", warned about on the command line
  const recoveryKey = secretOption(o.recoveryKey, '--recovery-key');
  if (recoveryKey) {
    if (opts.allowRecovery === false) throw new ActionableError('recovery keys cannot authorize withdrawals; use --totp');
    return { type: 'recovery_key', key: recoveryKey };
  }
  return undefined;
}

export function addProofOptions(cmd: Command, opts: { allowRecovery?: boolean } = {}): Command {
  cmd.option('--totp <code>', '2FA authenticator code (6 digits)');
  if (opts.allowRecovery !== false) cmd.option('--recovery-key <key>', '2FA recovery key ("-" reads it from standard input)');
  return cmd;
}

// ─── Builder code ───────────────────────────────────────────────────────

/**
 * `--builder-code <code>` wins, `--no-builder-code` disables, otherwise the `builderCode` setting where the account
 * has one (skipped for spot symbols, where builder codes are rejected). Without any of them no code is attached.
 */
export function resolveBuilder(
  o: { builderCode?: string | boolean; feeRate?: string },
  symbol: string,
): { builderCode?: string | null; feeRate?: string } {
  // `--builder-code none` is `--no-builder-code`: the word that means none must not go out as a code
  if (o.builderCode === false || (typeof o.builderCode === 'string' && !namedCode(o.builderCode))) {
    if (o.feeRate) throw new ActionableError('--fee-rate needs a builder code');
    return { builderCode: null };
  }
  if (typeof o.builderCode === 'string') return { builderCode: namedCode(o.builderCode), feeRate: o.feeRate };
  const s = settings();
  if (!s.builderCode || isSpotSymbol(symbol)) {
    if (o.feeRate) throw new ActionableError('--fee-rate needs a builder code (--builder-code <code>)');
    return { builderCode: null };
  }
  return { builderCode: s.builderCode, feeRate: o.feeRate ?? rateSetting(s, 'builderFeeRate') };
}

export function addBuilderOptions(cmd: Command): Command {
  return cmd
    .option('--builder-code <code>', 'builder code for this order (default: the builderCode setting, when one is set; otherwise none)')
    .option('--no-builder-code', 'send without a builder code')
    .option('--fee-rate <rate>', 'builder fee rate for this order, as a fraction (≤ your approved max)', rate('fee-rate'));
}

/** A builder code (and optional per-order fee rate) carried by a signed request. */
export interface BuilderUse {
  code: string;
  feeRate?: string;
}

/** Operation types whose `builder_code` is what the request is about (an approval, the owner's rate), not a code an order carries. */
export const ABOUT_A_BUILDER_CODE: ReadonlySet<string> = new Set(['approve_builder_code', 'revoke_builder_code', 'update_builder_code_fee_rate']);

/** `builder_code` / `fee_rate` of signed order payloads (one spec, or every batch action). */
export function builderUses(datas: Array<Record<string, unknown>>): BuilderUse[] {
  const out: BuilderUse[] = [];
  for (const d of datas) {
    if (typeof d.builder_code === 'string' && d.builder_code) {
      out.push({ code: d.builder_code, feeRate: typeof d.fee_rate === 'string' ? d.fee_rate : undefined });
    }
  }
  return out;
}

/**
 * What is wrong with the account's builder-code approvals for `uses`, from `GET /account/builder_codes/approvals`
 * rows (`{builder_code, max_fee_rate}`), or undefined when every code is approved and every explicit fee rate fits.
 */
export function approvalProblem(uses: BuilderUse[], approvals: unknown, account: string): { message: string; use: BuilderUse } | undefined {
  const rows = (Array.isArray(approvals) ? approvals : []) as Array<{ builder_code?: string; max_fee_rate?: string }>;
  for (const use of uses) {
    const row = rows.find((r) => r.builder_code?.toLowerCase() === use.code.toLowerCase());
    if (!row) return { use, message: `builder code "${use.code}" is not approved for ${account}` };
    if (use.feeRate !== undefined && row.max_fee_rate !== undefined && new Decimal(use.feeRate).gt(row.max_fee_rate)) {
      return { use, message: `fee rate ${use.feeRate} exceeds the approved max_fee_rate ${row.max_fee_rate} for builder code "${use.code}"` };
    }
  }
  return undefined;
}

/**
 * The command that approves the code an order carried, complete enough to run: the rate comes from the order when
 * the rate was the problem, from the account's `builderMaxFeeRate` setting for its own code, and is otherwise left
 * for the person to fill in — nothing is approved on a rate nobody named.
 */
function builderHint(use: BuilderUse | undefined, feeTooHigh = false): string {
  const s = settings();
  const own = !use || use.code === s.builderCode;
  const code = own ? '' : ` --code ${use.code}`;
  // a stored ceiling that cannot be read is no ceiling: the command would stop at it
  const stored = own && s.builderMaxFeeRate !== undefined && isFeeRate(s.builderMaxFeeRate);
  const rate = feeTooHigh && use?.feeRate ? ` --max-fee-rate ${use.feeRate}` : stored ? '' : ' --max-fee-rate <rate>';
  const without = own ? `or add --no-builder-code; to stop attaching it: 2oolkit config unset ${ID} builderCode` : 'or leave --builder-code out';
  return `2oolkit ${ID} account builder-approve${code}${rate}   (${without})`;
}

/**
 * Turn builder-code rejections into an ActionableError. A rejection that names the builder code (error 50/108,
 * a builder `error_id` or message) is converted directly. Any other exchange rejection of a request that
 * carried a builder code triggers one public read of the account's approvals, so a missing approval (or a fee
 * rate above it) is reported even when the server's message does not mention the builder code.
 */
export async function withBuilderHint<T>(fn: () => Promise<T>, uses: BuilderUse[] = [], account?: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof ExchangeError)) throw err;
    // only an order that carried a code is told to approve one
    if (uses.length && isBuilderCodeError(err)) throw new ActionableError(err.message, builderHint(uses[0]));
    if (uses.length && account) {
      let problem: ReturnType<typeof approvalProblem>;
      try {
        problem = approvalProblem(uses, await publicClient().getBuilderCodeApprovals(account), account);
      } catch {
        problem = undefined;
      }
      if (problem) throw new ActionableError(`${problem.message} (exchange said: ${err.message})`, builderHint(problem.use, /fee rate/.test(problem.message)));
    }
    throw err;
  }
}

// ─── Output helpers ─────────────────────────────────────────────────────

export function addAccountOption(cmd: Command): Command {
  return cmd.option('--account <address>', 'account address (default: configured account)');
}

export function addPageOptions(cmd: Command, max?: number): Command {
  return cmd
    .option('--limit <n>', `max records${max ? ` (max ${max})` : ''}`, int('limit'))
    .option('--cursor <cursor>', 'next_cursor from a previous page');
}

/**
 * Table output of a cursor page: print the rows and the next cursor on stderr. JSON output keeps the
 * whole `{ data, next_cursor, has_more }` object.
 */
export function paged(result: unknown, opts: OutputOptions): unknown {
  if (isJson(opts) || result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  const r = result as Record<string, unknown>;
  if (!('data' in r)) return result;
  if (r.next_cursor) console.error(`next_cursor: ${String(r.next_cursor)}${r.has_more ? '  (more available: --cursor)' : ''}`);
  return r.data;
}

/** Table output of `{ <key>: rows, next_cursor?, has_more? }` payloads: print the rows (cursor on stderr). */
export function rows(result: unknown, opts: OutputOptions, key: string): unknown {
  if (isJson(opts) || result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  const r = result as Record<string, unknown>;
  if (!Array.isArray(r[key])) return result;
  if (r.next_cursor) console.error(`next_cursor: ${String(r.next_cursor)}${r.has_more ? '  (more available: --cursor)' : ''}`);
  else if (r.has_more) console.error('more available (use --offset/--limit)');
  return r[key];
}

/** readCommand + `--account` (and optional paging). */
export function accountRead(parent: Command, name: string, description: string, opts: { page?: boolean; max?: number } = {}): Command {
  const cmd = addAccountOption(readCommand(parent, name, description));
  return opts.page ? addPageOptions(cmd, opts.max) : cmd;
}
