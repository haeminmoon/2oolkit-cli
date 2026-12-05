import DecimalJs from 'decimal.js';
import {
  AGENT_ABSTRACTION_CODES,
  MAX_PRICE_SIG_FIGS,
  OUTCOME_ASSET_OFFSET as OUTCOME_ASSET_ID_BASE,
  PERP_MAX_DECIMALS,
  SPOT_MAX_DECIMALS,
  TWAP_MAX_MINUTES,
  TWAP_MIN_MINUTES,
  type Abstraction,
} from './constants';
import { Decimal, isCloid, normalizeAddress, toScaledInt, toUsdInt, toWire } from './signing';
import type {
  AssetInfo,
  BuilderWire,
  Grouping,
  HyperliquidBuilder,
  OrderSpec,
  OrderWire,
  OutcomeOperation,
  SendAssetParams,
  SendToEvmWithDataParams,
  TrailingStopSpec,
  TwapSpec,
} from './types';

/**
 * Pure builders for every L1 action, with keys in the server's struct order (msgpack hashing is
 * order-sensitive) and numbers already in wire format. Shared by the client (signing) and the CLI
 * (dry-run previews show exactly what gets signed).
 */

// ─── Tick / lot size (docs: Tick and lot size) ──────────────────────────────────────────

/** Max price decimals: 6 - szDecimals for perps, 8 - szDecimals for spot/outcomes. */
export function maxPriceDecimals(info: Pick<AssetInfo, 'kind' | 'szDecimals'>): number {
  return Math.max(0, (info.kind === 'perp' ? PERP_MAX_DECIMALS : SPOT_MAX_DECIMALS) - info.szDecimals);
}

/** Returns a reason when `px` violates the tick rules (≤ 5 significant figures unless integer, ≤ max decimals). */
export function priceIssue(px: string, info: Pick<AssetInfo, 'kind' | 'szDecimals'>): string | undefined {
  const d = new Decimal(px);
  if (d.lte(0)) return `price must be positive, got ${px}`;
  if (d.isInteger()) return undefined;
  const maxDp = maxPriceDecimals(info);
  if (d.decimalPlaces() > maxDp) return `price ${px} has more than ${maxDp} decimals (max ${info.kind === 'perp' ? 6 : 8} - szDecimals ${info.szDecimals})`;
  if (d.sd() > MAX_PRICE_SIG_FIGS) return `price ${px} has more than ${MAX_PRICE_SIG_FIGS} significant figures`;
  return undefined;
}

/** Returns a reason when `sz` has more decimals than the asset's szDecimals. */
export function sizeIssue(sz: string, info: Pick<AssetInfo, 'szDecimals'>): string | undefined {
  const d = new Decimal(sz);
  if (d.lt(0)) return `size must not be negative, got ${sz}`;
  if (d.decimalPlaces() > info.szDecimals) return `size ${sz} has more than ${info.szDecimals} decimals (szDecimals)`;
  return undefined;
}

export type RoundingMode = 'nearest' | 'up' | 'down';
const RM: Record<RoundingMode, DecimalJs.Rounding> = { nearest: DecimalJs.ROUND_HALF_UP, up: DecimalJs.ROUND_UP, down: DecimalJs.ROUND_DOWN };

/** Round a price to 5 significant figures and the asset's max decimals (integers ≥ 5 digits stay integers). */
export function roundPrice(px: string, info: Pick<AssetInfo, 'kind' | 'szDecimals'>, mode: RoundingMode = 'nearest'): string {
  const d = new Decimal(px);
  const intDigits = d.abs().trunc().toFixed().replace(/^0$/, '').length;
  const sig = intDigits > MAX_PRICE_SIG_FIGS ? d.toDecimalPlaces(0, RM[mode]) : d.toSignificantDigits(MAX_PRICE_SIG_FIGS, RM[mode]);
  return toWire(sig.toDecimalPlaces(maxPriceDecimals(info), RM[mode]).toFixed());
}

/** Round a size down to szDecimals. */
export function roundSize(sz: string, info: Pick<AssetInfo, 'szDecimals'>, mode: RoundingMode = 'down'): string {
  return toWire(new Decimal(sz).toDecimalPlaces(info.szDecimals, RM[mode]).toFixed());
}

/**
 * Aggressive limit price for a market order: reference ± slippage, rounded like the SDK's
 * `_slippage_price` (5 significant figures, then max decimals).
 */
export function slippagePrice(reference: string, isBuy: boolean, slippage: string, info: Pick<AssetInfo, 'kind' | 'szDecimals'>): string {
  const factor = isBuy ? new Decimal(1).plus(slippage) : new Decimal(1).minus(slippage);
  return roundPrice(new Decimal(reference).mul(factor).toFixed(), info, 'nearest');
}

// ─── Orders ─────────────────────────────────────────────────────────────────────────────

export function buildOrderWire(o: OrderSpec): OrderWire {
  let t: OrderWire['t'];
  if ('limit' in o.orderType) {
    t = { limit: { tif: o.orderType.limit.tif } };
  } else {
    const tr = o.orderType.trigger;
    t = { trigger: { isMarket: tr.isMarket, triggerPx: toWire(tr.triggerPx, 'triggerPx'), tpsl: tr.tpsl } };
  }
  const wire: OrderWire = { a: o.asset, b: o.isBuy, p: toWire(o.price, 'price'), s: toWire(o.size, 'size'), r: o.reduceOnly ?? false, t };
  if (o.cloid !== undefined) {
    if (!isCloid(o.cloid)) throw new Error(`cloid must be a 128-bit hex string (0x + 32 hex chars), got "${o.cloid}"`);
    wire.c = o.cloid.toLowerCase();
  }
  return wire;
}

/** Max builder fee in tenths of a bp: 0.1% on perps, 1% on spot (docs: Trading → Builder codes). */
export const MAX_BUILDER_FEE = { perp: 100, spot: 1000 } as const;

export function builderWire(b: HyperliquidBuilder): BuilderWire {
  if (!Number.isInteger(b.fee) || b.fee < 0) throw new Error(`builder fee must be a non-negative integer (tenths of a bp), got ${b.fee}`);
  if (b.fee > MAX_BUILDER_FEE.spot) throw new Error(`builder fee ${b.fee} exceeds the 1% maximum (1000 tenths of a bp)`);
  if ((b.subBuilders?.length ?? 0) > 5) throw new Error('at most 5 sub-builders');
  const w: BuilderWire = { b: normalizeAddress(b.address, 'builder address'), f: b.fee };
  if (b.subBuilders?.length) w.s = b.subBuilders.map((s) => ({ b: normalizeAddress(s.address, 'sub-builder address'), s: s.share }));
  return w;
}

export function orderAction(orders: OrderWire[], grouping: Grouping = 'na', builder?: BuilderWire) {
  if (orders.length === 0) throw new Error('order action needs at least one order');
  const action: { type: 'order'; orders: OrderWire[]; grouping: Grouping; builder?: BuilderWire } = { type: 'order', orders, grouping };
  if (builder) action.builder = builder;
  return action;
}

/** Max order priority rate p (p / 1e8 = 100%). */
export const MAX_PRIORITY_RATE = 100_000_000;

/**
 * Priority grouping `{p}` rules (docs: Priority fees → Order (write) priority): every order on a non-outcome
 * asset, and either every order IOC or every order a non-reduce-only ALO. Returns a reason when violated.
 */
export function priorityIssue(orders: Array<Pick<OrderSpec, 'asset' | 'reduceOnly' | 'orderType'>>, p: number): string | undefined {
  if (!Number.isInteger(p) || p < 1 || p > MAX_PRIORITY_RATE) return `priority rate must be an integer 1-${MAX_PRIORITY_RATE} (p / 1e8), got ${p}`;
  if (orders.length === 0) return 'priority grouping needs at least one order';
  if (orders.some((o) => o.asset >= OUTCOME_ASSET_ID_BASE)) return 'priority grouping is not supported for outcome assets';
  const tif = (o: Pick<OrderSpec, 'orderType'>) => ('limit' in o.orderType ? o.orderType.limit.tif : 'trigger');
  if (orders.every((o) => tif(o) === 'Ioc')) return undefined;
  if (orders.every((o) => tif(o) === 'Alo' && !o.reduceOnly)) return undefined;
  return 'priority grouping needs every order IOC, or every order a non-reduce-only ALO';
}

export function cancelAction(cancels: Array<{ asset: number; oid: number }>, fast = false) {
  const action: Record<string, unknown> = { type: 'cancel', cancels: cancels.map((c) => ({ a: c.asset, o: c.oid })) };
  if (fast) action.f = true; // must be omitted when false
  return action;
}

export function cancelByCloidAction(cancels: Array<{ asset: number; cloid: string }>, fast = false) {
  const action: Record<string, unknown> = {
    type: 'cancelByCloid',
    cancels: cancels.map((c) => {
      if (!isCloid(c.cloid)) throw new Error(`invalid cloid "${c.cloid}"`);
      return { asset: c.asset, cloid: c.cloid.toLowerCase() };
    }),
  };
  if (fast) action.f = true;
  return action;
}

function oidOrCloid(oid: number | string): number | string {
  if (typeof oid === 'number') return oid;
  if (/^\d+$/.test(oid)) return Number(oid);
  if (!isCloid(oid)) throw new Error(`oid must be an order id or a cloid, got "${oid}"`);
  return oid.toLowerCase();
}

/**
 * Without always_place the new order must be a non-trigger ALO, or a GTC that is not immediately executable
 * (docs: Modify an order). Returns a reason for the cases that can be checked offline (trigger, IOC).
 */
export function modifyIssue(order: Pick<OrderSpec, 'orderType'>, alwaysPlace: boolean): string | undefined {
  if (alwaysPlace) return undefined;
  if ('trigger' in order.orderType) return 'modifying into a trigger order needs always_place (--always-place)';
  if (order.orderType.limit.tif === 'Ioc') return 'modifying into an IOC order needs always_place (--always-place)';
  return undefined;
}

export function modifyAction(oid: number | string, order: OrderSpec, alwaysPlace = false) {
  const action: Record<string, unknown> = { type: 'modify', oid: oidOrCloid(oid), order: buildOrderWire(order) };
  if (alwaysPlace) action.a = true; // must be omitted when false
  return action;
}

export function batchModifyAction(modifies: Array<{ oid: number | string; order: OrderSpec }>, alwaysPlace = false) {
  const action: Record<string, unknown> = {
    type: 'batchModify',
    modifies: modifies.map((m) => ({ oid: oidOrCloid(m.oid), order: buildOrderWire(m.order) })),
  };
  if (alwaysPlace) action.a = true;
  return action;
}

/** `time` (ms, ≥ now + 5s) arms the dead man's switch; omit to clear it. */
export function scheduleCancelAction(time?: number | null) {
  const action: Record<string, unknown> = { type: 'scheduleCancel' };
  if (time !== undefined && time !== null) action.time = time;
  return action;
}

export function updateLeverageAction(asset: number, isCross: boolean, leverage: number) {
  if (!Number.isInteger(leverage) || leverage < 1) throw new Error(`leverage must be a positive integer, got ${leverage}`);
  return { type: 'updateLeverage', asset, isCross, leverage };
}

/** Positive amount adds margin, negative removes it. `isBuy` has no effect until hedge mode exists. */
export function updateIsolatedMarginAction(asset: number, amountUsd: string, isBuy = true) {
  return { type: 'updateIsolatedMargin', asset, isBuy, ntli: toUsdInt(amountUsd, 'margin amount') };
}

/** Top up isolated margin to reach a target leverage (float string). */
export function topUpIsolatedOnlyMarginAction(asset: number, leverage: string) {
  return { type: 'topUpIsolatedOnlyMargin', asset, leverage: toWire(leverage, 'leverage') };
}

export function twapOrderAction(t: TwapSpec) {
  if (!Number.isInteger(t.minutes) || t.minutes < TWAP_MIN_MINUTES || t.minutes > TWAP_MAX_MINUTES) {
    throw new Error(`TWAP minutes must be an integer ${TWAP_MIN_MINUTES}-${TWAP_MAX_MINUTES} (5 minutes to 7 days), got ${t.minutes}`);
  }
  return {
    type: 'twapOrder',
    twap: { a: t.asset, b: t.isBuy, s: toWire(t.size, 'size'), r: t.reduceOnly ?? false, m: t.minutes, t: t.randomize ?? false },
  };
}

export function twapCancelAction(asset: number, twapId: number) {
  return { type: 'twapCancel', a: asset, t: twapId };
}

export function trailingStopAction(t: TrailingStopSpec) {
  let retracement: { pct: string } | { px: string };
  if ('pct' in t.retracement) {
    retracement = { pct: `${toWire(t.retracement.pct.replace(/%$/, ''), 'retracement pct')}%` };
  } else {
    retracement = { px: toWire(t.retracement.px, 'retracement px') };
  }
  return {
    type: 'trailingStop',
    asset: t.asset,
    isBuy: t.isBuy,
    sz: toWire(t.size, 'size'),
    reduceOnly: t.reduceOnly ?? false,
    retracement,
    activationPx: t.activationPx === undefined || t.activationPx === null ? null : toWire(t.activationPx, 'activationPx'),
  };
}

/** Buy extra address-based rate limit for 0.0005 USDC per request (paid from perps balance). */
export function reserveRequestWeightAction(weight: number, destination?: string) {
  if (!Number.isInteger(weight) || weight < 1) throw new Error(`weight must be a positive integer, got ${weight}`);
  const action: Record<string, unknown> = { type: 'reserveRequestWeight', weight };
  if (destination) action.destination = normalizeAddress(destination, 'destination');
  return action;
}

/** Gossip (read) priority auction bid: slot 0-2, IP as seen by peers, maxGas in HYPE wei (1e-8 HYPE) from spot. */
export function gossipPriorityBidAction(slotId: number, ip: string, maxGas: number) {
  if (!Number.isInteger(slotId) || slotId < 0 || slotId > 2) throw new Error(`slotId must be 0, 1 or 2, got ${slotId}`);
  if (!/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip)) throw new Error(`ip must be an IPv4 address, got "${ip}"`);
  if (!Number.isSafeInteger(maxGas) || maxGas < 1) throw new Error(`maxGas must be a positive integer (wei of HYPE), got ${maxGas}`);
  return { type: 'gossipPriorityBid', slotId, ip, maxGas };
}

export function noopAction() {
  return { type: 'noop' };
}

export function vaultTransferAction(vaultAddress: string, isDeposit: boolean, usd: string) {
  return { type: 'vaultTransfer', vaultAddress: normalizeAddress(vaultAddress, 'vault address'), isDeposit, usd: toUsdInt(usd, 'usd') };
}

/** HIP-3 backstop liquidator deposit/withdraw. `amount` in quote tokens, must be a multiple of 1000. */
export function hip3LiquidatorTransferAction(dex: string, amount: string, isDeposit: boolean) {
  const ntl = toScaledInt(amount, 6, 'amount');
  if (ntl % 1_000_000_000 !== 0) throw new Error('amount must be a multiple of 1000 quote tokens');
  return { type: 'hip3LiquidatorTransfer', dex, ntl, isDeposit };
}

export function createSubAccountAction(name: string) {
  return { type: 'createSubAccount', name };
}

export function subAccountTransferAction(subAccountUser: string, isDeposit: boolean, usd: string) {
  return { type: 'subAccountTransfer', subAccountUser: normalizeAddress(subAccountUser, 'sub-account'), isDeposit, usd: toUsdInt(usd, 'usd') };
}

export function subAccountSpotTransferAction(subAccountUser: string, isDeposit: boolean, token: string, amount: string) {
  return {
    type: 'subAccountSpotTransfer',
    subAccountUser: normalizeAddress(subAccountUser, 'sub-account'),
    isDeposit,
    token,
    amount: toWire(amount, 'amount'),
  };
}

export function setReferrerAction(code: string) {
  return { type: 'setReferrer', code };
}

export function claimRewardsAction() {
  return { type: 'claimRewards' };
}

/** sendAsset variant that an API wallet may sign; destination must be the source account itself. */
export function agentSendAssetAction(p: SendAssetParams, nonce: number) {
  return {
    type: 'agentSendAsset',
    destination: normalizeAddress(p.destination, 'destination'),
    sourceDex: p.sourceDex,
    destinationDex: p.destinationDex,
    token: p.token,
    amount: toWire(p.amount, 'amount'),
    fromSubAccount: p.fromSubAccount ? normalizeAddress(p.fromSubAccount, 'fromSubAccount') : '',
    nonce,
  };
}

/** sendToEvmWithData user-signed fields (without type/chain/nonce), validated and in the documented order. */
export function sendToEvmWithDataFields(p: SendToEvmWithDataParams) {
  if (p.addressEncoding !== 'hex' && p.addressEncoding !== 'base58') throw new Error(`addressEncoding must be hex or base58, got "${p.addressEncoding}"`);
  if (!Number.isInteger(p.destinationChainId) || p.destinationChainId < 0 || p.destinationChainId > 0xffffffff) {
    throw new Error(`destinationChainId must be a uint32, got ${p.destinationChainId}`);
  }
  if (!Number.isSafeInteger(p.gasLimit) || p.gasLimit < 0) throw new Error(`gasLimit must be a non-negative integer, got ${p.gasLimit}`);
  if (!/^0x([0-9a-fA-F]{2})*$/.test(p.data)) throw new Error(`data must be 0x-prefixed hex bytes, got "${p.data}"`);
  if (p.addressEncoding === 'hex' && !/^0x[0-9a-fA-F]+$/.test(p.destinationRecipient)) throw new Error('destinationRecipient must be 0x hex for addressEncoding hex');
  return {
    token: p.token,
    amount: toWire(p.amount, 'amount'),
    sourceDex: p.sourceDex,
    destinationRecipient: p.addressEncoding === 'hex' ? p.destinationRecipient.toLowerCase() : p.destinationRecipient,
    addressEncoding: p.addressEncoding,
    destinationChainId: p.destinationChainId,
    gasLimit: p.gasLimit,
    data: p.data.toLowerCase(),
  };
}

export function agentSetAbstractionAction(abstraction: Abstraction) {
  return { type: 'agentSetAbstraction', abstraction: AGENT_ABSTRACTION_CODES[abstraction] };
}

export function agentEnableDexAbstractionAction() {
  return { type: 'agentEnableDexAbstraction' };
}

export function userOutcomeAction(op: OutcomeOperation) {
  if ('splitOutcome' in op) return { type: 'userOutcome', splitOutcome: { outcome: op.splitOutcome.outcome, amount: toWire(op.splitOutcome.amount) } };
  if ('mergeOutcome' in op) {
    const a = op.mergeOutcome.amount;
    return { type: 'userOutcome', mergeOutcome: { outcome: op.mergeOutcome.outcome, amount: a === null ? null : toWire(a) } };
  }
  if ('mergeQuestion' in op) {
    const a = op.mergeQuestion.amount;
    return { type: 'userOutcome', mergeQuestion: { question: op.mergeQuestion.question, amount: a === null ? null : toWire(a) } };
  }
  return {
    type: 'userOutcome',
    negateOutcome: { question: op.negateOutcome.question, outcome: op.negateOutcome.outcome, amount: toWire(op.negateOutcome.amount) },
  };
}

/** L1 actions that accept `vaultAddress` (trade for a sub-account / vault). Others are always the signer's own. */
export const VAULT_CAPABLE_ACTIONS = new Set([
  'order',
  'cancel',
  'cancelByCloid',
  'scheduleCancel',
  'modify',
  'batchModify',
  'updateLeverage',
  'updateIsolatedMargin',
  'topUpIsolatedOnlyMargin',
  'twapOrder',
  'twapCancel',
  'trailingStop',
  'noop',
  'agentSetAbstraction',
  'agentEnableDexAbstraction',
]);

// ─── Response helpers ───────────────────────────────────────────────────────────────────

/** Per-item errors of an order/cancel/modify response (`{type, data:{statuses:[…]}}`), in request order. */
export function statusErrors(response: unknown): string[] {
  const data = (response as { data?: { statuses?: unknown[]; status?: unknown } } | null)?.data;
  const statuses = data?.statuses ?? (data?.status !== undefined ? [data.status] : []);
  return statuses
    .map((s) => (s && typeof s === 'object' && 'error' in s ? String((s as { error: unknown }).error) : undefined))
    .filter((e): e is string => e !== undefined);
}

/** True when every status in the response is an error (the whole request failed). */
export function allStatusesFailed(response: unknown): boolean {
  const data = (response as { data?: { statuses?: unknown[]; status?: unknown } } | null)?.data;
  const n = data?.statuses?.length ?? (data?.status !== undefined ? 1 : 0);
  return n > 0 && statusErrors(response).length === n;
}
