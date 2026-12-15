/**
 * Pure builders for every signed Pacifica operation: camelCase params → `{ path, type, data }`.
 * `data` is exactly what gets signed (and then flattened into the body); `unsigned` holds body fields
 * that the docs say must NOT be signed (2FA proofs, TOTP code).
 *
 * The client signs and sends these specs over REST (`PacificaClient.execute`) or WebSocket
 * (`PacificaWsClient.execute`); the CLI prints them as dry-run previews.
 */
import {
  BATCH_ACTION_OPERATION_TYPES,
  BATCH_MAX_ACTIONS,
  DEFAULT_SLIPPAGE_PERCENT,
  type PacificaBatchActionType,
  type PacificaStrategyType,
  type PacificaTif,
  type PacificaTriggerPriceType,
} from './constants';
import { namedCode } from '../../core/codes';
import { stripUndefined } from './signing';

export interface PacificaRequestSpec {
  /** Path below `/api/v1`, e.g. `/orders/create`. */
  path: string;
  /** Signature operation type, e.g. `create_order`. */
  type: string;
  /** Signed payload. */
  data: Record<string, unknown>;
  /** Body fields that are sent but not signed (`two_factor`, `proof`, `code`). */
  unsigned?: Record<string, unknown>;
}

export type PacificaSide = 'bid' | 'ask';

/** TP/SL or stop-order leg. */
export interface PacificaStopLeg {
  stopPrice: string;
  /** Limit price of the triggered order; omit for a market order at trigger. */
  limitPrice?: string;
  clientOrderId?: string;
  /** Defaults server-side to `last_trade_price` (REST) / `mark_price` (WS docs). */
  triggerPriceType?: PacificaTriggerPriceType;
  /** Amount of the triggered order; omit for the full position size. */
  amount?: string;
}

/** Builder program fields (orders, stop orders, position TP/SL, TWAP). */
export interface PacificaBuilderParams {
  /** Builder code (3-16 alphanumeric). `null`/`undefined` → none (the client may apply its default when undefined). */
  builderCode?: string | null;
  /** Per-order builder fee rate, 0 … the user's approved max. Only valid with a builder code. */
  feeRate?: string;
}

export interface PacificaLimitOrderParams extends PacificaBuilderParams {
  symbol: string;
  side: PacificaSide;
  price: string;
  amount: string;
  /** GTC (default) | IOC | ALO (post-only) | TOB (top of book). */
  tif?: PacificaTif;
  reduceOnly?: boolean;
  clientOrderId?: string;
  /** Epoch ms at which the order is cancelled (5 min … 30 days ahead). GTC/ALO/TOB only. */
  orderExpiry?: number;
  takeProfit?: PacificaStopLeg;
  stopLoss?: PacificaStopLeg;
}

export interface PacificaMarketOrderParams extends PacificaBuilderParams {
  symbol: string;
  side: PacificaSide;
  amount: string;
  /** Max slippage in percent ("0.5" = 0.5%). Defaults to 0.5. */
  slippagePercent?: string;
  reduceOnly?: boolean;
  clientOrderId?: string;
  takeProfit?: PacificaStopLeg;
  stopLoss?: PacificaStopLeg;
}

export interface PacificaStopOrderParams extends PacificaBuilderParams {
  symbol: string;
  side: PacificaSide;
  reduceOnly?: boolean;
  stopOrder: PacificaStopLeg;
}

export interface PacificaPositionTpslParams extends PacificaBuilderParams {
  symbol: string;
  /** Side of the TP/SL orders (the closing side: `ask` for a long position). */
  side: PacificaSide;
  takeProfit?: PacificaStopLeg;
  stopLoss?: PacificaStopLeg;
}

export interface PacificaOrderRef {
  symbol: string;
  orderId?: number;
  clientOrderId?: string;
}

export interface PacificaCancelAllParams {
  /** Cancel only this market; omit for every market. */
  symbol?: string;
  excludeReduceOnly?: boolean;
}

export interface PacificaEditOrderParams extends PacificaOrderRef {
  price: string;
  /** New amount; omit to keep the remaining amount. */
  amount?: string;
  /** New expiry (epoch ms); `null` removes it; omit to keep. */
  orderExpiry?: number | null;
}

export interface PacificaTwapOrderParams extends PacificaBuilderParams {
  symbol: string;
  side: PacificaSide;
  amount: string;
  /** Max slippage per sub-order in percent, at most 2 decimals. */
  slippagePercent: string;
  /** ≥ 30 seconds. One sub-order per 30s plus one. */
  durationInSeconds: number;
  reduceOnly?: boolean;
  clientOrderId?: string;
}

export interface PacificaStrategyParams {
  strategyType: PacificaStrategyType;
  /** Type-specific params (see docs "Strategy parameters"); sent as-is. */
  params: Record<string, unknown>;
  scheduledStartAt?: number;
  scheduledEndAt?: number;
  expiresAt?: number;
}

export interface PacificaEditStrategyParams extends PacificaStrategyParams {
  strategyId: string;
  expectedRevision: number;
}

export type PacificaTwoFactorProof = Record<string, unknown>;

/** `{"type":"totp","code":"123456"}` */
export function totpProof(code: string): PacificaTwoFactorProof {
  if (!/^\d{6}$/.test(code)) throw new Error('TOTP code must be exactly 6 digits');
  return { type: 'totp', code };
}

// ─── Helpers ────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function req(value: unknown, name: string): void {
  if (value === undefined || value === null || value === '') throw new Error(`${name} is required`);
}

function side(value: string): PacificaSide {
  if (value !== 'bid' && value !== 'ask') throw new Error(`side must be bid or ask, got "${value}"`);
  return value;
}

function uuid(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (!UUID_RE.test(value)) throw new Error(`${name} must be a full UUID, got "${value}"`);
  return value.toLowerCase();
}

export function stopLegData(leg: PacificaStopLeg): Record<string, unknown> {
  req(leg.stopPrice, 'stop_price');
  return stripUndefined({
    stop_price: leg.stopPrice,
    limit_price: leg.limitPrice,
    client_order_id: uuid(leg.clientOrderId, 'client_order_id'),
    trigger_price_type: leg.triggerPriceType,
    amount: leg.amount,
  });
}

/**
 * `builder_code` / `fee_rate` of an order payload. Every order goes through here, so this is where a word that means
 * none (`none`, `off`, …: `namedCode`) is kept from going out as a code, whoever passed it.
 */
function builderFields(p: PacificaBuilderParams): Record<string, unknown> {
  const code = namedCode(p.builderCode);
  if (p.feeRate !== undefined && !code) throw new Error('fee_rate requires a builder_code');
  if (code && !/^[A-Za-z0-9]{3,16}$/.test(code)) {
    throw new Error(`builder_code must be 3-16 alphanumeric characters, got "${code}"`);
  }
  return code ? stripUndefined({ builder_code: code, fee_rate: p.feeRate }) : {};
}

function orderRef(p: PacificaOrderRef, opts: { exclusive?: boolean } = {}): Record<string, unknown> {
  req(p.symbol, 'symbol');
  if (p.orderId === undefined && !p.clientOrderId) throw new Error('order_id or client_order_id is required');
  if (opts.exclusive && p.orderId !== undefined && p.clientOrderId) {
    throw new Error('pass order_id or client_order_id, not both');
  }
  const out: Record<string, unknown> = { symbol: p.symbol };
  if (p.orderId !== undefined) out.order_id = p.orderId;
  else out.client_order_id = uuid(p.clientOrderId, 'client_order_id');
  return out;
}

function spec(path: string, type: string, data: Record<string, unknown>, unsigned?: Record<string, unknown>): PacificaRequestSpec {
  const s: PacificaRequestSpec = { path, type, data: stripUndefined(data) };
  if (unsigned && Object.keys(stripUndefined(unsigned)).length > 0) s.unsigned = stripUndefined(unsigned);
  return s;
}

// ─── Orders ─────────────────────────────────────────────────────────────

export function limitOrderData(p: PacificaLimitOrderParams): Record<string, unknown> {
  req(p.symbol, 'symbol');
  req(p.price, 'price');
  req(p.amount, 'amount');
  return stripUndefined({
    symbol: p.symbol,
    price: p.price,
    amount: p.amount,
    side: side(p.side),
    tif: (p.tif ?? 'GTC').toUpperCase(),
    reduce_only: p.reduceOnly ?? false,
    client_order_id: uuid(p.clientOrderId, 'client_order_id'),
    order_expiry: p.orderExpiry,
    take_profit: p.takeProfit ? stopLegData(p.takeProfit) : undefined,
    stop_loss: p.stopLoss ? stopLegData(p.stopLoss) : undefined,
    ...builderFields(p),
  });
}

export function marketOrderData(p: PacificaMarketOrderParams): Record<string, unknown> {
  req(p.symbol, 'symbol');
  req(p.amount, 'amount');
  return stripUndefined({
    symbol: p.symbol,
    amount: p.amount,
    side: side(p.side),
    slippage_percent: p.slippagePercent ?? DEFAULT_SLIPPAGE_PERCENT,
    reduce_only: p.reduceOnly ?? false,
    client_order_id: uuid(p.clientOrderId, 'client_order_id'),
    take_profit: p.takeProfit ? stopLegData(p.takeProfit) : undefined,
    stop_loss: p.stopLoss ? stopLegData(p.stopLoss) : undefined,
    ...builderFields(p),
  });
}

export function stopOrderData(p: PacificaStopOrderParams): Record<string, unknown> {
  req(p.symbol, 'symbol');
  return stripUndefined({
    symbol: p.symbol,
    side: side(p.side),
    reduce_only: p.reduceOnly ?? false,
    stop_order: stopLegData(p.stopOrder),
    ...builderFields(p),
  });
}

export function positionTpslData(p: PacificaPositionTpslParams): Record<string, unknown> {
  req(p.symbol, 'symbol');
  if (!p.takeProfit && !p.stopLoss) throw new Error('take_profit or stop_loss is required');
  return stripUndefined({
    symbol: p.symbol,
    side: side(p.side),
    take_profit: p.takeProfit ? stopLegData(p.takeProfit) : undefined,
    stop_loss: p.stopLoss ? stopLegData(p.stopLoss) : undefined,
    ...builderFields(p),
  });
}

export function editOrderData(p: PacificaEditOrderParams): Record<string, unknown> {
  req(p.price, 'price');
  const out: Record<string, unknown> = { ...orderRef(p, { exclusive: true }), price: p.price };
  if (p.amount !== undefined) out.amount = p.amount;
  if (p.orderExpiry !== undefined) out.order_expiry = p.orderExpiry; // null is signed too
  return out;
}

export function cancelAllOrdersData(p: PacificaCancelAllParams = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { all_symbols: !p.symbol, exclude_reduce_only: p.excludeReduceOnly ?? false };
  if (p.symbol) out.symbol = p.symbol;
  return out;
}

export const limitOrderRequest = (p: PacificaLimitOrderParams) => spec('/orders/create', 'create_order', limitOrderData(p));
export const marketOrderRequest = (p: PacificaMarketOrderParams) =>
  spec('/orders/create_market', 'create_market_order', marketOrderData(p));
export const stopOrderRequest = (p: PacificaStopOrderParams) => spec('/orders/stop/create', 'create_stop_order', stopOrderData(p));
export const positionTpslRequest = (p: PacificaPositionTpslParams) =>
  spec('/positions/tpsl', 'set_position_tpsl', positionTpslData(p));
export const cancelOrderRequest = (p: PacificaOrderRef) => spec('/orders/cancel', 'cancel_order', orderRef(p));
export const cancelStopOrderRequest = (p: PacificaOrderRef) => spec('/orders/stop/cancel', 'cancel_stop_order', orderRef(p));
export const cancelAllOrdersRequest = (p: PacificaCancelAllParams = {}) =>
  spec('/orders/cancel_all', 'cancel_all_orders', cancelAllOrdersData(p));
export const editOrderRequest = (p: PacificaEditOrderParams) => spec('/orders/edit', 'edit_order', editOrderData(p));

// ─── Batch ──────────────────────────────────────────────────────────────

/** One batch action: typed params, or an already-native (snake_case) `data` object. */
export type PacificaBatchActionInput =
  | { type: 'Create'; params: PacificaLimitOrderParams }
  | { type: 'CreateMarket'; params: PacificaMarketOrderParams }
  | { type: 'Cancel'; params: PacificaOrderRef }
  | { type: 'Edit'; params: PacificaEditOrderParams }
  | { type: 'SetPositionTpsl'; params: PacificaPositionTpslParams }
  | { type: 'CancelStopOrder'; params: PacificaOrderRef }
  | { type: PacificaBatchActionType; data: Record<string, unknown> };

export interface PacificaBatchActionSpec {
  type: PacificaBatchActionType;
  /** Operation type the action's data is signed with. */
  operationType: string;
  data: Record<string, unknown>;
}

export function batchActionSpec(action: PacificaBatchActionInput): PacificaBatchActionSpec {
  const operationType = BATCH_ACTION_OPERATION_TYPES[action.type];
  if (!operationType) throw new Error(`unknown batch action type "${action.type}" (case sensitive)`);
  if ('data' in action) return { type: action.type, operationType, data: stripUndefined(action.data) };
  let data: Record<string, unknown>;
  switch (action.type) {
    case 'Create':
      data = limitOrderData(action.params);
      break;
    case 'CreateMarket':
      data = marketOrderData(action.params);
      break;
    case 'Cancel':
    case 'CancelStopOrder':
      data = orderRef(action.params);
      break;
    case 'Edit':
      data = editOrderData(action.params);
      break;
    case 'SetPositionTpsl':
      data = positionTpslData(action.params);
      break;
  }
  return { type: action.type, operationType, data };
}

export function batchSpecs(actions: PacificaBatchActionInput[]): PacificaBatchActionSpec[] {
  if (actions.length === 0) throw new Error('batch needs at least one action');
  if (actions.length > BATCH_MAX_ACTIONS) throw new Error(`batch accepts at most ${BATCH_MAX_ACTIONS} actions`);
  return actions.map(batchActionSpec);
}

// ─── TWAP ───────────────────────────────────────────────────────────────

export function twapOrderRequest(p: PacificaTwapOrderParams): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  req(p.amount, 'amount');
  req(p.slippagePercent, 'slippage_percent');
  if (!Number.isInteger(p.durationInSeconds) || p.durationInSeconds < 30) {
    throw new Error('duration_in_seconds must be an integer ≥ 30');
  }
  // docs "Create TWAP Order": slippage_percent has at most 2 decimal places
  if (!/^\d+(\.\d{1,2})?$/.test(p.slippagePercent)) throw new Error(`slippage_percent must have at most 2 decimals, got "${p.slippagePercent}"`);
  return spec('/orders/twap/create', 'create_twap_order', {
    symbol: p.symbol,
    amount: p.amount,
    side: side(p.side),
    reduce_only: p.reduceOnly ?? false,
    slippage_percent: p.slippagePercent,
    duration_in_seconds: p.durationInSeconds,
    client_order_id: uuid(p.clientOrderId, 'client_order_id'),
    ...builderFields(p),
  });
}

export const cancelTwapOrderRequest = (p: PacificaOrderRef) => spec('/orders/twap/cancel', 'cancel_twap_order', orderRef(p));

// ─── Order strategies ───────────────────────────────────────────────────

function strategyData(p: PacificaStrategyParams): Record<string, unknown> {
  req(p.strategyType, 'strategy_type');
  if (!p.params || typeof p.params !== 'object' || Array.isArray(p.params)) throw new Error('params must be an object');
  return {
    strategy_type: p.strategyType,
    params: p.params,
    scheduled_start_at: p.scheduledStartAt,
    scheduled_end_at: p.scheduledEndAt,
    expires_at: p.expiresAt,
  };
}

export const createOrderStrategyRequest = (p: PacificaStrategyParams) =>
  spec('/order_strategies/create', 'create_order_strategy', strategyData(p));

export function editOrderStrategyRequest(p: PacificaEditStrategyParams): PacificaRequestSpec {
  req(p.strategyId, 'strategy_id');
  if (!Number.isInteger(p.expectedRevision)) throw new Error('expected_revision must be an integer');
  return spec('/order_strategies/edit', 'edit_order_strategy', {
    strategy_id: p.strategyId,
    expected_revision: p.expectedRevision,
    ...strategyData(p),
  });
}

export function cancelOrderStrategyRequest(strategyId: string): PacificaRequestSpec {
  req(strategyId, 'strategy_id');
  return spec('/order_strategies/cancel', 'cancel_order_strategy', { strategy_id: strategyId });
}

// ─── Account / positions ────────────────────────────────────────────────

export function updateLeverageRequest(p: { symbol: string; leverage: number }): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  if (!Number.isInteger(p.leverage) || p.leverage < 1) throw new Error('leverage must be a positive integer');
  return spec('/account/leverage', 'update_leverage', { symbol: p.symbol, leverage: p.leverage });
}

export function updateMarginModeRequest(p: { symbol: string; isIsolated: boolean }): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  return spec('/account/margin', 'update_margin_mode', { symbol: p.symbol, is_isolated: p.isIsolated });
}

export function addIsolatedMarginRequest(p: { symbol: string; amount: string }): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  req(p.amount, 'amount');
  return spec('/positions/add_isolated_margin', 'add_isolated_margin', { symbol: p.symbol, amount: p.amount });
}

export function updateAccountSettingsRequest(p: { privacyMode: 'none' | 'anonymous' | 'hidden' }): PacificaRequestSpec {
  req(p.privacyMode, 'privacy_mode');
  return spec('/account/settings', 'update_account_settings', { privacy_mode: p.privacyMode });
}

export function updateSpotSettingsRequest(p: { symbol: string; unifiedMarginExcluded: boolean }): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  return spec('/account/settings/spot', 'update_account_spot_settings', {
    symbol: p.symbol,
    unified_margin_excluded: p.unifiedMarginExcluded,
  });
}

/** `true` disables auto-lending, `false` enables it, `null` resets to the default. */
export const setAutoLendDisabledRequest = (disabled: boolean | null) =>
  spec('/account/settings/auto_lend_disabled', 'set_auto_lend_disabled', { disabled });

// ─── Wallet / transfers ─────────────────────────────────────────────────

export interface PacificaWithdrawParams {
  /** USDC amount. */
  amount: string;
  /** Full UUID; required when 2FA is on; retries with the same key return the first result. */
  idempotencyKey?: string;
  /** 2FA proof, e.g. totpProof('123456'). Not signed. */
  twoFactor?: PacificaTwoFactorProof;
}

export function withdrawRequest(p: PacificaWithdrawParams): PacificaRequestSpec {
  req(p.amount, 'amount');
  return spec(
    '/account/withdraw',
    'withdraw',
    { amount: p.amount, idempotency_key: uuid(p.idempotencyKey, 'idempotency_key') },
    { two_factor: p.twoFactor },
  );
}

export function withdrawSpotAssetRequest(p: PacificaWithdrawParams & { symbol: string }): PacificaRequestSpec {
  req(p.symbol, 'symbol');
  req(p.amount, 'amount');
  return spec(
    '/account/spot_asset/withdraw',
    'withdraw_spot_asset',
    { symbol: p.symbol, amount: p.amount, idempotency_key: uuid(p.idempotencyKey, 'idempotency_key') },
    { two_factor: p.twoFactor },
  );
}

export function transferFundsRequest(p: { toAccount: string; amount: string; idempotencyKey?: string }): PacificaRequestSpec {
  req(p.toAccount, 'to_account');
  req(p.amount, 'amount');
  return spec('/account/subaccount/transfer', 'transfer_funds', {
    to_account: p.toAccount,
    amount: p.amount,
    idempotency_key: uuid(p.idempotencyKey, 'idempotency_key'),
  });
}

export function transferSpotAssetRequest(p: {
  toAccount: string;
  symbol: string;
  amount: string;
  idempotencyKey?: string;
}): PacificaRequestSpec {
  req(p.toAccount, 'to_account');
  req(p.symbol, 'symbol');
  req(p.amount, 'amount');
  return spec('/account/subaccount/spot_asset/transfer', 'transfer_spot_asset', {
    to_account: p.toAccount,
    symbol: p.symbol,
    amount: p.amount,
    idempotency_key: uuid(p.idempotencyKey, 'idempotency_key'),
  });
}

export const listSubaccountsRequest = () => spec('/account/subaccount/list', 'list_subaccounts', {});

// ─── Builder codes ──────────────────────────────────────────────────────

export function approveBuilderCodeRequest(p: { builderCode: string; maxFeeRate: string }): PacificaRequestSpec {
  req(p.builderCode, 'builder_code');
  req(p.maxFeeRate, 'max_fee_rate');
  return spec('/account/builder_codes/approve', 'approve_builder_code', {
    builder_code: p.builderCode,
    max_fee_rate: p.maxFeeRate,
  });
}

export function revokeBuilderCodeRequest(builderCode: string): PacificaRequestSpec {
  req(builderCode, 'builder_code');
  return spec('/account/builder_codes/revoke', 'revoke_builder_code', { builder_code: builderCode });
}

/** Builder-code owner: change the code's default fee rate for future orders (docs "Update Builder Code Fee Rate"). */
export function updateBuilderFeeRateRequest(p: { builderCode: string; feeRate: string }): PacificaRequestSpec {
  req(p.builderCode, 'builder_code');
  req(p.feeRate, 'fee_rate');
  return spec('/builder/update_fee_rate', 'update_builder_code_fee_rate', { builder_code: p.builderCode, fee_rate: p.feeRate });
}

/** Claim a referral code (docs Builder Program → "Referral Code Claim"). */
export function claimReferralCodeRequest(code: string): PacificaRequestSpec {
  req(code, 'code');
  return spec('/referral/user/code/claim', 'claim_referral_code', { code });
}

// ─── Agent wallets & API config keys ────────────────────────────────────

export const bindAgentWalletRequest = (agentWallet: string) => spec('/agent/bind', 'bind_agent_wallet', { agent_wallet: agentWallet });
export const listAgentWalletsRequest = () => spec('/agent/list', 'list_agent_wallets', {});
export const revokeAgentWalletRequest = (agentWallet: string) =>
  spec('/agent/revoke', 'revoke_agent_wallet', { agent_wallet: agentWallet });
export const revokeAllAgentWalletsRequest = () => spec('/agent/revoke_all', 'revoke_all_agent_wallets', {});
/** The SDK names this field `api_agent_key` (unlike the other agent endpoints). */
export const listAgentIpWhitelistRequest = (agentWallet: string) =>
  spec('/agent/ip_whitelist/list', 'list_agent_ip_whitelist', { api_agent_key: agentWallet });
export const addAgentWhitelistedIpRequest = (agentWallet: string, ipAddress: string) =>
  spec('/agent/ip_whitelist/add', 'add_agent_whitelisted_ip', { agent_wallet: agentWallet, ip_address: ipAddress });
export const removeAgentWhitelistedIpRequest = (agentWallet: string, ipAddress: string) =>
  spec('/agent/ip_whitelist/remove', 'remove_agent_whitelisted_ip', { agent_wallet: agentWallet, ip_address: ipAddress });
export const setAgentIpWhitelistEnabledRequest = (agentWallet: string, enabled: boolean) =>
  spec('/agent/ip_whitelist/toggle', 'set_agent_ip_whitelist_enabled', { agent_wallet: agentWallet, enabled });

export const createApiKeyRequest = () => spec('/account/api_keys/create', 'create_api_key', {});
export const revokeApiKeyRequest = (apiKey: string) => spec('/account/api_keys/revoke', 'revoke_api_key', { api_key: apiKey });
export const listApiKeysRequest = () => spec('/account/api_keys', 'list_api_keys', {});

// ─── Vaults (`/lake/*`) ─────────────────────────────────────────────────

export interface PacificaCreateVaultParams {
  manager?: string;
  nickname?: string;
  depositCap?: string;
  managerProfitShare?: string;
  managerLossShare?: string;
  depositMinDurationMs?: number;
  managerMinBalancePortion?: string;
  managerLiquidationBalancePortion?: string;
  initialDeposit?: string;
  withdrawWindowS?: number;
  withdrawDurationS?: number;
  referralCode?: string;
  initialDepositAddressWhitelist?: string[] | null;
}

export function createVaultRequest(p: PacificaCreateVaultParams = {}): PacificaRequestSpec {
  return spec('/lake/create', 'create_lake', {
    manager: p.manager,
    nickname: p.nickname,
    deposit_cap: p.depositCap,
    manager_profit_share: p.managerProfitShare,
    manager_loss_share: p.managerLossShare,
    deposit_min_duration_ms: p.depositMinDurationMs,
    manager_min_balance_portion: p.managerMinBalancePortion,
    manager_liquidation_balance_portion: p.managerLiquidationBalancePortion,
    initial_deposit: p.initialDeposit,
    withdraw_window_s: p.withdrawWindowS,
    withdraw_duration_s: p.withdrawDurationS,
    referral_code: p.referralCode,
    initial_deposit_address_whitelist: p.initialDepositAddressWhitelist,
  });
}

export function depositToVaultRequest(p: { lake: string; amount: string; idempotencyKey?: string }): PacificaRequestSpec {
  req(p.lake, 'lake');
  req(p.amount, 'amount');
  return spec('/lake/deposit', 'deposit_to_lake', {
    lake: p.lake,
    amount: p.amount,
    idempotency_key: uuid(p.idempotencyKey, 'idempotency_key'),
  });
}

export function withdrawFromVaultRequest(p: { lake: string; shares: string; idempotencyKey?: string }): PacificaRequestSpec {
  req(p.lake, 'lake');
  req(p.shares, 'shares');
  return spec('/lake/withdraw', 'withdraw_from_lake', {
    lake: p.lake,
    shares: p.shares,
    idempotency_key: uuid(p.idempotencyKey, 'idempotency_key'),
  });
}

export function claimVaultManagerRequest(p: { lake: string; depositAmount: string }): PacificaRequestSpec {
  req(p.lake, 'lake');
  req(p.depositAmount, 'deposit_amount');
  return spec('/lake/claim_manager', 'claim_lake_manager', { lake: p.lake, deposit_amount: p.depositAmount });
}

export function claimVaultReferralCodeRequest(p: { lake: string; code: string }): PacificaRequestSpec {
  req(p.lake, 'lake');
  req(p.code, 'code');
  return spec('/lake/claim_referral_code', 'claim_lake_referral', { lake: p.lake, code: p.code });
}

/** `depositCap: null` removes the cap. */
export function updateVaultDepositCapRequest(p: { lake: string; depositCap: string | null }): PacificaRequestSpec {
  req(p.lake, 'lake');
  return spec('/lake/update_deposit_cap', 'update_lake_deposit_cap', { lake: p.lake, deposit_cap: p.depositCap });
}

export type PacificaVaultListKind = 'whitelist' | 'blacklist';

export function vaultSymbolListRequest(
  kind: PacificaVaultListKind,
  action: 'add' | 'remove',
  p: { lake: string; symbols: string[] },
): PacificaRequestSpec {
  req(p.lake, 'lake');
  if (!p.symbols?.length) throw new Error('symbols is required');
  return spec(`/lake/${action}_${kind}`, `${action}_lake_${kind}`, { lake: p.lake, symbols: p.symbols });
}

export function addVaultMaxLeverageRequest(p: { lake: string; symbols: string[]; maxLeverage: string }): PacificaRequestSpec {
  req(p.lake, 'lake');
  req(p.maxLeverage, 'max_leverage');
  if (!p.symbols?.length) throw new Error('symbols is required');
  return spec('/lake/add_max_leverage', 'add_lake_max_leverage', {
    lake: p.lake,
    symbols: p.symbols,
    max_leverage: p.maxLeverage,
  });
}

export function removeVaultMaxLeverageRequest(p: { lake: string; symbols: string[] }): PacificaRequestSpec {
  req(p.lake, 'lake');
  if (!p.symbols?.length) throw new Error('symbols is required');
  return spec('/lake/remove_max_leverage', 'remove_lake_max_leverage', { lake: p.lake, symbols: p.symbols });
}

// ─── Two-factor (TOTP only; WebAuthn proofs need the Pacifica app) ─────

export const twoFactorStatusRequest = () => spec('/account/2fa/status', 'two_factor_status', {});

export function beginTotpEnrollmentRequest(p: { label: string; twoFactor?: PacificaTwoFactorProof }): PacificaRequestSpec {
  req(p.label, 'label');
  return spec('/account/2fa/totp/begin', 'begin_totp_enrollment', { label: p.label }, { two_factor: p.twoFactor });
}

export function finishTotpEnrollmentRequest(p: { enrollmentId: string; code: string }): PacificaRequestSpec {
  if (!/^\d{6}$/.test(p.code)) throw new Error('code must be exactly 6 digits');
  return spec(
    '/account/2fa/totp/finish',
    'finish_totp_enrollment',
    { enrollment_id: uuid(p.enrollmentId, 'enrollment_id') },
    { code: p.code },
  );
}

export const disableTwoFactorRequest = (proof: PacificaTwoFactorProof) =>
  spec('/account/2fa/disable', 'disable_two_factor', {}, { proof });

export function removeTwoFactorFactorRequest(p: { factorId: string; proof: PacificaTwoFactorProof }): PacificaRequestSpec {
  return spec(
    '/account/2fa/factors/remove',
    'remove_two_factor_factor',
    { factor_id: uuid(p.factorId, 'factor_id') },
    { proof: p.proof },
  );
}

export function renameTwoFactorFactorRequest(p: { factorId: string; label: string }): PacificaRequestSpec {
  req(p.label, 'label');
  return spec('/account/2fa/factors/rename', 'rename_two_factor_factor', {
    factor_id: uuid(p.factorId, 'factor_id'),
    label: p.label,
  });
}

export const regenerateRecoveryKeysRequest = (proof: PacificaTwoFactorProof) =>
  spec('/account/2fa/recovery-keys/regenerate', 'regenerate_recovery_keys', {}, { proof });

// ─── Print orders (`POST /game/deposit`) ────────────────────────────────

export interface PacificaPrintOrderParams extends PacificaBuilderParams {
  /** Print product: market + cycle length, e.g. `BTC_24H`, `BTC_7D`, `BTC_1M`, `ETH_24H`. */
  game: string;
  /** USDC locked in the order (docs: minimum 10). */
  depositAmount: string;
  /** `long` (0): opens a long if the price falls to the strike; `short` (1): opens a short if it rises to it. */
  direction: 'long' | 'short';
  /** Target price. */
  strikePrice: string;
  /** Leverage (decimal string), up to the market maximum. */
  leverage: string;
  /** Cycles to run, 1 … 1000. Omit to roll over until ended. */
  totalSegments?: number;
  /** Full UUID; prevents duplicate orders. */
  idempotencyKey?: string;
}

export const PRINT_DIRECTIONS = { long: 0, short: 1 } as const;

export function printOrderRequest(p: PacificaPrintOrderParams): PacificaRequestSpec {
  req(p.game, 'game');
  req(p.depositAmount, 'deposit_amount');
  req(p.strikePrice, 'strike_price');
  req(p.leverage, 'leverage');
  const direction = PRINT_DIRECTIONS[p.direction];
  if (direction === undefined) throw new Error(`direction must be long or short, got "${p.direction}"`);
  if (p.totalSegments !== undefined && (!Number.isInteger(p.totalSegments) || p.totalSegments < 1 || p.totalSegments > 1000)) {
    throw new Error('total_segments must be an integer 1-1000');
  }
  return spec('/game/deposit', 'deposit_to_game', {
    game: p.game,
    deposit_amount: p.depositAmount,
    direction,
    strike_price: p.strikePrice,
    leverage: p.leverage,
    total_segments: p.totalSegments,
    idempotency_key: uuid(p.idempotencyKey, 'idempotency_key'),
    ...builderFields(p),
  });
}

// ─── Who may sign ───────────────────────────────────────────────────────

/**
 * Operations the client always signs with the account key, even when an agent wallet is configured:
 * - 2FA management (docs "Who can sign": every 2FA endpoint except status and WebAuthn authentication is
 *   account key only) and agent binding (an agent cannot bind itself; SDK `api_agent_keys.py`).
 * - Agent revoke / IP-whitelist changes: their signed data carries `agent_wallet` (the target agent), which
 *   lands on the same body field an agent signer would use (SDK `api_agent_keys_detailed.py` signs them with
 *   the account key and lets the data field override the `agent_wallet: None` header).
 */
export const MAIN_KEY_OPERATIONS: ReadonlySet<string> = new Set([
  'bind_agent_wallet',
  'revoke_agent_wallet',
  'add_agent_whitelisted_ip',
  'remove_agent_whitelisted_ip',
  'set_agent_ip_whitelist_enabled',
  'begin_totp_enrollment',
  'finish_totp_enrollment',
  'begin_webauthn_registration',
  'finish_webauthn_registration',
  'disable_two_factor',
  'remove_two_factor_factor',
  'rename_two_factor_factor',
  'regenerate_recovery_keys',
]);
