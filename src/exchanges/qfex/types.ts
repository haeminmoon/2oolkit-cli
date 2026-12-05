import type {
  QfexBankAccountType,
  QfexCancelIdType,
  QfexCandleResolution,
  QfexFiatWithdrawRail,
  QfexFundingNetwork,
  QfexOrderType,
  QfexSide,
  QfexStopOrderType,
  QfexTimeInForce,
} from './constants';

/** Decimal string (or number) accepted by request builders; sent verbatim as a JSON number. */
export type Decimalish = string | number;

// ─── Market data (REST) ───────────────────────────────────────────────────────────

/** GET /refdata row. Prices/quantities are decimal strings. */
export interface QfexRefdataSymbol {
  clobPairId: string;
  symbol: string;
  underlier_price: string;
  /** Rolling 24 h mark-price change in percent ("-2.1" = -2.1 %). Empty string when unavailable. */
  price_change_24h: string;
  tick_size: string;
  lot_size: string;
  /** Live price band (changes in real time). */
  min_price: string;
  max_price: string;
  min_quantity: string;
  max_quantity: string;
  base_asset: string;
  quote_asset: string;
  margin_asset: string;
  order_time_in_force: string[];
  order_types: string[];
  default_max_leverage: number;
  isolated_only?: boolean;
  status?: 'ACTIVE' | 'INACTIVE' | 'DELISTED' | string;
  market_hours?: Record<string, unknown>;
  open_interest_limits?: Record<string, unknown>;
  [k: string]: unknown;
}

/** GET /md/contracts row. */
export interface QfexContract {
  ticker_id: string;
  base_currency: string;
  target_currency: string;
  last_price: string;
  base_volume: string;
  target_volume: string;
  product_type: string;
  open_interest: string;
  open_interest_usd: string;
  index_price: string;
  index_currency: string;
  /** Decimal fraction. */
  funding_rate: string;
  funding_interval_minutes?: number;
  next_funding_rate: string;
  /** Epoch seconds. */
  next_funding_rate_timestamp: number;
  [k: string]: unknown;
}

/** GET /md/orderbook/{ticker}. ⚠ REST pads every tick between levels with quantity "0". */
export interface QfexOrderbook {
  ticker_id: string;
  /** Epoch ms. */
  timestamp: number;
  bids: [string, string][] | null;
  asks: [string, string][] | null;
}

export interface QfexBbo {
  symbol: string;
  bid: string;
  bidSize: string;
  ask: string;
  askSize: string;
  mid: string;
  spread: string;
  timestamp: number;
}

export interface QfexCandle {
  startedAt: string;
  ticker: string;
  resolution: QfexCandleResolution | string;
  open: string;
  high: string;
  low: string;
  close: string;
  baseTokenVolume: string;
  usdVolume: string;
  [k: string]: unknown;
}

// ─── Account (REST) ───────────────────────────────────────────────────────────────

export interface QfexPosition {
  symbol: string;
  /** Signed net position (+long / −short). One position per symbol; use subaccounts to hedge. */
  position: number;
  realised_pnl: number;
  unrealised_pnl: number;
  net_funding: number;
  open_orders: number;
  open_quantity: number;
  leverage: number;
  average_price: number;
  initial_margin?: number;
  maintenance_margin: number;
  margin_mode?: string;
  [k: string]: unknown;
}

export interface QfexBalance {
  deposit: number;
  net_deposits?: number;
  realised_pnl: number;
  order_margin: number;
  position_margin: number;
  unrealised_pnl: number;
  net_funding: number;
  available_balance: number;
  builder_rewards?: number;
  [k: string]: unknown;
}

export interface QfexPositionsResponse {
  positions: QfexPosition[];
  balance: QfexBalance;
}

export interface QfexAccountBalance {
  account_id: string;
  available_balance: number;
  equity: number;
  is_master: boolean;
  [k: string]: unknown;
}

// ─── Trade WebSocket payloads ─────────────────────────────────────────────────────

export interface QfexOrderResponse {
  order_id: string;
  symbol: string;
  status: string;
  quantity: number;
  price: number;
  take_profit?: number;
  stop_loss?: number;
  side: QfexSide;
  type: string;
  time_in_force: string;
  user_id?: string;
  client_order_id: string;
  quantity_remaining: number;
  update_time?: number;
  trade_id?: string | null;
  reduce_only?: boolean;
  /** Missing means false. */
  dark?: boolean;
  order_origin?: string;
  request_id?: string;
  [k: string]: unknown;
}

export interface QfexFill {
  trade_id: string;
  user_id?: string;
  symbol: string;
  price: number;
  quantity: number;
  side: QfexSide;
  aggressor_side: QfexSide;
  order_id: string;
  fee: number;
  order_type: string;
  tif: string;
  order_price: number;
  client_order_id: string;
  remaining_quantity: number;
  execution_type: 'NEW' | 'LIQUIDATION' | string;
  /** Epoch seconds with fraction. */
  timestamp: number;
  realised_pnl: number;
  [k: string]: unknown;
}

export interface QfexTwapResponse {
  twap_id: string;
  client_twap_id: string | null;
  user_id: string;
  status: string;
  symbol: string;
  total_quantity: number;
  filled_quantity: number;
  average_fill_price: number;
  worst_price: number | null;
  total_num_orders: number;
  order_interval_secs: number;
  reduce_only: boolean;
  side: QfexSide;
  start_time: number | null;
  updated_at: number | null;
  created_at: number | null;
  [k: string]: unknown;
}

export interface QfexLeverageLevel {
  id: string;
  symbol: string;
  initial_margin: number;
  maintenance_margin: number;
  max_notional?: number;
  /** Decimal leverage as a JSON string ("20"). */
  leverage: string;
}

/** Error frame `{"err":{…}}` (also `{"type":"Err",…}` in older docs). */
export interface QfexWsError {
  error_code: string;
  message: string | null;
  /** Echo of the offending request; the raw text when it failed to parse (InvalidJSONFormat). */
  incoming_message: unknown;
}

// ─── Request params (camelCase → native names in orders.ts) ───────────────────────

export interface QfexAddOrderParams {
  symbol: string;
  side: QfexSide;
  orderType: QfexOrderType;
  timeInForce: QfexTimeInForce;
  quantity: Decimalish;
  /** Limit price for LIMIT/ALO, trigger price for TAKE_PROFIT/STOP_LOSS. Omit (sent as 0) for MARKET. */
  price?: Decimalish;
  reduceOnly?: boolean;
  /** Private order (GTC LIMIT/ALO rest privately; immediate LIMIT/MARKET match private liquidity only). */
  dark?: boolean;
  /** Attached take-profit price. */
  takeProfit?: Decimalish;
  /** Attached stop-loss price. */
  stopLoss?: Decimalish;
  /** 1–36 chars. Generated (UUID v4) when omitted so the response can be correlated. */
  clientOrderId?: string;
}

export interface QfexStopOrderParams {
  symbol: string;
  /** Direction of the order that reduces the position when triggered. */
  side: QfexSide;
  stopType: QfexStopOrderType;
  quantity: Decimalish;
  triggerPrice: Decimalish;
  clientOrderId?: string;
}

export interface QfexModifyOrderParams {
  orderId: string;
  symbol: string;
  /** Must match the original order. */
  side: QfexSide;
  /** Must match the original order (LIMIT/MARKET/ALO). */
  orderType: 'LIMIT' | 'MARKET' | 'ALO';
  /** Must match the order's *current* flag (soft liquidation can flip it to true). */
  reduceOnly: boolean;
  quantity: Decimalish;
  price: Decimalish;
  takeProfit?: Decimalish;
  stopLoss?: Decimalish;
  /** Optional concurrency/reservation fields (`previous_request_id`, …) documented on modify_order; integers are internal scaled units. */
  previousRequestId?: string | null;
  previousOrderMargin?: number;
  previousAccountOrderMargin?: number;
}

export interface QfexModifyStopOrderParams {
  stopOrderId: string;
  symbol: string;
  side: QfexSide;
  stopType: QfexStopOrderType;
  quantity: Decimalish;
  triggerPrice: Decimalish;
}

export interface QfexCancelOrderParams {
  symbol: string;
  /** The identifier, interpreted according to `idType`. */
  id: string;
  idType?: QfexCancelIdType;
}

export interface QfexTwapParams {
  symbol: string;
  side: QfexSide;
  totalQuantity: Decimalish;
  /** ≥ 2 */
  numOrders: number;
  /** ≥ 30 */
  orderIntervalSecs: number;
  reduceOnly?: boolean;
  clientTwapId?: string;
  /** Unix seconds (fraction allowed). Omitted/past → start now. */
  startTime?: number;
  /** IOC limit for every child order (max for buys, min for sells). Tick-aligned. */
  worstPrice?: Decimalish;
}

export interface QfexUserTradesQuery {
  exchangeOrderId?: string;
  /** ISO date-time (`start`). */
  start?: string;
  end?: string;
  /** ISO date-time (`start_time`; the spec lists both pairs without saying how they differ). */
  startTime?: string;
  endTime?: string;
  symbol?: string;
  orderType?: string;
  orderDirection?: string;
  limit?: number;
  offset?: number;
}

export interface QfexHistoricOrdersQuery {
  symbol?: string;
  orderId?: string;
  clientOrderId?: string;
  orderSide?: string;
  orderType?: string;
  orderStatus?: string;
  start?: string;
  end?: string;
  limit?: number;
  offset?: number;
}

export interface QfexExecutionsQuery {
  /** Comma-separated: funding, deposit, withdrawal, referral_reward, fee_rebate, … */
  executionType?: string;
  symbol?: string;
  /** ISO date-time / date (epoch is rejected with 422). */
  startTime?: string;
  endTime?: string;
  limit?: number;
  sortDir?: 'asc' | 'desc';
}

export interface QfexWithdrawParams {
  amount: Decimalish;
  address: string;
  network: QfexFundingNetwork;
}

/** `POST /bank-account?currency=usd` body (programmatic-funding guide). */
export interface QfexBankAccountParams {
  firstName: string;
  lastName: string;
  routingNumber: string;
  bankName: string;
  accountNumber: string;
  type: QfexBankAccountType;
  streetLine1: string;
  streetLine2?: string;
  /** ISO 3166-1 alpha-3, e.g. USA. */
  country: string;
  /** Required for US addresses. */
  state?: string;
  city: string;
  postalCode: string;
  /** Query `currency` (default usd). */
  currency?: string;
}

/** `POST /fiat-withdraw` body. */
export interface QfexFiatWithdrawParams {
  /** >= 10. */
  amount: Decimalish;
  paymentRail: QfexFiatWithdrawRail;
  /** Bank-account id returned by `POST /bank-account`. */
  bankAccountId: string;
  /** Default usd. */
  currency?: string;
}

/** `GET /builder/fills` and `GET /builder/user-volume`. */
export interface QfexBuilderReportQuery {
  /** RFC 3339, inclusive. */
  start: string;
  /** RFC 3339, exclusive; window ≤ 31 days. */
  end: string;
  /** Restrict to one QFEX user UUID. */
  userId?: string;
  /** 1–500 (default 100). */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string;
}

export interface QfexTransferParams {
  srcAccountId: string;
  dstAccountId: string;
  amount: Decimalish;
}

