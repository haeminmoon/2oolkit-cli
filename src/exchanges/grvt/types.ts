import type {
  GrvtCandleType,
  GrvtPositionCloseStatus,
  GrvtFundingAggType,
  GrvtKind,
  GrvtPositionMarginType,
  GrvtTimeInForce,
  GrvtTransferType,
  GrvtTriggerBy,
  GrvtTriggerType,
  GrvtWalletType,
} from './constants';

/**
 * Wire types use GRVT's own (full-format, snake_case) field names. Numbers that can exceed 2^53
 * (ids, nanosecond timestamps, decimals) are strings, as on the wire.
 */

// ─── signatures and orders (wire) ──────────────────────────────────────────

export interface GrvtSignature {
  signer: string;
  r: string;
  s: string;
  v: number;
  /** Unix nanoseconds; capped at 30 days ahead. */
  expiration: string;
  /** uint32 deconflicting key. */
  nonce: number;
  /** EIP-712 domain chain id ("325" prod, "326" testnet). */
  chain_id?: string;
}

export interface GrvtOrderLeg {
  instrument: string;
  size: string;
  /** Omit / "0" for market orders. */
  limit_price?: string;
  is_buying_asset: boolean;
}

export interface GrvtTpslMetadata {
  trigger_by: GrvtTriggerBy | 'UNSPECIFIED';
  trigger_price: string;
  close_position?: boolean;
  is_split_position?: boolean;
}

export interface GrvtTriggerMetadata {
  trigger_type: GrvtTriggerType | 'UNSPECIFIED';
  tpsl: GrvtTpslMetadata;
}

export interface GrvtOrderMetadata {
  client_order_id: string;
  create_time?: string;
  trigger?: GrvtTriggerMetadata;
  broker?: string;
  is_ecn?: boolean;
  slippage_bps?: number;
  rfq_id?: string;
  is_private?: boolean;
  algo_order_id?: string;
}

export interface GrvtOrderState {
  status: 'PENDING' | 'OPEN' | 'FILLED' | 'REJECTED' | 'CANCELLED' | string;
  reject_reason: string;
  book_size: string[];
  traded_size: string[];
  update_time: string;
  avg_fill_price: string[];
}

export interface GrvtOrder {
  order_id?: string;
  sub_account_id: string;
  is_market?: boolean;
  time_in_force: GrvtTimeInForce;
  post_only?: boolean;
  reduce_only?: boolean;
  legs: GrvtOrderLeg[];
  signature?: Partial<GrvtSignature>;
  metadata: GrvtOrderMetadata;
  state?: GrvtOrderState;
  /** Builder main account id; when set (non-zero) the order is signed as OrderWithBuilderFee. */
  builder?: string;
  /** Builder fee in percent ("0.001" = 0.001%), 4 decimals. */
  builder_fee?: string;
}

export interface GrvtBulkOrdersRequest {
  sub_account_id: string;
  orders: GrvtOrder[];
  order_i_ds?: string[];
  client_order_i_ds?: string[];
  time_to_live_ms?: string;
}

// ─── signed account operations (wire) ─────────────────────────────────────

export interface GrvtTransferRequest {
  from_account_id: string;
  from_sub_account_id: string;
  to_account_id: string;
  to_sub_account_id: string;
  currency: string;
  num_tokens: string;
  signature?: Partial<GrvtSignature>;
  transfer_type: GrvtTransferType;
  transfer_metadata?: string;
  from_wallet_type?: GrvtWalletType;
  to_wallet_type?: GrvtWalletType;
}

export interface GrvtWithdrawalRequest {
  from_account_id: string;
  to_eth_address: string;
  currency: string;
  num_tokens: string;
  signature?: Partial<GrvtSignature>;
}

export interface GrvtSetPositionConfigRequest {
  sub_account_id: string;
  instrument: string;
  margin_type: GrvtPositionMarginType;
  leverage: string;
  signature?: Partial<GrvtSignature>;
}

export interface GrvtAddPositionMarginRequest {
  sub_account_id: string;
  instrument: string;
  /** Quote-currency amount; negative removes margin. */
  amount: string;
  signature?: Partial<GrvtSignature>;
}

export interface GrvtSetDeriskRatioRequest {
  sub_account_id: string;
  ratio: string;
  signature?: Partial<GrvtSignature>;
}

/**
 * Edge `/auth/builder/authorize`. Without the `builder_api_key_*` fields the user signs AuthorizeBuilder
 * ("authorize only", response `{}`); with them, AddAccountSignerWithBuilder (response `{ api_key }`).
 */
export interface GrvtAuthorizeBuilderRequest {
  main_account_id: string;
  builder_account_id: string;
  /** Percent, at most 4 decimals, e.g. "0.1" = 0.1%. */
  max_futures_fee_rate: string;
  max_spot_fee_rate: string;
  /** Address of the new builder signer (must not already be a signer on GRVT). */
  builder_api_key_signer?: string;
  /** Permission names joined with `&` in the documented order, e.g. "Trade" or "InternalTransfer&Trade". */
  builder_api_key_permissions?: string;
  /** Required when signer / permissions are sent. */
  builder_api_key_label?: string;
  signature?: Partial<GrvtSignature>;
}

/** Edge `/auth/wallet/login` (WalletLogin signature; signer must equal address). */
export interface GrvtWalletLoginRequest {
  address: string;
  signature?: Partial<GrvtSignature>;
}

// ─── vaults / strategies (wire) ───────────────────────────────────────────

/** POST /full/v2/vault_invest (VaultInvestV3). */
export interface GrvtVaultInvestRequest {
  vault_id: string;
  /** "0" = the funding account. */
  from_sub_account_id: string;
  /** FUNDING when from_sub_account_id is "0", otherwise SPOT or FUTURES. */
  from_wallet_type: GrvtWalletType;
  from_currency: string;
  from_num_tokens: string;
  /** Must be the vault's investment currency. */
  to_currency: string;
  /** to_currency per unit of from_currency, ≤ 9 decimals; exactly "1" without conversion. */
  exchange_rate: string;
  signature?: Partial<GrvtSignature>;
}

/** POST /full/v2/vault_redeem (VaultRedeemV3). */
export interface GrvtVaultRedeemRequest {
  vault_id: string;
  /** The vault's investment currency. */
  from_currency: string;
  to_currency: string;
  /** Shares (LP tokens), 6 decimals. */
  num_tokens: string;
  exchange_rate: string;
  signature?: Partial<GrvtSignature>;
}

/** POST /full/v1/vault_burn_tokens (VaultBurnLpToken; currency is not signed). */
export interface GrvtVaultBurnRequest {
  vault_id: string;
  currency: string;
  num_tokens: string;
  signature?: Partial<GrvtSignature>;
}

// ─── edge: deposit addresses, bridge withdrawals ──────────────────────────

export interface GrvtBridgeQuoteRequest {
  to_address: string;
  /** Chain name exactly as `withdrawal-info` returns it, e.g. BASE_SEPOLIA. */
  chain: string;
  token_in: string;
  token_out: string;
  amount: string;
}

export interface GrvtBridgeQuote {
  quote_id: string;
  pay_amount: string;
  receive_amount: string;
  fee: string;
  fee_usd?: string;
  speed?: string;
  expires_at?: string;
  [key: string]: unknown;
}

export interface GrvtBridgeWithdrawalInfo {
  provider?: string;
  /** The bridge partner's GRVT main account: the withdrawal is a Transfer to it. */
  funding_address: string;
  route?: Record<string, { chain: string; chain_id?: string; chain_type?: string; tokens_out?: string[] }[]>;
  [key: string]: unknown;
}

// ─── algo / rfq (wire) ─────────────────────────────────────────────────────

export interface GrvtAlgoOrder {
  algo_order_id?: string;
  sub_account_id: string;
  type: 'CHASE' | string;
  post_only?: boolean;
  reduce_only?: boolean;
  leg: { instrument: string; size: string; is_buying_asset: boolean };
  metadata: {
    client_order_id: string;
    trigger?: GrvtTriggerMetadata;
    broker?: string;
    /** Unix ns; defaults to and is capped at 90 days. */
    expiry?: string;
    chase?: { chase_price_mode?: 'BEST_BID_ASK' | string; max_distance?: string; max_distance_bps?: number };
  };
  builder?: string;
  builder_fee?: string;
}

export interface GrvtRfq {
  sub_account_id: string;
  instrument: string;
  size: string;
  side?: 'BUY' | 'SELL';
  /** Unix ns; server default 60 s, cap 300 s. */
  expiry?: string;
}

// ─── metadata (responses) ──────────────────────────────────────────────────

export interface GrvtInstrument {
  instrument: string;
  instrument_hash: string;
  base: string;
  quote: string;
  kind: GrvtKind | string;
  venues?: string[];
  settlement_period?: string;
  base_decimals: number;
  quote_decimals: number;
  tick_size: string;
  min_size: string;
  min_notional?: string;
  create_time?: string;
  max_position_size?: string;
  funding_interval_hours?: number;
  adjusted_funding_rate_cap?: string;
  adjusted_funding_rate_floor?: string;
  asset_class?: string;
  status?: string;
  [key: string]: unknown;
}

export interface GrvtCurrency {
  id: number;
  symbol: string;
  balance_decimals: number;
  quantity_multiplier?: string;
}

/** Paginated responses keep GRVT's `{ result, next }` shape so the cursor is not lost. */
export interface GrvtPage<T = Record<string, unknown>> {
  result: T[];
  next?: string;
}

// ─── client method params (camelCase) ─────────────────────────────────────

export interface GrvtTimeRange {
  /** Unix ns (string) or epoch ms (number). */
  startTime?: string | number;
  endTime?: string | number;
  limit?: number;
  cursor?: string;
}

export interface GrvtKindFilter {
  kind?: (GrvtKind | string)[];
  base?: string[];
  quote?: string[];
}

export interface GrvtCandleParams extends GrvtTimeRange {
  instrument: string;
  /** CandlestickInterval, e.g. CI_1_M (or a shorthand such as `1m`, `1h`). */
  interval: string;
  type?: GrvtCandleType;
}

export interface GrvtFundingRateParams extends GrvtTimeRange {
  instrument: string;
  aggType?: GrvtFundingAggType;
}

export interface GrvtTriggerInput {
  type: GrvtTriggerType;
  triggerPrice: string;
  /** Default LAST. */
  triggerBy?: GrvtTriggerBy;
  /** Close the whole position when triggered. */
  closePosition?: boolean;
  isSplitPosition?: boolean;
}

/** High-level single-leg order description (see `buildGrvtOrder`). */
export interface GrvtOrderInput {
  instrument: string;
  side: 'buy' | 'sell';
  size: string;
  /** Limit price; omit for market orders. */
  price?: string;
  /** Default: market when no price is given. */
  type?: 'limit' | 'market';
  timeInForce?: GrvtTimeInForce;
  postOnly?: boolean;
  reduceOnly?: boolean;
  /** uint64 as a string; generated in the API-client range when omitted. */
  clientOrderId?: string;
  trigger?: GrvtTriggerInput;
  /** Max slippage from mark price for IOC limit orders, in bps. */
  slippageBps?: number;
  /** `metadata.broker`; defaults to the client's broker setting. Pass "" to omit. */
  broker?: string;
  builder?: string;
  builderFee?: string;
  /** Defaults to the client's sub account. */
  subAccountId?: string;
  /** Signature expiration in unix ns (GTT orders expire with it). Default: now + 28 days. */
  expiration?: string;
  nonce?: number;
  /** Extra legs for multi-leg orders (all legs must be sorted by instrument). */
  extraLegs?: GrvtOrderLeg[];
  /** Raw metadata fields merged last (is_ecn, rfq_id, is_private, …). */
  metadata?: Partial<GrvtOrderMetadata>;
}

export interface GrvtTransferInput {
  currency: string;
  amount: string;
  /** Sub account to debit; "0" = the main (funding) account. */
  fromSubAccountId: string;
  /** Sub account to credit; "0" = the main (funding) account. */
  toSubAccountId: string;
  /** Main account to debit; defaults to the session's main account. */
  fromAccountId?: string;
  /** Main account to credit (must be allowlisted when external); defaults to the session's main account. */
  toAccountId?: string;
  fromWalletType?: GrvtWalletType;
  toWalletType?: GrvtWalletType;
  transferType?: GrvtTransferType;
  transferMetadata?: string;
  expiration?: string;
  nonce?: number;
}

export interface GrvtWithdrawalInput {
  currency: string;
  amount: string;
  toEthAddress: string;
  fromAccountId?: string;
  expiration?: string;
  nonce?: number;
}

export interface GrvtHistoryParams extends GrvtTimeRange, GrvtKindFilter {
  subAccountId?: string;
}

export interface GrvtPositionHistoryParams extends GrvtHistoryParams {
  /** Sent as a list (PositionCloseStatus[]). */
  status?: GrvtPositionCloseStatus | string | (GrvtPositionCloseStatus | string)[];
  isLong?: boolean;
  isShort?: boolean;
  /** Sent as a list (PositionMarginType[]). */
  marginType?: GrvtPositionMarginType | GrvtPositionMarginType[];
}

export interface GrvtWalletHistoryParams extends GrvtTimeRange {
  /** Sent as a list (string[]); empty = all currencies. */
  currency?: string | string[];
  mainAccountId?: string;
}
