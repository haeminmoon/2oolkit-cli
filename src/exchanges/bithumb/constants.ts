/**
 * Bithumb endpoints and enumerations.
 * Docs: https://apidocs.bithumb.com (Open API v2.1.5 — JWT) · https://apidocs.bithumb.com/v1.2.0 (legacy HMAC API)
 */

/** REST host. Paths carry their own version prefix (`/v1/...`, `/v2/...`); legacy HMAC paths have none (`/trade/...`). */
export const BITHUMB_BASE_URL = 'https://api.bithumb.com';
/**
 * Host of the notices feed. `GET api.bithumb.com/v1/notices` answers 302 to this host (live probe 2026-12-06); a
 * redirect is never followed here, so the request is sent to where it is served.
 */
export const BITHUMB_FEED_BASE_URL = 'https://feed-api.bithumb.com';

export const BITHUMB_WS_BASE_URL = 'wss://ws-api.bithumb.com';

/**
 *   public   /websocket/v1           ticker · trade · orderbook (no auth)
 *   private  /websocket/v2/private   myOrder · myAsset (JWT; v1 private is deprecated)
 */
export type BithumbWsEndpoint = 'public' | 'private';

export const BITHUMB_WS_PATHS: Record<BithumbWsEndpoint, string> = {
  public: '/websocket/v1',
  private: '/websocket/v2/private',
};

export const BITHUMB_MINUTE_UNITS = [1, 3, 5, 10, 15, 30, 60, 240] as const;
export const BITHUMB_ORDER_TYPES = ['limit', 'price', 'market', 'best'] as const;
export const BITHUMB_TIME_IN_FORCE = ['ioc', 'fok', 'post_only'] as const;
export const BITHUMB_TWAP_FREQUENCIES = ['15', '20', '30', '60', '120'] as const;
export const BITHUMB_WITHDRAW_STATES = ['PROCESSING', 'DONE', 'CANCELLED'] as const;
export const BITHUMB_KRW_DEPOSIT_STATES = ['PROCESSING', 'ACCEPTED', 'CANCELLED'] as const;
export const BITHUMB_RECEIVER_TYPES = ['personal', 'corporation'] as const;
export const BITHUMB_WS_FORMATS = ['DEFAULT', 'SIMPLE'] as const;
/** Max entries per request (docs). */
export const BITHUMB_LIMITS = { batchOrders: 30, batchCancel: 30, searchOrders: 100, listOrderIds: 100, tickerMarkets: 200 } as const;
/**
 * Legacy `/info/user_transactions` searchGb values:
 * 0 all · 1 buy filled · 2 sell filled · 3 withdrawing · 4 deposit · 5 withdrawal · 9 KRW depositing
 */
export const BITHUMB_LEGACY_SEARCH_GB = ['0', '1', '2', '3', '4', '5', '9'] as const;
/** Legacy GET /public/candlestick chart_intervals. */
export const BITHUMB_LEGACY_CANDLE_INTERVALS = ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '4h', '6h', '12h', '24h', '1w', '1mm'] as const;
/** GET /v1/deposits `state` values (docs list). */
export const BITHUMB_DEPOSIT_STATES = [
  'REQUESTED_PENDING',
  'REQUESTED_SYSTEM_REJECTED',
  'REQUESTED_PROCESSING',
  'REQUESTED_ADMIN_REJECTED',
  'DEPOSIT_PROCESSING',
  'DEPOSIT_ACCEPTED',
  'DEPOSIT_CANCELLED',
  'REFUNDING_PENDING',
  'REFUNDING_SYSTEM_REJECTED',
  'REFUNDING_PROCESSING',
  'REFUNDING_ADMIN_REJECTED',
  'REFUNDING_ACCEPTED',
  'REFUNDED_PROCESSING',
  'REFUNDED_ACCEPTED',
  'REFUNDED_CANCELLED',
] as const;
