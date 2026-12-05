import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';

/**
 * Binance Convert REST API — RFQ quotes (`getQuote` → `acceptQuote`) and limit convert orders. `/sapi` on the
 * spot host, production only.
 * https://developers.binance.com/docs/convert (inventory: developers.binance.com/en/docs/llms.txt
 * "Convert REST API", 9 endpoints, checked 2026-12-05).
 *
 * Distinct from the USDⓈ-M futures convert (`/fapi/v1/convert`, `BinanceFuturesClient`).
 */

type Recv = { recvWindow?: number };

/** POST /sapi/v1/convert/limit/placeOrder — Place limit order (TRADE). */
export type ConvertPlaceLimitOrderParams = {
  /** base asset (use the response fromIsBase from GET /sapi/v1/convert/exchangeInfo api to check which one is baseAsset ) */
  baseAsset: string;
  /** quote asset */
  quoteAsset: string;
  /** Symbol limit price (from baseAsset to quoteAsset) */
  limitPrice: string;
  /** BUY or SELL */
  side: 'BUY' | 'SELL';
  /** Order expiry duration. 1_D, 3_D, 7_D, 30_D (D means day) */
  expiredType: '1_D' | '3_D' | '7_D' | '30_D';
  /** Base asset amount. (One of baseAmount or quoteAmount is required) */
  baseAmount?: string;
  /** Quote asset amount. (One of baseAmount or quoteAmount is required) */
  quoteAmount?: string;
  /** Wallet to use for payment. Supported values: SPOT, FUNDING, EARN. Combined wallets also supported: SPOT_FUNDING, FUNDING_EARN, SPOT_FUNDING_EARN, SPOT_EARN.… */
  walletType?: 'SPOT' | 'FUNDING' | 'EARN' | 'SPOT_FUNDING' | 'FUNDING_EARN' | 'SPOT_FUNDING_EARN' | 'SPOT_EARN';
  recvWindow?: number;
};

/** POST /sapi/v1/convert/getQuote — Send Quote Request (TRADE). */
export type ConvertGetQuoteParams = {
  fromAsset: string;
  toAsset: string;
  /** When specified, it is the amount you will be debited after the conversion */
  fromAmount?: string;
  /** When specified, it is the amount you will be credited after the conversion */
  toAmount?: string;
  /** Wallet to use for payment. Supported values: SPOT, FUNDING, EARN. Combined wallets also supported: SPOT_FUNDING, FUNDING_EARN, SPOT_FUNDING_EARN, SPOT_EARN.… */
  walletType?: 'SPOT' | 'FUNDING' | 'EARN' | 'SPOT_FUNDING' | 'FUNDING_EARN' | 'SPOT_FUNDING_EARN' | 'SPOT_EARN';
  /** Quote valid duration. Supported values: 10s, 30s, 1m. Default is 10s. */
  validTime?: '10s' | '30s' | '1m';
  recvWindow?: number;
};

export class BinanceConvertClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Market data ───────────────────────────────────────────────────────────

  /** GET /sapi/v1/convert/exchangeInfo — List All Convert Pairs. Weight(IP): 3000 */
  exchangeInfo(params: { fromAsset?: string; toAsset?: string } = {}) {
    return this.publicGet('/sapi/v1/convert/exchangeInfo', params);
  }

  /** GET /sapi/v1/convert/assetInfo — Query order quantity precision per asset (USER_DATA). Weight(IP): 100 */
  assetInfo(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/convert/assetInfo', params);
  }

  // ─── Trade ─────────────────────────────────────────────────────────────────

  /** POST /sapi/v1/convert/acceptQuote — Accept Quote (TRADE). Weight(UID): 500 */
  acceptQuote(params: { quoteId: string } & Recv) {
    return this.signed('POST', '/sapi/v1/convert/acceptQuote', params);
  }

  /** POST /sapi/v1/convert/limit/cancelOrder — Cancel limit order (TRADE). Weight(UID): 200 */
  cancelLimitOrder(params: { orderId: number } & Recv) {
    return this.signed('POST', '/sapi/v1/convert/limit/cancelOrder', params);
  }

  /** GET /sapi/v1/convert/tradeFlow — Get Convert Trade History (USER_DATA). Weight(UID): 3000 */
  tradeFlow(params: { startTime: number; endTime: number; limit?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/convert/tradeFlow', params);
  }

  /** GET /sapi/v1/convert/orderStatus — Order status (USER_DATA). Weight(UID): 100 */
  orderStatus(params: { orderId?: string; quoteId?: string } = {}) {
    return this.signed('GET', '/sapi/v1/convert/orderStatus', params);
  }

  /** POST /sapi/v1/convert/limit/placeOrder — Place limit order (TRADE). Weight(UID): 500 */
  placeLimitOrder(params: ConvertPlaceLimitOrderParams) {
    return this.signed('POST', '/sapi/v1/convert/limit/placeOrder', params);
  }

  /** GET /sapi/v1/convert/limit/queryOpenOrders — Query limit open orders (USER_DATA). Weight(UID): 3000 */
  limitOpenOrders(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/convert/limit/queryOpenOrders', params);
  }

  /** POST /sapi/v1/convert/getQuote — Send Quote Request (TRADE). Weight(UID): 200 */
  getQuote(params: ConvertGetQuoteParams) {
    return this.signed('POST', '/sapi/v1/convert/getQuote', params);
  }
}
