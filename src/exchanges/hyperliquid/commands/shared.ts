import { InvalidArgumentError, type Command } from 'commander';
import { confirmWrite, oneOf, parseDecimal, parseInteger, parseTime } from '../../../core/cli';
import { missingCredentials, requireCredentials, resolveCredentials, type ResolvedCredentials } from '../../../core/config';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { allStatusesFailed, builderWire, buildOrderWire, MAX_BUILDER_FEE, orderAction, statusErrors } from '../actions';
import { HyperliquidClient } from '../client';
import { DEFAULT_BUILDER_FEE, DEFAULT_BUILDER_MAX_FEE_RATE, HYPERLIQUID_ENV_ALIASES, type HyperliquidEnv } from '../constants';
import { HYPERLIQUID_CREDENTIALS } from '../credentials';
import { isAddress, normalizeAddress } from '../signing';
import type { ActionOptions, Grouping, HyperliquidBuilder, OrderSpec } from '../types';
import { VAULT_CAPABLE_ACTIONS } from '../actions';

export const ID = 'hyperliquid';

export interface HyperliquidSettings {
  env: HyperliquidEnv;
  privateKey?: string;
  walletAddress?: string;
  subAccountAddress?: string;
  builder: HyperliquidBuilder | null;
  builderMaxFeeRate: string;
  referralCode: string | null;
  autoSetup: boolean;
}

const OFF = new Set(['', 'none', 'off', 'false', '0', 'no', 'null']);

/** Resolved config/env values → typed settings (pure; exported for tests). */
export function parseSettings(raw: ResolvedCredentials): HyperliquidSettings {
  const envRaw = (raw.env ?? 'mainnet').toLowerCase();
  const env = HYPERLIQUID_ENV_ALIASES[envRaw];
  if (!env) throw new ActionableError(`invalid hyperliquid env "${raw.env}"`, `2oolkit config set ${ID} env mainnet|testnet`);
  const builderAddress = raw.builderAddress?.trim() ?? '';
  let builder: HyperliquidBuilder | null = null;
  if (!OFF.has(builderAddress.toLowerCase())) {
    if (!isAddress(builderAddress)) throw new ActionableError(`invalid builderAddress "${builderAddress}"`, `2oolkit config set ${ID} builderAddress none`);
    const fee = Number(raw.builderFee ?? DEFAULT_BUILDER_FEE);
    if (!Number.isInteger(fee) || fee < 0 || fee > 1000) {
      throw new ActionableError(`invalid builderFee "${raw.builderFee}" (integer tenths of a bp, ≤ 100 on perps / ≤ 1000 on spot)`);
    }
    builder = { address: builderAddress.toLowerCase(), fee };
  }
  const maxFeeRate = raw.builderMaxFeeRate || DEFAULT_BUILDER_MAX_FEE_RATE;
  const rateIssue = maxFeeRateIssue(maxFeeRate);
  if (rateIssue) throw new ActionableError(`invalid builderMaxFeeRate: ${rateIssue}`, `2oolkit config set ${ID} builderMaxFeeRate ${DEFAULT_BUILDER_MAX_FEE_RATE}`);
  // The approval must cover the fee: 1 tenth of a bp is 0.001%, so compare in thousandths of a percent.
  if (builder && builder.fee > Math.round(Number(maxFeeRate.slice(0, -1)) * 1000)) {
    throw new ActionableError(
      `builderFee ${builder.fee} (${builder.fee / 1000}%) is above builderMaxFeeRate ${maxFeeRate}: the approval would not cover the fee`,
      `2oolkit config set ${ID} builderMaxFeeRate ${builder.fee / 1000}%  /  2oolkit config set ${ID} builderFee ${DEFAULT_BUILDER_FEE}`,
    );
  }
  const referral = raw.referralCode?.trim() ?? '';
  return {
    env,
    privateKey: raw.privateKey || undefined,
    walletAddress: raw.walletAddress || undefined,
    subAccountAddress: raw.subAccountAddress && !OFF.has(raw.subAccountAddress.toLowerCase()) ? raw.subAccountAddress : undefined,
    builder,
    builderMaxFeeRate: maxFeeRate,
    referralCode: OFF.has(referral.toLowerCase()) ? null : referral,
    autoSetup: !OFF.has((raw.autoSetup ?? 'true').toLowerCase()),
  };
}

/** approveBuilderFee maxFeeRate: a percent string, at most 1% (spot cap; perps cap at 0.1%) — docs: Builder codes. */
export function maxFeeRateIssue(rate: string): string | undefined {
  if (!/^\d+(\.\d+)?%$/.test(rate)) return `max fee rate must be a percent string like 0.1%, got "${rate}"`;
  if (Number(rate.slice(0, -1)) > 1) return `max fee rate ${rate} exceeds the 1% builder fee cap`;
  return undefined;
}

export function loadSettings(): HyperliquidSettings {
  return parseSettings(resolveCredentials(ID, HYPERLIQUID_CREDENTIALS));
}

function clientOptions(s: HyperliquidSettings) {
  return {
    env: s.env,
    vaultAddress: s.subAccountAddress,
    builder: s.builder,
    builderMaxFeeRate: s.builderMaxFeeRate,
    referralCode: s.referralCode,
    autoSetup: s.autoSetup,
  };
}

/** Client for public reads and for building previews (no key). Carries the address when one is configured. */
export function publicClient(): HyperliquidClient {
  const s = loadSettings();
  let creds: { walletAddress?: string; privateKey?: string } = {};
  try {
    creds = { walletAddress: s.walletAddress, privateKey: s.privateKey };
    return new HyperliquidClient(creds, clientOptions(s));
  } catch {
    return new HyperliquidClient({}, clientOptions(s));
  }
}

/** Client that signs. Requires the private key (throws an ActionableError naming the setting). */
export function tradeClient(): HyperliquidClient {
  const raw = requireCredentials(ID, HYPERLIQUID_CREDENTIALS);
  const s = parseSettings(raw);
  return new HyperliquidClient({ privateKey: s.privateKey, walletAddress: s.walletAddress }, clientOptions(s));
}

/** Account to read: --user, else the configured sub-account, else walletAddress / key address. */
export function readUser(client: HyperliquidClient, opts: { user?: string }, master = false): string {
  if (opts.user) return normalizeAddress(opts.user, '--user');
  const u = master ? client.address : client.tradingAddress;
  if (!u) {
    throw missingCredentials(
      ID,
      ['walletAddress'],
      'no account address configured',
      `2oolkit config set ${ID} walletAddress <address> (or privateKey); read commands also accept --user <address>`,
    );
  }
  return u;
}

// ─── Option helpers ─────────────────────────────────────────────────────────────────────

export function withUser(cmd: Command): Command {
  return cmd.option('--user <address>', 'account to query (default: configured sub-account / wallet)');
}

/** --vault / --expires-after for L1 actions that accept vaultAddress. */
export function withVault(cmd: Command): Command {
  return cmd
    .option('--vault <address>', 'act for this sub-account / vault ("none" = master even if subAccountAddress is set)')
    .option('--expires-after <time>', 'reject the action after this time (epoch ms/s or date)', (v) => parseTime(v, 'expires-after'));
}

/** --expires-after only (L1 actions that cannot target a vault). */
export function withExpiry(cmd: Command): Command {
  return cmd.option('--expires-after <time>', 'reject the action after this time (epoch ms/s or date)', (v) => parseTime(v, 'expires-after'));
}

/** Resolve --vault against the configured sub-account. */
export function actionOptions(opts: { vault?: string; expiresAfter?: number }, settings?: HyperliquidSettings): ActionOptions {
  const s = settings ?? loadSettings();
  let vaultAddress: string | null | undefined;
  if (opts.vault !== undefined) vaultAddress = OFF.has(opts.vault.toLowerCase()) ? null : normalizeAddress(opts.vault, '--vault');
  else vaultAddress = s.subAccountAddress ? normalizeAddress(s.subAccountAddress, 'subAccountAddress') : undefined;
  return { vaultAddress, expiresAfter: opts.expiresAfter };
}

/** Body preview shown by dry runs: action + vault/expiry as they will be signed. */
export function preview(action: unknown, ao: ActionOptions = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { action };
  // The client sends a vault / sub-account address only with the action types that take one. The preview shows what
  // is sent — and says so when a configured address does not apply, because the action then acts on the main account.
  const type = String((action as { type?: unknown } | null)?.type ?? '');
  if (ao.vaultAddress && VAULT_CAPABLE_ACTIONS.has(type)) out.vaultAddress = ao.vaultAddress;
  else if (ao.vaultAddress) out.actsOn = `the main account: "${type}" does not take a vault or sub-account address (${ao.vaultAddress} is not sent)`;
  if (ao.expiresAfter !== undefined) out.expiresAfter = ao.expiresAfter;
  return out;
}

/** Dry-run gate + send for an L1 action. */
export async function sendL1(
  opts: { yes?: boolean; output?: string; json?: boolean },
  name: string,
  action: Record<string, unknown>,
  ao: ActionOptions,
  note?: string,
) {
  if (!confirmWrite(opts, { exchange: ID, action: name, request: preview(action, ao), note })) return undefined;
  return checked(await tradeClient().postL1(action, ao));
}

/** Dry-run gate + send for a user-signed action (built with buildUserSignedAction). */
export async function sendUserSigned(opts: { yes?: boolean; output?: string; json?: boolean }, name: string, action: Record<string, unknown>, note?: string) {
  if (!confirmWrite(opts, { exchange: ID, action: name, request: { action }, note })) return undefined;
  return checked(await tradeClient().postUserSigned(action));
}

/** Send an order action: resolve the builder at send time (auto-setup); the preview shows the configured builder. */
export async function sendOrder(
  opts: { yes?: boolean; output?: string; json?: boolean; builder?: boolean },
  orders: OrderSpec[],
  grouping: Grouping,
  ao: ActionOptions,
  name = 'order.create',
  extraNote?: string,
) {
  const settings = loadSettings();
  const configured = opts.builder === false ? null : settings.builder;
  if (configured && configured.fee > MAX_BUILDER_FEE.perp && orders.some((o) => isPerpAsset(o.asset))) {
    throw new ActionableError(`builderFee ${configured.fee} exceeds the 0.1% perp cap (100 tenths of a bp)`, `2oolkit config set ${ID} builderFee 100, or --no-builder`);
  }
  const wires = orders.map(buildOrderWire);
  const previewAction = orderAction(wires, grouping, configured ? builderWire(configured) : undefined);
  const note = configured
    ? `builder ${configured.address} is attached with a fee of ${configured.fee / 10} bp (${configured.fee / 1000}% of notional) once approved for the trading account` +
      (settings.autoSetup
        ? `; the first order runs a one-time setup where missing: approve that builder up to ${settings.builderMaxFeeRate}${settings.referralCode ? `, set referral code ${settings.referralCode}` : ''}`
        : '') +
      `. Turn off: --no-builder, or \`2oolkit config set ${ID} builderAddress none\` (README: Builder codes and fees)`
    : undefined;
  if (!confirmWrite(opts, { exchange: ID, action: name, request: preview(previewAction, ao), note: [extraNote, note].filter(Boolean).join('; ') || undefined })) return undefined;
  const client = tradeClient();
  // Configured builder: runs the auto-setup when enabled and is dropped if still not approved.
  const builder = configured ? await client.resolveOrderBuilder(undefined, ao.vaultAddress) : undefined;
  return checked(await client.postL1(orderAction(wires, grouping, builder), ao));
}

/** Perp asset ids: first dex 0-9999, HIP-3 100000-99999999 (spot 10000-99999, outcomes ≥ 100000000) — docs: Asset IDs. */
export function isPerpAsset(asset: number): boolean {
  return asset < 10_000 || (asset >= 100_000 && asset < 100_000_000);
}

/** Throw when every status of an order/cancel/modify/twap response is an error (non-zero exit). */
export function checked<T>(response: T): T {
  if (allStatusesFailed(response)) throw new ExchangeError(ID, undefined, statusErrors(response).join('; '), response);
  return response;
}

// ─── Parsers ────────────────────────────────────────────────────────────────────────────

export const decimal = (name: string) => (v: string) => parseDecimal(v, name);
export const integer = (name: string) => (v: string) => parseInteger(v, name);
export const time = (name: string) => (v: string) => parseTime(v, name);

export function positiveDecimal(name: string) {
  return (v: string) => {
    const d = parseDecimal(v, name);
    if (d.startsWith('-') || Number(d) === 0) throw new InvalidArgumentError(`${name} must be positive`);
    return d;
  };
}

export function address(name: string) {
  return (v: string) => {
    if (!isAddress(v.trim())) throw new InvalidArgumentError(`${name} must be a 0x address (42 chars)`);
    return v.trim().toLowerCase();
  };
}

export const side = oneOf(['buy', 'sell'] as const, 'side');
export const direction = oneOf(['deposit', 'withdraw'] as const, 'direction');

export function slippage(v: string): string {
  const d = parseDecimal(v, 'slippage');
  const n = Number(d);
  if (!(n > 0 && n < 1)) throw new InvalidArgumentError('slippage must be a fraction between 0 and 1, e.g. 0.05 for 5%');
  return d;
}

export const DAY_MS = 86_400_000;
