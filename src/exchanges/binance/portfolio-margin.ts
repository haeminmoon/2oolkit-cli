import type { HttpMethod } from '../../core/http';
import { BinanceApiError, BinanceRestBase, type BinanceClientOptions, type BinanceCredentials, type BinanceSecurity } from './base';
import type { BinanceParams } from './signing';

/**
 * Binance Portfolio Margin (`/papi` on papi.binance.com) and Portfolio Margin Pro (`/sapi/v1|v2/portfolio` on the
 * spot host). Production only — neither has a testnet.
 * https://developers.binance.com/docs/derivatives/portfolio-margin (inventory: developers.binance.com/en/docs/llms.txt
 * "Portfolio Margin REST API" 114 endpoints, "Portfolio Margin Pro REST API" 25 endpoints, checked 2026-12-05).
 *
 * Notes from the current docs:
 * - UM conditional orders moved to `/papi/v1/um/algo/*` (2026-04-28). CM algo orders (`/papi/v1/cm/algo/*`) are
 *   enabled from 2026-12-16, when `/papi/v1/cm/conditional/*` is deprecated; both are exposed.
 * - `page` is no longer accepted by the UM/CM income history (2026-10-21).
 * - User data: wss://fstream.binance.com/pm/ws/<listenKey> (listenKey from `createListenKey`).
 *   PM Pro: wss://fstream.binance.com/pm-classic/ws/<listenKey> with the USDⓈ-M listenKey (POST /fapi/v1/listenKey).
 */

export const PM_REST = 'https://papi.binance.com';
export const PM_STREAM = 'wss://fstream.binance.com/pm';
export const PM_PRO_STREAM = 'wss://fstream.binance.com/pm-classic';

type Recv = { recvWindow?: number };

/** GET /papi/v1/cm/income — Get CM Income History (USER_DATA). */
export type PmCmIncomeParams = {
  symbol?: string;
  incomeType?: 'TRANSFER' | 'WELCOME_BONUS' | 'FUNDING_FEE' | 'REALIZED_PNL' | 'COMMISSION' | 'INSURANCE_CLEAR' | 'DELIVERED_SETTELMENT';
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/margin/marginInterestHistory — Get Margin Borrow/Loan Interest History (USER_DATA). */
export type PmMarginInterestHistoryParams = {
  asset?: string;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Current page number. */
  current?: number;
  /** Number of results returned. */
  size?: number;
  /** Set to true to query archived data from 6 months ago. */
  archived?: 'true' | 'false';
  recvWindow?: number;
};

/** GET /papi/v1/um/income — Get UM Income History (USER_DATA). */
export type PmUmIncomeParams = {
  symbol?: string;
  /** Income type. */
  incomeType?: 'TRANSFER' | 'WELCOME_BONUS' | 'REALIZED_PNL' | 'FUNDING_FEE' | 'COMMISSION' | 'INSURANCE_CLEAR' | 'REFERRAL_KICKBACK' | 'COMMISSION_REBATE' | 'API_REBATE' | 'CONTEST_REWARD' | 'CROSS_COLLATERAL_TRANSFER' | 'OPTIONS_PREMIUM_FEE' | 'OPTIONS_SETTLE_PROFIT' | 'INTERNAL_TRANSFER' | 'DELIVERED_SETTELMENT' | 'COIN_SWAP_DEPOSIT' | 'COIN_SWAP_WITHDRAW' | 'POSITION_LIMIT_INCREASE_FEE';
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/margin/marginLoan — Query Margin Loan Record (USER_DATA). */
export type PmMarginLoanRecordsParams = {
  asset: string;
  /** the tranId in POST/papi/v1/marginLoan */
  txId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Current page number. */
  current?: number;
  /** Number of results returned. */
  size?: number;
  /** Set to true to query archived data from 6 months ago. */
  archived?: 'true' | 'false';
  recvWindow?: number;
};

/** GET /papi/v1/margin/repayLoan — Query Margin repay Record (USER_DATA). */
export type PmMarginRepayRecordsParams = {
  asset: string;
  /** the tranId in POST /papi/v1/repayLoan */
  txId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Current page number. */
  current?: number;
  /** Number of results returned. */
  size?: number;
  /** Set to true to query archived data from 6 months ago. */
  archived?: 'true' | 'false';
  recvWindow?: number;
};

/** GET /papi/v1/cm/userTrades — CM Account Trade List (USER_DATA). */
export type PmCmUserTradesParams = {
  symbol?: string;
  pair?: string;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Trade ID to fetch from. */
  fromId?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** POST /papi/v1/margin/order/oco — Margin Account New OCO (TRADE). */
export type PmNewMarginOcoParams = {
  symbol: string;
  /** See enum definitions: order side */
  side: 'BUY' | 'SELL';
  quantity: string;
  price: string;
  stopPrice: string;
  /** A unique Id for the entire orderList */
  listClientOrderId?: string;
  /** A unique Id for the limit order */
  limitClientOrderId?: string;
  limitIcebergQty?: string;
  /** A unique Id for the stop loss/stop loss limit leg */
  stopClientOrderId?: string;
  /** If provided, stopLimitTimeInForce is required. */
  stopLimitPrice?: string;
  stopIcebergQty?: string;
  /** Valid values are GTC/FOK/IOC */
  stopLimitTimeInForce?: 'GTC' | 'IOC' | 'FOK';
  /** Set the response JSON. */
  newOrderRespType?: 'ACK' | 'RESULT';
  /** NO_SIDE_EFFECT, MARGIN_BUY, AUTO_REPAY; default NO_SIDE_EFFECT. */
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_REPAY';
  recvWindow?: number;
};

/** GET /papi/v1/margin/myTrades — Margin Account Trade List (USER_DATA). */
export type PmMarginTradesParams = {
  /** Symbol */
  symbol: string;
  orderId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Trade ID to fetch from. */
  fromId?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** PUT /papi/v1/cm/order — Modify CM Order (TRADE). */
export type PmModifyCmOrderParams = {
  /** Symbol */
  symbol: string;
  side: 'BUY' | 'SELL';
  /** Order quantity */
  quantity: string;
  /** Order price */
  price: string;
  /** Order ID */
  orderId?: number;
  /** Client order ID */
  origClientOrderId?: string;
  /** only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/ QUEUE_5/ QUEUE_10/ QUEUE_20; Can't be… */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** User-defined modification identifier, returned as-is in the response. Optional; not validated for uniqueness. */
  modifyId?: number;
  recvWindow?: number;
};

/** PUT /papi/v1/um/order — Modify UM Order (TRADE). */
export type PmModifyUmOrderParams = {
  /** Symbol */
  symbol: string;
  side: 'BUY' | 'SELL';
  /** Order quantity */
  quantity: string;
  /** Order price */
  price: string;
  /** Order ID */
  orderId?: number;
  /** Client order ID */
  origClientOrderId?: string;
  /** only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/ QUEUE_5/ QUEUE_10/ QUEUE_20; Can't be… */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** User-defined modification identifier, returned as-is in the response. Optional; not validated for uniqueness. */
  modifyId?: number;
  recvWindow?: number;
};

/** POST /papi/v1/cm/algo/order — New CM Algo Order (TRADE). */
export type PmNewCmAlgoOrderParams = {
  /** Only support CONDITIONAL */
  algoType: 'CONDITIONAL';
  symbol: string;
  side: 'BUY' | 'SELL';
  /** Conditional order type */
  type: 'STOP' | 'TAKE_PROFIT' | 'STOP_MARKET' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  /** Default BOTH for One-way Mode; LONG or SHORT for Hedge Mode */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  timeInForce?: 'IOC' | 'GTC' | 'FOK' | 'GTX';
  /** Order quantity measured by contract number. Cannot be sent with closePosition=true(Close-All) */
  quantity?: string;
  /** Order price */
  price?: string;
  /** Trigger price */
  triggerPrice?: string;
  /** Trigger price type. Default CONTRACT_PRICE */
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  /** Can't be passed together with price */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** Close-All, used with STOP_MARKET or TAKE_PROFIT_MARKET. */
  closePosition?: 'true' | 'false';
  /** Price protection. Default false */
  priceProtect?: 'true' | 'false';
  /** Cannot be sent in Hedge Mode; cannot be sent with closePosition=true */
  reduceOnly?: 'true' | 'false';
  /** Used with TRAILING_STOP_MARKET, default as latest price */
  activatePrice?: string;
  /** Used with TRAILING_STOP_MARKET, min 0.1, max 20 (1 = 1%) */
  callbackRate?: string;
  /** Unique id among open orders. Auto-generated if not sent */
  clientAlgoId?: string;
  newOrderRespType?: 'ACK' | 'RESULT';
  selfTradePreventionMode?: 'NONE' | 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH';
  recvWindow?: number;
};

/** POST /papi/v1/cm/conditional/order — New CM Conditional Order (TRADE). */
export type PmNewCmConditionalOrderParams = {
  /** Symbol */
  symbol: string;
  /** Side */
  side: 'BUY' | 'SELL';
  strategyType: 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  /** Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode. */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'GTX';
  quantity?: string;
  /** "true" or "false". default "false". Cannot be sent in Hedge Mode */
  reduceOnly?: string;
  price?: string;
  /** stopPrice triggered by: "MARK_PRICE", "CONTRACT_PRICE". Default "CONTRACT_PRICE" */
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  /** "true" or "false", default "false". Used with STOP/STOP_MARKET or TAKE_PROFIT/TAKE_PROFIT_MARKET orders */
  priceProtect?: 'true' | 'false';
  /** A unique id among open orders. Automatically generated if not sent. Can only be string following the rule: ^[\.A-Z\:/a-z0-9_-]{1,36}$ */
  newClientStrategyId?: string;
  /** Used with STOP/STOP_MARKET or TAKE_PROFIT/TAKE_PROFIT_MARKET orders. */
  stopPrice?: string;
  /** Used with TRAILING_STOP_MARKET orders. */
  activationPrice?: string;
  /** Used with TRAILING_STOP_MARKET orders. */
  callbackRate?: string;
  recvWindow?: number;
};

/** POST /papi/v1/cm/order — New CM Order (TRADE). */
export type PmNewCmOrderParams = {
  /** Symbol */
  symbol: string;
  /** Side */
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET';
  /** Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode. */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'GTX';
  /** Place amount */
  quantity?: string;
  /** "true" or "false". Cannot be sent in Hedge Mode. */
  reduceOnly?: 'true' | 'false';
  /** Order price */
  price?: string;
  /** only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/ QUEUE_5/ QUEUE_10/ QUEUE_20; Can't be… */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** A unique id among open orders. Automatically generated if not sent. Can only be string following the rule: ^[\.A-Z\:/a-z0-9_-]{1,32}$ */
  newClientOrderId?: string;
  /** "ACK", "RESULT", default "ACK" */
  newOrderRespType?: 'ACK' | 'RESULT';
  recvWindow?: number;
};

/** POST /papi/v1/margin/order — New Margin Order (TRADE). */
export type PmNewMarginOrderParams = {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET' | 'STOP_LOSS' | 'STOP_LOSS_LIMIT' | 'TAKE_PROFIT' | 'TAKE_PROFIT_LIMIT' | 'LIMIT_MAKER';
  quantity?: string;
  quoteOrderQty?: string;
  price?: string;
  /** Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders. */
  stopPrice?: string;
  /** A unique id among open orders. Automatically generated if not sent. */
  newClientOrderId?: string;
  /** Set the response JSON. ACK, RESULT, or FULL. */
  newOrderRespType?: 'ACK' | 'RESULT' | 'FULL';
  /** Used with LIMIT, STOP_LOSS_LIMIT, and TAKE_PROFIT_LIMIT to create an iceberg order */
  icebergQty?: string;
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_REPAY' | 'AUTO_BORROW_REPAY';
  timeInForce?: 'GTC' | 'IOC' | 'FOK';
  /** NONE: No STP / EXPIRE_TAKER: expire taker order when STP triggers/ EXPIRE_MAKER: expire taker order when STP triggers/ EXPIRE_BOTH: expire both orders when… */
  selfTradePreventionMode?: 'NONE' | 'EXPIRE_TAKER' | 'EXPIRE_BOTH' | 'EXPIRE_MAKER';
  /** Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to be repaid after the order is cancelled. */
  autoRepayAtCancel?: boolean;
  recvWindow?: number;
};

/** POST /papi/v1/um/algo/order — New UM Algo Order (TRADE). */
export type PmNewUmAlgoOrderParams = {
  /** Only support CONDITIONAL */
  algoType: 'CONDITIONAL';
  symbol: string;
  side: 'BUY' | 'SELL';
  /** Conditional order type */
  type: 'STOP' | 'TAKE_PROFIT' | 'STOP_MARKET' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  /** Default BOTH for One-way Mode; LONG or SHORT for Hedge Mode */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  timeInForce?: 'IOC' | 'GTC' | 'FOK' | 'GTX' | 'GTD';
  /** Order quantity. Cannot be sent with closePosition=true(Close-All) */
  quantity?: string;
  /** Order price */
  price?: string;
  /** Trigger price */
  triggerPrice?: string;
  /** Trigger price type. Default CONTRACT_PRICE */
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  /** Can't be passed together with price */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** Close-All, used with STOP_MARKET or TAKE_PROFIT_MARKET. */
  closePosition?: 'true' | 'false';
  /** Price protection. Default false */
  priceProtect?: 'true' | 'false';
  /** Cannot be sent in Hedge Mode; cannot be sent with closePosition=true */
  reduceOnly?: 'true' | 'false';
  /** Used with TRAILING_STOP_MARKET, default as latest price */
  activatePrice?: string;
  /** Used with TRAILING_STOP_MARKET, min 0.1, max 20 (1 = 1%) */
  callbackRate?: string;
  /** Unique id among open orders. Auto-generated if not sent */
  clientAlgoId?: string;
  newOrderRespType?: 'ACK' | 'RESULT';
  selfTradePreventionMode?: 'NONE' | 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH';
  /** Order cancel time for GTD timeInForce, mandatory when timeInForce is GTD */
  goodTillDate?: number;
  recvWindow?: number;
};

/** POST /papi/v1/um/order — New UM Order (TRADE). */
export type PmNewUmOrderParams = {
  /** Symbol */
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET';
  /** Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode. */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  /** Valid values */
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'GTX' | 'GTD';
  /** Place amount */
  quantity?: string;
  /** "true" or "false". default "false". Cannot be sent in Hedge Mode . */
  reduceOnly?: 'true' | 'false';
  /** Order price */
  price?: string;
  /** A unique id among open orders. Automatically generated if not sent. Can only be string following the rule: ^[\.A-Z\:/a-z0-9_-]{1,32}$ */
  newClientOrderId?: string;
  /** ACK, RESULT, default ACK */
  newOrderRespType?: 'ACK' | 'RESULT';
  /** only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/ QUEUE_5/ QUEUE_10/ QUEUE_20; Can't be… */
  priceMatch?: 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
  /** EXPIRE_TAKER: expire taker order when STP triggers/ EXPIRE_MAKER: expire taker order when STP triggers/ EXPIRE_BOTH: expire both orders when STP triggers */
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_BOTH' | 'EXPIRE_MAKER';
  /** order cancel time for timeInForce GTD, mandatory when timeInforce set to GTD; order the timestamp only retains second-level precision, ms part will be… */
  goodTillDate?: number;
  recvWindow?: number;
};

/** GET /papi/v1/cm/conditional/allOrders — Query All CM Conditional Orders (USER_DATA). */
export type PmCmConditionalAllOrdersParams = {
  symbol?: string;
  strategyId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/cm/allOrders — Query All CM Orders (USER_DATA). */
export type PmCmAllOrdersParams = {
  /** Symbol */
  symbol?: string;
  pair?: string;
  orderId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/margin/allOrders — Query All Margin Account Orders (USER_DATA). */
export type PmMarginAllOrdersParams = {
  /** Symbol */
  symbol: string;
  orderId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/um/allOrders — Query All UM Orders (USER_DATA). */
export type PmUmAllOrdersParams = {
  /** Symbol */
  symbol: string;
  orderId?: number;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/cm/algo/allAlgoOrders — Query CM Algo Order History (USER_DATA). */
export type PmCmAlgoOrderHistoryParams = {
  symbol: string;
  /** Only return orders >= this algoId */
  algoId?: number;
  startTime?: number;
  endTime?: number;
  /** Default 500; max 1000 */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/cm/orderAmendment — Query CM Modify Order History (TRADE). */
export type PmCmOrderAmendmentsParams = {
  /** Symbol */
  symbol: string;
  /** Order ID */
  orderId?: number;
  /** Client order ID */
  origClientOrderId?: string;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/um/algo/allAlgoOrders — Query UM Algo Order History (USER_DATA). */
export type PmUmAlgoOrderHistoryParams = {
  symbol: string;
  /** Only return orders >= this algoId */
  algoId?: number;
  startTime?: number;
  endTime?: number;
  /** Default 500; max 1000 */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/um/orderAmendment — Query UM Modify Order History (TRADE). */
export type PmUmOrderAmendmentsParams = {
  /** Symbol */
  symbol: string;
  /** Order ID */
  orderId?: number;
  /** Client order ID */
  origClientOrderId?: string;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/cm/forceOrders — Query User's CM Force Orders (USER_DATA). */
export type PmCmForceOrdersParams = {
  symbol?: string;
  /** LIQUIDATION for liquidation orders, ADL for ADL orders. */
  autoCloseType?: 'LIQUIDATION' | 'ADL';
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/um/forceOrders — Query User's UM Force Orders (USER_DATA). */
export type PmUmForceOrdersParams = {
  symbol?: string;
  /** LIQUIDATION for liquidation orders, ADL for ADL orders. */
  autoCloseType?: 'LIQUIDATION' | 'ADL';
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

/** GET /papi/v1/um/userTrades — UM Account Trade List (USER_DATA). */
export type PmUmUserTradesParams = {
  /** Symbol */
  symbol: string;
  /** Timestamp in ms to get funding from INCLUSIVE. */
  startTime?: number;
  /** Timestamp in ms to get funding until INCLUSIVE. */
  endTime?: number;
  /** Trade ID to fetch from. */
  fromId?: number;
  /** Number of results returned. */
  limit?: number;
  recvWindow?: number;
};

export class BinancePortfolioMarginClient extends BinanceRestBase {
  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    // GET /papi/v1/time is not in the docs but answers {serverTime} (live probe 2026-12-05); used only by syncTime().
    super(creds, opts, () => PM_REST, '/papi/v1/time');
  }

  /** Portfolio Margin exists only in production: refuse other envs instead of silently calling prod. */
  override request<T = unknown>(method: HttpMethod, path: string, params: BinanceParams = {}, security: BinanceSecurity = 'NONE'): Promise<T> {
    if (this.env !== 'prod' && !this.opts.baseUrl) return Promise.reject(new BinanceApiError(undefined, `Portfolio Margin has no ${this.env} environment — use env prod`, undefined));
    return super.request<T>(method, path, params, security);
  }

  // ─── Account ───────────────────────────────────────────────────────────────

  /** GET /papi/v1/balance — Account Balance (USER_DATA). Weight(IP): 20 */
  balance(params: { asset?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/balance', params);
  }

  /** GET /papi/v1/account — Account Information (USER_DATA). Weight(IP): 20 */
  account(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/account', params);
  }

  /** POST /papi/v1/bnb-transfer — BNB transfer (TRADE). Weight(IP): 750 */
  bnbTransfer(params: { amount: string; transferSide: 'TO_UM' | 'FROM_UM' } & Recv) {
    return this.signed('POST', '/papi/v1/bnb-transfer', params);
  }

  /** POST /papi/v1/repay-futures-switch — Change Auto-repay-futures Status (TRADE). Weight(IP): 750 */
  setAutoRepayFutures(params: { autoRepay: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/papi/v1/repay-futures-switch', params);
  }

  /** POST /papi/v1/cm/leverage — Change CM Initial Leverage (TRADE). Weight(IP): 1 */
  changeCmLeverage(params: { symbol: string; leverage: number } & Recv) {
    return this.signed('POST', '/papi/v1/cm/leverage', params);
  }

  /** POST /papi/v1/cm/positionSide/dual — Change CM Position Mode (TRADE). Weight(IP): 1 */
  changeCmPositionMode(params: { dualSidePosition: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/papi/v1/cm/positionSide/dual', params);
  }

  /** POST /papi/v1/um/leverage — Change UM Initial Leverage (TRADE). Weight(IP): 1 */
  changeUmLeverage(params: { symbol: string; leverage: number } & Recv) {
    return this.signed('POST', '/papi/v1/um/leverage', params);
  }

  /** POST /papi/v1/um/positionSide/dual — Change UM Position Mode (TRADE). Weight(IP): 1 */
  changeUmPositionMode(params: { dualSidePosition: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/papi/v1/um/positionSide/dual', params);
  }

  /** GET /papi/v1/cm/leverageBracket — CM Notional and Leverage Brackets (USER_DATA). Weight(IP): 1 */
  cmLeverageBracket(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/leverageBracket', params);
  }

  /** POST /papi/v1/auto-collection — Fund Auto-collection (TRADE). Weight(IP): 750 */
  autoCollection(params: Recv = {}) {
    return this.signed('POST', '/papi/v1/auto-collection', params);
  }

  /** POST /papi/v1/asset-collection — Fund Collection by Asset (TRADE). Weight(IP): 30 */
  assetCollection(params: { asset: string; amount?: string; futureType?: 'UM' | 'CM' | 'OPTION' } & Recv) {
    return this.signed('POST', '/papi/v1/asset-collection', params);
  }

  /** GET /papi/v1/repay-futures-switch — Get Auto-repay-futures Status (USER_DATA). Weight(IP): 30 */
  autoRepayFutures(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/repay-futures-switch', params);
  }

  /** GET /papi/v1/cm/account — Get CM Account Detail (USER_DATA). Weight(IP): 5 */
  cmAccount(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/account', params);
  }

  /** GET /papi/v1/cm/positionSide/dual — Get CM Current Position Mode (USER_DATA). Weight(IP): 30 */
  cmPositionMode(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/positionSide/dual', params);
  }

  /** GET /papi/v1/cm/order/asyn/id — Get CM Futures Order Download Link by Id (USER_DATA). Weight(IP): 10 */
  cmOrderDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/order/asyn/id', params);
  }

  /** GET /papi/v1/cm/trade/asyn/id — Get CM Futures Trade Download Link by Id (USER_DATA). Weight(IP): 10 */
  cmTradeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/trade/asyn/id', params);
  }

  /** GET /papi/v1/cm/income/asyn/id — Get CM Futures Transaction Download Link by Id (USER_DATA). Weight(IP): 10 */
  cmIncomeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/income/asyn/id', params);
  }

  /** GET /papi/v1/cm/income — Get CM Income History (USER_DATA). Weight(IP): 30 */
  cmIncome(params: PmCmIncomeParams = {}) {
    return this.signed('GET', '/papi/v1/cm/income', params);
  }

  /** GET /papi/v1/cm/order/asyn — Get Download Id For CM Futures Order History (USER_DATA). Weight(IP): 1500 */
  cmOrderDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/cm/order/asyn', params);
  }

  /** GET /papi/v1/cm/trade/asyn — Get Download Id For CM Futures Trade History (USER_DATA). Weight(IP): 1500 */
  cmTradeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/cm/trade/asyn', params);
  }

  /** GET /papi/v1/cm/income/asyn — Get Download Id For CM Futures Transaction History (USER_DATA). Weight(IP): 1500 */
  cmIncomeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/cm/income/asyn', params);
  }

  /** GET /papi/v1/um/order/asyn — Get Download Id For UM Futures Order History (USER_DATA). Weight(IP): 1500 */
  umOrderDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/um/order/asyn', params);
  }

  /** GET /papi/v1/um/trade/asyn — Get Download Id For UM Futures Trade History (USER_DATA). Weight(IP): 1500 */
  umTradeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/um/trade/asyn', params);
  }

  /** GET /papi/v1/um/income/asyn — Get Download Id For UM Futures Transaction History (USER_DATA). Weight(IP): 1500 */
  umIncomeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/um/income/asyn', params);
  }

  /** GET /papi/v1/margin/marginInterestHistory — Get Margin Borrow/Loan Interest History (USER_DATA). Weight(IP): 1 */
  marginInterestHistory(params: PmMarginInterestHistoryParams = {}) {
    return this.signed('GET', '/papi/v1/margin/marginInterestHistory', params);
  }

  /** GET /papi/v1/um/account — Get UM Account Detail (USER_DATA). Weight(IP): 5 */
  umAccount(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/um/account', params);
  }

  /** GET /papi/v2/um/account — Get UM Account Detail V2 (USER_DATA). Weight(IP): 5 */
  umAccountV2(params: Recv = {}) {
    return this.signed('GET', '/papi/v2/um/account', params);
  }

  /** GET /papi/v1/um/positionSide/dual — Get UM Current Position Mode (USER_DATA). Weight(IP): 30 */
  umPositionMode(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/um/positionSide/dual', params);
  }

  /** GET /papi/v1/um/order/asyn/id — Get UM Futures Order Download Link by Id (USER_DATA). Weight(IP): 10 */
  umOrderDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/order/asyn/id', params);
  }

  /** GET /papi/v1/um/trade/asyn/id — Get UM Futures Trade Download Link by Id (USER_DATA). Weight(IP): 10 */
  umTradeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/trade/asyn/id', params);
  }

  /** GET /papi/v1/um/income/asyn/id — Get UM Futures Transaction Download Link by Id (USER_DATA). Weight(IP): 10 */
  umIncomeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/income/asyn/id', params);
  }

  /** GET /papi/v1/um/income — Get UM Income History (USER_DATA). Weight(IP): 30 */
  umIncome(params: PmUmIncomeParams = {}) {
    return this.signed('GET', '/papi/v1/um/income', params);
  }

  /** GET /papi/v1/cm/commissionRate — Get User Commission Rate for CM (USER_DATA). Weight(IP): 20 */
  cmCommissionRate(params: { symbol: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/commissionRate', params);
  }

  /** GET /papi/v1/um/commissionRate — Get User Commission Rate for UM (USER_DATA). Weight(IP): 20 */
  umCommissionRate(params: { symbol: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/commissionRate', params);
  }

  /** GET /papi/v1/margin/maxBorrowable — Margin Max Borrow (USER_DATA). Weight(IP): 5 */
  marginMaxBorrowable(params: { asset: string } & Recv) {
    return this.signed('GET', '/papi/v1/margin/maxBorrowable', params);
  }

  /** GET /papi/v1/um/apiTradingStatus — Portfolio Margin UM Trading Quantitative Rules Indicators (USER_DATA). Weight: 1 with symbol, 10 without */
  umApiTradingStatus(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/apiTradingStatus', params);
  }

  /** GET /papi/v1/cm/positionRisk — Query CM Position Information (USER_DATA). Weight(IP): 1 */
  cmPositionRisk(params: { marginAsset?: string; pair?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/positionRisk', params);
  }

  /** GET /papi/v1/margin/marginLoan — Query Margin Loan Record (USER_DATA). Weight(IP): 10 */
  marginLoanRecords(params: PmMarginLoanRecordsParams) {
    return this.signed('GET', '/papi/v1/margin/marginLoan', params);
  }

  /** GET /papi/v1/margin/maxWithdraw — Query Margin Max Withdraw (USER_DATA). Weight(IP): 5 */
  marginMaxWithdraw(params: { asset: string } & Recv) {
    return this.signed('GET', '/papi/v1/margin/maxWithdraw', params);
  }

  /** GET /papi/v1/margin/repayLoan — Query Margin repay Record (USER_DATA). Weight(IP): 10 */
  marginRepayRecords(params: PmMarginRepayRecordsParams) {
    return this.signed('GET', '/papi/v1/margin/repayLoan', params);
  }

  /** GET /papi/v1/portfolio/interest-history — Query Portfolio Margin Negative Balance Interest History (USER_DATA). Weight(IP): 50 */
  negativeBalanceInterestHistory(params: { asset?: string; startTime?: number; endTime?: number; size?: number } & Recv = {}) {
    return this.signed('GET', '/papi/v1/portfolio/interest-history', params);
  }

  /** GET /papi/v1/um/positionRisk — Query UM Position Information (USER_DATA). Weight(IP): 5 */
  umPositionRisk(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/positionRisk', params);
  }

  /** GET /papi/v1/portfolio/negative-balance-exchange-record — Query User Negative Balance Auto Exchange Record (USER_DATA). Weight(IP): 100 */
  negativeBalanceExchangeRecord(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/papi/v1/portfolio/negative-balance-exchange-record', params);
  }

  /** GET /papi/v1/rateLimit/order — Query User Rate Limit (USER_DATA). Weight(IP): 1 */
  orderRateLimit(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/rateLimit/order', params);
  }

  /** POST /papi/v1/repay-futures-negative-balance — Repay futures Negative Balance (USER_DATA). Weight(IP): 750 */
  repayFuturesNegativeBalance(params: Recv = {}) {
    return this.signed('POST', '/papi/v1/repay-futures-negative-balance', params);
  }

  /** GET /papi/v1/um/accountConfig — UM Futures Account Configuration (USER_DATA). Weight(IP): 5 */
  umAccountConfig(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/um/accountConfig', params);
  }

  /** GET /papi/v1/um/symbolConfig — UM Futures Symbol Configuration (USER_DATA). Weight(IP): 5 */
  umSymbolConfig(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/symbolConfig', params);
  }

  /** GET /papi/v1/um/leverageBracket — UM Notional and Leverage Brackets (USER_DATA). Weight(IP): 1 */
  umLeverageBracket(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/leverageBracket', params);
  }

  // ─── Market data ───────────────────────────────────────────────────────────

  /** GET /papi/v1/ping — Test Connectivity. Weight(IP): 1 */
  ping() {
    return this.publicGet('/papi/v1/ping');
  }

  // ─── Trade ─────────────────────────────────────────────────────────────────

  /** DELETE /papi/v1/cm/algo/allOpenOrders — Cancel All CM Algo Open Orders (TRADE). Weight(IP): 1 */
  cancelAllCmAlgoOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/cm/algo/allOpenOrders', params);
  }

  /** DELETE /papi/v1/cm/conditional/allOpenOrders — Cancel All CM Open Conditional Orders (TRADE). Weight(IP): 1 */
  cancelAllCmConditionalOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/cm/conditional/allOpenOrders', params);
  }

  /** DELETE /papi/v1/cm/allOpenOrders — Cancel All CM Open Orders (TRADE). Weight(IP): 1 */
  cancelAllCmOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/cm/allOpenOrders', params);
  }

  /** DELETE /papi/v1/um/algo/allOpenOrders — Cancel All UM Algo Open Orders (TRADE). Weight(IP): 1 */
  cancelAllUmAlgoOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/um/algo/allOpenOrders', params);
  }

  /** DELETE /papi/v1/um/allOpenOrders — Cancel All UM Open Orders (TRADE). Weight(IP): 1 */
  cancelAllUmOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/um/allOpenOrders', params);
  }

  /** DELETE /papi/v1/cm/algo/order — Cancel CM Algo Order (TRADE). Weight(IP): 1 */
  cancelCmAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('DELETE', '/papi/v1/cm/algo/order', params);
  }

  /** DELETE /papi/v1/cm/conditional/order — Cancel CM Conditional Order (TRADE). Weight(IP): 1 */
  cancelCmConditionalOrder(params: { symbol: string; strategyId?: number; newClientStrategyId?: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/cm/conditional/order', params);
  }

  /** DELETE /papi/v1/cm/order — Cancel CM Order (TRADE). Weight(IP): 1 */
  cancelCmOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/cm/order', params);
  }

  /** DELETE /papi/v1/margin/allOpenOrders — Cancel Margin Account All Open Orders on a Symbol (TRADE). Weight(IP): 5 */
  cancelAllMarginOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/margin/allOpenOrders', params);
  }

  /** DELETE /papi/v1/margin/orderList — Cancel Margin Account OCO Orders (TRADE). Weight(IP): 2 */
  cancelMarginOrderList(params: { symbol: string; orderListId?: number; listClientOrderId?: string; newClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/margin/orderList', params);
  }

  /** DELETE /papi/v1/margin/order — Cancel Margin Account Order (TRADE). Weight(IP): 2 */
  cancelMarginOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string; newClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/margin/order', params);
  }

  /** DELETE /papi/v1/um/algo/order — Cancel UM Algo Order (TRADE). Weight(IP): 1 */
  cancelUmAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('DELETE', '/papi/v1/um/algo/order', params);
  }

  /** DELETE /papi/v1/um/order — Cancel UM Order (TRADE). Weight(IP): 1 */
  cancelUmOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/papi/v1/um/order', params);
  }

  /** GET /papi/v1/cm/userTrades — CM Account Trade List (USER_DATA). Weight: 20 with symbol, 40 with pair */
  cmUserTrades(params: PmCmUserTradesParams = {}) {
    return this.signed('GET', '/papi/v1/cm/userTrades', params);
  }

  /** GET /papi/v1/cm/adlQuantile — CM Position ADL Quantile Estimation (USER_DATA). Weight(IP): 5 */
  cmAdlQuantile(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/adlQuantile', params);
  }

  /** POST /papi/v1/um/stock/contract — Futures TradFi Perps Contract (USER_DATA). Weight(IP): 5 */
  signUmTradfiContract(params: Recv = {}) {
    return this.signed('POST', '/papi/v1/um/stock/contract', params);
  }

  /** GET /papi/v1/um/feeBurn — Get UM Futures BNB Burn Status (USER_DATA). Weight(IP): 30 */
  umFeeBurn(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/um/feeBurn', params);
  }

  /** POST /papi/v1/marginLoan — Margin Account Borrow (MARGIN). Weight(IP): 100 */
  marginBorrow(params: { asset: string; amount: string } & Recv) {
    return this.signed('POST', '/papi/v1/marginLoan', params);
  }

  /** POST /papi/v1/margin/order/oco — Margin Account New OCO (TRADE). Weight(IP): 1 */
  newMarginOco(params: PmNewMarginOcoParams) {
    return this.signed('POST', '/papi/v1/margin/order/oco', params);
  }

  /** POST /papi/v1/repayLoan — Margin Account Repay (MARGIN). Weight(IP): 100 */
  marginRepay(params: { asset: string; amount: string } & Recv) {
    return this.signed('POST', '/papi/v1/repayLoan', params);
  }

  /** POST /papi/v1/margin/repay-debt — Margin Account Repay Debt (TRADE). Weight(IP): 3000 */
  marginRepayDebt(params: { asset: string; amount?: string; specifyRepayAssets?: string } & Recv) {
    return this.signed('POST', '/papi/v1/margin/repay-debt', params);
  }

  /** GET /papi/v1/margin/myTrades — Margin Account Trade List (USER_DATA). Weight(IP): 5 */
  marginTrades(params: PmMarginTradesParams) {
    return this.signed('GET', '/papi/v1/margin/myTrades', params);
  }

  /** PUT /papi/v1/cm/order — Modify CM Order (TRADE). Weight(IP): 1 */
  modifyCmOrder(params: PmModifyCmOrderParams) {
    return this.signed('PUT', '/papi/v1/cm/order', params);
  }

  /** PUT /papi/v1/um/order — Modify UM Order (TRADE). Weight(IP): 1 */
  modifyUmOrder(params: PmModifyUmOrderParams) {
    return this.signed('PUT', '/papi/v1/um/order', params);
  }

  /** POST /papi/v1/cm/algo/order — New CM Algo Order (TRADE). Weight(IP): 1 */
  newCmAlgoOrder(params: PmNewCmAlgoOrderParams) {
    return this.signed('POST', '/papi/v1/cm/algo/order', params);
  }

  /** POST /papi/v1/cm/conditional/order — New CM Conditional Order (TRADE). Weight(IP): 1 */
  newCmConditionalOrder(params: PmNewCmConditionalOrderParams) {
    return this.signed('POST', '/papi/v1/cm/conditional/order', params);
  }

  /** POST /papi/v1/cm/order — New CM Order (TRADE). Weight(IP): 1 */
  newCmOrder(params: PmNewCmOrderParams) {
    return this.signed('POST', '/papi/v1/cm/order', params);
  }

  /** POST /papi/v1/margin/order — New Margin Order (TRADE). Weight(IP): 1 */
  newMarginOrder(params: PmNewMarginOrderParams) {
    return this.signed('POST', '/papi/v1/margin/order', params);
  }

  /** POST /papi/v1/um/algo/order — New UM Algo Order (TRADE). Weight(IP): 1 */
  newUmAlgoOrder(params: PmNewUmAlgoOrderParams) {
    return this.signed('POST', '/papi/v1/um/algo/order', params);
  }

  /** POST /papi/v1/um/order — New UM Order (TRADE). Weight(IP): 1 */
  newUmOrder(params: PmNewUmOrderParams) {
    return this.signed('POST', '/papi/v1/um/order', params);
  }

  /** GET /papi/v1/cm/conditional/allOrders — Query All CM Conditional Orders (USER_DATA). Weight: 1 with symbol, 40 without */
  cmConditionalAllOrders(params: PmCmConditionalAllOrdersParams = {}) {
    return this.signed('GET', '/papi/v1/cm/conditional/allOrders', params);
  }

  /** GET /papi/v1/cm/allOrders — Query All CM Orders (USER_DATA). Weight: 20 with symbol, 40 with pair */
  cmAllOrders(params: PmCmAllOrdersParams = {}) {
    return this.signed('GET', '/papi/v1/cm/allOrders', params);
  }

  /** GET /papi/v1/cm/algo/openAlgoOrders — Query All Current CM Open Algo Orders (USER_DATA). Weight(IP): 1 */
  cmOpenAlgoOrders(params: { algoType?: string; symbol?: string; algoId?: number } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/algo/openAlgoOrders', params);
  }

  /** GET /papi/v1/cm/conditional/openOrders — Query All Current CM Open Conditional Orders (USER_DATA). Weight: 1 with symbol, 40 without */
  cmOpenConditionalOrders(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/conditional/openOrders', params);
  }

  /** GET /papi/v1/cm/openOrders — Query All Current CM Open Orders (USER_DATA). Weight: 1 with symbol, 40 without */
  cmOpenOrders(params: { symbol?: string; pair?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/openOrders', params);
  }

  /** GET /papi/v1/um/algo/openAlgoOrders — Query All Current UM Open Algo Orders (USER_DATA). Weight(IP): 1 */
  umOpenAlgoOrders(params: { algoType?: string; symbol?: string; algoId?: number } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/algo/openAlgoOrders', params);
  }

  /** GET /papi/v1/um/openOrders — Query All Current UM Open Orders (USER_DATA). Weight: 1 with symbol, 40 without */
  umOpenOrders(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/openOrders', params);
  }

  /** GET /papi/v1/margin/allOrders — Query All Margin Account Orders (USER_DATA). Weight(IP): 100 */
  marginAllOrders(params: PmMarginAllOrdersParams) {
    return this.signed('GET', '/papi/v1/margin/allOrders', params);
  }

  /** GET /papi/v1/um/allOrders — Query All UM Orders (USER_DATA). Weight(IP): 5 */
  umAllOrders(params: PmUmAllOrdersParams) {
    return this.signed('GET', '/papi/v1/um/allOrders', params);
  }

  /** GET /papi/v1/cm/algo/allAlgoOrders — Query CM Algo Order History (USER_DATA). Weight(IP): 5 */
  cmAlgoOrderHistory(params: PmCmAlgoOrderHistoryParams) {
    return this.signed('GET', '/papi/v1/cm/algo/allAlgoOrders', params);
  }

  /** GET /papi/v1/cm/conditional/orderHistory — Query CM Conditional Order History (USER_DATA). Weight(IP): 1 */
  cmConditionalOrderHistory(params: { symbol: string; strategyId?: number; newClientStrategyId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/conditional/orderHistory', params);
  }

  /** GET /papi/v1/cm/orderAmendment — Query CM Modify Order History (TRADE). Weight(IP): 1 */
  cmOrderAmendments(params: PmCmOrderAmendmentsParams) {
    return this.signed('GET', '/papi/v1/cm/orderAmendment', params);
  }

  /** GET /papi/v1/cm/order — Query CM Order (USER_DATA). Weight(IP): 1 */
  getCmOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/order', params);
  }

  /** GET /papi/v1/cm/algo/algoOrder — Query Current CM Open Algo Order (USER_DATA). Weight(IP): 1 */
  getCmAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/cm/algo/algoOrder', params);
  }

  /** GET /papi/v1/cm/conditional/openOrder — Query Current CM Open Conditional Order (USER_DATA). Weight(IP): 1 */
  getCmOpenConditionalOrder(params: { symbol: string; strategyId?: number; newClientStrategyId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/conditional/openOrder', params);
  }

  /** GET /papi/v1/cm/openOrder — Query Current CM Open Order (USER_DATA). Weight(IP): 1 */
  getCmOpenOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/cm/openOrder', params);
  }

  /** GET /papi/v1/margin/openOrders — Query Current Margin Open Order (USER_DATA). Weight(IP): 5 */
  marginOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('GET', '/papi/v1/margin/openOrders', params);
  }

  /** GET /papi/v1/um/algo/algoOrder — Query Current UM Open Algo Order (USER_DATA). Weight(IP): 1 */
  getUmAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/algo/algoOrder', params);
  }

  /** GET /papi/v1/um/openOrder — Query Current UM Open Order (USER_DATA). Weight(IP): 1 */
  getUmOpenOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/openOrder', params);
  }

  /** GET /papi/v1/margin/order — Query Margin Account Order (USER_DATA). Weight(IP): 10 */
  getMarginOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/margin/order', params);
  }

  /** GET /papi/v1/margin/allOrderList — Query Margin Account's all OCO (USER_DATA). Weight(IP): 100 */
  marginAllOrderLists(params: { fromId?: number; startTime?: number; endTime?: number; limit?: number } & Recv = {}) {
    return this.signed('GET', '/papi/v1/margin/allOrderList', params);
  }

  /** GET /papi/v1/margin/orderList — Query Margin Account's OCO (USER_DATA). Weight(IP): 5 */
  getMarginOrderList(params: { orderListId?: number; origClientOrderId?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/margin/orderList', params);
  }

  /** GET /papi/v1/margin/openOrderList — Query Margin Account's Open OCO (USER_DATA). Weight(IP): 5 */
  marginOpenOrderLists(params: Recv = {}) {
    return this.signed('GET', '/papi/v1/margin/openOrderList', params);
  }

  /** GET /papi/v1/um/algo/allAlgoOrders — Query UM Algo Order History (USER_DATA). Weight(IP): 5 */
  umAlgoOrderHistory(params: PmUmAlgoOrderHistoryParams) {
    return this.signed('GET', '/papi/v1/um/algo/allAlgoOrders', params);
  }

  /** GET /papi/v1/um/orderAmendment — Query UM Modify Order History (TRADE). Weight(IP): 1 */
  umOrderAmendments(params: PmUmOrderAmendmentsParams) {
    return this.signed('GET', '/papi/v1/um/orderAmendment', params);
  }

  /** GET /papi/v1/um/order — Query UM Order (USER_DATA). Weight(IP): 1 */
  getUmOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/papi/v1/um/order', params);
  }

  /** GET /papi/v1/cm/forceOrders — Query User's CM Force Orders (USER_DATA). Weight: 20 with symbol, 50 without */
  cmForceOrders(params: PmCmForceOrdersParams = {}) {
    return this.signed('GET', '/papi/v1/cm/forceOrders', params);
  }

  /** GET /papi/v1/margin/forceOrders — Query User's Margin Force Orders (USER_DATA). Weight(IP): 1 */
  marginForceOrders(params: { startTime?: number; endTime?: number; current?: number; size?: number } & Recv = {}) {
    return this.signed('GET', '/papi/v1/margin/forceOrders', params);
  }

  /** GET /papi/v1/um/forceOrders — Query User's UM Force Orders (USER_DATA). Weight: 20 with symbol, 50 without */
  umForceOrders(params: PmUmForceOrdersParams = {}) {
    return this.signed('GET', '/papi/v1/um/forceOrders', params);
  }

  /** POST /papi/v1/um/feeBurn — Toggle BNB Burn On UM Futures Trade (TRADE). Weight(IP): 1 */
  setUmFeeBurn(params: { feeBurn: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/papi/v1/um/feeBurn', params);
  }

  /** GET /papi/v1/um/userTrades — UM Account Trade List (USER_DATA). Weight(IP): 5 */
  umUserTrades(params: PmUmUserTradesParams) {
    return this.signed('GET', '/papi/v1/um/userTrades', params);
  }

  /** GET /papi/v1/um/adlQuantile — UM Position ADL Quantile Estimation (USER_DATA). Weight(IP): 5 */
  umAdlQuantile(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/papi/v1/um/adlQuantile', params);
  }

  // ─── User data stream ──────────────────────────────────────────────────────

  /** DELETE /papi/v1/listenKey — Close User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  closeListenKey() {
    return this.keyed('DELETE', '/papi/v1/listenKey');
  }

  /** PUT /papi/v1/listenKey — Keepalive User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  keepaliveListenKey() {
    return this.keyed('PUT', '/papi/v1/listenKey');
  }

  /** POST /papi/v1/listenKey — Start User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  createListenKey() {
    return this.keyed('POST', '/papi/v1/listenKey');
  }
}

/** Portfolio Margin Pro (`/sapi` on the spot host). */
export class BinancePortfolioMarginProClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Account ───────────────────────────────────────────────────────────────

  /** POST /sapi/v1/portfolio/bnb-transfer — BNB transfer (USER_DATA). Weight(IP): 1500 */
  bnbTransfer(params: { amount: string; transferSide: 'TO_UM' | 'FROM_UM' } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/bnb-transfer', params);
  }

  /** POST /sapi/v1/portfolio/repay-futures-switch — Change Auto-repay-futures Status (TRADE). Weight(IP): 1500 */
  setAutoRepayFutures(params: { autoRepay: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/repay-futures-switch', params);
  }

  /** DELETE /sapi/v1/portfolio/margin-call-level — Delete Margin Call Level (USER_DATA). Weight(IP): 1500 */
  deleteMarginCallLevel(params: Recv = {}) {
    return this.signed('DELETE', '/sapi/v1/portfolio/margin-call-level', params);
  }

  /** POST /sapi/v1/portfolio/auto-collection — Fund Auto-collection (USER_DATA). Weight(IP): 1500 */
  autoCollection(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/portfolio/auto-collection', params);
  }

  /** POST /sapi/v1/portfolio/asset-collection — Fund Collection by Asset (USER_DATA). Weight(IP): 60 */
  assetCollection(params: { asset: string; amount?: string; futureType?: 'UM' | 'CM' | 'OPTION' } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/asset-collection', params);
  }

  /** GET /sapi/v1/portfolio/repay-futures-switch — Get Auto-repay-futures Status (USER_DATA). Weight(IP): 30 */
  autoRepayFutures(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/repay-futures-switch', params);
  }

  /** GET /sapi/v1/portfolio/delta-mode — Get Delta Mode Status (USER_DATA). Weight(IP): 1500 */
  deltaMode(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/delta-mode', params);
  }

  /** GET /sapi/v1/portfolio/margin-call-level — Get Margin Call Level (USER_DATA). Weight(IP): 1500 */
  marginCallLevel(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/margin-call-level', params);
  }

  /** GET /sapi/v1/portfolio/balance — Get Portfolio Margin Pro Account Balance (USER_DATA). Weight(IP): 20 */
  balance(params: { asset?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/balance', params);
  }

  /** GET /sapi/v1/portfolio/account — Get Portfolio Margin Pro Account Info (USER_DATA). Weight(UID): 5 */
  account(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/account', params);
  }

  /** GET /sapi/v2/portfolio/account — Get Portfolio Margin Pro SPAN Account Info (USER_DATA). Weight(IP): 5 */
  spanAccount(params: Recv = {}) {
    return this.signed('GET', '/sapi/v2/portfolio/account', params);
  }

  /** GET /sapi/v1/portfolio/earn-asset-balance — Get Transferable Earn Asset Balance for Portfolio Margin (USER_DATA). Weight(IP): 1500 */
  earnAssetBalance(params: { asset: string; transferType: 'EARN_TO_FUTURE' | 'FUTURE_TO_EARN' } & Recv) {
    return this.signed('GET', '/sapi/v1/portfolio/earn-asset-balance', params);
  }

  /** POST /sapi/v1/portfolio/repay — Portfolio Margin Pro Bankruptcy Loan Repay (TRADE). Weight(UID): 3000 */
  repayBankruptcyLoan(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/portfolio/repay', params);
  }

  /** GET /sapi/v1/portfolio/pmLoan — Query Portfolio Margin Pro Bankruptcy Loan Amount (USER_DATA). Weight(UID): 500 */
  bankruptcyLoan(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/pmLoan', params);
  }

  /** GET /sapi/v1/portfolio/pmloan-history — Query Portfolio Margin Pro Bankruptcy Loan Repay History (USER_DATA). Weight(IP): 500 */
  bankruptcyLoanRepayHistory(params: { startTime?: number; endTime?: number; size?: number; current?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/pmloan-history', params);
  }

  /** GET /sapi/v1/portfolio/interest-history — Query Portfolio Margin Pro Negative Balance Interest History (USER_DATA). Weight(IP): 50 */
  negativeBalanceInterestHistory(params: { asset?: string; startTime?: number; endTime?: number; size?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/portfolio/interest-history', params);
  }

  /** POST /sapi/v1/portfolio/repay-futures-negative-balance — Repay futures Negative Balance (USER_DATA). Weight(IP): 1500 */
  repayFuturesNegativeBalance(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/portfolio/repay-futures-negative-balance', params);
  }

  /** POST /sapi/v1/portfolio/margin-call-level — Set Margin Call Level (USER_DATA). Weight(IP): 1500 */
  setMarginCallLevel(params: { marginCallLevel: string } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/margin-call-level', params);
  }

  /** POST /sapi/v1/portfolio/delta-mode — Switch Delta Mode (TRADE). Weight(IP): 1500 */
  switchDeltaMode(params: { deltaEnabled: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/delta-mode', params);
  }

  /** POST /sapi/v1/portfolio/earn-asset-transfer — Transfer LDUSDT/RWUSD for Portfolio Margin (TRADE). Weight(UID): 1500 */
  earnAssetTransfer(params: { asset: 'LDUSDT' | 'RWUSD'; transferType: 'EARN_TO_FUTURE' | 'FUTURE_TO_EARN'; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/portfolio/earn-asset-transfer', params);
  }

  // ─── Market data ───────────────────────────────────────────────────────────

  /** GET /sapi/v1/portfolio/margin-asset-leverage — Get Portfolio Margin Asset Leverage (USER_DATA). Weight(IP): 50 */
  assetLeverage() {
    return this.signed('GET', '/sapi/v1/portfolio/margin-asset-leverage');
  }

  /** GET /sapi/v2/portfolio/retail/collateralRate — Get Portfolio Margin Tiered Collateral Rates (MARKET_DATA), API key. Weight(IP): 50 */
  retailTieredCollateralRate() {
    return this.keyed('GET', '/sapi/v2/portfolio/retail/collateralRate');
  }

  /** GET /sapi/v1/portfolio/collateralRate — Portfolio Margin Collateral Rate (MARKET_DATA), API key. Weight(IP): 50 */
  collateralRate() {
    return this.keyed('GET', '/sapi/v1/portfolio/collateralRate');
  }

  /** GET /sapi/v2/portfolio/collateralRate — Portfolio Margin Pro Tiered Collateral Rate (USER_DATA). Weight(IP): 50 */
  tieredCollateralRate(params: Recv = {}) {
    return this.signed('GET', '/sapi/v2/portfolio/collateralRate', params);
  }

  /** GET /sapi/v1/portfolio/asset-index-price — Query Portfolio Margin Asset Index Price (MARKET_DATA), API key. Weight: 1 with asset, 50 without */
  assetIndexPrice(params: { asset?: string } = {}) {
    return this.keyed('GET', '/sapi/v1/portfolio/asset-index-price', params);
  }
}

/** Portfolio Margin user data stream: wss://fstream.binance.com/pm/ws/<listenKey>. */
export function pmUserStreamUrl(listenKey: string): string {
  return `${PM_STREAM}/ws/${listenKey}`;
}

/** Portfolio Margin Pro user data stream (riskLevelChange, PM_PRO_ACCOUNT_UPDATE); listenKey from POST /fapi/v1/listenKey. */
export function pmProUserStreamUrl(listenKey: string): string {
  return `${PM_PRO_STREAM}/ws/${listenKey}`;
}
