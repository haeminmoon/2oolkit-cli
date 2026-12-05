/**
 * Bybit V5 request/response types. Field names are Bybit's native (camelCase) names; every number
 * that represents a price/qty/amount is a decimal string, exactly as the API sends it.
 * Empty values come back as "" (not null) — Number("") is 0, so distinguish "" from "0".
 */
import type {
  ACCOUNT_TYPES,
  BYBIT_CATEGORIES,
  BYBIT_DERIV_CATEGORIES,
  BYBIT_POSITION_CATEGORIES,
  DCP_PRODUCTS,
  INTERVAL_TIMES,
  KLINE_INTERVALS,
  MARGIN_MODES,
  ORDER_FILTERS,
  ORDER_STATUSES,
  SMP_TYPES,
  TIME_IN_FORCE,
  TRIGGER_BY,
} from './constants';

// ─── Enums ────────────────────────────────────────────────────────────

export type BybitCategory = (typeof BYBIT_CATEGORIES)[number];
/** Categories with positions (spot excluded). */
export type BybitDerivCategory = (typeof BYBIT_DERIV_CATEGORIES)[number];
/** Categories that hold positions: linear, inverse, option. */
export type BybitPositionCategory = (typeof BYBIT_POSITION_CATEGORIES)[number];
/** Bybit uses PascalCase sides — 'BUY' is rejected with 10001. */
export type OrderSide = 'Buy' | 'Sell';
export type OrderType = 'Market' | 'Limit';
export type TimeInForce = (typeof TIME_IN_FORCE)[number];
export type TriggerBy = (typeof TRIGGER_BY)[number];
export type TpslMode = 'Full' | 'Partial';
export type OrderFilter = (typeof ORDER_FILTERS)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number] | 'Created' | 'Active';
export type SmpType = (typeof SMP_TYPES)[number];
/** 0 = one-way, 1 = hedge long (Buy side), 2 = hedge short (Sell side). */
export type PositionIdx = 0 | 1 | 2;
/** switch-mode values: 0 = one-way (MergedSingle), 3 = hedge (BothSide). */
export type PositionModeValue = 0 | 3;
/** '' = no position (one-way mode returns a size-0 row). */
export type PositionSide = 'Buy' | 'Sell' | '';
export type SlippageToleranceType = 'TickSize' | 'Percent';
export type AccountMarginMode = (typeof MARGIN_MODES)[number];
export type InstrumentStatus = 'PreLaunch' | 'PendingOpen' | 'Trading' | 'Delivering' | 'Closed';
export type KlineInterval = (typeof KLINE_INTERVALS)[number];
export type IntervalTime = (typeof INTERVAL_TIMES)[number];
export type BybitAccountType = (typeof ACCOUNT_TYPES)[number];
export type DcpProduct = (typeof DCP_PRODUCTS)[number];
export type TransferStatus = 'SUCCESS' | 'PENDING' | 'FAILED' | 'STATUS_UNKNOWN';

// ─── Envelope ─────────────────────────────────────────────────────────

/** HTTP 200 with retCode !== 0 is a failure; the client throws BybitApiError for it. */
export interface BybitResponse<T> {
  retCode: number;
  retMsg: string;
  result: T;
  retExtInfo: Record<string, any>;
  time: number;
}

/** Cursor pagination ("" nextPageCursor = last page). */
export interface BybitPage<T> {
  category?: string;
  list: T[];
  nextPageCursor?: string;
}

/** X-Bapi-Limit* response headers of the last private request. */
export interface BybitRateLimit {
  limit?: number;
  remaining?: number;
  resetTimestamp?: number;
}

// ─── Market ───────────────────────────────────────────────────────────

export interface GetServerTimeResponse {
  timeSecond: string;
  timeNano: string;
}

export interface GetKlineRequest {
  /** spot | linear | inverse (default linear) — no option klines */
  category?: Exclude<BybitCategory, 'option'>;
  symbol: string;
  interval: KlineInterval;
  start?: number;
  end?: number;
  /** 1-1000, default 200 */
  limit?: number;
}

/** [startTime(ms), open, high, low, close, volume, turnover] — newest first. */
export type KlineRow = [string, string, string, string, string, string, string];

export interface GetKlineResponse {
  symbol: string;
  category: string;
  list: KlineRow[];
}

export interface GetPriceKlineRequest {
  /** default linear. mark: linear | inverse | option; index: linear | inverse; premium index: linear only */
  category?: BybitDerivCategory | 'option';
  symbol: string;
  interval: KlineInterval;
  start?: number;
  end?: number;
  limit?: number;
}

/** [startTime, open, high, low, close] — mark/index/premium klines have no volume. */
export type PriceKlineRow = [string, string, string, string, string];

export interface GetPriceKlineResponse {
  symbol: string;
  category: string;
  list: PriceKlineRow[];
}

export interface GetInstrumentsInfoRequest {
  category: BybitCategory;
  symbol?: string;
  symbolType?: string;
  status?: InstrumentStatus;
  /** linear / inverse / option; option defaults to BTC, `All` returns every option symbol */
  baseCoin?: string;
  /** 1-1000, default 500 (spot has no pagination) */
  limit?: number;
  cursor?: string;
}

export interface InstrumentInfo {
  symbol: string;
  status: InstrumentStatus;
  baseCoin: string;
  quoteCoin: string;
  contractType?: string;
  settleCoin?: string;
  launchTime?: string;
  deliveryTime?: string;
  deliveryFeeRate?: string;
  priceScale?: string;
  /** minutes */
  fundingInterval?: number;
  upperFundingRate?: string;
  lowerFundingRate?: string;
  leverageFilter?: { minLeverage: string; maxLeverage: string; leverageStep: string };
  priceFilter: { minPrice?: string; maxPrice?: string; tickSize: string };
  lotSizeFilter: {
    minOrderQty?: string;
    maxOrderQty?: string;
    maxMktOrderQty?: string;
    qtyStep?: string;
    minNotionalValue?: string;
    postOnlyMaxOrderQty?: string;
    /** spot qty step */
    basePrecision?: string;
    quotePrecision?: string;
    minOrderAmt?: string;
    maxOrderAmt?: string;
    maxLimitOrderQty?: string;
    maxMarketOrderQty?: string;
  };
  riskParameters?: { priceLimitRatioX: string; priceLimitRatioY: string };
  marginTrading?: string;
  stTag?: string;
  symbolType?: string;
  copyTrading?: string;
  isPreListing?: boolean;
  [key: string]: unknown;
}

export type GetInstrumentsInfoResponse = BybitPage<InstrumentInfo>;

export interface GetOrderbookRequest {
  category: BybitCategory;
  symbol: string;
  /** spot 1-1000 (default 1), linear/inverse 1-1000 (default 25), option 1-25 (default 1) */
  limit?: number;
}

export interface GetOrderbookResponse {
  s: string;
  /** bids [price, size], price descending */
  b: [string, string][];
  /** asks [price, size], price ascending */
  a: [string, string][];
  ts: number;
  u: number;
  seq: number;
  cts: number;
}

export interface GetTickersRequest {
  category: BybitCategory;
  symbol?: string;
  /** option only (option requires symbol or baseCoin) */
  baseCoin?: string;
  /** option only, e.g. 25DEC22 */
  expDate?: string;
}

export interface RawTicker {
  symbol: string;
  lastPrice: string;
  bid1Price: string;
  bid1Size: string;
  ask1Price: string;
  ask1Size: string;
  prevPrice24h: string;
  price24hPcnt: string;
  highPrice24h: string;
  lowPrice24h: string;
  volume24h: string;
  turnover24h: string;
  indexPrice?: string;
  markPrice?: string;
  openInterest?: string;
  openInterestValue?: string;
  fundingRate?: string;
  nextFundingTime?: string;
  fundingIntervalHour?: string;
  fundingCap?: string;
  prevPrice1h?: string;
  deliveryTime?: string;
  usdIndexPrice?: string;
  [key: string]: unknown;
}

export type GetTickersResponse = BybitPage<RawTicker>;

/** Quote snapshot from getTicker() (strings, as the API sends them). */
export interface BybitTickerQuote {
  symbol: string;
  bidPrice: string;
  askPrice: string;
  lastPrice: string;
  markPrice: string;
  fundingRate: string;
  nextFundingTime: string;
}

export interface GetFundingRateHistoryRequest {
  category: BybitDerivCategory;
  symbol: string;
  startTime?: number;
  endTime?: number;
  /** 1-200 */
  limit?: number;
}

export type GetFundingRateHistoryResponse = BybitPage<{ symbol: string; fundingRate: string; fundingRateTimestamp: string }>;

export interface GetRecentTradesRequest {
  category: BybitCategory;
  /** required for spot / linear / inverse, optional for option */
  symbol?: string;
  /** option only (default BTC) */
  baseCoin?: string;
  /** option only */
  optionType?: 'Call' | 'Put';
  /** spot 1-60 (default 60), others 1-1000 (default 500) */
  limit?: number;
}

export interface PublicTrade {
  execId: string;
  symbol: string;
  price: string;
  size: string;
  side: OrderSide;
  time: string;
  isBlockTrade: boolean;
  isRPITrade?: boolean;
  seq?: string;
}

export type GetRecentTradesResponse = BybitPage<PublicTrade>;

export interface GetOpenInterestRequest {
  category: BybitDerivCategory;
  symbol: string;
  intervalTime: IntervalTime;
  startTime?: number;
  endTime?: number;
  /** 1-200, default 50 */
  limit?: number;
  cursor?: string;
}

export interface GetOpenInterestResponse extends BybitPage<{ openInterest: string; timestamp: string }> {
  symbol: string;
}

export interface GetRiskLimitRequest {
  category: BybitDerivCategory;
  symbol?: string;
  cursor?: string;
}

export interface RiskLimitTier {
  id: number;
  symbol: string;
  riskLimitValue: string;
  maintenanceMargin: string;
  initialMargin: string;
  isLowestRisk: number;
  maxLeverage: string;
  mmDeduction: string;
}

export type GetRiskLimitResponse = BybitPage<RiskLimitTier>;

export interface GetDeliveryPriceRequest {
  category: BybitPositionCategory;
  symbol?: string;
  /** option only (default BTC) */
  baseCoin?: string;
  /** default USDC */
  settleCoin?: string;
  /** 1-200, default 50 */
  limit?: number;
  cursor?: string;
}

export interface GetLongShortRatioRequest {
  category: BybitDerivCategory;
  symbol: string;
  period: IntervalTime;
  startTime?: number | string;
  endTime?: number | string;
  /** 1-500, default 50 */
  limit?: number;
  cursor?: string;
}

export type GetLongShortRatioResponse = BybitPage<{ symbol: string; buyRatio: string; sellRatio: string; timestamp: string }>;

export interface OrderPriceLimit {
  symbol: string;
  buyLmt: string;
  sellLmt: string;
  ts: string;
}

export interface GetAdlAlertResponse {
  updatedTime: string;
  list: {
    coin: string;
    symbol: string;
    balance: string;
    maxBalance?: string;
    insurancePnlRatio: string;
    pnlRatio: string;
    adlTriggerThreshold: string;
    adlStopRatio: string;
  }[];
}

export interface GetInsuranceResponse {
  updatedTime: string;
  list: { coin: string; symbols: string; balance: string; value: string }[];
}

// ─── Trade ────────────────────────────────────────────────────────────

/** Documented /v5/order/create fields. */
export interface PlaceOrderFields {
  category: BybitCategory;
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  qty: string;
  price?: string;
  /** spot only: 1 = margin trading (borrow) */
  isLeverage?: 0 | 1;
  /** spot market orders: unit of qty */
  marketUnit?: 'baseCoin' | 'quoteCoin';
  slippageToleranceType?: SlippageToleranceType;
  /** TickSize: integer 1-10000; Percent: 0.01-10 */
  slippageTolerance?: string;
  /** 1 = triggered on rise, 2 = triggered on fall */
  triggerDirection?: 1 | 2;
  /** spot only */
  orderFilter?: OrderFilter;
  triggerPrice?: string;
  triggerBy?: TriggerBy;
  /** option only: implied volatility as a fraction (0.1 = 10%); wins over price */
  orderIv?: string;
  timeInForce?: TimeInForce;
  positionIdx?: PositionIdx;
  /** max 36 chars of [A-Za-z0-9_-], unique. **Required for option orders.** */
  orderLinkId?: string;
  takeProfit?: string;
  stopLoss?: string;
  tpTriggerBy?: TriggerBy;
  slTriggerBy?: TriggerBy;
  reduceOnly?: boolean;
  closeOnTrigger?: boolean;
  smpType?: SmpType;
  /** option only: market maker protection order */
  mmp?: boolean;
  tpslMode?: TpslMode;
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpOrderType?: OrderType;
  slOrderType?: OrderType;
  rpiTakerAccess?: boolean;
  bboSideType?: 'Queue' | 'Counterparty';
  bboLevel?: '1' | '2' | '3' | '4' | '5';
}

/** Documented fields plus any newer native field (passed through unchanged). */
export interface PlaceOrderRequest extends PlaceOrderFields {
  [key: string]: unknown;
}

/** Acknowledgement only — fills are confirmed via getOrder / getExecutions / WS. */
export interface PlaceOrderResponse {
  orderId: string;
  orderLinkId: string;
}

export interface AmendOrderFields {
  category: BybitCategory;
  symbol: string;
  orderId?: string;
  orderLinkId?: string;
  /** option only: implied volatility as a fraction (0.1 = 10%) */
  orderIv?: string;
  qty?: string;
  price?: string;
  triggerPrice?: string;
  triggerBy?: TriggerBy;
  /** "0" cancels the existing TP */
  takeProfit?: string;
  /** "0" cancels the existing SL */
  stopLoss?: string;
  tpTriggerBy?: TriggerBy;
  slTriggerBy?: TriggerBy;
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpslMode?: TpslMode;
}

export interface AmendOrderRequest extends AmendOrderFields {
  [key: string]: unknown;
}

export interface CancelOrderRequest {
  category: BybitCategory;
  symbol: string;
  orderId?: string;
  orderLinkId?: string;
  /** spot only */
  orderFilter?: OrderFilter;
}

export interface CancelAllOrdersRequest {
  category: BybitCategory;
  /** linear/inverse: one of symbol / baseCoin / settleCoin is required */
  symbol?: string;
  baseCoin?: string;
  settleCoin?: string;
  orderFilter?: OrderFilter | 'OpenOrder';
  stopOrderType?: 'Stop';
}

export interface CancelAllOrdersResponse {
  list: PlaceOrderResponse[];
  /** "1" success / "0" fail */
  success?: string;
}

export type BatchPlaceOrderItem = Omit<PlaceOrderFields, 'category'> & { [key: string]: unknown };
export type BatchAmendOrderItem = Omit<AmendOrderFields, 'category'> & { [key: string]: unknown };
export type BatchCancelOrderItem = Omit<CancelOrderRequest, 'category' | 'orderFilter'>;

export interface BatchRequest<T> {
  category: BybitCategory;
  request: T[];
}

/** result.list and retExtInfo.list paired by index. Partial success is possible — check extInfo[i].code. */
export interface BatchOrdersResponse {
  list: { category: string; symbol: string; orderId: string; orderLinkId: string; createAt?: string }[];
  extInfo: { code: number; msg: string }[];
}

export interface BybitOrder {
  orderId: string;
  orderLinkId: string;
  blockTradeId?: string;
  symbol: string;
  price: string;
  qty: string;
  side: OrderSide;
  isLeverage?: string;
  positionIdx: PositionIdx;
  orderStatus: OrderStatus;
  cancelType?: string;
  rejectReason?: string;
  avgPrice: string;
  leavesQty: string;
  leavesValue: string;
  cumExecQty: string;
  cumExecValue: string;
  /** deprecated for linear/spot — use cumFeeDetail */
  cumExecFee: string;
  cumFeeDetail?: Record<string, string>;
  timeInForce: TimeInForce;
  orderType: OrderType;
  stopOrderType?: string;
  triggerPrice: string;
  takeProfit: string;
  stopLoss: string;
  triggerDirection?: number;
  triggerBy?: string;
  reduceOnly: boolean;
  closeOnTrigger: boolean;
  tpslMode?: string;
  createType?: string;
  marketUnit?: string;
  createdTime: string;
  updatedTime: string;
  [key: string]: unknown;
}

export interface GetOpenOrdersRequest {
  category: BybitCategory;
  symbol?: string;
  baseCoin?: string;
  settleCoin?: string;
  orderId?: string;
  orderLinkId?: string;
  /** 0 = open only (default), 1 = up to 500 recently closed */
  openOnly?: 0 | 1;
  orderFilter?: OrderFilter;
  /** 1-50 */
  limit?: number;
  cursor?: string;
}

export interface GetOrderHistoryRequest {
  category: BybitCategory;
  symbol?: string;
  baseCoin?: string;
  settleCoin?: string;
  orderId?: string;
  orderLinkId?: string;
  orderFilter?: OrderFilter;
  /** one status or comma-separated list */
  orderStatus?: string;
  startTime?: number;
  endTime?: number;
  limit?: number;
  cursor?: string;
}

export type GetOrdersResponse = BybitPage<BybitOrder>;

export interface Execution {
  symbol: string;
  orderId: string;
  orderLinkId: string;
  side: OrderSide;
  orderPrice: string;
  orderQty: string;
  leavesQty: string;
  orderType: OrderType;
  execFee: string;
  execId: string;
  execPrice: string;
  execQty: string;
  execType: string;
  execValue: string;
  execTime: string;
  feeRate: string;
  isMaker: boolean;
  closedSize: string;
  markPrice?: string;
  seq?: number;
  [key: string]: unknown;
}

export interface GetExecutionsRequest {
  category: BybitCategory;
  symbol?: string;
  orderId?: string;
  orderLinkId?: string;
  baseCoin?: string;
  settleCoin?: string;
  startTime?: number;
  endTime?: number;
  execType?: string;
  /** 1-100 */
  limit?: number;
  cursor?: string;
}

export type GetExecutionsResponse = BybitPage<Execution>;

export interface GetPreUpgradeOrderHistoryRequest {
  category: BybitCategory;
  /** default settleCoin USDT; pass a symbol for USDC perps */
  symbol?: string;
  /** option */
  baseCoin?: string;
  orderId?: string;
  orderLinkId?: string;
  orderFilter?: 'Order' | 'StopOrder';
  /** not supported for spot */
  orderStatus?: string;
  /** startTime / endTime go together (≤ 7 days) */
  startTime?: number;
  endTime?: number;
  /** 1-50 */
  limit?: number;
  cursor?: string;
}

export interface GetPreUpgradeExecutionsRequest {
  category: BybitCategory;
  symbol?: string;
  orderId?: string;
  orderLinkId?: string;
  /** option */
  baseCoin?: string;
  startTime?: number;
  endTime?: number;
  execType?: string;
  /** 1-100 */
  limit?: number;
  cursor?: string;
}

export interface PreCheckOrderResponse {
  orderId: string;
  orderLinkId: string;
  preImrE4: string;
  preMmrE4: string;
  postImrE4: string;
  postMmrE4: string;
}

export interface DcpInfo {
  product: DcpProduct;
  dcpStatus: string;
  timeWindow: string;
}

// ─── Position ─────────────────────────────────────────────────────────

export interface BybitPosition {
  positionIdx: PositionIdx;
  riskId: number;
  riskLimitValue: string;
  symbol: string;
  side: PositionSide;
  /** absolute size; direction is `side` */
  size: string;
  avgPrice: string;
  positionValue: string;
  autoAddMargin: number;
  positionStatus: string;
  leverage: string;
  breakEvenPrice?: string;
  markPrice: string;
  liqPrice: string;
  positionIM: string;
  positionMM: string;
  takeProfit: string;
  stopLoss: string;
  trailingStop: string;
  unrealisedPnl: string;
  curRealisedPnl: string;
  cumRealisedPnl: string;
  adlRankIndicator: number;
  createdTime: string;
  updatedTime: string;
  seq: number;
  isReduceOnly: boolean;
  tpslMode?: string;
  [key: string]: unknown;
}

export interface GetPositionsRequest {
  category: BybitPositionCategory;
  /** linear: one of symbol / settleCoin is required */
  symbol?: string;
  /** option only (all option positions when omitted) */
  baseCoin?: string;
  settleCoin?: string;
  /** 1-200 */
  limit?: number;
  cursor?: string;
}

export type GetPositionsResponse = BybitPage<BybitPosition>;

export interface SetLeverageRequest {
  category: BybitDerivCategory;
  symbol: string;
  /** one-way: must equal sellLeverage */
  buyLeverage: string;
  sellLeverage: string;
}

export interface SwitchPositionModeRequest {
  category: BybitDerivCategory;
  symbol?: string;
  coin?: string;
  mode: PositionModeValue;
}

export interface SetTradingStopRequest {
  category: BybitPositionCategory;
  symbol: string;
  /** option supports Full only */
  tpslMode: TpslMode;
  /** default 0 (one-way) */
  positionIdx?: PositionIdx;
  /** "0" cancels */
  takeProfit?: string;
  stopLoss?: string;
  trailingStop?: string;
  tpTriggerBy?: TriggerBy;
  slTriggerBy?: TriggerBy;
  activePrice?: string;
  /** Partial only; must equal slSize */
  tpSize?: string;
  slSize?: string;
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpOrderType?: OrderType;
  slOrderType?: OrderType;
}

export interface SetAutoAddMarginRequest {
  category: 'linear';
  symbol: string;
  autoAddMargin: 0 | 1;
  positionIdx?: PositionIdx;
}

export interface AddOrReduceMarginRequest {
  category: BybitDerivCategory;
  symbol: string;
  /** positive adds, negative reduces (isolated only), up to 4 decimals */
  margin: string;
  positionIdx?: PositionIdx;
}

export interface GetClosedPnlRequest {
  category: BybitDerivCategory;
  symbol?: string;
  startTime?: number;
  endTime?: number;
  /** 1-100 */
  limit?: number;
  cursor?: string;
}

export interface MovePositionsRequest {
  fromUid: string;
  toUid: string;
  /** up to 25 legs */
  list: { category: BybitCategory; symbol: string; price: string; side: OrderSide; qty: string; reduceOnly?: boolean }[];
}

export interface GetMovePositionHistoryRequest {
  category?: BybitCategory;
  symbol?: string;
  startTime?: number;
  endTime?: number;
  status?: 'Processing' | 'Filled' | 'Rejected';
  blockTradeId?: string;
  limit?: number | string;
  cursor?: string;
}

// ─── Account ──────────────────────────────────────────────────────────

export interface WalletCoin {
  coin: string;
  equity: string;
  usdValue: string;
  walletBalance: string;
  locked: string;
  borrowAmount: string;
  accruedInterest: string;
  totalOrderIM: string;
  totalPositionIM: string;
  totalPositionMM: string;
  unrealisedPnl: string;
  cumRealisedPnl: string;
  bonus: string;
  marginCollateral: boolean;
  collateralSwitch: boolean;
  spotBorrow?: string;
  [key: string]: unknown;
}

export interface WalletAccount {
  accountType: string;
  accountIMRate: string;
  accountMMRate: string;
  totalEquity: string;
  totalWalletBalance: string;
  totalMarginBalance: string;
  totalAvailableBalance: string;
  totalPerpUPL: string;
  totalInitialMargin: string;
  totalMaintenanceMargin: string;
  coin: WalletCoin[];
  [key: string]: unknown;
}

export interface GetWalletBalanceResponse {
  list: WalletAccount[];
}

export interface AccountInfo {
  /** 3/4/5/6 = UTA */
  unifiedMarginStatus: number;
  marginMode: AccountMarginMode;
  isMasterTrader: boolean;
  spotHedgingStatus: string;
  updatedTime: string;
  [key: string]: unknown;
}

export interface SetMarginModeResponse {
  reasons: { reasonCode: string; reasonMsg: string }[];
}

export interface FeeRate {
  symbol: string;
  baseCoin?: string;
  takerFeeRate: string;
  makerFeeRate: string;
  rpiMakerFeeRate?: string;
}

export interface GetTransactionLogRequest {
  accountType?: 'UNIFIED';
  category?: BybitCategory | 'event';
  currency?: string;
  baseCoin?: string;
  type?: string;
  transSubType?: string;
  startTime?: number;
  endTime?: number;
  /** 1-50 */
  limit?: number;
  cursor?: string;
}

export interface TransactionLog {
  id: string;
  symbol: string;
  category: string;
  side: string;
  transactionTime: string;
  type: string;
  qty: string;
  size: string;
  currency: string;
  tradePrice: string;
  /** + received / - paid (opposite sign of execFee) */
  funding: string;
  fee: string;
  cashFlow: string;
  change: string;
  cashBalance: string;
  feeRate: string;
  bonusChange: string;
  tradeId: string;
  orderId: string;
  orderLinkId: string;
  [key: string]: unknown;
}

export interface TransferableAmountResponse {
  availableWithdrawal: string;
  availableWithdrawalMap: Record<string, string>;
}

export interface SetMmpRequest {
  baseCoin: string;
  window: string;
  frozenPeriod: string;
  qtyLimit: string;
  deltaLimit: string;
  vegaLimit?: string;
}

// ─── Asset ────────────────────────────────────────────────────────────

export interface InternalTransferRequest {
  /** UUID; generated when omitted */
  transferId?: string;
  coin: string;
  amount: string;
  fromAccountType: BybitAccountType | string;
  toAccountType: BybitAccountType | string;
}

export interface UniversalTransferRequest extends InternalTransferRequest {
  fromMemberId: number | string;
  toMemberId: number | string;
}

export interface TransferResponse {
  transferId: string;
  status: TransferStatus;
}

export interface WithdrawRequest {
  coin: string;
  chain?: string;
  address: string;
  tag?: string;
  amount: string;
  /** epoch ms; filled automatically when omitted */
  timestamp?: number;
  forceChain?: 0 | 1 | 2;
  accountType: 'FUND' | 'UTA' | 'EARN' | string;
  feeType?: 0 | 1;
  requestId?: string;
  beneficiary?: Record<string, unknown>;
  transactionPurpose?: string;
  questionnaire?: string;
  [key: string]: unknown;
}

export interface ApiKeyInfo {
  id: string;
  note: string;
  apiKey: string;
  /** 1 = read-only */
  readOnly: 0 | 1;
  permissions: Record<string, string[]>;
  ips: string[];
  type: number;
  deadlineDay: number;
  expiredAt: string;
  createdAt: string;
  /** 1 = unified trading account */
  uta: number;
  userID: number;
  inviterID: number;
  vipLevel: string;
  mktMakerLevel: string;
  isMaster: boolean;
  parentUid: string;
  kycLevel: string;
  kycRegion: string;
  [key: string]: unknown;
}

export type ApiKeyPermissions = Partial<Record<string, string[]>>;

/** One entry of POST /v5/apilimit/set. */
export interface ApiRateLimitSetItem {
  /** comma-separated UIDs */
  uids: string;
  bizType: 'SPOT' | 'DERIVATIVES' | 'OPTIONS';
  /** requests per second */
  rate: number;
}

// ─── Strategy (TWAP / chase / iceberg / POV) ──────────────────────────

/** POST /v5/strategy/create fields (docs /v5/strategy/create-strategy, one tab per strategyType). */
export interface CreateStrategyRequest {
  /** UTA_USDT, UTA_USDC, UTA_USDC_FUTURE, UTA_SPOT, UTA_INVERSE, UTA_INVERSE_FUTURE, UTA_USDT_FUTURE */
  category: string;
  symbol: string;
  side: OrderSide;
  strategyType: 'twap' | 'chaseOrder' | 'iceberg' | 'pov';
  /** total quantity (coin); one of size / positionValue */
  size?: string;
  /** total value (quote coin) */
  positionValue?: string;
  /** twap: required, 300-86400 s, divisible by interval; pov: 900-86400 s (stop condition) */
  duration?: number;
  /** twap: 5 | 10 | 15 | 30 (default) | 60 | 120 s; pov: 0 (one shot) or 5-3600 s */
  interval?: number;
  reduceOnly?: boolean;
  positionIdx?: PositionIdx;
  /** UTA_SPOT only: 0 normal, 1 borrow to trade */
  leverageType?: 0 | 1;
  /** twap: randomise each sub-order size by ±20% */
  isRandom?: boolean;
  /** twap / chase: strategy activates at this price */
  triggerPrice?: string;
  /** twap: stop price; chase: max chase price; iceberg: price limit */
  maxChasePrice?: string;
  /** twap / chase / iceberg: absolute distance from best bid/ask (wins over chasePercentE4) */
  chaseDistance?: string;
  /** twap / chase (0-500) / iceberg (0-100): offset in basis points */
  chasePercentE4?: number;
  /** iceberg: quantity per sub-order (wins over orderCount) */
  subSize?: string;
  /** iceberg: number of sub-orders 1-200 */
  orderCount?: number;
  /** iceberg: value per sub-order */
  subPositionValue?: string;
  /** iceberg: 0 post-only (maker only), 1 taker allowed */
  postOnly?: 0 | 1;
  /** iceberg: fixed limit price for every sub-order */
  limitPrice?: string;
  /** pov: required */
  povParams?: {
    mode: 'TradedVolume' | 'OppositeSideLiquidity' | 'SameSideLiquidity';
    /** 1-100, one decimal, e.g. "25.1" */
    participationRate: string;
    /** TradedVolume: 60-14400 s */
    referenceWindow?: string;
    /** Opposite/SameSideLiquidity: 1-10 levels */
    depthReference?: number;
  };
  [key: string]: unknown;
}

// ─── Local orderbook / WS push shapes ─────────────────────────────────

export interface BybitWsPush<T> {
  id?: string;
  topic: string;
  type?: 'snapshot' | 'delta';
  ts?: number;
  creationTime?: number;
  data: T;
  cts?: number;
}

export type BybitWsOrderbookPush = BybitWsPush<{ s: string; b: [string, string][]; a: [string, string][]; u: number; seq: number }>;
export type BybitWsTickerPush = BybitWsPush<Partial<RawTicker>>;

export interface BybitLocalOrderbook {
  bids: Map<string, string>;
  asks: Map<string, string>;
  u: number;
  seq: number;
  ts: number;
}

export type BybitWsTradeOp =
  | 'order.create'
  | 'order.amend'
  | 'order.cancel'
  | 'order.create-batch'
  | 'order.amend-batch'
  | 'order.cancel-batch';

export interface BybitWsTradeRequest {
  reqId?: string;
  header: { 'X-BAPI-TIMESTAMP': string; 'X-BAPI-RECV-WINDOW'?: string; Referer?: string };
  op: BybitWsTradeOp;
  args: Record<string, unknown>[];
}
