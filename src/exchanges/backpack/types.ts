import type {
  ASSET_CLASSES,
  BORROW_LEND_EVENT_TYPES,
  BORROW_LEND_MARKET_HISTORY_INTERVALS,
  BORROW_LEND_SIDES,
  CANCEL_ORDER_TYPES,
  DATA_SOURCES,
  DEPTH_LIMITS,
  FILL_TYPES,
  INTEREST_PAYMENT_SOURCES,
  KLINE_PRICE_TYPES,
  MARKET_TYPES,
  ORDER_STATUSES,
  ORDER_TYPES,
  POSITION_STATES,
  RFQ_EXECUTION_MODES,
  RFQ_FILL_TYPES,
  SELF_TRADE_PREVENTION,
  SETTLEMENT_SOURCE_FILTERS,
  SIDES,
  SLIPPAGE_TOLERANCE_TYPES,
  SORT_DIRECTIONS,
  TICKER_INTERVALS,
  TIME_IN_FORCE,
  TRIGGER_BY,
} from './constants';

/**
 * Request parameter types. Backpack's native names are already camelCase, so these objects are sent as-is
 * (query string for GET, JSON body otherwise). Decimal values are strings end to end.
 */

export type BackpackMarketType = (typeof MARKET_TYPES)[number];
export type BackpackSide = (typeof SIDES)[number];
export type BackpackOrderType = (typeof ORDER_TYPES)[number];
export type BackpackTimeInForce = (typeof TIME_IN_FORCE)[number];
export type BackpackSelfTradePrevention = (typeof SELF_TRADE_PREVENTION)[number];
export type BackpackTriggerBy = (typeof TRIGGER_BY)[number];
export type BackpackSlippageToleranceType = (typeof SLIPPAGE_TOLERANCE_TYPES)[number];
export type BackpackCancelOrderType = (typeof CANCEL_ORDER_TYPES)[number];
export type BackpackSortDirection = (typeof SORT_DIRECTIONS)[number];
export type BackpackAssetClass = (typeof ASSET_CLASSES)[number];
export type BackpackFillType = (typeof FILL_TYPES)[number];
export type BackpackRfqFillType = (typeof RFQ_FILL_TYPES)[number];
export type BackpackOrderStatus = (typeof ORDER_STATUSES)[number];
export type BackpackRfqExecutionMode = (typeof RFQ_EXECUTION_MODES)[number];
export type BackpackPositionState = (typeof POSITION_STATES)[number];
export type BackpackBorrowLendSide = (typeof BORROW_LEND_SIDES)[number];
export type BackpackBorrowLendEventType = (typeof BORROW_LEND_EVENT_TYPES)[number];
export type BackpackBorrowLendHistoryInterval = (typeof BORROW_LEND_MARKET_HISTORY_INTERVALS)[number];
export type BackpackInterestPaymentSource = (typeof INTEREST_PAYMENT_SOURCES)[number];
export type BackpackSettlementSource = (typeof SETTLEMENT_SOURCE_FILTERS)[number];
export type BackpackDepthLimit = (typeof DEPTH_LIMITS)[number];
export type BackpackTickerInterval = (typeof TICKER_INTERVALS)[number];
export type BackpackKlinePriceType = (typeof KLINE_PRICE_TYPES)[number];
export type BackpackDataSource = (typeof DATA_SOURCES)[number];

export interface BackpackCredentials {
  /** Base64 Ed25519 public (verifying) key — `X-API-Key`. */
  apiKey?: string;
  /** Base64 Ed25519 seed (32 bytes) or keypair (64 bytes). */
  secretKey?: string;
}

export interface BackpackClientOptions {
  baseUrl?: string;
  /** `X-Window` in ms (default 5000, max 600000). */
  window?: number;
  /** Optional `X-Broker-Id` header (uint16) sent on order execution (single and batch). */
  brokerId?: string;
  /** Optional `X-Broker-Key` header sent on single order execution (`POST /api/v1/order`). */
  brokerKey?: string;
  timeoutMs?: number;
  /** Clock override (epoch ms), for tests. */
  now?: () => number;
}

export interface Paging {
  limit?: number;
  offset?: number;
}

export interface SortedPaging extends Paging {
  sortDirection?: BackpackSortDirection;
}

// ─── Market data ─────────────────────────────────────────────────────────

export interface KlinesParams {
  symbol: string;
  interval: string;
  /** UTC seconds. */
  startTime: number;
  /** UTC seconds (default now). */
  endTime?: number;
  priceType?: BackpackKlinePriceType;
  source?: BackpackDataSource;
  /** Only valid with `source: 'External'`. */
  fill?: boolean;
}

export interface KlineBar {
  start: string;
  end: string;
  open?: string;
  high?: string;
  low?: string;
  close?: string;
  volume: string;
  quoteVolume: string;
  trades: string;
}

// ─── Orders ──────────────────────────────────────────────────────────────

/** Body of `POST /api/v1/order` (and each element of `POST /api/v1/orders`). */
export interface OrderExecutePayload {
  symbol: string;
  side: BackpackSide;
  orderType: BackpackOrderType;
  quantity?: string;
  /** Market orders only: spend/receive at most this much quote asset. */
  quoteQuantity?: string;
  price?: string;
  timeInForce?: BackpackTimeInForce;
  postOnly?: boolean;
  reduceOnly?: boolean;
  /** uint32 client order id. */
  clientId?: number;
  selfTradePrevention?: BackpackSelfTradePrevention;
  triggerPrice?: string;
  triggerBy?: BackpackTriggerBy;
  triggerQuantity?: string;
  takeProfitTriggerPrice?: string;
  takeProfitLimitPrice?: string;
  takeProfitTriggerBy?: BackpackTriggerBy;
  stopLossTriggerPrice?: string;
  stopLossLimitPrice?: string;
  stopLossTriggerBy?: BackpackTriggerBy;
  autoLend?: boolean;
  autoLendRedeem?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
  slippageTolerance?: string;
  slippageToleranceType?: BackpackSlippageToleranceType;
}

/** Exactly one of orderId / clientId (both → signature verification fails, per the docs). */
export interface OrderRef {
  symbol: string;
  orderId?: string;
  clientId?: number;
}

export interface CancelAllParams {
  /** Omit to cancel on every market. */
  symbol?: string;
  orderType?: BackpackCancelOrderType;
}

export interface OrderHistoryParams extends SortedPaging {
  orderId?: string;
  strategyId?: string;
  symbol?: string;
  marketType?: BackpackMarketType[];
  assetClass?: BackpackAssetClass;
}

export interface FillHistoryParams extends SortedPaging {
  orderId?: string;
  strategyId?: string;
  /** ms, inclusive. */
  from?: number;
  /** ms, exclusive. */
  to?: number;
  symbol?: string;
  fillType?: BackpackFillType;
  marketType?: BackpackMarketType[];
  assetClass?: BackpackAssetClass;
}

// ─── Account ─────────────────────────────────────────────────────────────

export interface UpdateAccountParams {
  autoBorrowSettlements?: boolean;
  autoLend?: boolean;
  autoRepayBorrows?: boolean;
  /** Account-wide leverage limit (Backpack has no per-symbol leverage). */
  leverageLimit?: string;
}

export interface MaxOrderQuantityParams {
  symbol: string;
  side: BackpackSide;
  price?: string;
  reduceOnly?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
  autoLendRedeem?: boolean;
}

export interface MaxWithdrawalQuantityParams {
  symbol: string;
  autoBorrow?: boolean;
  autoLendRedeem?: boolean;
}

export interface DustHistoryParams extends SortedPaging {
  id?: number;
  symbol?: string;
}

export interface SettlementHistoryParams extends SortedPaging {
  source?: BackpackSettlementSource;
}

// ─── Positions ───────────────────────────────────────────────────────────

export interface PositionHistoryParams extends SortedPaging {
  symbol?: string;
  state?: BackpackPositionState;
  marketType?: BackpackMarketType[];
}

export interface FundingPaymentsParams extends SortedPaging {
  symbol?: string;
}

// ─── Borrow / lend ───────────────────────────────────────────────────────

export interface BorrowLendExecuteParams {
  symbol: string;
  side: BackpackBorrowLendSide;
  quantity: string;
}

export interface BorrowLendHistoryParams extends SortedPaging {
  type?: BackpackBorrowLendEventType;
  /** One source or several, comma separated. */
  sources?: string;
  positionId?: string;
  symbol?: string;
}

export interface InterestHistoryParams extends SortedPaging {
  asset?: string;
  symbol?: string;
  positionId?: string;
  source?: BackpackInterestPaymentSource;
}

export interface BorrowLendPositionHistoryParams extends SortedPaging {
  symbol?: string;
  side?: BackpackBorrowLendSide;
  state?: BackpackPositionState;
}

// ─── Capital ─────────────────────────────────────────────────────────────

export interface DepositsParams extends Paging {
  from?: number;
  to?: number;
  excludePlatform?: boolean;
  transactionHash?: string;
}

export interface WithdrawalsParams extends Paging {
  id?: number;
  clientId?: string;
  from?: number;
  to?: number;
}

export interface WithdrawalRecipientInformation {
  withdrawal_address_id: number;
  withdrawal_purpose?: string;
  sanctions_representation?: boolean;
}

export interface WithdrawParams {
  address: string;
  blockchain: string;
  quantity: string;
  symbol: string;
  clientId?: string;
  twoFactorToken?: string;
  autoBorrow?: boolean;
  autoLendRedeem?: boolean;
  /** Travel-rule info; not part of the signing string. */
  recipientInformation?: WithdrawalRecipientInformation;
}

// ─── RFQ ─────────────────────────────────────────────────────────────────

export interface RfqSubmitParams {
  symbol: string;
  side: BackpackSide;
  /** Exactly one of quantity / quoteQuantity. */
  quantity?: string;
  quoteQuantity?: string;
  price?: string;
  clientId?: number;
  executionMode?: BackpackRfqExecutionMode;
  autoLend?: boolean;
  autoLendRedeem?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
  /** ms since epoch; makes a stock RFQ a limit order (requires Immediate + price). */
  orderExpiryTime?: number;
}

export interface QuoteSubmitParams {
  rfqId: string;
  bidPrice: string;
  askPrice: string;
  clientId?: number;
  autoLend?: boolean;
  autoLendRedeem?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
}

export interface QuoteAcceptParams {
  quoteId: string;
  rfqId?: string;
  clientId?: number;
}

export interface RfqCancelParams {
  rfqId?: string;
  clientId?: number;
}

export interface OpenRfqsParams {
  symbol?: string;
  rfqId?: string;
  deferredSettlement?: boolean;
}

export interface RfqHistoryParams extends SortedPaging {
  rfqId?: string;
  symbol?: string;
  status?: BackpackOrderStatus;
  side?: BackpackSide;
  deferredSettlement?: boolean;
}

export interface QuoteHistoryParams extends SortedPaging {
  quoteId?: string;
  symbol?: string;
  status?: BackpackOrderStatus;
  deferredSettlement?: boolean;
}

export interface RfqFillHistoryParams extends SortedPaging {
  rfqId?: string;
  quoteId?: string;
  symbol?: string;
  side?: BackpackSide;
  fillType?: BackpackRfqFillType;
  deferredSettlement?: boolean;
  assetClass?: BackpackAssetClass;
  recurring?: boolean;
}

export interface QuoteFillHistoryParams extends SortedPaging {
  quoteId?: string;
  symbol?: string;
  side?: BackpackSide;
}
