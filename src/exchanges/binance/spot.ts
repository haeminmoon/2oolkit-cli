import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';
import type { BinanceSide, SpotOrderType } from './constants';
import type { BinanceParams } from './signing';

/**
 * Binance Spot REST API (`/api/v3`). https://developers.binance.com/docs/binance-spot-api-docs/rest-api
 *
 * Method names follow the doc section titles. Params use the native (camelCase) names; decimals are strings.
 * Weights are noted per method (IP weight unless stated). Arrays (`symbols`, `permissions`) are sent as JSON.
 *
 * Note: the spot listenKey endpoints (`/api/v3/userDataStream`) were retired 2026-02-20; the spot user data
 * stream is reached through the WebSocket API (see `stream.ts` → `openSpotUserDataStream`).
 */

export type SpotTif = 'GTC' | 'IOC' | 'FOK';
export type SpotRespType = 'ACK' | 'RESULT' | 'FULL';
export type SpotStpMode = 'NONE' | 'EXPIRE_MAKER' | 'EXPIRE_TAKER' | 'EXPIRE_BOTH' | 'DECREMENT' | 'TRANSFER';
export type SpotSymbolStatus = 'TRADING' | 'END_OF_DAY' | 'HALT' | 'BREAK' | 'CANCEL_ONLY';

export interface SpotNewOrderParams {
  symbol: string;
  side: BinanceSide;
  type: SpotOrderType;
  timeInForce?: SpotTif;
  quantity?: string;
  quoteOrderQty?: string;
  price?: string;
  newClientOrderId?: string;
  strategyId?: number;
  /** ≥ 1000000 */
  strategyType?: number;
  stopPrice?: string;
  trailingDelta?: number;
  icebergQty?: string;
  newOrderRespType?: SpotRespType;
  selfTradePreventionMode?: SpotStpMode;
  pegPriceType?: 'PRIMARY_PEG' | 'MARKET_PEG';
  pegOffsetValue?: number;
  pegOffsetType?: 'PRICE_LEVEL';
  /** BUY only: max quote notional the order may consume. */
  quoteNotionalLimit?: string;
  recvWindow?: number;
}

export interface SpotCancelReplaceParams extends Omit<SpotNewOrderParams, 'side' | 'type'> {
  side: BinanceSide;
  type: SpotOrderType;
  cancelReplaceMode: 'STOP_ON_FAILURE' | 'ALLOW_FAILURE';
  cancelNewClientOrderId?: string;
  cancelOrigClientOrderId?: string;
  cancelOrderId?: number;
  cancelRestrictions?: 'ONLY_NEW' | 'ONLY_PARTIALLY_FILLED';
  orderRateLimitExceededMode?: 'DO_NOTHING' | 'CANCEL_ONLY';
}

export interface SpotSorOrderParams {
  symbol: string;
  side: BinanceSide;
  /** LIMIT or MARKET */
  type: 'LIMIT' | 'MARKET';
  timeInForce?: SpotTif;
  quantity: string;
  price?: string;
  newClientOrderId?: string;
  strategyId?: number;
  strategyType?: number;
  icebergQty?: string;
  newOrderRespType?: SpotRespType;
  selfTradePreventionMode?: SpotStpMode;
  recvWindow?: number;
}

/** Untyped order-list params (any native field). Prefer the typed `Spot*ListParams` below. */
export type SpotOrderListParams = BinanceParams & { symbol: string };

/** Fields a leg of an order list can carry; legs prefix them (`aboveType`, `workingPrice`, `pendingBelowStopPrice`, …). */
interface LegFields {
  Type: SpotOrderType;
  Side: BinanceSide;
  Quantity: string;
  ClientOrderId: string;
  Price: string;
  StopPrice: string;
  TrailingDelta: number;
  IcebergQty: string;
  TimeInForce: SpotTif;
  StrategyId: number;
  /** ≥ 1000000 */
  StrategyType: number;
  PegPriceType: 'PRIMARY_PEG' | 'MARKET_PEG';
  PegOffsetType: 'PRICE_LEVEL';
  PegOffsetValue: number;
  /** BUY legs only. */
  QuoteNotionalLimit: string;
}
type LegOpt<P extends string, K extends keyof LegFields> = { [F in K as `${P}${F}`]?: LegFields[F] };
type LegReq<P extends string, K extends keyof LegFields> = { [F in K as `${P}${F}`]: LegFields[F] };
type LegCommon = 'ClientOrderId' | 'Price' | 'StopPrice' | 'TrailingDelta' | 'IcebergQty' | 'TimeInForce' | 'StrategyId' | 'StrategyType' | 'PegPriceType' | 'PegOffsetType' | 'PegOffsetValue';
type WorkingLeg = LegReq<'working', 'Type' | 'Side' | 'Price' | 'Quantity'> &
  LegOpt<'working', 'ClientOrderId' | 'IcebergQty' | 'TimeInForce' | 'StrategyId' | 'StrategyType' | 'PegPriceType' | 'PegOffsetType' | 'PegOffsetValue' | 'QuoteNotionalLimit'> & { workingType: 'LIMIT' | 'LIMIT_MAKER' };
interface ListCommon {
  symbol: string;
  listClientOrderId?: string;
  newOrderRespType?: SpotRespType;
  selfTradePreventionMode?: SpotStpMode;
  recvWindow?: number;
}

/** POST /api/v3/orderList/oco — above/below legs (rest-api.md "New Order list - OCO"). */
export type SpotOcoListParams = ListCommon & { side: BinanceSide; quantity: string } &
  LegReq<'above', 'Type'> & LegOpt<'above', LegCommon | 'QuoteNotionalLimit'> &
  LegReq<'below', 'Type'> & LegOpt<'below', LegCommon | 'QuoteNotionalLimit'>;
/** POST /api/v3/orderList/oto */
export type SpotOtoListParams = ListCommon & WorkingLeg & LegReq<'pending', 'Type' | 'Side' | 'Quantity'> & LegOpt<'pending', LegCommon | 'QuoteNotionalLimit'>;
/** POST /api/v3/orderList/otoco */
export type SpotOtocoListParams = ListCommon & WorkingLeg & LegReq<'pending', 'Side' | 'Quantity'> &
  LegReq<'pendingAbove', 'Type'> & LegOpt<'pendingAbove', LegCommon | 'QuoteNotionalLimit'> & LegOpt<'pendingBelow', 'Type' | LegCommon | 'QuoteNotionalLimit'>;
/** POST /api/v3/orderList/opo — pending quantity follows the working fill (no pendingQuantity). */
export type SpotOpoListParams = ListCommon & WorkingLeg & LegReq<'pending', 'Type' | 'Side'> & LegOpt<'pending', LegCommon>;
/** POST /api/v3/orderList/opoco — no pending quote-notional limits in the docs. */
export type SpotOpocoListParams = ListCommon & WorkingLeg & LegReq<'pending', 'Side'> &
  LegReq<'pendingAbove', 'Type'> & LegOpt<'pendingAbove', LegCommon> & LegOpt<'pendingBelow', 'Type' | LegCommon>;
/** POST /api/v3/order/oco (deprecated) */
export interface SpotLegacyOcoParams extends ListCommon {
  side: BinanceSide;
  quantity: string;
  price: string;
  stopPrice: string;
  limitClientOrderId?: string;
  limitStrategyId?: number;
  limitStrategyType?: number;
  limitIcebergQty?: string;
  trailingDelta?: number;
  stopClientOrderId?: string;
  stopStrategyId?: number;
  stopStrategyType?: number;
  stopLimitPrice?: string;
  stopIcebergQty?: string;
  stopLimitTimeInForce?: SpotTif;
}

type SymbolsQuery = { symbol?: string; symbols?: string[]; symbolStatus?: SpotSymbolStatus };
type KlineQuery = { symbol: string; interval: string; startTime?: number; endTime?: number; timeZone?: string; limit?: number };

export class BinanceSpotClient extends BinanceRestBase {
  /** `timeUnit: 'MICROSECOND'` sends `X-MBX-TIME-UNIT` so timestamps in responses are in µs. */
  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions & { timeUnit?: 'MILLISECOND' | 'MICROSECOND' } = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
    this.timeUnit = opts.timeUnit;
  }
  private readonly timeUnit?: string;

  protected override extraHeaders(): Record<string, string> {
    return this.timeUnit ? { 'X-MBX-TIME-UNIT': this.timeUnit } : {};
  }

  // ─── General ────────────────────────────────────────────────────────────

  /** GET /api/v3/ping — weight 1 */
  ping() {
    return this.publicGet('/api/v3/ping');
  }

  /** GET /api/v3/time — weight 1 */
  time() {
    return this.publicGet<{ serverTime: number }>('/api/v3/time');
  }

  /** GET /api/v3/exchangeInfo — weight 20. `permissions` may be one value or an array. */
  exchangeInfo(params: { symbol?: string; symbols?: string[]; permissions?: string | string[]; showPermissionSets?: boolean; symbolStatus?: SpotSymbolStatus } = {}) {
    return this.publicGet('/api/v3/exchangeInfo', params);
  }

  /** GET /api/v3/executionRules — weight 2 per symbol (max 40), 40 without symbols. */
  executionRules(params: SymbolsQuery = {}) {
    return this.publicGet('/api/v3/executionRules', params);
  }

  // ─── Market data ───────────────────────────────────────────────────────

  /** GET /api/v3/depth — weight 5 (≤100) / 25 (≤500) / 50 (≤1000) / 250 (≤5000) / 500 (≤7500). */
  depth(params: { symbol: string; limit?: number; symbolStatus?: SpotSymbolStatus }) {
    return this.publicGet('/api/v3/depth', params);
  }

  /** GET /api/v3/trades — weight 25 */
  trades(params: { symbol: string; limit?: number }) {
    return this.publicGet('/api/v3/trades', params);
  }

  /** GET /api/v3/historicalTrades — weight 25 */
  historicalTrades(params: { symbol: string; limit?: number; fromId?: number }) {
    return this.publicGet('/api/v3/historicalTrades', params);
  }

  /** GET /api/v3/historicalBlockTrades — weight 25. MARKET_DATA: API key sent when configured. */
  historicalBlockTrades(params: { symbol: string; fromId: number; limit?: number }) {
    return this.marketData('/api/v3/historicalBlockTrades', params);
  }

  /** GET /api/v3/aggTrades — weight 4 */
  aggTrades(params: { symbol: string; fromId?: number; startTime?: number; endTime?: number; limit?: number }) {
    return this.publicGet('/api/v3/aggTrades', params);
  }

  /** GET /api/v3/klines — weight 2 */
  klines(params: KlineQuery) {
    return this.publicGet('/api/v3/klines', params);
  }

  /** GET /api/v3/uiKlines — weight 2 */
  uiKlines(params: KlineQuery) {
    return this.publicGet('/api/v3/uiKlines', params);
  }

  /** GET /api/v3/avgPrice — weight 2 */
  avgPrice(params: { symbol: string }) {
    return this.publicGet('/api/v3/avgPrice', params);
  }

  /** GET /api/v3/ticker/24hr — weight 2 (1 symbol) … 80 (all symbols). */
  ticker24hr(params: SymbolsQuery & { type?: 'FULL' | 'MINI' } = {}) {
    return this.publicGet('/api/v3/ticker/24hr', params);
  }

  /** GET /api/v3/ticker/tradingDay — weight 4 per symbol (max 200). */
  tickerTradingDay(params: SymbolsQuery & { timeZone?: string; type?: 'FULL' | 'MINI' }) {
    return this.publicGet('/api/v3/ticker/tradingDay', params);
  }

  /** GET /api/v3/ticker/price — weight 2 (1 symbol) / 4. */
  tickerPrice(params: SymbolsQuery = {}) {
    return this.publicGet('/api/v3/ticker/price', params);
  }

  /** GET /api/v3/ticker/bookTicker — weight 2 (1 symbol) / 4. */
  tickerBookTicker(params: SymbolsQuery = {}) {
    return this.publicGet('/api/v3/ticker/bookTicker', params);
  }

  /** GET /api/v3/ticker — rolling window stats; weight 4 per symbol (max 200). `windowSize` 1m…59m, 1h…23h, 1d…7d. */
  ticker(params: SymbolsQuery & { windowSize?: string; type?: 'FULL' | 'MINI' }) {
    return this.publicGet('/api/v3/ticker', params);
  }

  /** GET /api/v3/referencePrice — weight 2 */
  referencePrice(params: { symbol: string }) {
    return this.publicGet('/api/v3/referencePrice', params);
  }

  /** GET /api/v3/referencePrice/calculation — weight 2 */
  referencePriceCalculation(params: { symbol: string; symbolStatus?: SpotSymbolStatus }) {
    return this.publicGet('/api/v3/referencePrice/calculation', params);
  }

  // ─── Trading (TRADE) ────────────────────────────────────────────────────

  /** POST /api/v3/order — weight 1 (+1 unfilled order count). */
  newOrder(params: SpotNewOrderParams) {
    return this.signed('POST', '/api/v3/order', params as unknown as BinanceParams);
  }

  /** POST /api/v3/order/test — weight 1, 20 with computeCommissionRates. Validates without sending to the engine. */
  testNewOrder(params: SpotNewOrderParams & { computeCommissionRates?: boolean }) {
    return this.signed('POST', '/api/v3/order/test', params as unknown as BinanceParams);
  }

  /** DELETE /api/v3/order — weight 1. Either orderId or origClientOrderId. */
  cancelOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string; newClientOrderId?: string; cancelRestrictions?: 'ONLY_NEW' | 'ONLY_PARTIALLY_FILLED'; recvWindow?: number }) {
    return this.signed('DELETE', '/api/v3/order', params);
  }

  /** DELETE /api/v3/openOrders — weight 1. Cancels all open orders (incl. order lists) on a symbol. */
  cancelAllOpenOrders(params: { symbol: string; recvWindow?: number }) {
    return this.signed('DELETE', '/api/v3/openOrders', params);
  }

  /** POST /api/v3/order/cancelReplace — weight 1. HTTP 409 = partial success (details in the error `data`). */
  cancelReplace(params: SpotCancelReplaceParams) {
    return this.signed('POST', '/api/v3/order/cancelReplace', params as unknown as BinanceParams);
  }

  /** PUT /api/v3/order/amend/keepPriority — weight 4. Reduce quantity keeping queue priority. */
  amendKeepPriority(params: { symbol: string; orderId?: number; origClientOrderId?: string; newClientOrderId?: string; newQty: string; recvWindow?: number }) {
    return this.signed('PUT', '/api/v3/order/amend/keepPriority', params);
  }

  /** POST /api/v3/order/oco — weight 1. Deprecated by Binance in favour of `orderListOco`. */
  newOcoLegacy(params: SpotLegacyOcoParams) {
    return this.signed('POST', '/api/v3/order/oco', params as unknown as BinanceParams);
  }

  /** POST /api/v3/orderList/oco — weight 1. Fields: side, quantity, above*, below* (aboveType, belowType required). */
  orderListOco(params: SpotOcoListParams) {
    return this.signed('POST', '/api/v3/orderList/oco', params as unknown as BinanceParams);
  }

  /** POST /api/v3/orderList/oto — weight 1. Fields: working* (type/side/price/quantity) + pending* (type/side/quantity). */
  orderListOto(params: SpotOtoListParams) {
    return this.signed('POST', '/api/v3/orderList/oto', params as unknown as BinanceParams);
  }

  /** POST /api/v3/orderList/otoco — weight 1. working* + pendingSide/pendingQuantity + pendingAbove* / pendingBelow*. */
  orderListOtoco(params: SpotOtocoListParams) {
    return this.signed('POST', '/api/v3/orderList/otoco', params as unknown as BinanceParams);
  }

  /** POST /api/v3/orderList/opo — weight 1. Like OTO; pending quantity follows the working fill. */
  orderListOpo(params: SpotOpoListParams) {
    return this.signed('POST', '/api/v3/orderList/opo', params as unknown as BinanceParams);
  }

  /** POST /api/v3/orderList/opoco — weight 1. Like OTOCO; pending quantity follows the working fill. */
  orderListOpoco(params: SpotOpocoListParams) {
    return this.signed('POST', '/api/v3/orderList/opoco', params as unknown as BinanceParams);
  }

  /** DELETE /api/v3/orderList — weight 1. Either orderListId or listClientOrderId. */
  cancelOrderList(params: { symbol: string; orderListId?: number; listClientOrderId?: string; newClientOrderId?: string; recvWindow?: number }) {
    return this.signed('DELETE', '/api/v3/orderList', params);
  }

  /** POST /api/v3/sor/order — weight 1. Smart Order Routing (LIMIT/MARKET). */
  newSorOrder(params: SpotSorOrderParams) {
    return this.signed('POST', '/api/v3/sor/order', params as unknown as BinanceParams);
  }

  /** POST /api/v3/sor/order/test — weight 1, 20 with computeCommissionRates. */
  testNewSorOrder(params: SpotSorOrderParams & { computeCommissionRates?: boolean }) {
    return this.signed('POST', '/api/v3/sor/order/test', params as unknown as BinanceParams);
  }

  // ─── Account (USER_DATA) ───────────────────────────────────────────────

  /** GET /api/v3/account — weight 20 */
  account(params: { omitZeroBalances?: boolean; recvWindow?: number } = {}) {
    return this.signed('GET', '/api/v3/account', params);
  }

  /** GET /api/v3/order — weight 4 */
  getOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/order', params);
  }

  /** GET /api/v3/openOrders — weight 6 (symbol) / 80 (all). */
  openOrders(params: { symbol?: string; recvWindow?: number } = {}) {
    return this.signed('GET', '/api/v3/openOrders', params);
  }

  /** GET /api/v3/allOrders — weight 20 */
  allOrders(params: { symbol: string; orderId?: number; startTime?: number; endTime?: number; limit?: number; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/allOrders', params);
  }

  /** GET /api/v3/orderList — weight 4. Either orderListId or origClientOrderId (= listClientOrderId). */
  getOrderList(params: { orderListId?: number; origClientOrderId?: string; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/orderList', params);
  }

  /** GET /api/v3/allOrderList — weight 20 */
  allOrderLists(params: { fromId?: number; startTime?: number; endTime?: number; limit?: number; recvWindow?: number } = {}) {
    return this.signed('GET', '/api/v3/allOrderList', params);
  }

  /** GET /api/v3/openOrderList — weight 6 */
  openOrderLists(params: { recvWindow?: number } = {}) {
    return this.signed('GET', '/api/v3/openOrderList', params);
  }

  /** GET /api/v3/myTrades — weight 20 (5 with orderId). */
  myTrades(params: { symbol: string; orderId?: number; startTime?: number; endTime?: number; fromId?: number; limit?: number; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/myTrades', params);
  }

  /** GET /api/v3/rateLimit/order — weight 40. Unfilled order count per interval. */
  rateLimitOrder(params: { recvWindow?: number } = {}) {
    return this.signed('GET', '/api/v3/rateLimit/order', params);
  }

  /** GET /api/v3/myPreventedMatches — weight 2–20. Needs preventedMatchId, orderId or fromPreventedMatchId. */
  myPreventedMatches(params: { symbol: string; preventedMatchId?: number; orderId?: number; fromPreventedMatchId?: number; limit?: number; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/myPreventedMatches', params);
  }

  /** GET /api/v3/myAllocations — weight 20. SOR allocations. */
  myAllocations(params: { symbol: string; startTime?: number; endTime?: number; fromAllocationId?: number; limit?: number; orderId?: number; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/myAllocations', params);
  }

  /** GET /api/v3/account/commission — weight 20 */
  commission(params: { symbol: string; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/account/commission', params);
  }

  /** GET /api/v3/order/amendments — weight 4 */
  orderAmendments(params: { symbol: string; orderId: number; fromExecutionId?: number; limit?: number; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/order/amendments', params);
  }

  /** GET /api/v3/myFilters — weight 40. Filters relevant to the account on a symbol. */
  myFilters(params: { symbol: string; recvWindow?: number }) {
    return this.signed('GET', '/api/v3/myFilters', params);
  }
}
