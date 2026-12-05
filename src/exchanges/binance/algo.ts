import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';

/**
 * Binance Algo Trading REST API — TWAP and volume participation (VP) execution algorithms for spot and USDⓈ-M
 * futures. `/sapi` on the spot host, production only.
 * https://developers.binance.com/docs/algo (inventory: developers.binance.com/en/docs/llms.txt
 * "Algo Trading REST API", 12 endpoints, checked 2026-12-05).
 *
 * From the docs: futures algos support USDⓈ-M only; TWAP `duration` is in seconds (5 min – 24 h) and
 * `quantity * 60 / duration` must exceed minQty; futures TWAP notional ≥ 1,000 USDT, futures VP ≥ 10,000 USDT,
 * spot VP ≥ 1,000 USDT. `"success": true` does not guarantee execution — query the order afterwards.
 */

type Recv = { recvWindow?: number };

/** GET /sapi/v1/algo/futures/historicalOrders — Query Historical Futures Algo Orders (USER_DATA). */
export type AlgoFuturesHistoricalOrdersParams = {
  /** Trading symbol eg. BTCUSDT */
  symbol?: string;
  /** BUY or SELL */
  side?: 'BUY' | 'SELL';
  /** in milliseconds eg.1641522717552 */
  startTime?: number;
  /** in milliseconds eg.1641522526562 */
  endTime?: number;
  /** Page number */
  page?: number;
  /** Records per page */
  pageSize?: number;
  recvWindow?: number;
};

/** POST /sapi/v1/algo/futures/newOrderTwap — Time-Weighted Futures Average Price (Twap) New Order (TRADE). */
export type AlgoNewFuturesTwapParams = {
  /** Trading symbol eg. BTCUSDT */
  symbol: string;
  /** Trading side ( BUY or SELL ) */
  side: 'BUY' | 'SELL';
  /** Quantity of base asset; The notional (quantity * mark price(base asset)) must be more than the equivalent of 1,000 USDT, and the maximum notional varies by… */
  quantity: string;
  /** Duration for TWAP orders in seconds */
  duration: number;
  /** Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode. */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  /** A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value */
  clientAlgoId?: string;
  /** "true" or "false". Default "false"; Cannot be sent in Hedge Mode; Cannot be sent when you open a position */
  reduceOnly?: boolean;
  /** Limit price of the order; If it is not sent, will place order by market price by default */
  limitPrice?: string;
  recvWindow?: number;
};

/** POST /sapi/v1/algo/futures/newOrderVp — Volume Participation (VP) New Order (TRADE). */
export type AlgoNewFuturesVpParams = {
  /** Trading symbol eg. BTCUSDT */
  symbol: string;
  /** Trading side ( BUY or SELL ) */
  side: 'BUY' | 'SELL';
  /** Quantity of base asset; The notional (quantity * mark price(base asset)) must be more than the equivalent of 10,000 USDT, and the maximum notional varies by… */
  quantity: string;
  /** Represent the relative speed of the current execution; ENUM: LOW, MEDIUM, HIGH */
  urgency: 'LOW' | 'MEDIUM' | 'HIGH';
  /** Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode. */
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  /** A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value */
  clientAlgoId?: string;
  /** "true" or "false". Default "false"; Cannot be sent in Hedge Mode; Cannot be sent when you open a position */
  reduceOnly?: boolean;
  /** Limit price of the order; If it is not sent, will place order by market price by default */
  limitPrice?: string;
  recvWindow?: number;
};

/** GET /sapi/v1/algo/spot/historicalOrders — Query Historical Spot Algo Orders (USER_DATA). */
export type AlgoSpotHistoricalOrdersParams = {
  /** Trading symbol */
  symbol?: string;
  side?: 'BUY' | 'SELL';
  /** in milliseconds eg.1641522717552 */
  startTime?: number;
  /** in milliseconds eg.1641522526562 */
  endTime?: number;
  /** Page number */
  page?: number;
  /** Records per page */
  pageSize?: number;
  recvWindow?: number;
};

/** POST /sapi/v1/algo/spot/newOrderTwap — Time-Weighted Spot Average Price(Twap) New Order (TRADE). */
export type AlgoNewSpotTwapParams = {
  /** Trading symbol eg. BTCUSDT */
  symbol: string;
  /** Trading side ( BUY or SELL ) */
  side: 'BUY' | 'SELL';
  /** Quantity of base asset; Maximum notional per order is 200k, 2mm or 10mm, depending on symbol. Please reduce your size if you order is above the maximum… */
  quantity: string;
  /** Duration for TWAP orders in seconds */
  duration: number;
  /** A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value */
  clientAlgoId?: string;
  /** Limit price of the order; If it is not sent, will place order by market price by default */
  limitPrice?: string;
};

/** POST /sapi/v1/algo/spot/newOrderVp — Volume Participation (VP) New Order (TRADE). */
export type AlgoNewSpotVpParams = {
  /** Trading symbol eg. BTCUSDT */
  symbol: string;
  /** Trading side ( BUY or SELL ) */
  side: 'BUY' | 'SELL';
  /** Total order quantity in base asset; The notional must be at least the equivalent of 1,000 USDT, and the maximum notional per order is 200k, 2mm or 10mm,… */
  quantity: string;
  /** Represent the relative speed of the current execution; ENUM: LOW, MEDIUM, HIGH */
  urgency: 'LOW' | 'MEDIUM' | 'HIGH';
  /** A unique id among Algo orders (length should be 32 characters). If it is not sent, we will give default value. Must be unique across all open Algo orders. */
  clientAlgoId?: string;
  /** Max allowed duration in seconds (minimum 300, maximum 86400). If it is not sent, 86400 is used and the order runs until fully filled or cancelled. */
  vpTimeLimit?: number;
  recvWindow?: number;
};

export class BinanceAlgoClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Futures algo ──────────────────────────────────────────────────────────

  /** DELETE /sapi/v1/algo/futures/order — Cancel Futures Algo Order (TRADE). Weight(IP): 1 */
  cancelFuturesAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('DELETE', '/sapi/v1/algo/futures/order', params);
  }

  /** GET /sapi/v1/algo/futures/openOrders — Query Current Futures Algo Open Orders (USER_DATA). Weight(IP): 1 */
  futuresOpenOrders(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/algo/futures/openOrders', params);
  }

  /** GET /sapi/v1/algo/futures/historicalOrders — Query Historical Futures Algo Orders (USER_DATA). Weight(IP): 1 */
  futuresHistoricalOrders(params: AlgoFuturesHistoricalOrdersParams = {}) {
    return this.signed('GET', '/sapi/v1/algo/futures/historicalOrders', params);
  }

  /** GET /sapi/v1/algo/futures/subOrders — Query Futures Sub Orders (USER_DATA). Weight(IP): 1 */
  futuresSubOrders(params: { algoId: number; page?: number; pageSize?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/algo/futures/subOrders', params);
  }

  /** POST /sapi/v1/algo/futures/newOrderTwap — Time-Weighted Futures Average Price (Twap) New Order (TRADE). Weight(UID): 3000 */
  newFuturesTwap(params: AlgoNewFuturesTwapParams) {
    return this.signed('POST', '/sapi/v1/algo/futures/newOrderTwap', params);
  }

  /** POST /sapi/v1/algo/futures/newOrderVp — Volume Participation (VP) New Order (TRADE). Weight(UID): 300 */
  newFuturesVp(params: AlgoNewFuturesVpParams) {
    return this.signed('POST', '/sapi/v1/algo/futures/newOrderVp', params);
  }

  // ─── Spot algo ─────────────────────────────────────────────────────────────

  /** DELETE /sapi/v1/algo/spot/order — Cancel Spot Algo Order (TRADE). Weight(IP): 1 */
  cancelSpotAlgoOrder(params: { algoId?: number; clientAlgoId?: string } & Recv = {}) {
    return this.signed('DELETE', '/sapi/v1/algo/spot/order', params);
  }

  /** GET /sapi/v1/algo/spot/openOrders — Query Current Spot Algo Open Orders (USER_DATA). Weight(IP): 1 */
  spotOpenOrders(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/algo/spot/openOrders', params);
  }

  /** GET /sapi/v1/algo/spot/historicalOrders — Query Historical Spot Algo Orders (USER_DATA). Weight(IP): 1 */
  spotHistoricalOrders(params: AlgoSpotHistoricalOrdersParams = {}) {
    return this.signed('GET', '/sapi/v1/algo/spot/historicalOrders', params);
  }

  /** GET /sapi/v1/algo/spot/subOrders — Query Spot Sub Orders (USER_DATA). Weight(IP): 1 */
  spotSubOrders(params: { algoId: number; page?: number; pageSize?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/algo/spot/subOrders', params);
  }

  /** POST /sapi/v1/algo/spot/newOrderTwap — Time-Weighted Spot Average Price(Twap) New Order (TRADE). Weight(UID): 3000 */
  newSpotTwap(params: AlgoNewSpotTwapParams) {
    return this.signed('POST', '/sapi/v1/algo/spot/newOrderTwap', params);
  }

  /** POST /sapi/v1/algo/spot/newOrderVp — Volume Participation (VP) New Order (TRADE). Weight(UID): 3000 */
  newSpotVp(params: AlgoNewSpotVpParams) {
    return this.signed('POST', '/sapi/v1/algo/spot/newOrderVp', params);
  }
}
