/**
 * Arcus constants — hosts, EIP-712 domain parameters and the ordersign enums.
 * Source: https://docs.arcus.xyz/api-reference/introduction, /authentication, /exchange/submit-withdrawal.
 */

export type ArcusEnv = 'mainnet' | 'testnet';

/** Mainnet and testnet share paths, payloads and signing — only the host differs. */
export const ARCUS_HTTP_URL: Record<ArcusEnv, string> = {
  mainnet: 'https://api.arcus.xyz',
  testnet: 'https://api.testnet.arcus.xyz',
};

export const ARCUS_WS_URL: Record<ArcusEnv, string> = {
  mainnet: 'wss://api.arcus.xyz/v1/ws',
  testnet: 'wss://api.testnet.arcus.xyz/v1/ws',
};

/** Robinhood Chain ids — the EIP-712 `chainId` for createApiKey / revokeApiKey / withdraw / transfer. */
export const ARCUS_CHAIN_ID: Record<ArcusEnv, number> = {
  mainnet: 4663,
  testnet: 46630,
};

/** BridgeVault — EIP-712 `verifyingContract` for withdraw / transfer, and the on-chain deposit contract. */
export const ARCUS_BRIDGE_VAULT: Record<ArcusEnv, string> = {
  mainnet: '0x14b107cf534239c59571b066cb6497a321da897c',
  testnet: '0x9a6d3499149fea853efe775a3577701539054eaf',
};

export const EIP712_DOMAIN_NAME = {
  apiKey: 'Arcus API Key',
  withdraw: 'Arcus Withdraw',
  spotWithdraw: 'Arcus Spot Withdraw',
  transfer: 'Arcus Transfer',
} as const;

// ─── ordersign (Scheme 1) enums ──────────────────────────────────────────────

/** `op` of the typed canonical payload. */
export const ORDERSIGN_OP = {
  PLACE: 1,
  CANCEL: 2,
  MODIFY: 3,
  /** TPSL / conditional order (same fields as PLACE). */
  PLACE_UNTRIGGERED: 4,
  WITHDRAW: 5,
  TRANSFER: 6,
} as const;

export const ORDER_SIDES = ['BUY', 'SELL'] as const;
export type OrderSide = (typeof ORDER_SIDES)[number];

export const ORDER_TYPES = ['LIMIT', 'MARKET'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/** Submission time-in-force. Reads report a resting GTT order as `GTC` (same bucket). */
export const TIME_IN_FORCES = ['GTT', 'IOC', 'FOK', 'ALO'] as const;
export type TimeInForce = (typeof TIME_IN_FORCES)[number];

export const TPSL_TYPES = ['STOP_LOSS', 'TAKE_PROFIT'] as const;
export type TpslType = (typeof TPSL_TYPES)[number];

export const BATCH_GROUPINGS = ['na', 'partialTpsl', 'positionTpsl', 'entryTpsl'] as const;
export type BatchGrouping = (typeof BATCH_GROUPINGS)[number];

export const ORDERSIGN_SIDE: Record<OrderSide, number> = { BUY: 0, SELL: 1 };
export const ORDERSIGN_TIF: Record<TimeInForce, number> = { GTT: 0, FOK: 1, IOC: 2, ALO: 3 };

export const CANDLE_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w'] as const;
export type CandleTimeframe = (typeof CANDLE_TIMEFRAMES)[number];

/** Order-history status filter values (`GET /v1/orders`, `GET /v1/openOrders`). */
export const ORDER_STATUS_FILTERS = ['OPEN', 'UNTRIGGERED', 'FILLED', 'CANCELED', 'REJECTED', 'LIQUIDATED', 'ADL'] as const;
export type OrderStatusFilter = (typeof ORDER_STATUS_FILTERS)[number];

export const FILL_ROLES = ['MAKER', 'TAKER'] as const;
export type FillRole = (typeof FILL_ROLES)[number];

/** Subaccount indexes are 0–9. API keys may also use 255 = all subaccounts. */
export const MAX_ACCOUNT_INDEX = 9;
export const ALL_SUBACCOUNTS = 255;

/** Default label for wallet-derived API keys. Bump the version to rotate. */
export const DEFAULT_KEY_LABEL = 'arcus-api-key-v1';
/** Default API wallet name for createApiKey. */
export const DEFAULT_API_WALLET_NAME = '2oolkit';
/**
 * Default key lifetime in days. The server caps at 180 days from *its* clock; keep one day
 * of headroom because a local clock even slightly ahead gets "must be at most 180 days from now".
 */
export const DEFAULT_KEY_VALID_DAYS = 179;
/** Default order expiry: now + 40 days (the server requires at least one month ahead). */
export const DEFAULT_GOOD_TIL_DAYS = 40;

/** Public WebSocket channels (no `id`, a market, or `<market>/<timeframe>`). */
export const WS_MARKET_CHANNELS = [
  'l2Orderbook',
  'l2OrderbookUpdates',
  'trades',
  'markets',
  'oraclePrices',
  'bbo',
  'exchangeAttributeUpdates',
  'marketAttributes',
  'marketUpdates',
  'predictedFunding',
  'lendingRates',
  'candles',
] as const;

/** Account-scoped channels (`id` = master address; optional `accountIndex`). Subscribing is unauthenticated. */
export const WS_ACCOUNT_CHANNELS = [
  'account',
  'positions',
  'spotPositions',
  'userFills',
  'spotFills',
  'settleLoanResults',
  'orders',
  'funding',
  'accountAttributeUpdates',
  'accountTransferUpdates',
] as const;

export type WsMarketChannel = (typeof WS_MARKET_CHANNELS)[number];
export type WsAccountChannel = (typeof WS_ACCOUNT_CHANNELS)[number];
export type WsChannel = WsMarketChannel | WsAccountChannel;

/** `type` values of WebSocket `get` RPCs (orderOperations AsyncAPI). */
export const WS_GET_TYPES = [
  'l2orderbook',
  'bbo',
  'mids',
  'account',
  'fills',
  'interest',
  'orders',
  'markets',
  'spotAssets',
  'prices',
  'positions',
  'spotPositions',
  'spotFills',
  'leverages',
  'ratelimit',
] as const;
export type WsGetType = (typeof WS_GET_TYPES)[number];

/** `type` values of signed WebSocket `post` RPCs. */
export const WS_POST_TYPES = [
  'placeOrder',
  'cancelOrder',
  'cancelAllOrders',
  'scheduleCancel',
  'modifyOrder',
  'batchPlaceOrders',
  'batchCancelOrders',
  'batchModifyOrders',
  'setLeverage',
  'adjustIsolatedMargin',
] as const;
export type WsPostType = (typeof WS_POST_TYPES)[number];

/** WS connections are closed by the server after 24h — reconnect periodically. */
export const ARCUS_WS_CONNECTION_LIFETIME_MS = 24 * 60 * 60 * 1000;
