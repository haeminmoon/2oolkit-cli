/**
 * Flipster Trading API constants.
 * Docs: https://api-docs.flipster.io (REST + WebSocket, HMAC-SHA256 auth).
 */

export const FLIPSTER_ID = 'flipster';

/** Production host — the only environment (sandbox "will be introduced in future updates"). */
export const FLIPSTER_BASE_URL = 'https://trading-api.flipster.io';
/** Every REST route lives under this versioned prefix; it is part of the signed path. */
export const FLIPSTER_BASE_PATH = '/api/v1';
export const FLIPSTER_WS_PATH = '/api/v1/stream';
export const FLIPSTER_WS_URL = 'wss://trading-api.flipster.io/api/v1/stream';

/**
 * `api-expires` = now + this many seconds. It is an absolute Unix timestamp, so a generous 30 s margin
 * absorbs client/server clock drift.
 */
export const DEFAULT_EXPIRES_OFFSET_SEC = 30;

export const ORDER_SIDES = ['BUY', 'SELL'] as const;
/**
 * `OrderType` enum is MARKET | LIMIT | STOP_MARKET. STOP_LIMIT appears only in the Place Order
 * `price`/`limitPrice` field descriptions (not in the enum) — accepted here, may be rejected server-side.
 */
export const ORDER_TYPES = ['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'] as const;
/** Place Order / position endpoints accept GTC or IOC (FOK only appears in responses). */
export const TIME_IN_FORCE = ['GTC', 'IOC'] as const;
export const MARGIN_TYPES = ['CROSS', 'ISOLATED'] as const;
export const TRADE_MODES = ['ONE_WAY', 'MULTIPLE_POSITIONS'] as const;
export const TPSL_ORDER_TYPES = ['MARKET', 'LIMIT'] as const;
export const PRICE_MATCH_STRATEGIES = ['PRICE_MATCH_STRATEGY_COUNTERPARTY_1'] as const;
export const PRODUCT_TYPES = ['SPOT', 'PERPETUAL'] as const;
export const EXEC_TYPES = ['INVALID', 'NEW', 'TRADE', 'CANCELED', 'REPLACED', 'REJECTED', 'TRIGGERED', 'FUNDING'] as const;
export const KLINE_INTERVALS = ['1', '3', '5', '15', '30', '60', '120', '180', '240', '360', '720', '1D', '1W', '1M'] as const;

/** Kline `limit` bounds from the spec (default 100). */
export const KLINE_LIMIT_MIN = 100;
export const KLINE_LIMIT_MAX = 1000;
/** Leverage bounds from the Set Leverage spec (the contract's maxLeverage may be lower). */
export const LEVERAGE_MIN = 1;
export const LEVERAGE_MAX = 100;

/** Documented WebSocket topics. Public market topics still need an authenticated handshake. */
export const WS_ACCOUNT_TOPICS = ['account', 'account.margin', 'account.balance', 'account.position'] as const;
