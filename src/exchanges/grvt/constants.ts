/**
 * GRVT constants: environments, enums and production defaults.
 * Docs: https://developers.grvt.io (llms.txt, reference/*, contract.json) and
 * github.com/gravity-technologies/api-spec (artifacts/apidocs, the older api-docs.grvt.io source).
 */

export type GrvtEnvName = 'prod' | 'testnet';

export interface GrvtEnvironment {
  name: GrvtEnvName;
  /** Market-data gateway (REST). */
  marketDataUrl: string;
  /** Trading gateway (REST). */
  tradesUrl: string;
  /** Edge: API-key login, builder authorization. */
  edgeUrl: string;
  marketDataWsUrl: string;
  tradesWsUrl: string;
  /** EIP-712 domain chainId. */
  chainId: number;
}

export const GRVT_ENVIRONMENTS: Record<GrvtEnvName, GrvtEnvironment> = {
  prod: {
    name: 'prod',
    marketDataUrl: 'https://market-data.grvt.io',
    tradesUrl: 'https://trades.grvt.io',
    edgeUrl: 'https://edge.grvt.io',
    marketDataWsUrl: 'wss://market-data.grvt.io/ws/full',
    tradesWsUrl: 'wss://trades.grvt.io/ws/full',
    chainId: 325,
  },
  testnet: {
    name: 'testnet',
    marketDataUrl: 'https://market-data.testnet.grvt.io',
    tradesUrl: 'https://trades.testnet.grvt.io',
    edgeUrl: 'https://edge.testnet.grvt.io',
    marketDataWsUrl: 'wss://market-data.testnet.grvt.io/ws/full',
    tradesWsUrl: 'wss://trades.testnet.grvt.io/ws/full',
    chainId: 326,
  },
};

const ENV_ALIASES: Record<string, GrvtEnvName> = {
  prod: 'prod',
  production: 'prod',
  mainnet: 'prod',
  testnet: 'testnet',
  test: 'testnet',
};

/** `prod` / `production` / `mainnet` / `testnet` → environment name. Throws on anything else. */
export function resolveGrvtEnv(value: string | undefined): GrvtEnvName {
  if (!value) return 'prod';
  const env = ENV_ALIASES[value.trim().toLowerCase()];
  if (!env) throw new Error(`unknown GRVT env "${value}" (use prod or testnet)`);
  return env;
}

/** EIP-712 domain shared by every GRVT signature. */
export const EIP712_DOMAIN_NAME = 'GRVT Exchange';
export const EIP712_DOMAIN_VERSION = '0';

/** Prices and trigger prices are scaled by 10^9 inside signatures. */
export const PRICE_DECIMALS = 9;
/** Leverage and derisk ratio: 6 decimals. Builder fee (percent): 4 decimals. */
export const LEVERAGE_DECIMALS = 6;
export const BUILDER_FEE_DECIMALS = 4;

/** Signature expirations are capped at 30 days by the server (docs: Signing → Expiration). */
export const MAX_SIGNATURE_TTL_MS = 30 * 24 * 3600 * 1000;
/** Take-profit / stop-loss orders may be accepted up to 180 days ahead (docs: Signing → Expiration). */
export const MAX_TPSL_SIGNATURE_TTL_MS = 180 * 24 * 3600 * 1000;
/** WalletLogin expiration: at most 5 minutes ahead of server time (docs: login_wallet); 4 minutes leaves room for skew. */
export const WALLET_LOGIN_TTL_MS = 4 * 60 * 1000;
/** Vault LP tokens (shares) are signed with 6 decimals; exchange rates with 9 (contract.json signed types). */
export const LP_TOKEN_DECIMALS = 6;
export const EXCHANGE_RATE_DECIMALS = 9;
/** cancel_order time_to_live_ms above this is rejected with 2301 (docs: cancel_order). */
export const MAX_CANCEL_TTL_MS = 5000;
/**
 * Default expiration of order signatures. GTT orders live until their signature expires, so orders
 * are signed for 28 days (just under the 30-day cap).
 */
export const DEFAULT_ORDER_TTL_MS = 28 * 24 * 3600 * 1000;
/** Signature lifetime of an order that cannot rest (market, IOC, FOK): long enough for clock differences, no longer. */
export const IMMEDIATE_ORDER_TTL_MS = 10 * 60 * 1000;
/** Default expiration for every other signature (transfer, withdrawal, margin, leverage): 24h, as the official SDK. */
export const DEFAULT_SIGNATURE_TTL_MS = 24 * 3600 * 1000;

/**
 * Default for `metadata.broker`. Exposed as the non-secret `broker` setting.
 * NOT a documented value: the docs' BrokerTag enum is UNSPECIFIED | COIN_ROUTES | ALERTATRON | ORIGAMI.
 */
export const DEFAULT_BROKER = '2OOLKIT';
/** BrokerTag values in the docs / contract.json (metadata.broker). */
export const BROKER_TAGS = ['UNSPECIFIED', 'COIN_ROUTES', 'ALERTATRON', 'ORIGAMI'] as const;

export const TIME_IN_FORCE = ['GOOD_TILL_TIME', 'ALL_OR_NONE', 'IMMEDIATE_OR_CANCEL', 'FILL_OR_KILL'] as const;
export type GrvtTimeInForce = (typeof TIME_IN_FORCE)[number] | 'RETAIL_PRICE_IMPROVEMENT';

/** EIP-712 integer of each TimeInForce. */
export const TIME_IN_FORCE_CODE: Record<string, number> = {
  GOOD_TILL_TIME: 1,
  ALL_OR_NONE: 2,
  IMMEDIATE_OR_CANCEL: 3,
  FILL_OR_KILL: 4,
  RETAIL_PRICE_IMPROVEMENT: 5,
};

/** CLI shorthands → TimeInForce. */
export const TIF_ALIASES: Record<string, GrvtTimeInForce> = {
  gtt: 'GOOD_TILL_TIME',
  gtc: 'GOOD_TILL_TIME',
  aon: 'ALL_OR_NONE',
  ioc: 'IMMEDIATE_OR_CANCEL',
  fok: 'FILL_OR_KILL',
  rpi: 'RETAIL_PRICE_IMPROVEMENT',
  retail_price_improvement: 'RETAIL_PRICE_IMPROVEMENT',
  good_till_time: 'GOOD_TILL_TIME',
  all_or_none: 'ALL_OR_NONE',
  immediate_or_cancel: 'IMMEDIATE_OR_CANCEL',
  fill_or_kill: 'FILL_OR_KILL',
};

export const KINDS = ['PERPETUAL', 'FUTURE', 'CALL', 'PUT', 'SPOT_SWAP', 'STABLE_PERP'] as const;
export type GrvtKind = (typeof KINDS)[number];
export const KIND_ALIASES: Record<string, GrvtKind> = {
  perp: 'PERPETUAL',
  perpetual: 'PERPETUAL',
  future: 'FUTURE',
  futures: 'FUTURE',
  call: 'CALL',
  put: 'PUT',
  spot: 'SPOT_SWAP',
  spot_swap: 'SPOT_SWAP',
  sfp: 'STABLE_PERP',
  stable_perp: 'STABLE_PERP',
};

export const POSITION_MARGIN_TYPES = ['ISOLATED', 'CROSS'] as const;
export type GrvtPositionMarginType = (typeof POSITION_MARGIN_TYPES)[number];
export const POSITION_MARGIN_TYPE_CODE: Record<GrvtPositionMarginType, number> = { ISOLATED: 1, CROSS: 2 };

export const WALLET_TYPES = ['FUNDING', 'SPOT', 'FUTURES'] as const;
export type GrvtWalletType = (typeof WALLET_TYPES)[number];
export const WALLET_TYPE_CODE: Record<GrvtWalletType, number> = { FUNDING: 1, SPOT: 2, FUTURES: 3 };

export const TRANSFER_TYPES = [
  'UNSPECIFIED',
  'STANDARD',
  'FAST_ARB_DEPOSIT',
  'FAST_ARB_WITHDRAWAL',
  'NON_NATIVE_BRIDGE_DEPOSIT',
  'NON_NATIVE_BRIDGE_WITHDRAWAL',
  'ADHOC_INCENTIVE',
  'REFERRAL_INCENTIVE',
  'TRADING_DEPOSIT_YIELD_INCENTIVE',
  'TGE_VESTING',
  'TGE_AIRDROP',
  'FEEDBACK_REWARD',
] as const;
export type GrvtTransferType = (typeof TRANSFER_TYPES)[number];

export const POSITION_CLOSE_STATUSES = ['CLOSED', 'LIQUIDATED', 'SETTLED', 'PARTIALLY_CLOSED', 'SPLIT_CLOSED'] as const;
export type GrvtPositionCloseStatus = (typeof POSITION_CLOSE_STATUSES)[number];

export const ALGO_ORDER_TYPES = ['CHASE'] as const;
export const ALGO_TRIGGER_FILTERS = ['WITH_TRIGGER', 'WITHOUT_TRIGGER'] as const;

/** Builder API-key permissions, in the order the edge requires them joined with `&` (docs: Builders). */
export const BUILDER_KEY_PERMISSIONS = ['Admin', 'InternalTransfer', 'ExternalTransfer', 'Withdraw', 'VaultInvestor', 'Trade'] as const;

export const TRIGGER_TYPES = ['TAKE_PROFIT', 'STOP_LOSS'] as const;
export type GrvtTriggerType = (typeof TRIGGER_TYPES)[number];
export const TRIGGER_BY = ['LAST', 'MARK', 'INDEX', 'MID'] as const;
export type GrvtTriggerBy = (typeof TRIGGER_BY)[number];

export const CANDLE_TYPES = ['TRADE', 'MARK', 'INDEX', 'MID'] as const;
export type GrvtCandleType = (typeof CANDLE_TYPES)[number];

/** `1m` … `4w` → CandlestickInterval. */
export const CANDLE_INTERVALS: Record<string, string> = {
  '1m': 'CI_1_M',
  '3m': 'CI_3_M',
  '5m': 'CI_5_M',
  '15m': 'CI_15_M',
  '30m': 'CI_30_M',
  '1h': 'CI_1_H',
  '2h': 'CI_2_H',
  '4h': 'CI_4_H',
  '6h': 'CI_6_H',
  '8h': 'CI_8_H',
  '12h': 'CI_12_H',
  '1d': 'CI_1_D',
  '3d': 'CI_3_D',
  '5d': 'CI_5_D',
  '1w': 'CI_1_W',
  '2w': 'CI_2_W',
  '3w': 'CI_3_W',
  '4w': 'CI_4_W',
};

export const FUNDING_AGG_TYPES = ['FUNDING_INTERVAL', 'ONE_HOURLY', 'FOUR_HOURLY', 'EIGHT_HOURLY'] as const;
export type GrvtFundingAggType = (typeof FUNDING_AGG_TYPES)[number];

export const ORDERBOOK_DEPTHS = [10, 50, 100, 500] as const;

/**
 * Instrument hashes for the oldest perps. `instrument_hash` has come back empty/null from the API in
 * production, so this table is kept as a fallback when signing (production workaround).
 */
export const INSTRUMENT_HASH_FALLBACK: Record<string, string> = {
  BTC_USDT_Perp: '0x030501',
  ETH_USDT_Perp: '0x030401',
  SOL_USDT_Perp: '0x030601',
  ARB_USDT_Perp: '0x030701',
  BNB_USDT_Perp: '0x030801',
  ZK_USDT_Perp: '0x030901',
  POL_USDT_Perp: '0x030a01',
  OP_USDT_Perp: '0x030b01',
  ATOM_USDT_Perp: '0x030c01',
  KPEPE_USDT_Perp: '0x030d01',
  TON_USDT_Perp: '0x030e01',
  XRP_USDT_Perp: '0x030f01',
  TRUMP_USDT_Perp: '0x031401',
  SUI_USDT_Perp: '0x031501',
  FARTCOIN_USDT_Perp: '0x031c01',
  BERA_USDT_Perp: '0x032301',
};

/** Market-data gateway routes (everything else on /full/v{n}/… is the trading gateway). */
export const MARKET_DATA_ROUTES = new Set([
  'instrument',
  'all_instruments',
  'instruments',
  'currency',
  'sfp_trading_schedule',
  'supported_assets',
  'margin_rules',
  'get_all_collateral_asset_info',
  'mini',
  'ticker',
  'book',
  'trade',
  'trade_history',
  'kline',
  'funding',
]);

/** Trading-gateway routes that only read (contract `access: read`); every other trading route changes state. */
export const TRADING_READ_ROUTES = new Set([
  'aggregated_account_summary',
  'funding_account_summary',
  'get_sub_accounts',
  'spot_account_summary',
  'account_summary',
  'algo_order_history',
  'algo_sub_order_history',
  'get_algo_order',
  'open_algo_orders',
  'get_authorized_builders',
  'builder_fill_history',
  'fill_history',
  'funding_payment_history',
  'interest_payment_history',
  'get_all_initial_leverage',
  'order',
  'open_orders',
  'order_history',
  'get_position_margin_limits',
  'position_history',
  'positions',
  'get_collateral_preference',
  'deposit_history',
  'withdrawal_fee',
  'transfer_history',
  'withdrawal_history',
  'vault_conversion_rate',
  'vault_investor_summary',
  'vault_manager_investor_history',
  'vault_view_redemption_queue',
]);

/** Edge routes (docs: Authentication, Builders, Deposits and withdrawals, Referrals). */
export const EDGE = {
  apiKeyLogin: '/auth/api_key/login',
  walletLogin: '/auth/wallet/login',
  builderAuthorize: '/auth/builder/authorize',
  depositAddresses: '/api/v1/deposit/addresses',
  depositGenerateAddress: '/api/v1/deposit/generate-address',
  bridgeWithdrawalInfo: '/api/v1/bridge/withdrawal-info',
  bridgeWithdrawalQuote: '/api/v1/bridge/withdrawal-quote',
  bridgeWithdraw: '/api/v1/bridge/withdraw',
  bridgeWithdrawalStatus: '/api/v1/bridge/withdrawal-status',
} as const;

/** Edge POST routes that only read (a quote moves nothing; referral daily data is a query). Every other edge POST writes. */
export const EDGE_READ_POSTS = new Set(['/api/v1/bridge/withdrawal-quote', '/api/v1/referral/daily_data']);

/** Market-data WebSocket streams (public). */
export const PUBLIC_STREAMS = ['v1.mini.s', 'v1.mini.d', 'v1.ticker.s', 'v1.ticker.d', 'v1.book.s', 'v1.book.d', 'v1.trade', 'v1.candle'] as const;
/** Trading WebSocket streams (need a session). */
export const PRIVATE_STREAMS = [
  'v1.order',
  'v1.state',
  'v1.cancel',
  'v1.fill',
  'v1.position',
  'v1.deposit',
  'v1.transfer',
  'v1.withdrawal',
  'v1.quote',
  'v1.algo.order',
] as const;
