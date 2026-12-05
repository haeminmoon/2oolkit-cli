/**
 * Toss Securities Open API constants.
 * Source of truth: https://developers.tossinvest.com/llms.txt →
 *   REST  https://openapi.tossinvest.com/openapi-docs/latest/openapi.json   (OpenAPI 3.1, v1.2.32)
 *   WS    https://openapi.tossinvest.com/openapi-docs/latest/asyncapi.json  (AsyncAPI 3.0, v1.2.3)
 *   Guide https://openapi.tossinvest.com/openapi-docs/overview.md
 */

export const TOSS_BASE_URL = 'https://openapi.tossinvest.com';
export const TOSS_WS_URL = 'wss://openapi-ws.tossinvest.com/ws/v1';
export const TOSS_TOKEN_PATH = '/oauth2/token';
/** Token-signing public keys. Named in llms.txt ("OAuth2 token issuance and JWKS"); path found by live probe (not in openapi.json). */
export const TOSS_JWKS_PATH = '/oauth2/jwks';

/** Account/asset/order/conditional-order calls carry the account's `accountSeq` in this header. */
export const TOSS_ACCOUNT_HEADER = 'X-Tossinvest-Account';

/** Re-issue the cached token when it is this close to expiry (tokens live 24h; one valid token per client). */
export const TOKEN_REFRESH_MARGIN_MS = 60_000;

/** 401 codes after which a fresh token may fix the call (one retry). `edge-blocked` = header missing → not retried. */
export const TOKEN_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid-token',
  'expired-token',
  'token-revoked',
  'login-user-not-found',
]);

// ─── Per-request limits (from the parameter schemas) ─────────────────────────
export const MAX_SYMBOLS = 200; // /prices, /stocks, /market-indicators/prices
export const MAX_TRADES = 50; // /trades count
export const MAX_CANDLES = 200; // /candles, /market-indicators/{symbol}/candles count
export const MAX_TREND_RECORDS = 100; // /stocks/{symbol}/{trend} and indicator investor-trading count
export const MAX_RANKINGS = 100; // /rankings, /rankings/investor-trading count
export const MAX_PAGE_LIMIT = 100; // /orders (CLOSED), /transactions, /conditional-orders limit
export const MAX_NUMERIC_LENGTH = 30; // quantity / price / orderAmount maxLength
export const MAX_CLIENT_ORDER_ID_LENGTH = 36;

/** KR order value thresholds (KRW): ≥ 1억 needs confirmHighValueOrder, > 30억 is always rejected. */
export const HIGH_VALUE_ORDER_KRW = '100000000';
export const MAX_ORDER_AMOUNT_KRW = '3000000000';

// ─── Request enums ───────────────────────────────────────────────────────────
export const CURRENCIES = ['KRW', 'USD'] as const;
export type TossCurrencyCode = (typeof CURRENCIES)[number];

export const MARKET_COUNTRIES = ['KR', 'US'] as const;
export type TossMarketCountryCode = (typeof MARKET_COUNTRIES)[number];

export const ORDER_SIDES = ['BUY', 'SELL'] as const;
export type TossOrderSide = (typeof ORDER_SIDES)[number];

export const ORDER_TYPES = ['LIMIT', 'MARKET'] as const;
export type TossOrderType = (typeof ORDER_TYPES)[number];

/** DAY (default) · CLS = at the close (US + LIMIT only) · OPG = at the open (KR only, LIMIT or MARKET). */
export const TIME_IN_FORCE = ['DAY', 'CLS', 'OPG'] as const;
export type TossTimeInForce = (typeof TIME_IN_FORCE)[number];

export const ORDER_STATUS_FILTERS = ['OPEN', 'CLOSED'] as const;
export type TossOrderStatusFilter = (typeof ORDER_STATUS_FILTERS)[number];

export const CANDLE_INTERVALS = ['1m', '1d'] as const;
export type TossCandleInterval = (typeof CANDLE_INTERVALS)[number];

export const STOCK_MARKETS = ['KOSPI', 'KOSDAQ', 'NYSE', 'NASDAQ', 'AMEX', 'KR_ETC', 'US_ETC'] as const;
export type TossStockMarket = (typeof STOCK_MARKETS)[number];

export const LISTING_STATUSES = ['SCHEDULED', 'ACTIVE', 'DELISTED'] as const;
export type TossListingStatus = (typeof LISTING_STATUSES)[number];

export const SECURITY_TYPES = [
  'STOCK',
  'FOREIGN_STOCK',
  'DEPOSITARY_RECEIPT',
  'INFRASTRUCTURE_FUND',
  'REIT',
  'ETF',
  'FOREIGN_ETF',
  'ETN',
  'STOCK_WARRANTS',
] as const;
export type TossSecurityType = (typeof SECURITY_TYPES)[number];

export const RANKING_TYPES = [
  'MARKET_TRADING_AMOUNT',
  'MARKET_TRADING_VOLUME',
  'TOP_GAINERS',
  'TOP_LOSERS',
  'TOSS_SECURITIES_TRADING_AMOUNT',
  'TOSS_SECURITIES_TRADING_VOLUME',
] as const;
export type TossRankingType = (typeof RANKING_TYPES)[number];

export const RANKING_DURATIONS = ['realtime', '1d', '1w', '1mo', '3mo', '6mo', '1y'] as const;
export type TossRankingDuration = (typeof RANKING_DURATIONS)[number];

export const SECTOR_RANKING_TYPES = ['TOP_GAINERS', 'MARKET_TRADING_AMOUNT'] as const;
export type TossSectorRankingType = (typeof SECTOR_RANKING_TYPES)[number];

export const SECTOR_RANKING_DURATIONS = ['1d', '1w', '1mo', '3mo', '6mo', '1y'] as const;
export type TossSectorRankingDuration = (typeof SECTOR_RANKING_DURATIONS)[number];

/** Market indicator symbol catalog (8 symbols). Bonds support `1d` candles only. */
export const INDICATOR_SYMBOLS = [
  'KOSPI',
  'KOSDAQ',
  'KR_BOND_2Y',
  'KR_BOND_3Y',
  'KR_BOND_5Y',
  'KR_BOND_10Y',
  'KR_BOND_20Y',
  'KR_BOND_30Y',
] as const;
export const INDICATOR_INVESTOR_SYMBOLS = ['KOSPI', 'KOSDAQ'] as const;
export type TossIndicatorInvestorSymbol = (typeof INDICATOR_INVESTOR_SYMBOLS)[number];
export const INDICATOR_INVESTOR_INTERVALS = ['1d', '1w', '1mo', '1y'] as const;
export type TossIndicatorInvestorInterval = (typeof INDICATOR_INVESTOR_INTERVALS)[number];

export const TRANSACTION_TYPES = [
  'BUY',
  'SELL',
  'SECURITIES_TRANSFER_IN',
  'SECURITIES_TRANSFER_OUT',
  'DEPOSIT',
  'WITHDRAWAL',
  'EXCHANGE_IN',
  'EXCHANGE_OUT',
  'DIVIDEND',
  'INTEREST',
  'FEE',
] as const;
export type TossTransactionTypeCode = (typeof TRANSACTION_TYPES)[number];

export const CONDITIONAL_ORDER_KINDS = ['SINGLE', 'OCO', 'OTO'] as const;
export type TossConditionalOrderKind = (typeof CONDITIONAL_ORDER_KINDS)[number];

/** WebSocket subscription types; topics are `<type>:<code>` (e.g. `trade:us:AAPL`, `personal:order:3`). */
export const STREAM_TYPES = [
  'trade:us',
  'trade:kr',
  'orderbook:us',
  'orderbook:kr',
  'personal:order',
  'personal:conditional-order',
] as const;
export type TossStreamType = (typeof STREAM_TYPES)[number];

/** Max subscriptions (sum of `codes`, account seqs included) per connection. */
export const STREAM_MAX_TOPICS = 100;
/** The server drops a connection after 180s without client frames; PING every 60s is recommended. */
export const STREAM_PING_INTERVAL_MS = 60_000;

// ─── Patterns ────────────────────────────────────────────────────────────────
/** KRX: 6-char code (005930, 0101N0); US: ticker (AAPL, BRK.B). */
export const SYMBOL_PATTERN = /^[A-Za-z0-9.-]+$/;
export const INDICATOR_SYMBOL_PATTERN = /^[A-Za-z0-9_]+$/;
export const SECTOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const CLIENT_ORDER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,36}$/;
/** KR codes start with a digit (005930, 0101N0, 0167A0); US tickers start with a letter. */
export const KR_SYMBOL_PATTERN = /^\d[0-9A-Z]{5}$/;

// ─── Rate limits (client × API group, requests per second; overview.md) ───────
export const RATE_LIMIT_TPS = {
  AUTH: 5,
  ACCOUNT: 1,
  ASSET: 5,
  TRANSACTION: 5,
  STOCK: 5,
  STOCK_ALL: 1,
  STOCK_TRADING_TREND: 10,
  MARKET_INFO: 3,
  MARKET_DATA: 15,
  MARKET_DATA_CHART: 20,
  RANKING: 5,
  MARKET_INDICATOR_PRICE: 10,
  MARKET_INDICATOR: 10,
  MARKET_INDICATOR_CHART: 5,
  SECTOR: 5,
  SECTOR_RANKING: 5,
  ORDER: 10,
  ORDER_HISTORY: 5,
  ORDER_INFO: 6,
  CONDITIONAL_ORDER: 5,
  CONDITIONAL_ORDER_HISTORY: 10,
} as const;
export type TossRateLimitGroup = keyof typeof RATE_LIMIT_TPS;

/** Peak-hour (09:00–09:10 KST) overrides. */
export const RATE_LIMIT_PEAK_TPS: Partial<Record<TossRateLimitGroup, number>> = { ORDER_INFO: 3 };
