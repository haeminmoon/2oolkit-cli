/**
 * QFEX endpoints and enums.
 * Docs: https://docs.qfex.com (REST: https://api.qfex.com/openapi.yaml, WS: /websocket/trade.yaml, /websocket/mds.yaml)
 */

export const QFEX_ID = 'qfex';

export type QfexEnv = 'prod' | 'uat';

export interface QfexEndpoints {
  /** REST API (market data, account, subaccounts, leverage, transfers). */
  rest: string;
  /** Funding service (crypto deposit addresses, withdrawals). */
  banker: string;
  /** Authenticated trade WebSocket (order entry, private streams, WS-only queries). */
  trade: string;
  /** Public market-data WebSocket. */
  mds: string;
}

/**
 * Production runs on qfex.com. UAT (`qfex.io`) is a separate exchange instance with no real funds — the same API,
 * but prod keys are rejected there (that is the "api.qfex.io → 401 invalid HMAC signature" seen in production).
 */
export const QFEX_ENDPOINTS: Record<QfexEnv, QfexEndpoints> = {
  prod: {
    rest: 'https://api.qfex.com',
    banker: 'https://banker.qfex.com',
    trade: 'wss://trade.qfex.com',
    mds: 'wss://mds.qfex.com',
  },
  uat: {
    rest: 'https://api.qfex.io',
    banker: 'https://banker.qfex.io',
    trade: 'wss://trade.qfex.io',
    mds: 'wss://mds.qfex.io',
  },
};

/**
 * Builder code attached to every trade-WebSocket session (auth `params.builder_code`) unless overridden.
 * It is a public identifier, not a secret.
 * Set the `builderCode` setting to `none` to send no builder code.
 */
export const QFEX_DEFAULT_BUILDER_CODE = 'cb07663a-bcf5-49c5-acc2-96f5d5b062de';

// ─── Enums (https://docs.qfex.com/api-reference/enums) ─────────────────────────────

export const QFEX_SIDES = ['BUY', 'SELL'] as const;
export type QfexSide = (typeof QFEX_SIDES)[number];

/** Order types accepted by `add_order`. TAKE_PROFIT / STOP_LOSS create standalone stop orders. */
export const QFEX_ORDER_TYPES = ['LIMIT', 'MARKET', 'ALO', 'TAKE_PROFIT', 'STOP_LOSS'] as const;
export type QfexOrderType = (typeof QFEX_ORDER_TYPES)[number];

export const QFEX_STOP_ORDER_TYPES = ['TAKE_PROFIT', 'STOP_LOSS'] as const;
export type QfexStopOrderType = (typeof QFEX_STOP_ORDER_TYPES)[number];

export const QFEX_TIME_IN_FORCE = ['GTC', 'IOC', 'FOK'] as const;
export type QfexTimeInForce = (typeof QFEX_TIME_IN_FORCE)[number];

export const QFEX_CANCEL_ID_TYPES = ['order_id', 'client_order_id', 'twap_id', 'client_twap_id'] as const;
export type QfexCancelIdType = (typeof QFEX_CANCEL_ID_TYPES)[number];

/** Trade WebSocket subscription channels. */
export const QFEX_TRADE_CHANNELS = ['order_responses', 'fills', 'positions', 'balances', 'stop_orders'] as const;
export type QfexTradeChannel = (typeof QFEX_TRADE_CHANNELS)[number];

/** Market-data WebSocket channels (mds.qfex.com). */
export const QFEX_MDS_CHANNELS = [
  'level2',
  'trade',
  'bbo',
  'candle',
  'underlier',
  'mark_price',
  'funding',
  'open_interest',
  'minmax_price',
  'market_stats',
] as const;
export type QfexMdsChannel = (typeof QFEX_MDS_CHANNELS)[number];

/** Candle resolutions (REST `resolution` and MDS `intervals`). Other values → 400 "unsupported resolution". */
export const QFEX_CANDLE_RESOLUTIONS = ['1MIN', '5MINS', '15MINS', '30MINS', '1HOUR', '4HOURS', '1DAY'] as const;
export type QfexCandleResolution = (typeof QFEX_CANDLE_RESOLUTIONS)[number];

/** Friendly aliases → resolution. */
export const QFEX_CANDLE_ALIASES: Record<string, QfexCandleResolution> = {
  '1m': '1MIN',
  '5m': '5MINS',
  '15m': '15MINS',
  '30m': '30MINS',
  '1h': '1HOUR',
  '60m': '1HOUR',
  '4h': '4HOURS',
  '240m': '4HOURS',
  '1d': '1DAY',
};

export const QFEX_CANDLE_MINUTES: Record<QfexCandleResolution, number> = {
  '1MIN': 1,
  '5MINS': 5,
  '15MINS': 15,
  '30MINS': 30,
  '1HOUR': 60,
  '4HOURS': 240,
  '1DAY': 1440,
};

export const QFEX_FUNDING_NETWORKS = ['ARBITRUM_ONE', 'TRON'] as const;
export type QfexFundingNetwork = (typeof QFEX_FUNDING_NETWORKS)[number];

export const QFEX_MARGIN_MODES = ['cross', 'isolated'] as const;
export type QfexMarginMode = (typeof QFEX_MARGIN_MODES)[number];

/** USD deposit rails for `GET /fiat-address` (programmatic-funding guide). */
export const QFEX_FIAT_DEPOSIT_RAILS = ['ach_push', 'wire', 'fednow'] as const;
export type QfexFiatDepositRail = (typeof QFEX_FIAT_DEPOSIT_RAILS)[number];

/** USD withdrawal rails for `POST /fiat-withdraw` (programmatic-funding guide). */
export const QFEX_FIAT_WITHDRAW_RAILS = ['ach_push', 'wire'] as const;
export type QfexFiatWithdrawRail = (typeof QFEX_FIAT_WITHDRAW_RAILS)[number];

/** `POST /bank-account` account `type`. */
export const QFEX_BANK_ACCOUNT_TYPES = ['checking', 'savings'] as const;
export type QfexBankAccountType = (typeof QFEX_BANK_ACCOUNT_TYPES)[number];

/** `GET /market-holidays` `market` enum (OpenAPI). */
export const QFEX_HOLIDAY_MARKETS = ['us_equities', 'us_futures', 'kr_equities', 'se_equities', 'jp_equities', 'cn_equities'] as const;
export type QfexHolidayMarket = (typeof QFEX_HOLIDAY_MARKETS)[number];

/** Order statuses meaning "the engine accepted the request" (later fills/cancels may follow). Everything else is a rejection. */
export const QFEX_ACCEPTED_STATUSES: ReadonlySet<string> = new Set([
  'ACK',
  'FILLED',
  'MODIFIED',
  'CANCELLED',
  'CANCELLED_STP',
  'IOC_CANCELLED',
  'IOC_PARTIALLY_FILLED',
  'EXPIRED',
]);

export const isQfexRejectedStatus = (status: string): boolean => !QFEX_ACCEPTED_STATUSES.has(status);

/** `client_order_id` / `client_twap_id` length bounds (server rejects outside 1–36, measured in production). */
export const QFEX_CLIENT_ID_MAX = 36;

/** `/user/positions` on an account that never deposited answers 500 with this detail (measured). */
export const QFEX_NO_BALANCE_DETAIL = 'position balance not found';

export const QFEX_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const QFEX_DOCS = [
  'https://docs.qfex.com/api-reference/introduction',
  'https://api.qfex.com/openapi.yaml',
  'https://docs.qfex.com/api-reference/funding-openapi.yaml',
  'https://docs.qfex.com/websocket/main',
  'https://docs.qfex.com/websocket/trade.yaml',
  'https://docs.qfex.com/websocket/mds.yaml',
  'https://docs.qfex.com/api-reference/programmatic-funding',
];
