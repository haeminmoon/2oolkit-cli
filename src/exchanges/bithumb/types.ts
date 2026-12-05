/**
 * Request parameter and (partial) response types for the Bithumb client.
 * Responses pass through untouched; interfaces list documented fields plus an index signature.
 */

export type BithumbCandleUnit = 'minutes' | 'days' | 'weeks' | 'months';
export type BithumbSide = 'bid' | 'ask';
export type BithumbOrderType = 'limit' | 'price' | 'market' | 'best';
export type BithumbTimeInForce = 'ioc' | 'fok' | 'post_only';
export type BithumbOrderBy = 'asc' | 'desc';

// ─── Request params ───

/** POST /v2/orders body (and one entry of POST /v2/orders/batch). Decimal strings. */
export interface BithumbOrderParams {
  market: string;
  side: BithumbSide;
  order_type: BithumbOrderType;
  /** Limit: unit price. Market buy (`price`): total quote amount to spend. */
  price?: string;
  /** Limit and market sell: quantity. */
  volume?: string;
  /** 1–36 chars of [A-Za-z0-9_-], unique per member. */
  client_order_id?: string;
  /** KRW markets only. limit: optional ioc|fok|post_only; best: required ioc|fok. */
  time_in_force?: BithumbTimeInForce;
}

/** POST /v1/orders body (API v2.1.0, still documented; `ord_type` naming). */
export interface BithumbOrderV1Params {
  market: string;
  side: BithumbSide;
  ord_type: 'limit' | 'price' | 'market';
  volume?: string;
  price?: string;
}

export interface BithumbOrderLookup {
  uuid?: string;
  clientOrderId?: string;
}

export interface BithumbCancelLookup {
  orderId?: string;
  clientOrderId?: string;
}

export interface BithumbListOrdersParams {
  market?: string;
  state?: 'wait' | 'watch' | 'done' | 'cancel';
  /** `wait/done/cancel` cannot be mixed with `watch`. */
  states?: string[];
  uuids?: string[];
  clientOrderIds?: string[];
  page?: number;
  limit?: number;
  orderBy?: BithumbOrderBy;
}

export interface BithumbSearchOrdersParams {
  market?: string;
  orderIds?: string[];
  clientOrderIds?: string[];
  orderBy?: BithumbOrderBy;
}

export interface BithumbPendingOrdersParams {
  market?: string;
  state?: 'wait' | 'watch';
  limit?: number;
  orderBy?: BithumbOrderBy;
  nextKey?: string;
}

export interface BithumbOrderHistoryParams {
  market?: string;
  state?: 'done' | 'cancel';
  states?: Array<'done' | 'cancel'>;
  /** Epoch ms (recommended) or ISO 8601 with timezone. Window ≤ 7 days. */
  startTime?: string | number;
  endTime?: string | number;
  limit?: number;
  orderBy?: BithumbOrderBy;
  nextKey?: string;
}

export interface BithumbCancelOrdersParams {
  orderIds?: string[];
  clientOrderIds?: string[];
}

export interface BithumbTwapParams {
  market: string;
  side: BithumbSide;
  /** Required for sells. */
  volume?: string;
  /** Required for buys (total amount). */
  price?: string;
  /** Seconds, 300–43200. */
  duration: string;
  /** Seconds between child orders: 15 | 20 | 30 | 60 | 120. */
  frequency: string;
}

export interface BithumbTwapListParams {
  market?: string;
  uuids?: string[];
  state?: 'progress' | 'done' | 'cancel';
  nextKey?: string;
  limit?: number;
  orderBy?: BithumbOrderBy;
}

export interface BithumbTransferListParams {
  currency?: string;
  state?: string;
  uuids?: string[];
  txids?: string[];
  page?: number;
  limit?: number;
  orderBy?: BithumbOrderBy;
}

/** POST /v1/withdraws/coin. Which receiver fields are required depends on the destination (see docs table). */
export interface BithumbWithdrawCoinParams {
  currency: string;
  net_type: string;
  amount: string;
  address: string;
  secondary_address?: string;
  /** Destination exchange name (English); not needed for internal Bithumb transfers. */
  exchange_name?: string;
  receiver_type?: 'personal' | 'corporation';
  receiver_ko_name?: string;
  receiver_en_name?: string;
  receiver_corp_ko_name?: string;
  receiver_corp_en_name?: string;
}

export interface BithumbKrwTransferParams {
  amount: string;
  /** Currently only `kakao`. */
  two_factor_type: string;
}

// ─── Legacy (API 1.0, HMAC) params — native names ───

export interface BithumbStopLimitParams {
  order_currency: string;
  payment_currency: string;
  watch_price: string;
  price: string;
  units: string;
  type: BithumbSide;
}

export interface BithumbLegacyCancelParams {
  type: BithumbSide;
  order_id: string;
  order_currency: string;
  payment_currency: string;
}

/** Legacy POST /trade/market_buy · /trade/market_sell. `units` = coin quantity. */
export interface BithumbLegacyMarketOrderParams {
  order_currency: string;
  /** KRW or BTC. */
  payment_currency: string;
  units: string;
}

/** Legacy GET /public/candlestick intervals (docs list `1MM`; the OpenAPI block says `1mm` — both work live). */
export type BithumbLegacyCandleInterval = '1m' | '3m' | '5m' | '10m' | '15m' | '30m' | '1h' | '4h' | '6h' | '12h' | '24h' | '1w' | '1mm';

export interface BithumbUserTransactionsParams {
  order_currency: string;
  payment_currency: string;
  offset?: number;
  /** 1–50 (default 20). */
  count?: number;
  /** 0 all · 1 buy · 2 sell · 3 withdrawing · 4 deposit · 5 withdrawal · 9 KRW depositing */
  searchGb?: number;
}

// ─── Responses ───

export interface BithumbMarket {
  market: string;
  korean_name: string;
  english_name: string;
  market_warning?: 'NONE' | 'CAUTION';
  [key: string]: unknown;
}

export interface BithumbTicker {
  market: string;
  trade_price: number;
  opening_price: number;
  high_price: number;
  low_price: number;
  prev_closing_price: number;
  change: 'EVEN' | 'RISE' | 'FALL';
  signed_change_rate: number;
  acc_trade_price_24h: number;
  acc_trade_volume_24h: number;
  timestamp: number;
  [key: string]: unknown;
}

export interface BithumbOrderbook {
  market: string;
  timestamp: number;
  total_ask_size: number;
  total_bid_size: number;
  orderbook_units: Array<{ ask_price: number; bid_price: number; ask_size: number; bid_size: number }>;
  [key: string]: unknown;
}

export interface BithumbCandle {
  market: string;
  candle_date_time_utc: string;
  candle_date_time_kst: string;
  opening_price: number;
  high_price: number;
  low_price: number;
  trade_price: number;
  timestamp: number;
  candle_acc_trade_price: number;
  candle_acc_trade_volume: number;
  [key: string]: unknown;
}

export interface BithumbTrade {
  market: string;
  trade_date_utc: string;
  trade_time_utc: string;
  timestamp: number;
  trade_price: number;
  trade_volume: number;
  ask_bid: 'ASK' | 'BID';
  /** May exceed 2^53 — returned as a string then; pass back verbatim as `cursor`. */
  sequential_id: number | string;
  [key: string]: unknown;
}

export interface BithumbAccount {
  currency: string;
  balance: string;
  locked: string;
  avg_buy_price: string;
  avg_buy_price_modified: boolean;
  unit_currency: string;
  [key: string]: unknown;
}

/** POST /v2/orders response. */
export interface BithumbOrderAck {
  order_id: string;
  market: string;
  side: BithumbSide;
  order_type: BithumbOrderType;
  created_at: string;
  client_order_id?: string;
  stp_type?: string;
  time_in_force?: BithumbTimeInForce;
  [key: string]: unknown;
}

/** v2 cursor-paginated list (`/v2/orders/pending`, `/v2/orders/history`). */
export interface BithumbPage<T = Record<string, unknown>> {
  data: T[];
  has_next: boolean;
  next_key: string | null;
  [key: string]: unknown;
}

/** `x-ratelimit-*` response headers (undocumented; observed live). */
export interface BithumbRateLimitInfo {
  remaining: number;
  burstCapacity?: number;
  replenishRate?: number;
  requestedTokens?: number;
}
