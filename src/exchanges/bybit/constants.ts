/**
 * Bybit V5 constants: hosts, error codes and enums.
 * Docs: https://bybit-exchange.github.io/docs/v5/guide , /v5/ws/connect , /v5/demo , /v5/error , /v5/enum
 */

/**
 * mainnet / testnet / demo differ only by host; paths, payloads and signing are identical.
 * Keys are valid only on the environment that issued them (a mainnet key on testnet → 10003).
 */
export type BybitEnv = 'mainnet' | 'testnet' | 'demo';
export const BYBIT_ENVS: readonly BybitEnv[] = ['mainnet', 'testnet', 'demo'];

export const BYBIT_REST_URL: Record<BybitEnv, string> = {
  mainnet: 'https://api.bybit.com',
  testnet: 'https://api-testnet.bybit.com',
  // Demo trading (keys created from mainnet → "Demo Trading"). Not every endpoint is available.
  demo: 'https://api-demo.bybit.com',
};

/** Append `/v5/public/{category}`, `/v5/private`, `/v5/trade` or `/v5/public/misc/status`. */
export const BYBIT_WS_HOST: Record<BybitEnv, string> = {
  mainnet: 'wss://stream.bybit.com',
  testnet: 'wss://stream-testnet.bybit.com',
  // Demo only serves private streams; public data is mainnet's. WS trade is not supported on demo.
  demo: 'wss://stream-demo.bybit.com',
};

/** Regional mainnet REST hosts (guide → "Authentication"). Pass one as `baseUrl`. */
export const BYBIT_REGIONAL_REST_URLS = {
  bytick: 'https://api.bytick.com',
  turkey: 'https://api.bybit.tr',
  kazakhstan: 'https://api.bybit.kz',
  georgia: 'https://api.bybitgeorgia.ge',
  uae: 'https://api.bybit.ae',
  eea: 'https://api.bybit.eu',
  indonesia: 'https://api.bybit.id',
  japan: 'https://api.manepa.jp',
  hongkong: 'https://api.spark-fintech.com',
} as const;

/**
 * Docs default is 5000 ms. 10000 ms absorbs network latency and clock drift (fewer 10002 errors;
 * production observation).
 */
export const DEFAULT_RECV_WINDOW = 10_000;

/** Frequently branched-on retCodes (docs /v5/error). Branch on codes, never on retMsg text. */
export const BYBIT_ERROR = {
  PARAM_ERROR: 10001,
  /** Local clock drift — call syncServerTime(). */
  TIMESTAMP_OUT_OF_WINDOW: 10002,
  /** Includes key/environment mismatch (mainnet vs testnet vs demo). */
  INVALID_API_KEY: 10003,
  INVALID_SIGN: 10004,
  PERMISSION_DENIED: 10005,
  RATE_LIMIT: 10006,
  UNMATCHED_IP: 10010,
  SERVER_ERROR: 10016,
  UTA_ONLY: 10028,
  ORDER_NOT_EXISTS: 110001,
  INSUFFICIENT_BALANCE: 110007,
  ORDER_FINISHED: 110008,
  ORDER_CANCELLED: 110010,
  QTY_TRUNCATED_TO_ZERO: 110017,
  POSITION_EXISTS: 110024,
  /** Position mode is already the requested one. */
  POSITION_MODE_NOT_MODIFIED: 110025,
  MARGIN_MODE_NOT_MODIFIED: 110026,
  HAS_OPEN_ORDERS: 110028,
  /** Leverage is already the requested value. */
  LEVERAGE_NOT_MODIFIED: 110043,
  DUPLICATE_ORDER_LINK_ID: 110072,
  NOTIONAL_TOO_SMALL: 110094,
  /** Means "TP/SL not modified" but is also used for missing params — do not treat as success. */
  TPSL_NOT_MODIFIED: 34040,
  /** WS trade (/v5/trade) only. */
  WS_DUPLICATE_REQ_ID: 20006,
  /** WS trade service restarting — open a new connection. */
  WS_TRADE_RESTARTING: 10019,
} as const;

// ─── Enums (docs /v5/enum) ─────────────────────────────────────────────

/** Product categories of the V5 unified API (docs /v5/enum#category). */
export const BYBIT_CATEGORIES = ['spot', 'linear', 'inverse', 'option'] as const;
/** Futures / perpetuals: leverage, position mode, margin, closed P&L. */
export const BYBIT_DERIV_CATEGORIES = ['linear', 'inverse'] as const;
/** Categories that hold positions (position list, trading-stop, delivery records). */
export const BYBIT_POSITION_CATEGORIES = ['linear', 'inverse', 'option'] as const;

export const KLINE_INTERVALS = ['1', '3', '5', '15', '30', '60', '120', '240', '360', '720', 'D', 'W', 'M'] as const;
/** Open interest / long-short ratio periods. (The enum page lists `4d` for the ratio, which returns nothing.) */
export const INTERVAL_TIMES = ['5min', '15min', '30min', '1h', '4h', '1d'] as const;
export const TIME_IN_FORCE = ['GTC', 'IOC', 'FOK', 'PostOnly', 'RPI'] as const;
export const TRIGGER_BY = ['LastPrice', 'IndexPrice', 'MarkPrice'] as const;
export const SMP_TYPES = ['None', 'CancelMaker', 'CancelTaker', 'CancelBoth'] as const;
export const ORDER_FILTERS = ['Order', 'tpslOrder', 'StopOrder', 'OcoOrder', 'BidirectionalTpslOrder'] as const;
export const ORDER_STATUSES = [
  'New',
  'PartiallyFilled',
  'Untriggered',
  'Rejected',
  'PartiallyFilledCanceled',
  'Filled',
  'Cancelled',
  'Triggered',
  'Deactivated',
] as const;
/** Terminal order states (used by waitOrderFinal). */
export const FINAL_ORDER_STATUSES = ['Filled', 'Cancelled', 'PartiallyFilledCanceled', 'Rejected', 'Deactivated'] as const;
export const EXEC_TYPES = [
  'Trade',
  'AdlTrade',
  'Funding',
  'BustTrade',
  'Delivery',
  'Settle',
  'BlockTrade',
  'MovePosition',
] as const;
/** accountType for transfers / balances (UTA era: UNIFIED and FUND). */
export const ACCOUNT_TYPES = ['UNIFIED', 'FUND'] as const;
export const CONVERT_ACCOUNT_TYPES = [
  'eb_convert_uta',
  'eb_convert_funding',
  'eb_convert_spot',
  'eb_convert_contract',
  'eb_convert_inverse',
] as const;
export const MARGIN_MODES = ['ISOLATED_MARGIN', 'REGULAR_MARGIN', 'PORTFOLIO_MARGIN'] as const;
export const DCP_PRODUCTS = ['OPTIONS', 'DERIVATIVES', 'SPOT'] as const;

/** Max orders per REST batch request (docs /v5/order/batch-place: option 5, inverse 20, linear 20, spot 10). */
export const BATCH_LIMIT: Record<string, number> = { linear: 20, inverse: 20, spot: 10, option: 5 };
/** Max orders per WebSocket batch request (docs /v5/websocket/trade/guideline: option 20, inverse 20, linear 20, spot 10). */
export const WS_BATCH_LIMIT: Record<string, number> = { linear: 20, inverse: 20, spot: 10, option: 20 };

/** Orderbook depths per category (REST limit / WS `orderbook.{depth}` topics, docs /v5/websocket/public/orderbook). */
export const WS_ORDERBOOK_DEPTHS: Record<string, readonly number[]> = {
  spot: [1, 50, 200, 1000],
  linear: [1, 50, 200, 1000],
  inverse: [1, 50, 200, 1000],
  option: [25, 100],
};

/** Historical volatility periods in days (docs /v5/enum#optionperiod; SOL stops at 90). */
export const OPTION_PERIODS = [7, 14, 21, 30, 60, 90, 180, 270] as const;
/** Pro API rate-limit business types (docs /v5/enum#biztype). */
export const API_LIMIT_BIZ_TYPES = ['SPOT', 'DERIVATIVES', 'OPTIONS'] as const;
