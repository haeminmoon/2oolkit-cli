import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';
import type { BinanceSide } from './constants';
import type { BinanceParams } from './signing';

/**
 * Binance USDⓈ-M Futures REST API (`/fapi`, `/futures/data`).
 * https://developers.binance.com/docs/derivatives/usds-margined-futures
 *
 * Notes from the current docs:
 * - Since 2025-12-09 STOP / STOP_MARKET / TAKE_PROFIT / TAKE_PROFIT_MARKET / TRAILING_STOP_MARKET orders are
 *   rejected by `POST /fapi/v1/order` and `/batchOrders` (-4120) and must use `newAlgoOrder` (`/fapi/v1/algoOrder`).
 * - After the CM-UM integration (2026-06-30) UM and CM share position mode, STP setting and rate-limit pools.
 * - Order placement / modify / cancel responses no longer carry `avgPrice` / `cumQuote`.
 */

export type UmTif = 'GTC' | 'IOC' | 'FOK' | 'GTX' | 'GTD' | 'RPI';
export type PositionSide = 'BOTH' | 'LONG' | 'SHORT';
export type PriceMatch = 'OPPONENT' | 'OPPONENT_5' | 'OPPONENT_10' | 'OPPONENT_20' | 'QUEUE' | 'QUEUE_5' | 'QUEUE_10' | 'QUEUE_20';
export type FuturesStpMode = 'EXPIRE_TAKER' | 'EXPIRE_BOTH' | 'EXPIRE_MAKER';
export type BoolString = 'true' | 'false';

export interface UmNewOrderParams {
  symbol: string;
  side: BinanceSide;
  /** LIMIT | MARKET (stop types → newAlgoOrder). */
  type: 'LIMIT' | 'MARKET';
  positionSide?: PositionSide;
  timeInForce?: UmTif;
  /** Not in Hedge Mode. */
  reduceOnly?: BoolString;
  quantity?: string;
  price?: string;
  newClientOrderId?: string;
  newOrderRespType?: 'ACK' | 'RESULT';
  priceMatch?: PriceMatch;
  selfTradePreventionMode?: FuturesStpMode;
  /** For timeInForce GTD (second precision). */
  goodTillDate?: number;
  recvWindow?: number;
}

/** `POST /fapi/v1/order/test` still documents the conditional fields. */
export interface UmTestOrderParams extends Omit<UmNewOrderParams, 'type'> {
  type: 'LIMIT' | 'MARKET' | 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  stopPrice?: string;
  closePosition?: BoolString;
  activationPrice?: string;
  callbackRate?: string;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  priceProtect?: BoolString;
}

export interface UmAlgoOrderParams {
  /** Only CONDITIONAL is documented. */
  algoType: 'CONDITIONAL';
  symbol: string;
  side: BinanceSide;
  type: 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  positionSide?: PositionSide;
  timeInForce?: UmTif;
  quantity?: string;
  price?: string;
  triggerPrice?: string;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  priceMatch?: PriceMatch;
  closePosition?: BoolString;
  priceProtect?: BoolString;
  reduceOnly?: BoolString;
  /** TRAILING_STOP_MARKET activation price. */
  activatePrice?: string;
  /** TRAILING_STOP_MARKET callback rate (%), max 20. */
  callbackRate?: string;
  clientAlgoId?: string;
  newOrderRespType?: 'ACK' | 'RESULT';
  selfTradePreventionMode?: FuturesStpMode;
  goodTillDate?: number;
  recvWindow?: number;
}

export interface UmModifyOrderParams {
  symbol: string;
  side: BinanceSide;
  orderId?: number;
  origClientOrderId?: string;
  /** quantity and price are both required. */
  quantity: string;
  price?: string;
  priceMatch?: PriceMatch;
  modifyId?: number;
  reduceOnly?: BoolString;
  recvWindow?: number;
}

type Range = { startTime?: number; endTime?: number; limit?: number };
type Recv = { recvWindow?: number };
type Kline = { interval: string; startTime?: number; endTime?: number; limit?: number };
type Period = { period: string; limit?: number; startTime?: number; endTime?: number };

export class BinanceFuturesClient extends BinanceRestBase {
  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.umRest, '/fapi/v1/time');
  }

  // ─── Market data ───────────────────────────────────────────────────────

  /** GET /fapi/v1/ping — weight 1 */
  ping() {
    return this.publicGet('/fapi/v1/ping');
  }

  /** GET /fapi/v1/time — weight 1 */
  time() {
    return this.publicGet<{ serverTime: number }>('/fapi/v1/time');
  }

  /** GET /fapi/v1/exchangeInfo — weight 1 */
  exchangeInfo() {
    return this.publicGet('/fapi/v1/exchangeInfo');
  }

  /** GET /fapi/v1/depth — weight 2 (≤50) / 5 (100) / 10 (500) / 20 (1000). Limits 5,10,20,50,100,500,1000. */
  depth(params: { symbol: string; limit?: number }) {
    return this.publicGet('/fapi/v1/depth', params);
  }

  /** GET /fapi/v1/rpiDepth — weight 20. Book including RPI orders; limit 1000. */
  rpiDepth(params: { symbol: string; limit?: number }) {
    return this.publicGet('/fapi/v1/rpiDepth', params);
  }

  /** GET /fapi/v1/trades — weight 5 */
  trades(params: { symbol: string; limit?: number }) {
    return this.publicGet('/fapi/v1/trades', params);
  }

  /** GET /fapi/v1/historicalTrades — weight 200. MARKET_DATA: API key header required. Last month only. */
  historicalTrades(params: { symbol: string; limit?: number; fromId?: number }) {
    return this.keyed('GET', '/fapi/v1/historicalTrades', params);
  }

  /** GET /fapi/v1/aggTrades — weight 20. Past 48 h; startTime–endTime < 1 h. */
  aggTrades(params: { symbol: string; fromId?: number } & Range) {
    return this.publicGet('/fapi/v1/aggTrades', params);
  }

  /** GET /fapi/v1/klines — weight 1/2/5/10 by limit (<100/<500/≤1000/>1000). Accepts UM and CM symbols. */
  klines(params: { symbol: string } & Kline) {
    return this.publicGet('/fapi/v1/klines', params);
  }

  /** GET /fapi/v1/continuousKlines — weight by limit. contractType PERPETUAL|CURRENT_QUARTER|NEXT_QUARTER|TRADIFI_PERPETUAL. */
  continuousKlines(params: { pair: string; contractType: string } & Kline) {
    return this.publicGet('/fapi/v1/continuousKlines', params);
  }

  /** GET /fapi/v1/indexPriceKlines — weight by limit. */
  indexPriceKlines(params: { pair: string } & Kline) {
    return this.publicGet('/fapi/v1/indexPriceKlines', params);
  }

  /** GET /fapi/v1/markPriceKlines — weight by limit. */
  markPriceKlines(params: { symbol: string } & Kline) {
    return this.publicGet('/fapi/v1/markPriceKlines', params);
  }

  /** GET /fapi/v1/premiumIndexKlines — weight by limit. */
  premiumIndexKlines(params: { symbol: string } & Kline) {
    return this.publicGet('/fapi/v1/premiumIndexKlines', params);
  }

  /** GET /fapi/v1/premiumIndex — mark price, index price, funding rate. Weight 1 (symbol) / 10. */
  markPrice(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/premiumIndex', params);
  }

  /** GET /fapi/v1/fundingRate — funding rate history (500/5min/IP shared with fundingInfo when limit ≤ 200). */
  fundingRate(params: { symbol?: string } & Range = {}) {
    return this.publicGet('/fapi/v1/fundingRate', params);
  }

  /** GET /fapi/v1/fundingInfo — symbols with adjusted cap/floor/interval. */
  fundingInfo() {
    return this.publicGet('/fapi/v1/fundingInfo');
  }

  /** GET /fapi/v1/ticker/24hr — weight 1 (symbol) / 40. */
  ticker24hr(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/ticker/24hr', params);
  }

  /** GET /fapi/v2/ticker/price — weight 1 (symbol) / 2. */
  tickerPrice(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v2/ticker/price', params);
  }

  /** GET /fapi/v1/ticker/price — deprecated by Binance in favour of v2; kept for completeness. */
  tickerPriceV1(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/ticker/price', params);
  }

  /** GET /fapi/v1/ticker/bookTicker — weight 2 (symbol) / 5. */
  bookTicker(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/ticker/bookTicker', params);
  }

  /** GET /futures/data/delivery-price — quarterly contract settlement prices. */
  deliveryPrice(params: { pair: string }) {
    return this.publicGet('/futures/data/delivery-price', params);
  }

  /** GET /fapi/v1/openInterest — weight 1 */
  openInterest(params: { symbol: string }) {
    return this.publicGet('/fapi/v1/openInterest', params);
  }

  /** GET /futures/data/openInterestHist — last month; 1000 req/5min/IP. */
  openInterestHist(params: { symbol: string } & Period) {
    return this.publicGet('/futures/data/openInterestHist', params);
  }

  /** GET /futures/data/topLongShortPositionRatio — top trader long/short ratio (positions). MARKET_DATA: API key sent when configured. */
  topLongShortPositionRatio(params: { symbol: string } & Period) {
    return this.marketData('/futures/data/topLongShortPositionRatio', params);
  }

  /** GET /futures/data/topLongShortAccountRatio — top trader long/short ratio (accounts). MARKET_DATA: API key sent when configured. */
  topLongShortAccountRatio(params: { symbol: string } & Period) {
    return this.marketData('/futures/data/topLongShortAccountRatio', params);
  }

  /** GET /futures/data/globalLongShortAccountRatio — all accounts long/short ratio. */
  globalLongShortAccountRatio(params: { symbol: string } & Period) {
    return this.publicGet('/futures/data/globalLongShortAccountRatio', params);
  }

  /** GET /futures/data/takerlongshortRatio — taker buy/sell volume. */
  takerBuySellVolume(params: { symbol: string } & Period) {
    return this.publicGet('/futures/data/takerlongshortRatio', params);
  }

  /** GET /futures/data/basis — contractType PERPETUAL|CURRENT_QUARTER|NEXT_QUARTER. */
  basis(params: { pair: string; contractType: string } & Period) {
    return this.publicGet('/futures/data/basis', params);
  }

  /** GET /fapi/v1/indexInfo — composite index symbols. Weight 1. */
  indexInfo(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/indexInfo', params);
  }

  /** GET /fapi/v1/assetIndex — asset index (now incl. COIN-M settlement assets). Weight 1 (symbol) / 10. */
  assetIndex(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/assetIndex', params);
  }

  /** GET /fapi/v1/constituents — index price constituents. Weight 2. */
  constituents(params: { symbol: string }) {
    return this.publicGet('/fapi/v1/constituents', params);
  }

  /** GET /fapi/v1/insuranceBalance — insurance fund balance snapshot. Weight 1. */
  insuranceBalance(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/insuranceBalance', params);
  }

  /** GET /fapi/v1/symbolAdlRisk — symbol ADL risk rating (high/medium/low, updated every 30 min). Weight 1. */
  symbolAdlRisk(params: { symbol?: string } = {}) {
    return this.publicGet('/fapi/v1/symbolAdlRisk', params);
  }

  /** GET /fapi/v1/tradingSchedule — TradFi perps session schedule. Weight 5. */
  tradingSchedule() {
    return this.publicGet('/fapi/v1/tradingSchedule');
  }

  // ─── Account ───────────────────────────────────────────────────────────

  /** GET /fapi/v3/account — weight 5 */
  account(params: Recv = {}) {
    return this.signed('GET', '/fapi/v3/account', params);
  }

  /** GET /fapi/v2/account — weight 5 (older shape). */
  accountV2(params: Recv = {}) {
    return this.signed('GET', '/fapi/v2/account', params);
  }

  /** GET /fapi/v3/balance — weight 5 */
  balance(params: Recv = {}) {
    return this.signed('GET', '/fapi/v3/balance', params);
  }

  /** GET /fapi/v2/balance — weight 5 */
  balanceV2(params: Recv = {}) {
    return this.signed('GET', '/fapi/v2/balance', params);
  }

  /** GET /fapi/v1/accountConfig — fee tier, multi-assets, position mode. Weight 5. */
  accountConfig(params: Recv = {}) {
    return this.signed('GET', '/fapi/v1/accountConfig', params);
  }

  /** GET /fapi/v1/symbolConfig — margin type, leverage per symbol. Weight 5. */
  symbolConfig(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/symbolConfig', params);
  }

  /** GET /fapi/v1/rateLimit/order — weight 1 */
  rateLimitOrder(params: Recv = {}) {
    return this.signed('GET', '/fapi/v1/rateLimit/order', params);
  }

  /** GET /fapi/v1/leverageBracket — notional and leverage brackets. Weight 1. */
  leverageBracket(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/leverageBracket', params);
  }

  /** GET /fapi/v1/multiAssetsMargin — weight 30 */
  getMultiAssetsMode(params: Recv = {}) {
    return this.signed('GET', '/fapi/v1/multiAssetsMargin', params);
  }

  /** POST /fapi/v1/multiAssetsMargin — weight 1. "true" = Multi-Assets, "false" = Single-Asset. */
  setMultiAssetsMode(params: { multiAssetsMargin: BoolString } & Recv) {
    return this.signed('POST', '/fapi/v1/multiAssetsMargin', params);
  }

  /** GET /fapi/v1/positionSide/dual — weight 30 */
  getPositionMode(params: Recv = {}) {
    return this.signed('GET', '/fapi/v1/positionSide/dual', params);
  }

  /** POST /fapi/v1/positionSide/dual — weight 1. "true" = Hedge, "false" = One-way. Flips UM and CM together. */
  setPositionMode(params: { dualSidePosition: BoolString } & Recv) {
    return this.signed('POST', '/fapi/v1/positionSide/dual', params);
  }

  /** GET /fapi/v1/income — weight 30. Last 3 months; 7 days by default. */
  income(params: { symbol?: string; incomeType?: string } & Range & Recv = {}) {
    return this.signed('GET', '/fapi/v1/income', params);
  }

  /** GET /fapi/v1/apiTradingStatus — quantitative rules indicators. Weight 1 (symbol) / 10. */
  apiTradingStatus(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/apiTradingStatus', params);
  }

  /** GET /fapi/v1/commissionRate — weight 20 */
  commissionRate(params: { symbol: string } & Recv) {
    return this.signed('GET', '/fapi/v1/commissionRate', params);
  }

  /** GET /fapi/v1/feeBurn — BNB fee discount status. Weight 30. */
  getFeeBurn(params: Recv = {}) {
    return this.signed('GET', '/fapi/v1/feeBurn', params);
  }

  /** POST /fapi/v1/feeBurn — weight 1 */
  setFeeBurn(params: { feeBurn: BoolString } & Recv) {
    return this.signed('POST', '/fapi/v1/feeBurn', params);
  }

  /** GET /fapi/v1/income/asyn — download id for transaction history (100/month shared UM+CM). Weight 1000. */
  incomeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/fapi/v1/income/asyn', params);
  }

  /** GET /fapi/v1/income/asyn/id — download link. Weight 10. */
  incomeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/fapi/v1/income/asyn/id', params);
  }

  /** GET /fapi/v1/order/asyn — download id for order history (10/month). Weight 1000. */
  orderDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/fapi/v1/order/asyn', params);
  }

  /** GET /fapi/v1/order/asyn/id — weight 10 */
  orderDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/fapi/v1/order/asyn/id', params);
  }

  /** GET /fapi/v1/trade/asyn — download id for trade history (5/month). Weight 1000. */
  tradeDownloadId(params: { startTime: number; endTime: number } & Recv) {
    return this.signed('GET', '/fapi/v1/trade/asyn', params);
  }

  /** GET /fapi/v1/trade/asyn/id — weight 10 */
  tradeDownloadLink(params: { downloadId: string } & Recv) {
    return this.signed('GET', '/fapi/v1/trade/asyn/id', params);
  }

  /** GET /fapi/v1/pmAccountInfo — Classic Portfolio Margin account info for one asset (USER_DATA). Weight 5. */
  pmAccountInfo(params: { asset: string } & Recv) {
    return this.signed('GET', '/fapi/v1/pmAccountInfo', params);
  }

  /** POST /fapi/v1/stock/contract — sign the TradFi-Perps agreement. Weight 50. */
  signTradfiContract(params: Recv = {}) {
    return this.signed('POST', '/fapi/v1/stock/contract', params);
  }

  // ─── Trade ─────────────────────────────────────────────────────────────

  /** POST /fapi/v1/order — order rate 1/10s, 1/1min; IP weight 0. LIMIT/MARKET only. */
  newOrder(params: UmNewOrderParams) {
    return this.signed('POST', '/fapi/v1/order', params as unknown as BinanceParams);
  }

  /** POST /fapi/v1/order/test — validates an order without sending it to the engine. */
  testOrder(params: UmTestOrderParams) {
    return this.signed('POST', '/fapi/v1/order/test', params as unknown as BinanceParams);
  }

  /** POST /fapi/v1/batchOrders — max 5 orders. Order rate 5/10s, 1/1min; weight 5. */
  batchOrders(params: { batchOrders: Array<Omit<UmNewOrderParams, 'recvWindow'>> } & Recv) {
    return this.signed('POST', '/fapi/v1/batchOrders', params);
  }

  /** PUT /fapi/v1/order — modify a LIMIT order (quantity + price required). Order rate 1/10s, 1/1min. */
  modifyOrder(params: UmModifyOrderParams) {
    return this.signed('PUT', '/fapi/v1/order', params as unknown as BinanceParams);
  }

  /** PUT /fapi/v1/batchOrders — max 5. Weight 5. */
  modifyBatchOrders(params: { batchOrders: Array<Omit<UmModifyOrderParams, 'recvWindow'>> } & Recv) {
    return this.signed('PUT', '/fapi/v1/batchOrders', params);
  }

  /** GET /fapi/v1/orderAmendment — order modify history (3 months). Weight 1. */
  orderAmendment(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Range & Recv) {
    return this.signed('GET', '/fapi/v1/orderAmendment', params);
  }

  /** DELETE /fapi/v1/order — weight 1 */
  cancelOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/fapi/v1/order', params);
  }

  /** DELETE /fapi/v1/batchOrders — max 10 ids. Weight 1. */
  cancelBatchOrders(params: { symbol: string; orderIdList?: number[]; origClientOrderIdList?: string[] } & Recv) {
    return this.signed('DELETE', '/fapi/v1/batchOrders', params);
  }

  /** DELETE /fapi/v1/allOpenOrders — weight 1 */
  cancelAllOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/fapi/v1/allOpenOrders', params);
  }

  /** POST /fapi/v1/countdownCancelAll — heartbeat-style auto-cancel; countdownTime ms, 0 disables. Weight 10. */
  countdownCancelAll(params: { symbol: string; countdownTime: number } & Recv) {
    return this.signed('POST', '/fapi/v1/countdownCancelAll', params);
  }

  /** GET /fapi/v1/order — weight 1 */
  getOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/fapi/v1/order', params);
  }

  /** GET /fapi/v1/openOrder — weight 1 */
  getOpenOrder(params: { symbol: string; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/fapi/v1/openOrder', params);
  }

  /** GET /fapi/v1/openOrders — weight 1 (symbol) / 40. */
  openOrders(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/openOrders', params);
  }

  /** GET /fapi/v1/allOrders — weight 5. Period < 7 days. */
  allOrders(params: { symbol?: string; orderId?: number } & Range & Recv = {}) {
    return this.signed('GET', '/fapi/v1/allOrders', params);
  }

  /** GET /fapi/v1/userTrades — weight 5. 7-day window, last 3 months. */
  userTrades(params: { symbol: string; orderId?: number; fromId?: number } & Range & Recv) {
    return this.signed('GET', '/fapi/v1/userTrades', params);
  }

  /** GET /fapi/v1/forceOrders — liquidation / ADL orders (90 days). Weight 20 (symbol) / 50. */
  forceOrders(params: { symbol?: string; autoCloseType?: 'LIQUIDATION' | 'ADL' } & Range & Recv = {}) {
    return this.signed('GET', '/fapi/v1/forceOrders', params);
  }

  // Algo (conditional) orders

  /** POST /fapi/v1/algoOrder — TP/SL and trailing stop. Order rate 1/10s, 1/1min; IP weight 0. */
  newAlgoOrder(params: UmAlgoOrderParams) {
    return this.signed('POST', '/fapi/v1/algoOrder', params as unknown as BinanceParams);
  }

  /** DELETE /fapi/v1/algoOrder — weight 1. Either algoId or clientAlgoId. */
  cancelAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv) {
    return this.signed('DELETE', '/fapi/v1/algoOrder', params);
  }

  /** DELETE /fapi/v1/algoOpenOrders — weight 1 */
  cancelAllAlgoOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/fapi/v1/algoOpenOrders', params);
  }

  /** GET /fapi/v1/algoOrder — weight 1 */
  getAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv) {
    return this.signed('GET', '/fapi/v1/algoOrder', params);
  }

  /** GET /fapi/v1/openAlgoOrders — weight 1 (symbol) / 40. */
  openAlgoOrders(params: { algoType?: string; symbol?: string; algoId?: number } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/openAlgoOrders', params);
  }

  /** GET /fapi/v1/allAlgoOrders — weight 5 */
  allAlgoOrders(params: { symbol: string; algoId?: number } & Range & Recv) {
    return this.signed('GET', '/fapi/v1/allAlgoOrders', params);
  }

  // ─── Positions & margin ────────────────────────────────────────────────

  /** GET /fapi/v3/positionRisk — symbols with a position or open orders. Weight 5. */
  positionRisk(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v3/positionRisk', params);
  }

  /** GET /fapi/v2/positionRisk — every symbol (older shape). Weight 5. */
  positionRiskV2(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v2/positionRisk', params);
  }

  /** POST /fapi/v1/leverage — max is symbol-specific (bracket 1 initialLeverage). Weight 1. */
  setLeverage(params: { symbol: string; leverage: number } & Recv) {
    return this.signed('POST', '/fapi/v1/leverage', params);
  }

  /** POST /fapi/v1/marginType — ISOLATED | CROSSED. Weight 1. */
  setMarginType(params: { symbol: string; marginType: 'ISOLATED' | 'CROSSED' } & Recv) {
    return this.signed('POST', '/fapi/v1/marginType', params);
  }

  /** POST /fapi/v1/positionMargin — isolated only; type 1 = add, 2 = reduce. Weight 1. */
  modifyPositionMargin(params: { symbol: string; amount: string; type: 1 | 2; positionSide?: PositionSide } & Recv) {
    return this.signed('POST', '/fapi/v1/positionMargin', params);
  }

  /** GET /fapi/v1/positionMargin/history — 30 days. Weight 1. */
  positionMarginHistory(params: { symbol: string; type?: 1 | 2 } & Range & Recv) {
    return this.signed('GET', '/fapi/v1/positionMargin/history', params);
  }

  /** GET /fapi/v1/adlQuantile — 0–4 per position side, updated every 30 s. Weight 5. */
  adlQuantile(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/fapi/v1/adlQuantile', params);
  }

  // ─── Convert (futures) ─────────────────────────────────────────────────

  /** GET /fapi/v1/convert/exchangeInfo — convertible pairs and limits. Weight 20. */
  convertExchangeInfo(params: { fromAsset?: string; toAsset?: string } = {}) {
    return this.publicGet('/fapi/v1/convert/exchangeInfo', params);
  }

  /** POST /fapi/v1/convert/getQuote — weight 50; 360/hour, 500/day. Either fromAmount or toAmount. */
  convertGetQuote(params: { fromAsset: string; toAsset: string; fromAmount?: string; toAmount?: string; validTime?: string } & Recv) {
    return this.signed('POST', '/fapi/v1/convert/getQuote', params);
  }

  /** POST /fapi/v1/convert/acceptQuote — weight 200 */
  convertAcceptQuote(params: { quoteId: string } & Recv) {
    return this.signed('POST', '/fapi/v1/convert/acceptQuote', params);
  }

  /** GET /fapi/v1/convert/orderStatus — weight 50. Either orderId or quoteId. */
  convertOrderStatus(params: { orderId?: string; quoteId?: string }) {
    return this.signed('GET', '/fapi/v1/convert/orderStatus', params);
  }

  // ─── User data stream (USER_STREAM) ────────────────────────────────────

  /** POST /fapi/v1/listenKey — returns the active key if one exists (validity extended 60 min). */
  createListenKey() {
    return this.keyed<{ listenKey: string }>('POST', '/fapi/v1/listenKey');
  }

  /** PUT /fapi/v1/listenKey — extend validity by 60 min. */
  keepaliveListenKey() {
    return this.keyed('PUT', '/fapi/v1/listenKey');
  }

  /** DELETE /fapi/v1/listenKey */
  closeListenKey() {
    return this.keyed('DELETE', '/fapi/v1/listenKey');
  }
}
