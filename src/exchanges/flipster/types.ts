/**
 * Flipster request/response types, from the OpenAPI blocks at https://api-docs.flipster.io.
 * Decimal fields are strings; timestamps are nanosecond integers encoded as strings.
 */
import type {
  EXEC_TYPES,
  KLINE_INTERVALS,
  MARGIN_TYPES,
  ORDER_SIDES,
  ORDER_TYPES,
  PRICE_MATCH_STRATEGIES,
  PRODUCT_TYPES,
  TIME_IN_FORCE,
  TPSL_ORDER_TYPES,
  TRADE_MODES,
} from './constants';

export interface FlipsterCredentials {
  apiKey?: string;
  secretKey?: string;
}

export interface FlipsterClientOptions {
  /** REST host (default https://trading-api.flipster.io). */
  baseUrl?: string;
  /** WebSocket URL (default wss://trading-api.flipster.io/api/v1/stream). */
  wsUrl?: string;
  /** Seconds added to "now" for `api-expires` (default 30). */
  expiresOffsetSec?: number;
  /** Request timeout in ms (default: core 30 s). */
  timeoutMs?: number;
  /** Clock source in ms (tests). Default Date.now. */
  now?: () => number;
}

/** `x-ratelimit-*` response headers (live-observed, undocumented). `reset` is Unix seconds. */
export interface FlipsterRateLimit {
  limit?: number;
  remaining?: number;
  reset?: number;
}

// ─── Enums ────────────────────────────────────────────────────────────
export type OrderSide = (typeof ORDER_SIDES)[number];
export type OrderType = (typeof ORDER_TYPES)[number];
export type TimeInForce = (typeof TIME_IN_FORCE)[number] | 'FOK';
export type MarginType = (typeof MARGIN_TYPES)[number];
export type TradeMode = (typeof TRADE_MODES)[number];
export type TpslOrderType = (typeof TPSL_ORDER_TYPES)[number];
export type PriceMatchStrategy = (typeof PRICE_MATCH_STRATEGIES)[number];
export type ProductType = (typeof PRODUCT_TYPES)[number];
export type ExecType = (typeof EXEC_TYPES)[number];
export type KlineInterval = (typeof KLINE_INTERVALS)[number];
export type PositionSide = 'LONG' | 'SHORT';
export type OrderStatus = 'PENDING_NEW' | 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED';
export type ConditionalOrderType = 'INVALID' | 'POSITION_TP' | 'POSITION_SL' | 'ORDER_TP' | 'ORDER_SL';
/** Adjust Margin `type`: 1 = add, 2 = reduce. */
export type MarginAdjustType = 1 | 2;

/** Error body. Documented as `{ error: { type, message, code } }`; auth failures return `{ error: "api.unauthorized" }`. */
export interface FlipsterErrorBody {
  error: string | { type: string; message?: string; code?: number };
}

// ─── Order ────────────────────────────────────────────────────────────
export interface Order {
  orderId: string;
  symbol: string;
  side: OrderSide | null;
  orderType: OrderType;
  quantity: string | null;
  amount: string | null;
  price: string | null;
  triggerPrice: string | null;
  status: OrderStatus;
  timeInForce: TimeInForce;
  takeProfitPrice: string | null;
  takeProfitOrderType?: TpslOrderType | null;
  takeProfitLimitPrice?: string | null;
  stopLossPrice: string | null;
  stopLossOrderType?: TpslOrderType | null;
  stopLossLimitPrice?: string | null;
  leavesQty: string | null;
}

export interface OrderHistory {
  orderId: string;
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  quantity: string | null;
  amount: string | null;
  price: string | null;
  triggerPrice: string | null;
  status: OrderStatus;
  orderCancelReason: string;
  orderRejectReason: string;
  timeInForce: TimeInForce;
  orderTime: string;
  transactTime: string;
  leavesQty: string | null;
  cumQty: string | null;
  avgPrice: string | null;
  cumFee: string | null;
  takeProfitPrice: string | null;
  takeProfitOrderType: TpslOrderType | null;
  takeProfitLimitPrice: string | null;
  stopLossPrice: string | null;
  stopLossOrderType: TpslOrderType | null;
  stopLossLimitPrice: string | null;
  initLeverage: number | null;
  conditionalOrderType: ConditionalOrderType;
}

export interface Execution {
  execId: string;
  orderId: string;
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  price: string | null;
  quantity: string | null;
  timeInForce: TimeInForce;
  status: OrderStatus;
  execType: ExecType;
  settlementCurrency: string;
  orderTime: string;
  transactTime: string;
  lastPrice: string;
  lastQty: string;
  execFee: string;
  cumQty: string | null;
  avgPrice: string | null;
  conditionalOrderType: ConditionalOrderType;
}

// ─── Position ─────────────────────────────────────────────────────────
export interface ProfitBoost {
  duration: number;
  cost: string;
}

export interface Position {
  symbol: string;
  slot: number;
  leverage: number;
  marginType: MarginType;
  positionSide: PositionSide | null;
  positionAmount: string | null;
  positionQty: string | null;
  markPrice: string | null;
  unrealizedPnl: string | null;
  initialMargin: string | null;
  maintMargin: string | null;
  entryPrice: string | null;
  breakEvenPrice: string | null;
  liquidationPrice: string | null;
  totalFee: string | null;
  buyableBoosts: ProfitBoost[];
  boostExpiryTimestamp: string | null;
  boostRemainingCount: number;
  boostRealizedPnl: string | null;
}

/** Position returned when a position is opened or increased (Multiple-Position Mode). */
export interface OpenedPosition {
  symbol: string;
  slot: number;
  avgPrice: string;
  /** Null for cross-margin positions. */
  liqPrice?: string | null;
  /** Signed size (+long / −short). */
  size: string;
  remainingQty?: string | null;
  leverage: number;
  initMargin: string;
  positionId: string;
}

/** Position returned when a position is closed or reduced (Multiple-Position Mode). */
export interface ClosedPosition {
  accountId: number;
  symbol: string;
  slot: number;
  entryPrice: string;
  closePrice: string;
  size: string;
  remainingQty?: string | null;
  /** Gross realized PnL. */
  pnl: string;
  positionId: string;
  remainingPositionSize?: string | null;
}

// ─── Trade requests / responses ──────────────────────────────────────
export interface PlaceOrderRequest {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  /** Base-asset size. Exactly one of quantity / amount. */
  quantity?: string;
  /** Quote notional size. Exactly one of quantity / amount. */
  amount?: string;
  /** LIMIT: limit price. STOP_MARKET / STOP_LIMIT: trigger price. Ignored for MARKET. */
  price?: string;
  /** STOP_LIMIT only: resting limit price (mutually exclusive with priceMatchStrategy). */
  limitPrice?: string;
  priceMatchStrategy?: PriceMatchStrategy;
  reduceOnly?: boolean;
  maxSlippagePrice?: string;
  /** LIMIT only (GTC default, or IOC). Any value on a MARKET order → 400. */
  timeInForce?: 'GTC' | 'IOC';
}

export interface OrderResponse {
  order: Order;
}

export interface SetTpSlRequest {
  symbol: string;
  orderId: string;
  newTakeProfitPrice?: string;
  newTakeProfitOrderType?: TpslOrderType;
  newTakeProfitLimitPrice?: string;
  newTakeProfitPriceMatchStrategy?: PriceMatchStrategy;
  newStopLossPrice?: string;
  newStopLossOrderType?: TpslOrderType;
  newStopLossLimitPrice?: string;
  newStopLossPriceMatchStrategy?: PriceMatchStrategy;
}

export interface GetPendingOrdersRequest {
  symbol?: string;
}

export interface GetPendingOrdersResponse {
  orders: Order[];
}

export interface CancelOrderRequest {
  symbol: string;
  orderId: string;
}

export interface SetLeverageRequest {
  symbol: string;
  leverage: number;
  marginType: MarginType;
}

export interface PositionResponse {
  position: Position | null;
}

export interface AdjustMarginRequest {
  symbol: string;
  amount: string;
  /** 1 = add, 2 = reduce. */
  type: MarginAdjustType;
}

export interface TradableSymbolsResponse {
  spot: string[];
  perpetualSwap: string[];
}

export interface HistoryQuery {
  productType?: ProductType;
  symbol?: string;
  /** Page size (default 64). */
  count?: number;
  /** Cursor (uuid) for older items. */
  before?: string;
  /** Cursor (uuid) for newer items. */
  after?: string;
  /** Nanosecond timestamp, inclusive. */
  startTime?: string;
  /** Nanosecond timestamp, inclusive. */
  endTime?: string;
}

export interface ExecutionHistoryQuery extends HistoryQuery {
  orderId?: string;
  execType?: ExecType;
}

export interface Paginated<T> {
  history: T[];
  hasPrev: boolean;
  hasNext: boolean;
}

// ─── Position (Multiple-Position Mode) ────────────────────────────────
export interface OpenPositionRequest {
  symbol: string;
  side: OrderSide;
  leverage: number;
  /** Default MARKET. */
  type?: OrderType;
  /** Default ISOLATED; must match any open position on the symbol (InvalidMarginType). */
  marginType?: MarginType;
  price?: string;
  amount?: string;
  quantity?: string;
  priceMatchStrategy?: PriceMatchStrategy;
  /** Default IOC for MARKET, GTC for LIMIT. */
  timeInForce?: 'GTC' | 'IOC';
}

export interface OpenPositionResponse {
  order: Order;
  position: OpenedPosition;
}

export interface ClosePositionRequest {
  symbol: string;
  slot: number;
  /** Must be opposite of the position side (SELL closes a long). */
  side: OrderSide;
  type?: 'MARKET' | 'LIMIT';
  price?: string;
  timeInForce?: 'GTC' | 'IOC';
}

export interface ClosePositionResponse {
  order: Order;
  /** Null while a GTC limit close has not filled. */
  position: ClosedPosition | null;
}

export interface UpdatePositionSizeRequest {
  symbol: string;
  slot: number;
  /** Same side as the position = increase, opposite = reduce. */
  side: OrderSide;
  type?: OrderType;
  price?: string;
  amount?: string;
  quantity?: string;
  priceMatchStrategy?: PriceMatchStrategy;
  timeInForce?: 'GTC' | 'IOC';
}

export interface UpdatePositionSizeResponse {
  order: Order;
  openedPosition?: OpenedPosition | null;
  closedPosition?: ClosedPosition | null;
}

export interface AdjustPositionMarginRequest {
  symbol: string;
  slot: number;
  /** Signed: positive adds isolated margin, negative removes it. */
  amount: string;
}

export interface SetPositionLeverageRequest {
  symbol: string;
  slot: number;
  leverage: number;
}

// ─── Market ───────────────────────────────────────────────────────────
export interface ContractInfo {
  symbol: string;
  quoteCurrency: string;
  initMarginRate: string | null;
  maintMarginRate: string | null;
  maxLeverage: string | null;
  baseInterestRate: string | null;
  fundingRateCap: string | null;
  fundingIntervalHours: number | null;
  tickSize: string | null;
  unitOrderQty: string | null;
  notionalMinOrderAmount: string | null;
  notionalMaxOrderAmount: string | null;
  notionalMaxPositionAmount: string | null;
  maxOpenInterest: string | null;
}

export interface Ticker {
  symbol: string;
  volume24h: string | null;
  turnover24h: string | null;
  priceChange24h: string | null;
  openInterest: string | null;
  bidPrice: string | null;
  askPrice: string | null;
  lastPrice: string | null;
  markPrice: string | null;
  indexPrice: string | null;
  fundingRate: string | null;
  nextFundingTime: string | null;
  fundingIntervalHours: number | null;
  fundingRateCap: string | null;
}

export interface FundingInfo {
  symbol: string;
  lastFundingRate: string | null;
  fundingRate: string;
  nextFundingTime: string | null;
  fundingIntervalHours: number | null;
  fundingRateCap: string | null;
}

export interface SymbolQuery {
  symbol?: string;
}

export interface GetKlineRequest {
  symbol: string;
  interval: KlineInterval;
  /** Nanosecond timestamp (string). */
  startTime: string;
  /** Nanosecond timestamp (string). */
  endTime: string;
  /** 100–1000, default 100. */
  limit?: number;
}

/** [startTime(ns), open, high, low, close, volume, turnover] */
export type KlineRow = [string, string, string, string, string, string, string];

export interface GetOrderbookRequest {
  symbol: string;
  /** Depth levels — mentioned in the endpoint prose only, not in the OpenAPI parameters. */
  limit?: number;
}

export interface Orderbook {
  symbol: string;
  bids: [string, string][];
  asks: [string, string][];
}

export interface FeeRateLevel {
  level: number;
  requiredTradeVolume: string;
  requiredAssetBalance: string;
  feeRate: string;
}

// ─── Account ──────────────────────────────────────────────────────────
export interface AccountInfo {
  totalWalletBalance: string;
  totalUnrealizedPnl: string;
  /** ⚠ Production observation: actually returns the isolated *available* amount — do not use as equity. */
  totalMarginBalance: string;
  totalMarginReserved: string;
  /** ⚠ Production observation: excludes collateral value — use margins[].crossMarginAvailable instead. */
  availableBalance: string;
}

export interface MarginInfo {
  currency: string;
  isolatedMarginAvailable: string;
  unrealizedPnl: string;
  reservedForIsolatedMargin: string;
  reservedForIsolatedMarginPosition: string;
  crossMarginAvailable: string;
  marginBalance: string;
  crossMarginRatio: string | null;
  initMarginReserved: string;
  initPositionMargin: string;
}

/** Documented as `{ margins: [...] }`; production returns a bare array. Both are accepted by helpers. */
export type GetMarginInfoResponse = { margins: MarginInfo[] } | MarginInfo[];

export interface AssetBalance {
  asset: string;
  balance: string;
  availableBalance: string;
  maxWithdrawableAmount: string;
}

export interface SetTradeModeResponse {
  tradeMode: TradeMode;
}

export interface ServerTime {
  /** Nanoseconds since epoch. */
  serverTime: string;
}

// ─── Affiliate ────────────────────────────────────────────────────────
export interface AffiliateUserInfo {
  uid: string;
  referralCode: string;
  signUpCode: string | null;
  /** The page prose says the response carries the new `userId` too; the OpenAPI schema lists only the three fields above. */
  userId?: number;
}

export interface RefereeHistoryQuery {
  /** YYYY-MM-DD inclusive; omit for all time. */
  startDate?: string;
  /** YYYY-MM-DD inclusive; omit for all time. */
  endDate?: string;
  username?: string;
  /**
   * Referee user id filter. Named in the page prose of Get/Download Referee History ("filtering by date range,
   * `username`, and `userId`") but missing from their OpenAPI parameter lists — sent only when given.
   */
  userId?: number;
  /** Sub-affiliate referral code (must be a direct sub-affiliate of the caller). */
  referralCode?: string;
}

export interface RefereeHistoryPageQuery extends RefereeHistoryQuery {
  /** Cursor: date (YYYY-MM-DD) of the last item of the previous page. */
  lastDate?: string;
}

export interface RefereeInfoQuery {
  /** Page size 1–100 (required). */
  count: number;
  /** 1-indexed page (default 1). */
  page?: number;
  /** Nanosecond timestamp, inclusive. */
  signedUpFrom?: string;
  /** Nanosecond timestamp, exclusive. */
  signedUpTo?: string;
  referralCode?: string;
  uid?: string;
  userId?: number;
}

export interface Referee {
  userId: number;
  uid: string;
  referralCode: string | null;
  /** Sub-affiliate commission rate (null if not a sub-affiliate). */
  commissionRate: string | null;
  signedUpAt: string;
  kycActivatedAt?: string | null;
}

export interface RefereeInfoResponse {
  referees: Referee[];
}

/** Per-referee row of a Referee History day. Decimals are strings, timestamps nanosecond strings. */
export interface RefereeHistoryDetail {
  userId?: number;
  username?: string;
  /** Null for inactive users. */
  uid?: string | null;
  /** AFFILIATE | REFERRAL */
  referralType?: string;
  vipTier?: number;
  takerFee?: string;
  reward?: string;
  tradingVolume?: string;
  tradingFee?: string;
  tradingVolumeInclBonus?: string;
  tradingFeeInclBonus?: string;
  tradingVolumeExclBonus?: string;
  tradingFeeExclBonus?: string;
  eligibleTradingVolume?: string;
  eligibleTradingFee?: string;
  effectiveCommissionRate?: string;
  referrerUid?: string | null;
  signUpTime?: string | null;
  /** e.g. ACTIVE, NONE */
  kycStatusOfReferee?: string;
  firstDepositTime?: string | null;
  totalAssetsUsdt?: string;
}

/** One day of Referee History (ordered by date, newest first). */
export interface RefereeHistoryDay {
  date?: string;
  totalRewards?: string;
  activeReferees?: number;
  totalTradingVolume?: string;
  totalTradingFee?: string;
  totalTradingVolumeInclBonus?: string;
  totalTradingFeeInclBonus?: string;
  totalTradingVolumeExclBonus?: string;
  totalTradingFeeExclBonus?: string;
  totalEligibleTradingVolume?: string;
  totalEligibleTradingFee?: string;
  details?: RefereeHistoryDetail[];
}

export interface RefereeHistoryResponse {
  hasPrev: boolean;
  hasNext: boolean;
  history: RefereeHistoryDay[];
}

// ─── WebSocket ────────────────────────────────────────────────────────
export interface StreamMessage<T = unknown> {
  topic: string;
  /** High-precision timestamp. */
  ts: string | number;
  /**
   * `actionType`: the docs show `UPDATE`; `SNAPSHOT` is also seen in production, and ticker UPDATE rows can be
   * partial (see `mergeStreamRow`).
   */
  data: Array<{ actionType: string; rows: T[] }>;
}
