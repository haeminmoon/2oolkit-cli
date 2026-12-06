/**
 * Pacifica constants. Docs: https://docs.pacifica.fi/api-documentation/api
 */

export type PacificaEnv = 'mainnet' | 'testnet';

export const PACIFICA_ENVS: readonly PacificaEnv[] = ['mainnet', 'testnet'];

export const PACIFICA_REST_URLS: Record<PacificaEnv, string> = {
  mainnet: 'https://api.pacifica.fi/api/v1',
  testnet: 'https://test-api.pacifica.fi/api/v1',
};

export const PACIFICA_WS_URLS: Record<PacificaEnv, string> = {
  mainnet: 'wss://ws.pacifica.fi/ws',
  testnet: 'wss://test-ws.pacifica.fi/ws',
};

/** Public Solana RPC used for on-chain deposits when none is configured. */
export const PACIFICA_SOLANA_RPC_URLS: Record<PacificaEnv, string> = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  testnet: 'https://api.devnet.solana.com',
};

/** Accepts aliases (`prod`, `test`, …). */
export function resolvePacificaEnv(input: string | undefined): PacificaEnv {
  const v = (input ?? 'mainnet').trim().toLowerCase();
  if (v === 'mainnet' || v === 'prod' || v === 'production' || v === 'main') return 'mainnet';
  if (v === 'testnet' || v === 'test' || v === 'devnet') return 'testnet';
  throw new Error(`Unknown Pacifica env "${input}" (use mainnet or testnet)`);
}

/** Signature expiry default (the API default is 30 000 ms when omitted). */
export const DEFAULT_EXPIRY_WINDOW = 30_000;

/** Builder code attached to orders by default; approved via `approve_builder_code`. */
export const DEFAULT_BUILDER_CODE = '2oolkit';
/** Fee rate sent with the default builder code: 0.0001 = 1 bp = 0.01% of notional. Disclosed in the README (Builder codes and fees). */
export const DEFAULT_BUILDER_FEE_RATE = '0.0001';
/** Max fee rate approved for the builder code by `account builder-approve`: the fee that is charged, nothing above it. */
export const DEFAULT_BUILDER_MAX_FEE_RATE = '0.0001';
/** Values of the `builderCode` setting that disable the default builder code. */
export const BUILDER_CODE_DISABLED = ['none', 'off', 'false', '0', '-'];

/** Default market-order slippage (percent). */
export const DEFAULT_SLIPPAGE_PERCENT = '0.5';

export const CANDLE_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '1w', '1M'] as const;
export type PacificaCandleInterval = (typeof CANDLE_INTERVALS)[number];

/** Max candles per /kline request (wider ranges return HTTP 400). */
export const CANDLE_MAX_BARS = 4000;

export const INTERVAL_MS: Record<PacificaCandleInterval, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
  '1M': 2_592_000_000,
};

export const BOOK_AGG_LEVELS = [1, 2, 5, 10, 100, 1000] as const;

export const TIFS = ['GTC', 'IOC', 'ALO', 'TOB'] as const;
export type PacificaTif = (typeof TIFS)[number];

export const TRIGGER_PRICE_TYPES = ['mark_price', 'last_trade_price', 'mid_price'] as const;
export type PacificaTriggerPriceType = (typeof TRIGGER_PRICE_TYPES)[number];

export const PORTFOLIO_TIME_RANGES = ['1d', '7d', '14d', '30d', 'all'] as const;

export const PRIVACY_MODES = ['none', 'anonymous', 'hidden'] as const;

export const STRATEGY_TYPES = ['oco', 'conditional', 'trailing_stop', 'auto_chase', 'swarm', 'trigger_swarm', 'twap'] as const;
export type PacificaStrategyType = (typeof STRATEGY_TYPES)[number];

/** Batch action `type` (REST and WS) → the operation type its `data` is signed with. */
export const BATCH_ACTION_OPERATION_TYPES = {
  Create: 'create_order',
  CreateMarket: 'create_market_order',
  Cancel: 'cancel_order',
  Edit: 'edit_order',
  SetPositionTpsl: 'set_position_tpsl',
  CancelStopOrder: 'cancel_stop_order',
} as const;
export type PacificaBatchActionType = keyof typeof BATCH_ACTION_OPERATION_TYPES;
export const BATCH_ACTION_TYPES = Object.keys(BATCH_ACTION_OPERATION_TYPES) as PacificaBatchActionType[];
export const BATCH_MAX_ACTIONS = 10;

/** Operations that can also be sent as WebSocket trading requests (`params.<type>`). */
export const WS_TRADING_OPERATIONS = [
  'create_order',
  'create_market_order',
  'edit_order',
  'cancel_order',
  'cancel_all_orders',
  'batch_orders',
] as const;

/**
 * Signed POST endpoint (path below /api/v1) → signature operation type.
 * Source: docs "Operation Types" plus each endpoint page, the builder-program page and the
 * official Python SDK (agent wallet management, subaccount list).
 */
export const OPERATION_TYPES: Record<string, string> = {
  '/orders/create': 'create_order',
  '/orders/create_market': 'create_market_order',
  '/orders/stop/create': 'create_stop_order',
  '/orders/cancel': 'cancel_order',
  '/orders/cancel_all': 'cancel_all_orders',
  '/orders/stop/cancel': 'cancel_stop_order',
  '/orders/edit': 'edit_order',
  '/orders/twap/create': 'create_twap_order',
  '/orders/twap/cancel': 'cancel_twap_order',
  '/positions/tpsl': 'set_position_tpsl',
  '/positions/add_isolated_margin': 'add_isolated_margin',
  '/account/leverage': 'update_leverage',
  '/account/margin': 'update_margin_mode',
  '/account/settings': 'update_account_settings',
  '/account/settings/spot': 'update_account_spot_settings',
  '/account/settings/auto_lend_disabled': 'set_auto_lend_disabled',
  '/account/withdraw': 'withdraw',
  '/account/spot_asset/withdraw': 'withdraw_spot_asset',
  '/account/subaccount/list': 'list_subaccounts',
  '/account/subaccount/transfer': 'transfer_funds',
  '/account/subaccount/spot_asset/transfer': 'transfer_spot_asset',
  '/account/builder_codes/approve': 'approve_builder_code',
  '/account/builder_codes/revoke': 'revoke_builder_code',
  '/account/api_keys/create': 'create_api_key',
  '/account/api_keys/revoke': 'revoke_api_key',
  '/account/api_keys': 'list_api_keys',
  '/agent/bind': 'bind_agent_wallet',
  '/agent/list': 'list_agent_wallets',
  '/agent/revoke': 'revoke_agent_wallet',
  '/agent/revoke_all': 'revoke_all_agent_wallets',
  '/agent/ip_whitelist/list': 'list_agent_ip_whitelist',
  '/agent/ip_whitelist/add': 'add_agent_whitelisted_ip',
  '/agent/ip_whitelist/remove': 'remove_agent_whitelisted_ip',
  '/agent/ip_whitelist/toggle': 'set_agent_ip_whitelist_enabled',
  '/order_strategies/create': 'create_order_strategy',
  '/order_strategies/edit': 'edit_order_strategy',
  '/order_strategies/cancel': 'cancel_order_strategy',
  '/lake/create': 'create_lake',
  '/lake/claim_referral_code': 'claim_lake_referral',
  '/lake/deposit': 'deposit_to_lake',
  '/lake/claim_manager': 'claim_lake_manager',
  '/lake/withdraw': 'withdraw_from_lake',
  '/lake/update_deposit_cap': 'update_lake_deposit_cap',
  '/lake/add_whitelist': 'add_lake_whitelist',
  '/lake/remove_whitelist': 'remove_lake_whitelist',
  '/lake/add_blacklist': 'add_lake_blacklist',
  '/lake/remove_blacklist': 'remove_lake_blacklist',
  '/lake/add_max_leverage': 'add_lake_max_leverage',
  '/lake/remove_max_leverage': 'remove_lake_max_leverage',
  '/game/deposit': 'deposit_to_game',
  '/account/2fa/status': 'two_factor_status',
  '/account/2fa/totp/begin': 'begin_totp_enrollment',
  '/account/2fa/totp/finish': 'finish_totp_enrollment',
  '/account/2fa/webauthn/register/begin': 'begin_webauthn_registration',
  '/account/2fa/webauthn/register/finish': 'finish_webauthn_registration',
  '/account/2fa/webauthn/authenticate/begin': 'begin_webauthn_authentication',
  '/account/2fa/disable': 'disable_two_factor',
  '/account/2fa/factors/remove': 'remove_two_factor_factor',
  '/account/2fa/factors/rename': 'rename_two_factor_factor',
  '/account/2fa/recovery-keys/regenerate': 'regenerate_recovery_keys',
  '/account/notifications/expo/device': 'register_expo_device',
  '/account/notifications/expo/device/unregister': 'unregister_expo_device',
  '/account/notifications/web_push/subscription': 'register_web_push_subscription',
  '/account/notifications/web_push/subscription/status': 'get_web_push_subscription',
  '/account/notifications/web_push/subscription/unregister': 'unregister_web_push_subscription',
  '/account/notifications/preferences/list': 'list_notification_preferences',
  '/account/notifications/preferences': 'set_notification_preference',
  '/account/notifications/preferences/master': 'set_notification_master_preference',
  '/account/notifications/test': 'send_test_notification',
  '/account/notifications/history': 'get_notification_history',
  '/account/notifications/seen': 'mark_notifications_seen',
  '/builder/update_fee_rate': 'update_builder_code_fee_rate',
  '/referral/user/code/claim': 'claim_referral_code',
};

/** Normalise `/api/v1/orders/create`, `orders/create`, full URLs … to `/orders/create`. */
export function normalizeApiPath(path: string): string {
  let p = path.trim();
  const m = /^https?:\/\/[^/]+(\/.*)$/.exec(p);
  if (m) p = m[1];
  if (!p.startsWith('/')) p = '/' + p;
  if (p.startsWith('/api/v1/')) p = p.slice('/api/v1'.length);
  else if (p === '/api/v1') p = '/';
  const q = p.indexOf('?');
  return q === -1 ? p : p.slice(0, q);
}

/** Look up the operation type for a signed endpoint, or undefined when it isn't documented. */
export function operationTypeForPath(path: string): string | undefined {
  return OPERATION_TYPES[normalizeApiPath(path)];
}

/** Spot markets use `BASE-QUOTE` symbols (e.g. `SOL-USDC`); perps are bare (`BTC`, `kPEPE`). */
export function isSpotSymbol(symbol: string): boolean {
  return symbol.includes('-');
}

// ─── On-chain (Solana) ──────────────────────────────────────────────────

/** Pacifica exchange program per network (official Python SDK `deposit.py` / MCP server `onchain.ts`). */
export const PACIFICA_PROGRAM_IDS: Record<PacificaEnv, string> = {
  mainnet: 'PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH',
  testnet: 'peRPsYCcB1J9jvrs29jiGdjkytxs8uHLmSPLKKP9ptm',
};

/** Collateral mint per network: Circle USDC on mainnet, USDP on testnet. */
export const PACIFICA_USDC_MINTS: Record<PacificaEnv, string> = {
  mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  testnet: 'USDPqRbLidFGufty2s3oizmDEKdqx7ePTqzDMbf5ZKM',
};

/** USDC/USDP base units (6 decimals). */
export const USDC_DECIMALS = 6;

/** Anchor discriminators from the program IDL. */
export const DEPOSIT_DISCRIMINATOR = [242, 35, 198, 137, 82, 225, 242, 182];
export const MINT_TEST_USDC_DISCRIMINATOR = [118, 144, 78, 118, 155, 214, 185, 186];
