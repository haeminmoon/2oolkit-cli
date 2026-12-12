/**
 * Variational Omni — endpoints and enums from the official docs.
 *   Omni API (signed, early access): https://docs.variational.io/api-documentation/overview
 *   Legacy public read API:          https://docs.variational.io/technical-documentation/api
 */

export type VariationalEnv = 'mainnet' | 'testnet';
export const VARIATIONAL_ENVS = ['mainnet', 'testnet'] as const;

/** Omni API hosts. Every `/v1` route requires an Ed25519-signed request. */
export const VARIATIONAL_API_URLS: Record<VariationalEnv, string> = {
  mainnet: 'https://api.omni.variational.io',
  testnet: 'https://api.omni.testnet.variational.io',
};

/** Legacy public read API (no auth). Production only; slated for deprecation in favour of the Omni API. */
export const VARIATIONAL_STATS_URL = 'https://omni-client-api.prod.ap-northeast-1.variational.io';

/**
 * Price socket of the Omni web app (no auth). Not part of the Omni API, which has no WebSocket yet; see prices.ts.
 * Production only.
 */
export const VARIATIONAL_PRICES_URL = 'wss://omni-ws-server.prod.ap-northeast-1.variational.io/prices';

/** First line of the string to sign. */
export const SIGNING_SCHEME = 'variational-omni-api/v1';

export const ORDER_TYPES = ['market', 'limit', 'take_profit', 'stop_loss'] as const;
export const SIDES = ['buy', 'sell'] as const;
export const TRIGGER_BY = ['mark', 'quote'] as const;
export const CHILD_ORDER_SIZES = ['parent', 'position'] as const;
export const CONTRACT_TYPES = ['perpetual', 'swap'] as const;

/** Request decimals: up to 16 integer digits and 12 decimal places, no sign, no exponent. */
export const DECIMAL_PATTERN = /^[0-9]{1,16}(\.[0-9]{1,12})?$/;
/** `client_order_id`: 1–36 ASCII letters, digits, `_`, `:` or `-`; never reused on the account. */
export const CLIENT_ORDER_ID_PATTERN = /^[A-Za-z0-9_:-]{1,36}$/;
/** Page size bounds for `GET /v1/fills` and `GET /v1/orders/history`. */
export const PAGE_LIMIT_MAX = 500;
