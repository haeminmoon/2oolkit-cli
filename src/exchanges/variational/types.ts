/**
 * Response and request models of the Variational Omni API (OpenAPI 3.1, "Variational Omni API" v1.0.0)
 * and of the legacy public stats endpoint. Field names are the native snake_case names; decimals are strings.
 * `/v1` may add fields and enum values without notice, so enums are open (`| string`).
 */

export type Side = 'buy' | 'sell';
export type TriggerBy = 'mark' | 'quote';
export type MarginMode = 'cross' | 'isolated';
export type MarketStatus = 'open' | 'closed' | 'halted' | (string & {});
export type ApiStatus = 'ok' | 'cancel_only' | 'maintenance' | (string & {});
export type OrderType = 'market' | 'limit' | 'take_profit' | 'stop_loss' | 'stop_limit' | (string & {});
export type OrderStatus = 'queued' | 'open' | 'untriggered' | 'filled' | 'rejected' | 'canceled' | (string & {});
export type TradeType = 'trade' | 'settlement' | 'settlement_market_delisted' | 'liquidation' | (string & {});
export type ChildOrderSize = 'parent' | 'position';
export type AccountLimit = 'gross_notional' | 'net_notional' | 'market_notional' | 'leverage_tier_notional' | (string & {});
/** Why an order ended `rejected` (spec `RejectReason`). Separate from the HTTP `ErrorCode` enum even where names overlap. */
export type RejectReason =
  | 'slippage_exceeded'
  | 'insufficient_margin'
  | 'reduce_only_violated'
  | 'invalid_order'
  | 'quote_unavailable'
  | 'settlement_failed'
  | 'account_limit_exceeded'
  | 'leverage_limit_exceeded'
  | 'market_limit_exceeded'
  | 'price_check_failed'
  | 'trading_disabled'
  | 'market_not_trading'
  | 'internal_error'
  | (string & {});
/** Why an order ended `canceled` (spec `CancelReason`). */
export type CancelReason =
  | 'user_canceled'
  | 'parent_canceled'
  | 'parent_rejected'
  | 'no_position_to_reduce'
  | 'reduce_only_wrong_side'
  | 'reduce_only_exceeds_position'
  | 'market_delisted'
  | 'system_canceled'
  | (string & {});
/**
 * Stable `error_code` of a non-2xx response (spec `ErrorCode`). `ip_not_allowed` is not in the enum; it was answered by
 * the mainnet edge on 2026-12-04 ("This address is not on the beta allowlist.").
 */
export type ErrorCode =
  | 'not_found'
  | 'method_not_allowed'
  | 'request_timeout'
  | 'outcome_unknown'
  | 'invalid_query'
  | 'invalid_path'
  | 'invalid_body'
  | 'validation_failed'
  | 'invalid_cursor'
  | 'body_too_large'
  | 'unknown_symbol'
  | 'missing_credentials'
  | 'malformed_credentials'
  | 'timestamp_out_of_window'
  | 'unknown_key'
  | 'invalid_signature'
  | 'key_revoked'
  | 'key_expired'
  | 'insufficient_scope'
  | 'replayed_request'
  | 'rate_limited'
  | 'overloaded'
  | 'account_not_found'
  | 'account_pending'
  | 'invalid_price_increment'
  | 'market_not_trading'
  | 'market_status_unavailable'
  | 'instrument_not_permitted'
  | 'instrument_not_supported'
  | 'reduce_only_required'
  | 'no_position_to_reduce'
  | 'reduce_only_wrong_side'
  | 'reduce_only_exceeds_position'
  | 'invalid_trigger_price'
  | 'conflicting_order'
  | 'too_many_orders'
  | 'too_many_resting_orders'
  | 'below_min_notional'
  | 'above_max_notional'
  | 'invalid_size_increment'
  | 'market_limit_exceeded'
  | 'risk_check_unavailable'
  | 'size_exceeds_liquidity'
  | 'quote_unavailable'
  | 'duplicate_client_order_id'
  | 'order_not_found'
  | 'order_filled'
  | 'order_rejected'
  | 'order_queued'
  | 'service_unavailable'
  | 'internal_error'
  | 'ip_not_allowed'
  | (string & {});

/** List response. Only `GET /v1/fills` and `GET /v1/orders/history` return cursors. */
export interface Page<T> {
  results: T[];
  /** Cursor for older results; omitted/null at the end. */
  next?: string | null;
  /** Cursor for newer results. */
  prev?: string | null;
}

export interface ApiStatusResponse {
  status: ApiStatus;
}

export interface PricePrecision {
  min_decimal_figures: number;
  max_decimal_only_figures: number;
  max_significant_figures: number;
}

export interface Instrument {
  symbol: string;
  underlying: string;
  settlement_asset: string;
  contract_multiplier: number;
  price_precision: PricePrecision;
  min_notional: string;
  close_only: boolean;
  margin_modes: MarginMode[];
  size_step?: string | null;
  status?: MarketStatus | null;
  next_open_at?: number | null;
  next_close_at?: number | null;
  scheduled_delist_at?: number | null;
}

export interface Ticker {
  symbol: string;
  mark_price?: string | null;
  index_price?: string | null;
  updated_at?: number | null;
}

export interface CrossSummary {
  balance: string;
  initial_margin: string;
  maintenance_margin: string;
  available: string;
}

export interface IsolatedSummary {
  symbol: string;
  allocated: string;
  balance: string;
  initial_margin: string;
  maintenance_margin: string;
  available: string;
}

export interface Account {
  equity: string;
  unrealized_pnl: string;
  initial_margin: string;
  maintenance_margin: string;
  cross: CrossSummary;
  isolated: IsolatedSummary[];
}

export interface Position {
  symbol: string;
  /** Positive long, negative short, zero when flat. */
  size: string;
  unrealized_pnl: string;
  realized_pnl: string;
  cum_funding: string;
  initial_margin: string;
  maintenance_margin: string;
  margin_mode: MarginMode;
  entry_price?: string | null;
  mark_price?: string | null;
  liquidation_price?: string | null;
  leverage?: string | null;
  isolated_margin?: string | null;
  opened_at?: number | null;
  updated_at?: number | null;
}

export interface RejectDetail {
  limit: AccountLimit;
  max: string;
  value: string;
}

export interface Order {
  order_id: string;
  client_order_id: string | null;
  parent_order_id: string | null;
  symbol: string | null;
  side: Side;
  size: string | null;
  reduce_only: boolean;
  max_slippage: string | null;
  created_at: number;
  type: OrderType;
  status: OrderStatus;
  price?: string;
  trigger_price?: string;
  trigger_by?: TriggerBy;
  fill_price?: string;
  /** Present when `status` is `rejected` (RejectReason) or `canceled` (CancelReason). */
  reason?: RejectReason | CancelReason | null;
  detail?: RejectDetail | null;
}

export interface PlacedOrders {
  /** The parent order, then its attached take-profit, then its stop-loss. */
  placed: Order[];
}

export interface CanceledOrders {
  canceled: Order[];
}

export interface Fill {
  trade_id: string;
  order_id: string | null;
  client_order_id: string | null;
  symbol: string | null;
  type: TradeType;
  side: Side;
  size: string;
  price: string;
  created_at: number;
}

export interface InvalidField {
  field: string;
  code: string;
}

/** Body of every non-2xx Omni API response. */
export interface ErrorBody {
  error_code: ErrorCode;
  error_message: string;
  error_fields?: InvalidField[];
  order?: Order | null;
  request_id?: string | null;
  retry_after_ms?: number | null;
  server_time_ms?: number | null;
}

// ─── POST /v1/orders body (native) ──────────────────────────────────────

export interface ChildOrderBody {
  trigger_price: string;
  trigger_by: TriggerBy;
  /** Required; `null` = no user-defined cap. */
  max_slippage: string | null;
  size?: ChildOrderSize;
}

interface PlaceOrderCommon {
  symbol: string;
  side: Side;
  client_order_id?: string | null;
}

export interface PlaceMarketOrder extends PlaceOrderCommon {
  type: 'market';
  size: string;
  /** Required, 0 < x <= 1; may not be null on market orders. */
  max_slippage: string;
  reduce_only?: boolean;
  take_profit?: ChildOrderBody | null;
  stop_loss?: ChildOrderBody | null;
}

export interface PlaceLimitOrder extends PlaceOrderCommon {
  type: 'limit';
  size: string;
  price: string;
  trigger_by: TriggerBy;
  max_slippage: string | null;
  reduce_only?: boolean;
  take_profit?: ChildOrderBody | null;
  stop_loss?: ChildOrderBody | null;
}

/** Standalone take-profit / stop-loss: always reduce-only; `size` may be `"position"`. */
export interface PlaceTriggerOrder extends PlaceOrderCommon {
  type: 'take_profit' | 'stop_loss';
  size: string;
  trigger_price: string;
  trigger_by: TriggerBy;
  max_slippage: string | null;
}

export type PlaceOrderBody = PlaceMarketOrder | PlaceLimitOrder | PlaceTriggerOrder;

// ─── Legacy public stats (GET /metadata/v2/stats) ───────────────────────

export interface StatsQuote {
  bid: string;
  ask: string;
}

export interface StatsQuotes {
  updated_at: string;
  base?: StatsQuote;
  size_1k?: StatsQuote;
  size_100k?: StatsQuote;
  size_1m?: StatsQuote;
}

export interface PerpetualFundingRate {
  annualized_rate: string;
  interval_rate: string;
}

export interface SwapFundingRate {
  annualized_long_rate: string;
  annualized_short_rate: string;
  interval_long_rate: string;
  interval_short_rate: string;
}

export interface PerpetualFunding {
  last: PerpetualFundingRate;
  next: PerpetualFundingRate | null;
  interval_seconds: number;
  /** Unix seconds. */
  next_timestamp: number;
}

export interface SwapFunding {
  last: SwapFundingRate | null;
  next: SwapFundingRate | null;
  interval_seconds: number;
  next_timestamp: number | null;
}

export interface StatsListing {
  /** e.g. `BTC-PERP`, `XAU-SWAP`. */
  ticker: string;
  contract_type: 'perpetual' | 'swap' | (string & {});
  name?: string;
  mark_price: string;
  volume_24h: string;
  open_interest: { long_open_interest: string; short_open_interest: string };
  funding: PerpetualFunding | SwapFunding | null;
  base_spread_bps?: string;
  quotes?: StatsQuotes;
}

export interface PlatformStats<L = StatsListing> {
  total_volume_24h: string;
  cumulative_volume: string;
  tvl: string;
  open_interest: string;
  num_markets: number;
  loss_refund: { pool_size: string; refunded_24h: string };
  listings: L[];
}

/** Listing shape of the legacy v1 endpoint `GET /metadata/stats` (tickers without suffix, no contract type). */
export interface StatsListingV1 {
  ticker: string;
  name?: string;
  mark_price: string;
  volume_24h: string;
  open_interest: { long_open_interest: string; short_open_interest: string };
  funding_rate: string;
  funding_interval_s: number;
  base_spread_bps?: string;
  quotes?: StatsQuotes;
}

/** Rate-limit budget reported on every Omni API response. */
export interface RateLimitState {
  limit?: number;
  remaining?: number;
  /** Unix seconds when the full budget is back. */
  reset?: number;
}
