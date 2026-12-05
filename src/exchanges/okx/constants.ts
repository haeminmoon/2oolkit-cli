/**
 * OKX V5 constants. Docs: https://www.okx.com/docs-v5/en/
 */

/** live = production, demo = demo trading (same REST host, `x-simulated-trading: 1` header, separate demo API keys). */
export type OkxEnv = 'live' | 'demo';

/** Production REST host per the current docs ("Production Trading Services"). `https://www.okx.com` also works. */
export const OKX_REST_URL = 'https://openapi.okx.com';

/**
 * WebSocket hosts. The docs moved from port 8443 to 443 (notice code 64010: "port 8443 will be retired").
 * public   — market data (tickers, books, trades, funding, mark price, …)
 * private  — login required: account, positions, orders, fills, WS trading
 * business — candles, trades-all, mark/index candles, algo orders, deposit/withdrawal info
 */
export const OKX_WS_URLS: Record<OkxEnv, { public: string; private: string; business: string }> = {
  live: {
    public: 'wss://ws.okx.com/ws/v5/public',
    private: 'wss://ws.okx.com/ws/v5/private',
    business: 'wss://ws.okx.com/ws/v5/business',
  },
  demo: {
    public: 'wss://wspap.okx.com/ws/v5/public',
    private: 'wss://wspap.okx.com/ws/v5/private',
    business: 'wss://wspap.okx.com/ws/v5/business',
  },
};

/**
 * Error codes the bots branch on. OKX sends codes as numeric strings ("51008"); OkxApiError.code is the number.
 * Order endpoints answer with envelope code "1" (all failed) / "2" (partially succeeded) and the real reason in
 * data[].sCode — the client lifts sCode (+ subCode) into the error.
 * Auth failures (key, sign, timestamp, IP) come as HTTP 401 with a JSON body; parameter errors as HTTP 400 + 51000.
 */
export const OKX_ERROR = {
  // ── general (50000~) ──
  OPERATION_FAILED: 1,
  PARTIAL_SUCCESS: 2,
  SERVICE_UNAVAILABLE: 50001, // HTTP 503
  ENDPOINT_TIMEOUT: 50004, // ⚠ outcome unknown ("does not mean that the request was successful or failed")
  RATE_LIMIT: 50011, // HTTP 200 or 429
  SYSTEM_BUSY: 50013, // HTTP 429
  SYSTEM_ERROR: 50026, // HTTP 500
  DEMO_UNAVAILABLE: 50038,
  TOO_FREQUENT: 50040,
  ORDER_RATE_LIMIT: 50061, // sub-account order rate limit
  // ── API key (50100~, mostly HTTP 401) ──
  API_FROZEN: 50100,
  ENV_MISMATCH: 50101, // live key sent to demo (or vice versa)
  TIMESTAMP_EXPIRED: 50102, // > 30 s off server time — syncServerTime()
  KEY_HEADER_EMPTY: 50103,
  PASSPHRASE_INCORRECT: 50105,
  IP_NOT_WHITELISTED: 50110,
  INVALID_API_KEY: 50111,
  INVALID_TIMESTAMP: 50112,
  INVALID_SIGN: 50113,
  INVALID_AUTHORIZATION: 50114,
  API_KEY_NOT_EXIST: 50119,
  NO_PERMISSION: 50120,
  IP_BLOCKED: 50121,
  // ── trade (51000~) ──
  PARAM_ERROR: 51000, // also: posSide missing/wrong in long/short mode
  INSTRUMENT_NOT_EXIST: 51001,
  POSITION_TIER_EXCEEDED: 51004, // cross long/short counts long+short (subCode 1102)
  ORDER_AMOUNT_EXCEEDS_MAX: 51005,
  PRICE_OUT_OF_LIMIT: 51006, // pxAmendType=1 lets the server clamp instead
  INSUFFICIENT_BALANCE: 51008, // subCode 1000 balance / 1001 margin …
  ORDER_BLOCKED: 51009,
  ACCOUNT_MODE_UNSUPPORTED: 51010,
  CLIENT_ORDER_ID_EXISTS: 51016,
  BELOW_MIN_ORDER: 51020,
  NOT_LISTED: 51021,
  CONTRACT_SUSPENDED: 51022,
  POSITION_NOT_EXIST: 51023,
  ACCOUNT_BLOCKED: 51024,
  CONTRACT_EXPIRED: 51027,
  CONTRACT_UNDER_DELIVERY: 51028,
  CONTRACT_BEING_SETTLED: 51029,
  FUNDING_FEE_BEING_SETTLED: 51030,
  REQUEST_TIMEOUT: 51054, // ⚠ HTTP 500, outcome unknown
  SZ_EXCEEDS_MAX: 51101,
  CLOSE_EXCEEDS_AVAILABLE: 51112,
  ORDER_AMOUNT_TOO_SMALL: 51120,
  NOT_LOT_MULTIPLE: 51121,
  AVAILABLE_BALANCE_ZERO: 51127,
  INSUFFICIENT_BALANCE_SIMPLE: 51131,
  ORDER_TIMEOUT: 51149, // ⚠ HTTP 500, outcome unknown
  PRECISION_EXCEEDED: 51150,
  COMPLIANCE_RESTRICTED: 51155,
  NO_POSITION_TO_CLOSE: 51169,
  ORDER_VALUE_EXCEEDS_MAX: 51185,
  PLATFORM_LEVERAGE_LIMIT: 51186,
  PLATFORM_POSITION_LIMIT: 51187,
  MARKET_VALUE_EXCEEDS_MAX: 51201,
  MARKET_AMOUNT_EXCEEDS_MAX: 51202,
  ORDER_AMOUNT_EXCEEDS_LIMIT: 51203,
  AMEND_IN_PROGRESS_LIMIT: 51513,
  ORDER_NOT_EXIST: 51603,
  // ── platform limits (54000~) ──
  OPEN_INTEREST_LIMIT: 54030,
  COLLATERAL_LIMIT_REDUCE_ONLY: 54035,
  // ── account settings (59000~) ──
  SETTINGS_NEED_FLAT: 59000,
  LEVERAGE_EXCEEDS_MAX: 59102,
  LEVERAGE_PENDING_CROSS_ORDERS: 59107,
  LEVERAGE_TOO_LOW: 59108,
  LEVERAGE_EQUITY_SHORT: 59109,
} as const;

/** Codes after which the request may or may not have been processed — reconcile before retrying. */
export const OKX_AMBIGUOUS_CODES: readonly number[] = [
  OKX_ERROR.ENDPOINT_TIMEOUT,
  OKX_ERROR.REQUEST_TIMEOUT,
  OKX_ERROR.ORDER_TIMEOUT,
  OKX_ERROR.SERVICE_UNAVAILABLE,
  OKX_ERROR.SYSTEM_BUSY,
  OKX_ERROR.SYSTEM_ERROR,
];

export const OKX_INST_TYPES = ['SPOT', 'MARGIN', 'SWAP', 'FUTURES', 'OPTION'] as const;
export const OKX_TD_MODES = ['cross', 'isolated', 'cash', 'spot_isolated'] as const;
export const OKX_MGN_MODES = ['cross', 'isolated'] as const;
export const OKX_POS_SIDES = ['long', 'short', 'net'] as const;
export const OKX_POS_MODES = ['long_short_mode', 'net_mode'] as const;
export const OKX_ORD_TYPES = [
  'market',
  'limit',
  'post_only',
  'fok',
  'ioc',
  'optimal_limit_ioc',
  'mmp',
  'mmp_and_post_only',
  'rpi',
] as const;
export const OKX_ALGO_ORD_TYPES = ['conditional', 'oco', 'chase', 'trigger', 'move_order_stop', 'twap', 'smart_iceberg'] as const;
export const OKX_TRIGGER_PX_TYPES = ['last', 'index', 'mark'] as const;
export const OKX_STP_MODES = ['cancel_maker', 'cancel_taker', 'cancel_both'] as const;

/** Candle bar sizes accepted by /market/candles (`1s` only on history-candles / WS). */
export const OKX_BARS = [
  '1s',
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1H',
  '2H',
  '4H',
  '6H',
  '12H',
  '1D',
  '2D',
  '3D',
  '1W',
  '1M',
  '3M',
  '6Hutc',
  '12Hutc',
  '1Dutc',
  '2Dutc',
  '3Dutc',
  '1Wutc',
  '1Mutc',
  '3Mutc',
] as const;

/** Funding/trading account ids used by transfers. */
export const OKX_ACCOUNT = { FUNDING: '6', TRADING: '18' } as const;

/**
 * WebSocket channel → endpoint, from each channel's "URL Path" in the docs. Channels not listed default to `public`.
 * Candle-family channels match by prefix (candle*, mark-price-candle*, index-candle*, sprd-candle*) — business.
 */
export const OKX_WS_PRIVATE_CHANNELS = [
  'account',
  'positions',
  'balance_and_position',
  'liquidation-warning',
  'account-greeks',
  'orders',
  'fills',
] as const;
/** Business endpoint, no login. */
export const OKX_WS_BUSINESS_CHANNELS = [
  'trades-all',
  'public-struc-block-trades',
  'public-block-trades',
  'block-tickers',
  'sprd-bbo-tbt',
  'sprd-books5',
  'sprd-books-l2-tbt',
  'sprd-public-trades',
  'sprd-tickers',
] as const;
/** Business endpoint, login required. */
export const OKX_WS_BUSINESS_LOGIN_CHANNELS = [
  'orders-algo',
  'algo-advance',
  'grid-orders-spot',
  'grid-orders-contract',
  'grid-positions',
  'grid-sub-orders',
  'algo-recurring-buy',
  'rfqs',
  'quotes',
  'struc-block-trades',
  'sprd-orders',
  'sprd-trades',
  'deposit-info',
  'withdrawal-info',
  'economic-calendar',
] as const;

/**
 * WebSocket trading operations. Order-book ops go to the private endpoint, spread ops to the business endpoint
 * (both after login). Order-book order ops identify the instrument by `instIdCode` (from Get instruments).
 */
export const OKX_WS_TRADE_OPS = {
  order: 'private',
  'batch-orders': 'private',
  'cancel-order': 'private',
  'batch-cancel-orders': 'private',
  'amend-order': 'private',
  'batch-amend-orders': 'private',
  'mass-cancel': 'private',
  'sprd-order': 'business',
  'sprd-amend-order': 'business',
  'sprd-cancel-order': 'business',
  'sprd-mass-cancel': 'business',
} as const;
export type OkxWsTradeOp = keyof typeof OKX_WS_TRADE_OPS;
