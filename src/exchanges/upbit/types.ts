/**
 * Request parameter and (partial) response types for the Upbit client.
 * Responses are returned exactly as Upbit sends them; the interfaces below list the documented
 * fields and keep an index signature so new fields pass through untouched.
 */
import type { UPBIT_DEPOSIT_STATES, UPBIT_SMP_TYPES, UPBIT_TRANSFER_STATES, UPBIT_WITHDRAW_STATES } from './constants';

export type UpbitCandleUnit = 'seconds' | 'minutes' | 'days' | 'weeks' | 'months' | 'years';
export type UpbitSide = 'bid' | 'ask';
export type UpbitOrdType = 'limit' | 'price' | 'market' | 'best';
export type UpbitTimeInForce = 'ioc' | 'fok' | 'post_only';
export type UpbitSmpType = (typeof UPBIT_SMP_TYPES)[number];
export type UpbitOrderBy = 'asc' | 'desc';
export type UpbitTwoFactorType = 'kakao' | 'naver' | 'hana';
export type UpbitWithdrawState = (typeof UPBIT_WITHDRAW_STATES)[number];
export type UpbitDepositState = (typeof UPBIT_DEPOSIT_STATES)[number];
export type UpbitTransferState = (typeof UPBIT_TRANSFER_STATES)[number];

// ─── Request params (native Upbit names for bodies, camelCase for query helpers) ───

/** POST /v1/orders and /v1/orders/test body. Prices and volumes are decimal strings. */
export interface UpbitOrderParams {
  market: string;
  side: UpbitSide;
  ord_type: UpbitOrdType;
  volume?: string;
  price?: string;
  time_in_force?: UpbitTimeInForce;
  identifier?: string;
  /** Omitted: KR applies `cancel_maker` (since 2026-11-09), SG/ID/TH apply `none`; post_only orders only allow `none`. */
  smp_type?: UpbitSmpType;
}

/** POST /v1/orders/cancel_and_new body. One of prev_order_uuid / prev_order_identifier is required. */
export interface UpbitCancelAndNewParams {
  prev_order_uuid?: string;
  prev_order_identifier?: string;
  new_ord_type: UpbitOrdType;
  /** Decimal string, or `remain_only` to reuse the remaining volume of the cancelled order. */
  new_volume?: string;
  new_price?: string;
  new_identifier?: string;
  new_time_in_force?: UpbitTimeInForce;
  new_smp_type?: UpbitSmpType;
}

export interface UpbitOrderLookup {
  uuid?: string;
  identifier?: string;
}

export interface UpbitOrdersByIdsParams {
  market?: string;
  uuids?: string[];
  identifiers?: string[];
  orderBy?: UpbitOrderBy;
}

export interface UpbitOpenOrdersParams {
  market?: string;
  state?: 'wait' | 'watch';
  states?: Array<'wait' | 'watch' | string>;
  page?: number;
  limit?: number;
  orderBy?: UpbitOrderBy;
}

export interface UpbitClosedOrdersParams {
  market?: string;
  state?: 'done' | 'cancel';
  states?: Array<'done' | 'cancel'>;
  /** ISO 8601 with timezone or epoch milliseconds. Max range 7 days. */
  startTime?: string | number;
  endTime?: string | number;
  limit?: number;
  orderBy?: UpbitOrderBy;
}

export interface UpbitCancelByIdsParams {
  uuids?: string[];
  identifiers?: string[];
}

/** DELETE /v1/orders/open — cancels up to 300 open orders matching the filters. */
export interface UpbitBatchCancelParams {
  /** Comma-separated quote currencies, e.g. `KRW,BTC`. */
  quoteCurrencies?: string;
  cancelSide?: 'all' | 'ask' | 'bid';
  count?: number;
  orderBy?: UpbitOrderBy;
  /** Comma-separated pairs (max 20). */
  pairs?: string;
  /** Comma-separated pairs to keep (max 20). */
  excludedPairs?: string;
}

export interface UpbitTransferListParams {
  currency?: string;
  state?: string;
  uuids?: string[];
  txids?: string[];
  limit?: number;
  page?: number;
  orderBy?: UpbitOrderBy;
  /** Cursor: a withdrawal/deposit uuid — rows after it. */
  from?: string;
  /** Cursor: a withdrawal/deposit uuid — rows before it. */
  to?: string;
}

export interface UpbitWithdrawCoinParams {
  currency: string;
  net_type: string;
  amount: string;
  address: string;
  secondary_address?: string;
  transaction_type?: 'default' | 'internal';
}

export interface UpbitKrwTransferParams {
  amount: string;
  two_factor_type: UpbitTwoFactorType;
}

export interface UpbitTravelRuleByUuidParams {
  deposit_uuid: string;
  vasp_uuid: string;
}

export interface UpbitTravelRuleByTxidParams {
  vasp_uuid: string;
  txid: string;
  currency: string;
  net_type: string;
}

export interface UpbitUniversalTransferParams {
  /** Sender pocket uuid; defaults to the API key's pocket. */
  from?: string;
  to: string;
  currency: string;
  amount: string;
  identifier?: string;
}

export interface UpbitSubPocketTransferParams {
  /** Receiving pocket uuid; defaults to the main pocket. */
  to?: string;
  currency: string;
  amount: string;
  identifier?: string;
}

export interface UpbitPocketTransferListParams {
  states?: UpbitTransferState[];
  uuids?: string[];
  identifiers?: string[];
  startTime?: string | number;
  endTime?: string | number;
  currency?: string;
  limit?: number;
  orderBy?: UpbitOrderBy;
}

export interface UpbitUniversalTransferListParams extends UpbitPocketTransferListParams {
  from?: string;
  to?: string;
}

export interface UpbitSubPocketTransferListParams extends UpbitPocketTransferListParams {
  direction?: 'in' | 'out' | 'all';
}

// ─── Lending (코인빌리기, KR main pocket only) ───

/** One collateral entry. A type alias (not an interface) so it is assignable to the signing param types. */
export type UpbitCollateral = { currency: string; amount: string };

/** POST /v1/lendings and /v1/lendings/test body. */
export interface UpbitLendingParams {
  borrow_currency: string;
  borrow_amount: string;
  collaterals: UpbitCollateral[];
  /** 1-64 chars of [A-Za-z0-9_.-]; never reusable within the pocket. */
  identifier?: string;
}

/** POST /v1/lendings/borrow_more body. */
export interface UpbitBorrowMoreParams {
  uuid: string;
  borrow_amount: string;
  identifier?: string;
}

/** POST /v1/lendings/adjust_collateral body (`type` is always `add`). */
export interface UpbitAdjustCollateralParams {
  uuid: string;
  type: 'add';
  collaterals: UpbitCollateral[];
  identifier?: string;
}

/** POST /v1/lendings/repay body: `repayment_amount` (mode `amount`, default) or `repayment_mode: 'full'` (no amount). */
export interface UpbitRepayLendingParams {
  uuid: string;
  repayment_amount?: string;
  repayment_mode?: 'amount' | 'full';
  identifier?: string;
}

/** POST /v1/lendings/repay_with_collateral body. */
export interface UpbitRepayWithCollateralParams {
  uuid: string;
  identifier?: string;
}

/** GET /v1/lendings/request — exactly one of the two. */
export interface UpbitLendingRequestLookup {
  requestUuid?: string;
  identifier?: string;
}

export interface UpbitOngoingLendingsParams {
  borrowedCurrency?: string;
  /** 1-100, default 20. */
  limit?: number;
  /** Position uuid to continue after. */
  cursor?: string;
}

export interface UpbitClosedLendingsParams {
  borrowedCurrency?: string;
  /** ISO 8601 or epoch ms; window ≤ 30 days. */
  startTime?: string | number;
  endTime?: string | number;
  limit?: number;
  cursor?: string;
}

export interface UpbitLendingTransactionsParams {
  lendingUuid: string;
  includeEntries?: boolean;
  limit?: number;
  cursor?: string;
  orderBy?: UpbitOrderBy;
}

// ─── Responses (documented fields; extra fields pass through) ───

export interface UpbitMarket {
  market: string;
  korean_name: string;
  english_name: string;
  market_event?: { warning: boolean; caution: Record<string, boolean> };
  [key: string]: unknown;
}

export interface UpbitTicker {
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

export interface UpbitOrderbookUnit {
  ask_price: number;
  bid_price: number;
  ask_size: number;
  bid_size: number;
}

export interface UpbitOrderbook {
  market: string;
  timestamp: number;
  total_ask_size: number;
  total_bid_size: number;
  orderbook_units: UpbitOrderbookUnit[];
  level: number;
  [key: string]: unknown;
}

export interface UpbitCandle {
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

export interface UpbitTrade {
  market: string;
  trade_date_utc: string;
  trade_time_utc: string;
  timestamp: number;
  trade_price: number;
  trade_volume: number;
  prev_closing_price: number;
  change_price: number;
  ask_bid: 'ASK' | 'BID';
  /** Exceeds 2^53: a string when a number would lose precision (use as `cursor` verbatim). */
  sequential_id: number | string;
  [key: string]: unknown;
}

export interface UpbitAccount {
  currency: string;
  balance: string;
  locked: string;
  avg_buy_price: string;
  avg_buy_price_modified: boolean;
  unit_currency: string;
  [key: string]: unknown;
}

export interface UpbitOrderTrade {
  market: string;
  uuid: string;
  price: string;
  volume: string;
  funds: string;
  trend?: string;
  created_at: string;
  side: UpbitSide;
}

export interface UpbitOrder {
  market: string;
  uuid: string;
  side: UpbitSide;
  ord_type: UpbitOrdType;
  price?: string;
  state: 'wait' | 'watch' | 'done' | 'cancel';
  created_at: string;
  volume?: string;
  remaining_volume: string;
  executed_volume: string;
  reserved_fee: string;
  remaining_fee: string;
  paid_fee: string;
  locked: string;
  trades_count: number;
  time_in_force?: UpbitTimeInForce;
  identifier?: string;
  smp_type?: UpbitSmpType;
  prevented_volume?: string;
  prevented_locked?: string;
  trades?: UpbitOrderTrade[];
  [key: string]: unknown;
}

/** Parsed `Remaining-Req: group=default; min=1800; sec=29` response header. */
export interface UpbitRateLimitInfo {
  group: string;
  /** Remaining requests in the current second for this group. */
  sec: number;
  raw: string;
}
