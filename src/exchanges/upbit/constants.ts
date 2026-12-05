/**
 * Upbit endpoints and enumerations.
 * Docs: https://docs.upbit.com/kr/reference (Korea) · https://global-docs.upbit.com/reference (SG / ID / TH)
 */

/** Upbit operates separate exchanges per region; the API surface is the same. */
export type UpbitRegion = 'kr' | 'sg' | 'id' | 'th';

export const UPBIT_REGIONS: readonly UpbitRegion[] = ['kr', 'sg', 'id', 'th'];

/** REST host per region (no trailing slash — Upbit rejects `//` in paths since 2026-11-16). */
export const UPBIT_REST_HOSTS: Record<UpbitRegion, string> = {
  kr: 'https://api.upbit.com',
  sg: 'https://sg-api.upbit.com',
  id: 'https://api.upbit.co.id',
  th: 'https://th-api.upbit.com',
};

/** WebSocket host per region. */
export const UPBIT_WS_HOSTS: Record<UpbitRegion, string> = {
  kr: 'wss://api.upbit.com',
  sg: 'wss://sg-api.upbit.com',
  id: 'wss://api.upbit.co.id',
  th: 'wss://th-api.upbit.com',
};

/**
 * WebSocket endpoint per data type:
 *   public  → ticker, trade, orderbook, candle.*                 (no auth)
 *   private → myOrder, myAsset, announcement                     (JWT)
 *   info    → indicator, indicator_signal (KR only)              (JWT, no key scope needed)
 */
export type UpbitWsEndpoint = 'public' | 'private' | 'info';

export const UPBIT_WS_PATHS: Record<UpbitWsEndpoint, string> = {
  public: '/websocket/v1',
  private: '/websocket/v1/private',
  info: '/websocket/v1/info',
};

export const UPBIT_MINUTE_UNITS = [1, 3, 5, 10, 15, 30, 60, 240] as const;

export const UPBIT_ORDER_TYPES = ['limit', 'price', 'market', 'best'] as const;
export const UPBIT_TIME_IN_FORCE = ['ioc', 'fok', 'post_only'] as const;
export const UPBIT_SMP_TYPES = ['cancel_maker', 'cancel_taker', 'reduce', 'none'] as const;
export const UPBIT_TWO_FACTOR_TYPES = ['kakao', 'naver', 'hana'] as const;
export const UPBIT_WITHDRAW_STATES = ['WAITING', 'PROCESSING', 'DONE', 'FAILED', 'CANCELLED', 'REJECTED'] as const;
export const UPBIT_DEPOSIT_STATES = [
  'PROCESSING',
  'ACCEPTED',
  'CANCELLED',
  'REJECTED',
  'TRAVEL_RULE_SUSPECTED',
  'REFUNDING',
  'REFUNDED',
] as const;
export const UPBIT_TRANSFER_STATES = ['submitted', 'processing', 'done', 'failed'] as const;
export const UPBIT_ANNOUNCEMENT_CATEGORIES = [
  'notice',
  'trade',
  'wallet',
  'maintenance',
  'digital_asset',
  'nft',
  'service',
  'event',
] as const;
/** WebSocket candle types: `candle.<interval>`. */
export const UPBIT_WS_CANDLE_INTERVALS = ['1s', '1m', '3m', '5m', '10m', '15m', '30m', '60m', '240m'] as const;
/** Timeframes accepted by the indicator streams. */
export const UPBIT_INDICATOR_TIMEFRAMES = ['5m', '15m', '60m', '240m', '1d'] as const;
export const UPBIT_WS_FORMATS = ['DEFAULT', 'SIMPLE', 'JSON_LIST', 'SIMPLE_LIST'] as const;
