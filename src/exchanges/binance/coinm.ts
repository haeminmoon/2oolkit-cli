import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';
import type { BinanceSide } from './constants';
import type { BoolString, FuturesStpMode, PositionSide, PriceMatch } from './futures';
import type { BinanceParams } from './signing';

/**
 * Binance COIN-M Futures REST API (`/dapi`, `/futures/data` on dapi.binance.com).
 * https://developers.binance.com/docs/derivatives/coin-margined-futures
 *
 * CM-UM integration (effective 2026-06-30): position mode / STP / rate limits shared with USDⓈ-M;
 * `PUT /dapi/v1/order` and `/batchOrders` need both price and quantity; stop-type orders move to
 * `/dapi/v1/algoOrder` (added 2026-11-27) and will be rejected by `POST /dapi/v1/order` after an
 * announced date (-4120).
 */

export type CmTif = 'GTC' | 'IOC' | 'FOK' | 'GTX';

export interface CmNewOrderParams {
  symbol: string;
  side: BinanceSide;
  type: 'LIMIT' | 'MARKET' | 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  positionSide?: PositionSide;
  timeInForce?: CmTif;
  reduceOnly?: BoolString;
  /** Contracts. */
  quantity?: string;
  price?: string;
  newClientOrderId?: string;
  stopPrice?: string;
  closePosition?: BoolString;
  activationPrice?: string;
  callbackRate?: string;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  priceProtect?: BoolString;
  newOrderRespType?: 'ACK' | 'RESULT';
  priceMatch?: PriceMatch;
  selfTradePreventionMode?: FuturesStpMode;
  recvWindow?: number;
}

export interface CmAlgoOrderParams {
  algoType: 'CONDITIONAL';
  symbol: string;
  side: BinanceSide;
  type: 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  positionSide?: PositionSide;
  timeInForce?: CmTif;
  quantity?: string;
  price?: string;
  triggerPrice?: string;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  priceMatch?: PriceMatch;
  closePosition?: BoolString;
  priceProtect?: BoolString;
  reduceOnly?: BoolString;
  activatePrice?: string;
  callbackRate?: string;
  clientAlgoId?: string;
  newOrderRespType?: 'ACK' | 'RESULT';
  selfTradePreventionMode?: FuturesStpMode;
  recvWindow?: number;
}

export interface CmModifyOrderParams {
  symbol: string;
  side: BinanceSide;
  orderId?: number;
  origClientOrderId?: string;
  quantity: string;
  price?: string;
  priceMatch?: PriceMatch;
  modifyId?: number;
  recvWindow?: number;
}

type Range = { startTime?: number; endTime?: number; limit?: number };
type Recv = { recvWindow?: number };
type Kline = { interval: string; startTime?: number; endTime?: number; limit?: number };
type Period = { period: string; limit?: number; startTime?: number; endTime?: number };

export class BinanceCoinmClient extends BinanceRestBase {
  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.cmRest, '/dapi/v1/time');
  }

  // ─── Market data ───────────────────────────────────────────────────────

  /** GET /dapi/v1/ping — weight 1 */
  ping() {
    return this.publicGet('/dapi/v1/ping');
  }

  /** GET /dapi/v1/time — weight 1 */
  time() {
    return this.publicGet<{ serverTime: number }>('/dapi/v1/time');
  }

  /** GET /dapi/v1/exchangeInfo — weight 1 */
  exchangeInfo() {
    return this.publicGet('/dapi/v1/exchangeInfo');
  }

  /** GET /dapi/v1/depth — weight 2/5/10/20 by limit (5,10,20,50,100,500,1000). */
  depth(params: { symbol: string; limit?: number }) {
    return this.publicGet('/dapi/v1/depth', params);
  }

  /** GET /dapi/v1/trades — weight 5 */
  trades(params: { symbol: string; limit?: number }) {
    return this.publicGet('/dapi/v1/trades', params);
  }

  /** GET /dapi/v1/historicalTrades — weight 200. MARKET_DATA: API key header required. */
  historicalTrades(params: { symbol: string; limit?: number; fromId?: number }) {
    return this.keyed('GET', '/dapi/v1/historicalTrades', params);
  }

  /** GET /dapi/v1/aggTrades — weight 20 */
  aggTrades(params: { symbol: string; fromId?: number } & Range) {
    return this.publicGet('/dapi/v1/aggTrades', params);
  }

  /** GET /dapi/v1/klines — weight by limit. Accepts CM and UM symbols. */
  klines(params: { symbol: string } & Kline) {
    return this.publicGet('/dapi/v1/klines', params);
  }

  /** GET /dapi/v1/continuousKlines — contractType PERPETUAL|CURRENT_QUARTER|NEXT_QUARTER. */
  continuousKlines(params: { pair: string; contractType: string } & Kline) {
    return this.publicGet('/dapi/v1/continuousKlines', params);
  }

  /** GET /dapi/v1/indexPriceKlines */
  indexPriceKlines(params: { pair: string } & Kline) {
    return this.publicGet('/dapi/v1/indexPriceKlines', params);
  }

  /** GET /dapi/v1/markPriceKlines */
  markPriceKlines(params: { symbol: string } & Kline) {
    return this.publicGet('/dapi/v1/markPriceKlines', params);
  }

  /** GET /dapi/v1/premiumIndexKlines */
  premiumIndexKlines(params: { symbol: string } & Kline) {
    return this.publicGet('/dapi/v1/premiumIndexKlines', params);
  }

  /** GET /dapi/v1/premiumIndex — index price and mark price (+funding for perpetuals). Weight 10. */
  markPrice(params: { symbol?: string; pair?: string } = {}) {
    return this.publicGet('/dapi/v1/premiumIndex', params);
  }

  /** GET /dapi/v1/fundingRate — perpetual funding rate history. Weight 1. */
  fundingRate(params: { symbol: string } & Range) {
    return this.publicGet('/dapi/v1/fundingRate', params);
  }

  /** GET /dapi/v1/fundingInfo — adjusted funding cap/floor/interval. */
  fundingInfo() {
    return this.publicGet('/dapi/v1/fundingInfo');
  }

  /** GET /dapi/v1/ticker/24hr — weight 1 (symbol) / 40. */
  ticker24hr(params: { symbol?: string; pair?: string } = {}) {
    return this.publicGet('/dapi/v1/ticker/24hr', params);
  }

  /** GET /dapi/v1/ticker/price — weight 1 / 2. */
  tickerPrice(params: { symbol?: string; pair?: string } = {}) {
    return this.publicGet('/dapi/v1/ticker/price', params);
  }

  /** GET /dapi/v1/ticker/bookTicker — weight 2 / 5. */
  bookTicker(params: { symbol?: string; pair?: string } = {}) {
    return this.publicGet('/dapi/v1/ticker/bookTicker', params);
  }

  /** GET /dapi/v1/openInterest — weight 1 */
  openInterest(params: { symbol: string }) {
    return this.publicGet('/dapi/v1/openInterest', params);
  }

  /** GET /futures/data/openInterestHist — contractType optional (aggregated when omitted). */
  openInterestHist(params: { pair: string; contractType?: string } & Period) {
    return this.publicGet('/futures/data/openInterestHist', params);
  }

  /** GET /futures/data/topLongShortAccountRatio — `pair` (renamed from symbol 2026-08-14). */
  topLongShortAccountRatio(params: { pair: string; contractType?: string } & Period) {
    return this.publicGet('/futures/data/topLongShortAccountRatio', params);
  }

  /** GET /futures/data/topLongShortPositionRatio */
  topLongShortPositionRatio(params: { pair: string; contractType?: string } & Period) {
    return this.publicGet('/futures/data/topLongShortPositionRatio', params);
  }

  /** GET /futures/data/globalLongShortAccountRatio */
  globalLongShortAccountRatio(params: { pair: string; contractType?: string } & Period) {
    return this.publicGet('/futures/data/globalLongShortAccountRatio', params);
  }

  /** GET /futures/data/takerBuySellVol — contractType ALL|PERPETUAL|CURRENT_QUARTER|NEXT_QUARTER. */
  takerBuySellVolume(params: { pair: string; contractType: string } & Period) {
    return this.publicGet('/futures/data/takerBuySellVol', params);
  }

  /** GET /futures/data/basis */
  basis(params: { pair: string; contractType: string } & Period) {
    return this.publicGet('/futures/data/basis', params);
  }

  /** GET /dapi/v1/constituents — index constituents. Weight 1. */
  constituents(params: { symbol: string }) {
    return this.publicGet('/dapi/v1/constituents', params);
  }

  // ─── Account ───────────────────────────────────────────────────────────

  /** GET /dapi/v1/account — weight 5 */
  account(params: Recv = {}) {
    return this.signed('GET', '/dapi/v1/account', params);
  }

  /** GET /dapi/v1/balance — weight 1 */
  balance(params: Recv = {}) {
    return this.signed('GET', '/dapi/v1/balance', params);
  }

  /** GET /dapi/v1/positionSide/dual — weight 30 */
  getPositionMode(params: Recv = {}) {
    return this.signed('GET', '/dapi/v1/positionSide/dual', params);
  }

  /** POST /dapi/v1/positionSide/dual — must match UM; flips both. Weight 1. */
  setPositionMode(params: { dualSidePosition: BoolString } & Recv) {
    return this.signed('POST', '/dapi/v1/positionSide/dual', params);
  }

  /** GET /dapi/v1/income — weight 20 */
  income(params: { symbol?: string; incomeType?: string } & Range & Recv = {}) {
    return this.signed('GET', '/dapi/v1/income', params);
  }

  /** GET /dapi/v2/leverageBracket — brackets per symbol. Weight 1 (symbol) / 2. */
  leverageBracket(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/dapi/v2/leverageBracket', params);
  }

  /** GET /dapi/v1/leverageBracket — brackets per pair. Weight 1. */
  leverageBracketPair(params: { pair?: string } & Recv = {}) {
    return this.signed('GET', '/dapi/v1/leverageBracket', params);
  }

  /** GET /dapi/v1/commissionRate — weight 20 */
  commissionRate(params: { symbol: string } & Recv) {
    return this.signed('GET', '/dapi/v1/commissionRate', params);
  }

  /** GET /dapi/v1/income/asyn — weight 1000 (100/month shared UM+CM). */
  incomeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/dapi/v1/income/asyn', params);
  }

  /** GET /dapi/v1/income/asyn/id — weight 5 */
  incomeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/dapi/v1/income/asyn/id', params);
  }

  /** GET /dapi/v1/order/asyn — weight 1000 */
  orderDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/dapi/v1/order/asyn', params);
  }

  /** GET /dapi/v1/order/asyn/id — weight 5 */
  orderDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/dapi/v1/order/asyn/id', params);
  }

  /** GET /dapi/v1/trade/asyn — weight 1000 */
  tradeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/dapi/v1/trade/asyn', params);
  }

  /** GET /dapi/v1/trade/asyn/id — weight 5 */
  tradeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/dapi/v1/trade/asyn/id', params);
  }

  // ─── Trade ─────────────────────────────────────────────────────────────

  /** POST /dapi/v1/order — order rate 1/1min. Stop types still documented here but moving to algoOrder. */
  newOrder(params: CmNewOrderParams) {
    return this.signed('POST', '/dapi/v1/order', params as unknown as BinanceParams);
  }

  /** POST /dapi/v1/batchOrders — max 5. Weight 5. */
  batchOrders(params: { batchOrders: Array<Omit<CmNewOrderParams, 'recvWindow'>> } & Recv) {
    return this.signed('POST', '/dapi/v1/batchOrders', params);
  }

  /** PUT /dapi/v1/order — price and quantity both required after the CM migration. */
  modifyOrder(params: CmModifyOrderParams) {
    return this.signed('PUT', '/dapi/v1/order', params as unknown as BinanceParams);
  }

  /** PUT /dapi/v1/batchOrders — max 5. Weight 5. */
  modifyBatchOrders(params: { batchOrders: Array<Omit<CmModifyOrderParams, 'recvWindow'>> } & Recv) {
    return this.signed('PUT', '/dapi/v1/batchOrders', params);
  }

  /** GET /dapi/v1/orderAmendment — weight 1 */
  orderAmendment(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Range & Recv) {
    return this.signed('GET', '/dapi/v1/orderAmendment', params);
  }

  /** DELETE /dapi/v1/order — weight 1 */
  cancelOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/dapi/v1/order', params);
  }

  /** DELETE /dapi/v1/batchOrders — max 10 ids. Weight 1. */
  cancelBatchOrders(params: { symbol: string; orderIdList?: number[]; origClientOrderIdList?: string[] } & Recv) {
    return this.signed('DELETE', '/dapi/v1/batchOrders', params);
  }

  /** DELETE /dapi/v1/allOpenOrders — weight 1 */
  cancelAllOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/dapi/v1/allOpenOrders', params);
  }

  /** POST /dapi/v1/countdownCancelAll — weight 10 */
  countdownCancelAll(params: { symbol: string; countdownTime: number } & Recv) {
    return this.signed('POST', '/dapi/v1/countdownCancelAll', params);
  }

  /** GET /dapi/v1/order — weight 1 */
  getOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/dapi/v1/order', params);
  }

  /** GET /dapi/v1/openOrder — weight 1 */
  getOpenOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/dapi/v1/openOrder', params);
  }

  /** GET /dapi/v1/openOrders — weight 1 (symbol) / 40. */
  openOrders(params: { symbol?: string; pair?: string } & Recv = {}) {
    return this.signed('GET', '/dapi/v1/openOrders', params);
  }

  /** GET /dapi/v1/allOrders — weight 5. Either symbol or pair. */
  allOrders(params: { symbol?: string; pair?: string; orderId?: number } & Range & Recv) {
    return this.signed('GET', '/dapi/v1/allOrders', params);
  }

  /** GET /dapi/v1/userTrades — weight 5. Either symbol or pair. */
  userTrades(params: { symbol?: string; pair?: string; orderId?: string; fromId?: number } & Range & Recv) {
    return this.signed('GET', '/dapi/v1/userTrades', params);
  }

  /** GET /dapi/v1/forceOrders — weight 20 (symbol) / 50. */
  forceOrders(params: { symbol?: string; autoCloseType?: 'LIQUIDATION' | 'ADL' } & Range & Recv = {}) {
    return this.signed('GET', '/dapi/v1/forceOrders', params);
  }

  // Algo (conditional) orders — added 2026-11-27

  /** POST /dapi/v1/algoOrder */
  newAlgoOrder(params: CmAlgoOrderParams) {
    return this.signed('POST', '/dapi/v1/algoOrder', params as unknown as BinanceParams);
  }

  /** DELETE /dapi/v1/algoOrder — either algoId or clientAlgoId. */
  cancelAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv) {
    return this.signed('DELETE', '/dapi/v1/algoOrder', params);
  }

  /** DELETE /dapi/v1/algoOpenOrders */
  cancelAllAlgoOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/dapi/v1/algoOpenOrders', params);
  }

  /** GET /dapi/v1/algoOrder */
  getAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv) {
    return this.signed('GET', '/dapi/v1/algoOrder', params);
  }

  /** GET /dapi/v1/openAlgoOrders — weight 1 (symbol) / 40. */
  openAlgoOrders(params: { algoType?: string; symbol?: string; algoId?: number } & Recv = {}) {
    return this.signed('GET', '/dapi/v1/openAlgoOrders', params);
  }

  /** GET /dapi/v1/allAlgoOrders — weight 5 */
  allAlgoOrders(params: { symbol: string; algoId?: number } & Range & Recv) {
    return this.signed('GET', '/dapi/v1/allAlgoOrders', params);
  }

  // ─── Positions & margin ────────────────────────────────────────────────

  /** GET /dapi/v1/positionRisk — weight 1 */
  positionRisk(params: { marginAsset?: string; pair?: string } & Recv = {}) {
    return this.signed('GET', '/dapi/v1/positionRisk', params);
  }

  /** POST /dapi/v1/leverage — 1–125. Weight 1. */
  setLeverage(params: { symbol: string; leverage: number } & Recv) {
    return this.signed('POST', '/dapi/v1/leverage', params);
  }

  /** POST /dapi/v1/marginType — weight 1 */
  setMarginType(params: { symbol: string; marginType: 'ISOLATED' | 'CROSSED' } & Recv) {
    return this.signed('POST', '/dapi/v1/marginType', params);
  }

  /** POST /dapi/v1/positionMargin — isolated only; type 1 = add, 2 = reduce. */
  modifyPositionMargin(params: { symbol: string; amount: string; type: 1 | 2; positionSide?: PositionSide } & Recv) {
    return this.signed('POST', '/dapi/v1/positionMargin', params);
  }

  /** GET /dapi/v1/positionMargin/history — weight 1 */
  positionMarginHistory(params: { symbol: string; type?: 1 | 2 } & Range & Recv) {
    return this.signed('GET', '/dapi/v1/positionMargin/history', params);
  }

  /** GET /dapi/v1/adlQuantile — weight 5 */
  adlQuantile(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/dapi/v1/adlQuantile', params);
  }

  // ─── User data stream (USER_STREAM) ────────────────────────────────────

  /** POST /dapi/v1/listenKey */
  createListenKey() {
    return this.keyed<{ listenKey: string }>('POST', '/dapi/v1/listenKey');
  }

  /** PUT /dapi/v1/listenKey */
  keepaliveListenKey() {
    return this.keyed('PUT', '/dapi/v1/listenKey');
  }

  /** DELETE /dapi/v1/listenKey */
  closeListenKey() {
    return this.keyed('DELETE', '/dapi/v1/listenKey');
  }
}
