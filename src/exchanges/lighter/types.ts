/**
 * Lighter constants and wire types.
 * Includes the Robinhood Chain environments and the public-pool transaction types from the current docs
 * (https://docs.lighter.xyz/developers/reference/data-structures-constants-and-errors).
 */

// ─── Environments ─────────────────────────────────────────────────────
/** `rh` / `rh-testnet` = Lighter on Robinhood Chain, a separate exchange with its own accounts and keys. */
export type LighterEnv = 'mainnet' | 'testnet' | 'rh' | 'rh-testnet';
export const LIGHTER_ENVS: readonly LighterEnv[] = ['mainnet', 'testnet', 'rh', 'rh-testnet'];

export const LIGHTER_HTTP_URL: Record<LighterEnv, string> = {
  mainnet: 'https://mainnet.zklighter.elliot.ai',
  testnet: 'https://api.testnet.lighter.xyz',
  rh: 'https://api.rh.lighter.xyz',
  'rh-testnet': 'https://api.rh-testnet.lighter.xyz',
};

export const LIGHTER_WSS_URL: Record<LighterEnv, string> = {
  mainnet: 'wss://mainnet.zklighter.elliot.ai/stream',
  testnet: 'wss://api.testnet.lighter.xyz/stream',
  rh: 'wss://api.rh.lighter.xyz/stream',
  'rh-testnet': 'wss://api.rh-testnet.lighter.xyz/stream',
};

export const LIGHTER_EXPLORER_URL: Record<LighterEnv, string> = {
  mainnet: 'https://explorer.elliot.ai/api',
  testnet: 'https://explorerapi.testnet.lighter.xyz/api',
  rh: 'https://explorerapi.rh.lighter.xyz/api',
  'rh-testnet': 'https://explorerapi.rh-testnet.lighter.xyz/api',
};

/**
 * L2 chain id baked into every signature. A mismatch rejects the whole tx (21120 invalid signature).
 * RH testnet shares 300 with Lighter testnet — keep base URL and chain id together.
 */
export const LIGHTER_CHAIN_ID: Record<LighterEnv, number> = {
  mainnet: 304,
  testnet: 300,
  rh: 466324,
  'rh-testnet': 300,
};

/** Volume-quota payment account (buyVolumeQuota): 765210 on Lighter, 51687 on Robinhood Chain. */
export const LIGHTER_VOLUME_QUOTA_ACCOUNT: Partial<Record<LighterEnv, number>> = {
  mainnet: 765210,
  rh: 51687,
};
/** buyVolumeQuota price: quota × 500 USDC base units (1,000,000 quota = 500 USDC). */
export const LIGHTER_VOLUME_QUOTA_PRICE_UNITS = 500n;

// ─── Integer inputs ───────────────────────────────────────────────────
/**
 * Integer that goes into a signed field. Server order_index values exceed 2^53 (e.g. 34058472731072770),
 * so a JS number cannot hold them — pass those as string (order_id) or bigint.
 */
export type LighterInt = number | bigint | string;

// ─── Transaction types ────────────────────────────────────────────────
export const LIGHTER_TX_TYPE = {
  CHANGE_PUB_KEY: 8,
  CREATE_SUB_ACCOUNT: 9,
  CREATE_PUBLIC_POOL: 10,
  UPDATE_PUBLIC_POOL: 11,
  TRANSFER: 12,
  WITHDRAW: 13,
  CREATE_ORDER: 14,
  CANCEL_ORDER: 15,
  CANCEL_ALL_ORDERS: 16,
  MODIFY_ORDER: 17,
  MINT_SHARES: 18,
  BURN_SHARES: 19,
  UPDATE_LEVERAGE: 20,
  CREATE_GROUPED_ORDERS: 28,
  UPDATE_MARGIN: 29,
  UPDATE_ACCOUNT_CONFIG: 41,
  UPDATE_ACCOUNT_ASSET_CONFIG: 42,
  STAKE_ASSETS: 35,
  UNSTAKE_ASSETS: 36,
  APPROVE_INTEGRATOR: 45,
  /** binary options market operators (approved deployers): L2CreateMarket / L2SettleMarket / L2UpdateMarket */
  BINARY_OPTIONS_CREATE_MARKET: 49,
  BINARY_OPTIONS_SETTLE_MARKET: 50,
  BINARY_OPTIONS_UPDATE_MARKET: 52,
  /** registers a secp256k1 ECDSA API key (Lighter Core; Robinhood Chain rejects it) */
  CHANGE_ECDSA_PUB_KEY: 54,
} as const;

/** API key types (`key_type` in apikeys): Schnorr (40-byte keys, 80-byte signatures) or secp256k1 ECDSA (32/33-byte keys, 64-byte r‖s) */
export const LIGHTER_KEY_TYPE = { SCHNORR: 0, ECDSA: 1 } as const;
export type LighterKeyType = 'schnorr' | 'ecdsa';

export const LIGHTER_ORDER_TYPE = {
  LIMIT: 0,
  MARKET: 1,
  STOP_LOSS: 2, // market order when triggered
  STOP_LOSS_LIMIT: 3,
  TAKE_PROFIT: 4, // market order when triggered
  TAKE_PROFIT_LIMIT: 5,
  TWAP: 6,
} as const;
export type LighterOrderTypeCode = (typeof LIGHTER_ORDER_TYPE)[keyof typeof LIGHTER_ORDER_TYPE];

export const LIGHTER_TIME_IN_FORCE = {
  IMMEDIATE_OR_CANCEL: 0,
  GOOD_TILL_TIME: 1,
  POST_ONLY: 2,
} as const;
export type LighterTimeInForceCode = (typeof LIGHTER_TIME_IN_FORCE)[keyof typeof LIGHTER_TIME_IN_FORCE];

export const LIGHTER_GROUPING_TYPE = {
  ONE_TRIGGERS_THE_OTHER: 1, // OTO   — entry + one TP or SL
  ONE_CANCELS_THE_OTHER: 2, // OCO   — TP + SL (both reduce-only)
  ONE_TRIGGERS_A_ONE_CANCELS_THE_OTHER: 3, // OTOCO — entry + TP + SL
} as const;

export const LIGHTER_CANCEL_ALL_TIF = {
  IMMEDIATE: 0,
  SCHEDULED: 1, // dead man's switch: cancel everything at `time` (ms)
  ABORT: 2, // cancel the scheduled cancel-all
} as const;

export const LIGHTER_MARGIN_MODE = { CROSS: 0, ISOLATED: 1 } as const;
export type LighterMarginModeCode = (typeof LIGHTER_MARGIN_MODE)[keyof typeof LIGHTER_MARGIN_MODE];

export const LIGHTER_MARGIN_DIRECTION = { REMOVE: 0, ADD: 1 } as const;

/** Asset route — perps margin wallet / spot wallet */
export const LIGHTER_ROUTE_TYPE = { PERPS: 0, SPOT: 1 } as const;

export const LIGHTER_ASSET_ID = { ETH: 1, LIT: 2, USDC: 3 } as const;

/** UpdateAccountConfig: 0 = Simple (Classic), 1 = Unified trading account */
export const LIGHTER_ACCOUNT_TRADING_MODE = { SIMPLE: 0, UNIFIED: 1 } as const;
/** UpdateAccountAssetConfig: use the asset as margin (unified mode only) */
export const LIGHTER_ASSET_MARGIN_MODE = { DISABLED: 0, ENABLED: 1 } as const;
/** UpdatePublicPool status */
export const LIGHTER_POOL_STATUS = { ACTIVE: 0, FROZEN: 1 } as const;

export const LIGHTER_SELF_TRADE_BEHAVIOR = {
  EXPIRE_MAKER: 0,
  EXPIRE_TAKER: 1,
  EXPIRE_BOTH: 2,
  REDUCE: 3,
} as const;

export const LIGHTER_SELF_TRADE_EQUALITY = {
  ACCOUNT_INDEX: 0,
  MASTER_ACCOUNT_INDEX: 1,
} as const;

// ─── Protocol limits (same as the official signer's Validate) ─────────
export const LIGHTER_LIMITS = {
  MAX_ACCOUNT_INDEX: 281474976710654n, // 2^48 − 2
  MAX_MASTER_ACCOUNT_INDEX: 140737488355327n, // 2^47 − 1
  MAX_API_KEY_INDEX: 254,
  /** "No market" marker — cannot be used as a real market index */
  NIL_MARKET_INDEX: 255n,
  MAX_MARKET_INDEX: 281474976710655n, // 2^48 − 1
  MAX_CLIENT_ORDER_INDEX: 281474976710655n, // 2^48 − 1
  MAX_ORDER_INDEX: 1152921504606846975n, // 2^60 − 1
  MAX_ORDER_BASE_AMOUNT: 281474976710655n, // 2^48 − 1
  MAX_ORDER_PRICE: 4294967295n, // 2^32 − 1
  MAX_TIMESTAMP: 281474976710655n, // 2^48 − 1
  MAX_INT64: 9223372036854775807n,
  MAX_EXCHANGE_USDC: 1152921504606846975n, // 2^60 − 1
  MARGIN_FRACTION_TICK: 10000, // initial margin fraction unit: 1/10000 (1000 = 10% = 10x)
  FEE_TICK: 1000000,
  /** pool share-rate unit (10000 = 100%) */
  SHARE_TICK: 10000,
  MAX_ASSET_INDEX: 62,
  MAX_GROUPED_ORDERS: 3,
  /** CreatePublicPool initial shares upper bound (1e9 USDC at 0.001 USDC/share) */
  MAX_INITIAL_TOTAL_SHARES: 1_000_000_000_000n,
  MAX_POOL_SHARES_TO_MINT_OR_BURN: 1152921504606846975n, // 2^60 − 1
  /** order expiry: 5 minutes to 30 days ahead (server-validated) */
  MIN_ORDER_EXPIRY_MS: 5 * 60_000,
  MAX_ORDER_EXPIRY_MS: 30 * 24 * 3600_000,
  /** scheduled cancel-all (dead man's switch): 5 minutes to 15 days ahead */
  MIN_CANCEL_ALL_PERIOD_MS: 5 * 60_000,
  MAX_CANCEL_ALL_PERIOD_MS: 15 * 24 * 3600_000,
  /** max transactions per sendTxBatch */
  MAX_BATCH_SIZE: 50,
  /** sub-accounts and pools start at 2^47 */
  MIN_SUB_ACCOUNT_INDEX: 140737488355328n,
  MAX_STAKING_SHARES_TO_MINT_OR_BURN: 1152921504606846975n, // 2^60 − 1
  /** binary options market slots assigned to operators */
  MIN_BINARY_OPTIONS_MARKET_SLOT: 1000,
  MAX_BINARY_OPTIONS_MARKET_SLOT: 2000,
  MAX_EXTENSION_MULTIPLIER: 72057594037927935n, // 2^56 − 1
  MAX_OPEN_INTEREST: 72057594037927935n, // 2^56 − 1
  MAX_ORDER_QUOTE_AMOUNT: 281474976710655n, // 2^48 − 1
} as const;

/** USDC is signed as a 6-decimal integer (1 USDC = 1_000_000) */
export const LIGHTER_USDC_SCALE = 1_000_000;

// ─── Transaction attributes (L2TxAttributes) ──────────────────────────
export const LIGHTER_TX_ATTRIBUTE = {
  INTEGRATOR_ACCOUNT_INDEX: 1,
  INTEGRATOR_TAKER_FEE: 2,
  INTEGRATOR_MAKER_FEE: 3,
  SKIP_NONCE: 4,
  CANCEL_ALL_MARKET_INDEX: 5,
  SELF_TRADE_BEHAVIOR_MODE: 6,
  SELF_TRADE_EQUALITY_MODE: 7,
  ORDER_VERSION: 8,
} as const;

/** Optional attributes (only non-default values are signed and sent, at most 4) */
export interface LighterTxAttributes {
  /** Partner (integrator) account that receives fees. Zero-fee attribution needs only this. */
  integratorAccountIndex?: LighterInt;
  /** Partner fee in FEE_TICK units (1_000_000 = 100%) — must be within the approved maximum */
  integratorTakerFee?: number;
  integratorMakerFee?: number;
  /** Allow any nonce greater than the previous one */
  skipNonce?: boolean;
  /** Restrict cancel-all to one market (immediate cancel-all only) */
  cancelAllMarketIndex?: LighterInt;
  selfTradeBehaviorMode?: number;
  selfTradeEqualityMode?: number;
  /** Modify only: rejected unless strictly greater than the stored order version */
  orderVersion?: LighterInt;
}

/** Signing options shared by every transaction */
export interface LighterTxOptions extends LighterTxAttributes {
  /** Per-API-key nonce. The client's nonce manager fills it when omitted. */
  nonce?: LighterInt;
  /** Tx expiry (ms). Default now + 10 min − 1 s. The server rejects values less than ~5 s away. */
  expiredAt?: LighterInt;
}

// ─── Signing requests (integers as signed) ────────────────────────────
export interface LighterOrderParams {
  marketIndex: LighterInt;
  /** Your order id (1 … 2^48−1, **unique across all markets**). 0 = none */
  clientOrderIndex?: LighterInt;
  /** size × 10^size_decimals. 0 (= whole position) only with reduceOnly */
  baseAmount: LighterInt;
  /** price × 10^price_decimals. For taker orders this is the **worst acceptable price** */
  price: LighterInt;
  isAsk: boolean;
  type: LighterOrderTypeCode;
  timeInForce: LighterTimeInForceCode;
  reduceOnly?: boolean;
  triggerPrice?: LighterInt;
  /** Order expiry (ms). 0 for IOC/market, otherwise 5 min … 30 days ahead */
  orderExpiry?: LighterInt;
}

export interface LighterCancelOrderParams {
  marketIndex: LighterInt;
  /** clientOrderIndex or server order_index (pass order_id strings as-is) */
  index: LighterInt;
}

export interface LighterModifyOrderParams {
  marketIndex: LighterInt;
  index: LighterInt;
  baseAmount: LighterInt;
  price: LighterInt;
  triggerPrice?: LighterInt;
}

export interface LighterCancelAllParams {
  timeInForce: number;
  /** Future time (ms) for SCHEDULED only, otherwise 0 */
  time?: LighterInt;
}

export interface LighterUpdateLeverageParams {
  marketIndex: LighterInt;
  /** initial margin fraction (1/10000). 10x = 1000 */
  initialMarginFraction: number;
  marginMode: LighterMarginModeCode;
}

export interface LighterUpdateMarginParams {
  marketIndex: LighterInt;
  /** USDC integer (×10^6) */
  usdcAmount: LighterInt;
  /** 1 = add isolated margin, 0 = remove */
  direction: number;
}

export interface LighterTransferParams {
  toAccountIndex: LighterInt;
  assetIndex: number;
  fromRouteType: number;
  toRouteType: number;
  /** integer in the asset's Lighter decimals (USDC ×10^6) */
  amount: LighterInt;
  /** must equal transferFeeInfo exactly (21134) */
  usdcFee: LighterInt;
  /** 32 bytes (64 hex chars, 0x allowed). Zero-filled when omitted */
  memo?: string;
}

export interface LighterWithdrawParams {
  assetIndex: number;
  routeType: number;
  amount: LighterInt;
}

export interface LighterApproveIntegratorParams {
  integratorAccountIndex: LighterInt;
  maxPerpsTakerFee: number;
  maxPerpsMakerFee: number;
  maxSpotTakerFee: number;
  maxSpotMakerFee: number;
  /** approval expiry (ms) */
  approvalExpiry: LighterInt;
}

/** CreatePublicPool (tx 10) — master accounts only, creation is whitelisted */
export interface LighterCreatePublicPoolParams {
  /** FEE_TICK units (1_000_000 = 100% of profits) */
  operatorFee: LighterInt;
  /** initial shares (1 share = 0.001 USDC at creation) */
  initialTotalShares: LighterInt;
  /** SHARE_TICK units (10_000 = 100%) */
  minOperatorShareRate: number;
}

/** UpdatePublicPool (tx 11) */
export interface LighterUpdatePublicPoolParams {
  publicPoolIndex: LighterInt;
  /** 0 = active, 1 = frozen (burn only) */
  status: number;
  operatorFee: LighterInt;
  minOperatorShareRate: number;
}

/** MintShares (18) / BurnShares (19) */
export interface LighterPoolSharesParams {
  publicPoolIndex: LighterInt;
  shareAmount: LighterInt;
}

/** StakeAssets (35) / UnstakeAssets (36) — LIT staking pools (publicPoolsMetadata filter=stake) */
export interface LighterStakingParams {
  stakingPoolIndex: LighterInt;
  shareAmount: LighterInt;
}

/**
 * Binary options L2CreateMarket (49) — what the official SDK takes; the multipliers and USDC asset ids
 * are derived exactly as lighter-go ConvertBinaryOptionsOperatorCreateMarketTx does.
 */
export interface LighterBoCreateMarketParams {
  /** slot 1000–2000 assigned to the operator account (serialized as MarketIndex) */
  marketSlot: number;
  /** trading window, Unix ms */
  startTimestamp: LighterInt;
  endTimestamp: LighterInt;
  /** payout of a winning share in price ticks (e.g. 100 with price_decimals 2 = 1.00 USDC) */
  settlementCap: number;
  /** 0 discrete, 1 continuous */
  settlementType: number;
  /** refund settlement price in price ticks (≤ settlementCap, immutable) */
  defaultPrice: number;
  /** FEE_TICK units */
  takerFee: number;
  makerFee: number;
  minBaseAmount: LighterInt;
  minQuoteAmount: LighterInt;
  orderQuoteLimit: LighterInt;
  openInterestLimit: LighterInt;
  isFrozen?: boolean;
  /** ≤ 32 bytes UTF-8 */
  symbol: string;
  sizeDecimals: number;
  priceDecimals: number;
}

/** Binary options L2UpdateMarket (52) */
export interface LighterBoUpdateMarketParams {
  marketSlot: number;
  /** public market_id currently on the slot (serialized as PublicMarketIndex) */
  marketIndex: LighterInt;
  startTimestamp: LighterInt;
  endTimestamp: LighterInt;
  takerFee: number;
  makerFee: number;
  /** perps only (must be 0 for binary options and spot) */
  liquidationFee?: number;
  minBaseAmount: LighterInt;
  minQuoteAmount: LighterInt;
  orderQuoteLimit: LighterInt;
  openInterestLimit: LighterInt;
  isFrozen?: boolean;
}

/** Binary options L2SettleMarket (50) */
export interface LighterBoSettleMarketParams {
  marketSlot: number;
  marketIndex: LighterInt;
  /** price ticks; must be 0 when isRefund */
  settlementPrice: number;
  isRefund?: boolean;
}

/** Signed transaction — pass to sendTx as is */
export interface LighterSignedTx {
  txType: number;
  /** tx_info JSON string. Contains 64-bit integers: never JSON.parse/re-stringify it */
  txInfo: string;
  /** signed hash (80 hex). Equals the tx_hash the server returns */
  txHash: string;
  nonce: bigint;
  /** L1 (personal_sign) message for txs that may need a wallet signature */
  messageToSign?: string;
}

// ─── REST envelopes ───────────────────────────────────────────────────
/** Every response carries code (200 = success) and message on failure */
export interface LighterResultCode {
  code: number;
  message?: string;
}

/**
 * Error codes. Branch on the code, never on the message text.
 * Failures arrive as HTTP 400 + {code, message} (rate limits as 429 or 405).
 */
export const LIGHTER_ERROR = {
  INVALID_PARAM: 20001,
  INACTIVE_ORDER_BOOK: 20008,
  INVALID_EXPIRE_TIME: 20011,
  INVALID_AUTH: 20013,
  ACCOUNT_NOT_FOUND: 21100,
  INVALID_NONCE: 21104,
  NON_INCREASING_NONCE: 21105,
  INVALID_PUBLIC_KEY: 21108,
  API_KEY_NOT_FOUND: 21109,
  INVALID_API_KEY_INDEX: 21110,
  PRE_LIQUIDATION: 21111,
  IN_LIQUIDATION: 21112,
  INVALID_INITIAL_MARGIN_FRACTION: 21113,
  INVALID_SIGNATURE: 21120,
  MARGIN_MODE_CHANGE_ON_ACTIVE_POSITION: 21132,
  INVALID_RISK_CHANGE: 21133,
  INVALID_TRANSFER_FEE: 21134,
  MARGIN_MODE_NOT_ALLOWED_ON_MARKET: 21163,
  TX_NOT_FOUND: 21500,
  TOO_MANY_PENDING_TXS: 21506,
  BELOW_MAINTENANCE_MARGIN: 21507,
  BELOW_INITIAL_MARGIN: 21508,
  BATCH_TOO_LARGE: 21514,
  INVALID_BASE_AMOUNT: 21701,
  INVALID_CLIENT_ORDER_INDEX: 21727,
  CLIENT_ORDER_INDEX_EXISTS: 21728,
  FAT_FINGER_PRICE: 21733,
  PRICE_TOO_FAR_FROM_MARK: 21734,
  PRICE_TOO_FAR_FROM_TRIGGER: 21735,
  INVALID_REDUCE_ONLY_DIRECTION: 21738,
  NOT_ENOUGH_ORDER_MARGIN: 21739,
  MARGIN_MODE_CONFLICTS_WITH_MARKET: 21748,
  INVALID_ORDER_VERSION: 21751,
  TOO_MANY_REQUESTS: 23000,
  TOO_MANY_SUBSCRIPTIONS: 23001,
  TOO_MANY_CONNECTIONS: 23003,
  WS_ALREADY_SUBSCRIBED: 30003,
  WS_INVALID_CHANNEL: 30005,
  WS_RATE_LIMIT: 30009,
  WS_TOO_MANY_INFLIGHT: 30010,
  WS_FAILED_TO_SUBSCRIBE: 30012,
  WS_MESSAGE_TOO_LARGE: 30013,
  API_KEY_EXPIRED: 71001,
  MARKET_NOT_ALLOWED: 71002,
  ACTION_NOT_ALLOWED: 71003,
  STALE_RESTRICTION_TIMESTAMP: 71004,
  PUBLIC_KEY_MISMATCH: 71005,
  IP_NOT_ALLOWED: 71006,
} as const;

/** tx / account_tx status. Executed with a non-empty event_info.ae = failed no-op (nonce consumed) */
export const LIGHTER_TX_STATUS = {
  FAILED: 0,
  PENDING: 1,
  EXECUTED: 2,
  EXECUTED_PENDING_FINAL: 3,
} as const;

// ─── Markets ──────────────────────────────────────────────────────────
export type LighterMarketType = 'perp' | 'spot' | 'binary_options';
export type LighterMarketStatus = 'inactive' | 'active' | 'in-settlement' | 'waiting-for-settlement' | 'settled';

/** One market row from orderBookDetails (perp-only fields optional). Numbers as the API sends them. */
export interface LighterMarketDetail {
  /** ⚠ not unique — delisted markets can keep the same symbol; identify markets by market_id */
  symbol: string;
  market_id: number;
  market_type: LighterMarketType;
  base_asset_id: number;
  quote_asset_id: number;
  status: LighterMarketStatus;
  /** percent strings ("0.0280" = 0.028%); the account's actual fee is in accountLimits */
  taker_fee: string;
  maker_fee: string;
  liquidation_fee: string;
  min_base_amount: string;
  min_quote_amount: string;
  order_quote_limit: string;
  supported_size_decimals: number;
  supported_price_decimals: number;
  supported_quote_decimals: number;
  /** signing scale: base_amount = size × 10^size_decimals, price = price × 10^price_decimals */
  size_decimals: number;
  price_decimals: number;
  last_trade_price: number;
  mark_price?: string;
  index_price?: string;
  default_initial_margin_fraction?: number;
  min_initial_margin_fraction?: number;
  maintenance_margin_fraction?: number;
  closeout_margin_fraction?: number;
  open_interest?: number | string;
  market_config?: {
    market_margin_mode: number;
    force_reduce_only: boolean;
    trading_hours: string;
    hidden: boolean;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

export interface LighterOrderBookDetailsResponse extends LighterResultCode {
  order_book_details: LighterMarketDetail[];
  spot_order_book_details: LighterMarketDetail[];
}

/** Row from the light orderBooks endpoint (no size_decimals/price_decimals) */
export interface LighterOrderBookSummary {
  symbol: string;
  market_id: number;
  market_type: LighterMarketType;
  status: LighterMarketStatus;
  [k: string]: unknown;
}

export interface LighterOrderBooksResponse extends LighterResultCode {
  order_books: LighterOrderBookSummary[];
}

export interface LighterAssetDetail {
  asset_id: number;
  symbol: string;
  /** Lighter-side decimals used for signed amounts (USDC 6, ETH 8, …) */
  decimals: number;
  l1_decimals: number;
  min_transfer_amount: string;
  min_withdrawal_amount: string;
  [k: string]: unknown;
}

export type LighterResolution = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '12h' | '1d';
export const LIGHTER_RESOLUTIONS: readonly LighterResolution[] = ['1m', '5m', '15m', '30m', '1h', '4h', '12h', '1d'];

// ─── Account / orders (fields the client relies on) ───────────────────
export interface LighterPosition {
  market_id: number;
  symbol: string;
  /** percent string ("20.00" = 5x) */
  initial_margin_fraction: string;
  /** 1 = long, −1 = short (also 1 when size is 0) */
  sign: number;
  /** absolute size */
  position: string;
  avg_entry_price: string;
  /** 0 = cross, 1 = isolated */
  margin_mode: number;
  allocated_margin: string;
  [k: string]: unknown;
}

export interface LighterAccount {
  account_index: number;
  index: number;
  l1_address: string;
  account_type: number;
  available_balance: string;
  collateral: string;
  positions: LighterPosition[];
  assets?: unknown[];
  [k: string]: unknown;
}

export interface LighterAccountsResponse extends LighterResultCode {
  total: number;
  accounts: LighterAccount[];
}

export interface LighterApiKey {
  account_index: number;
  api_key_index: number;
  nonce: number;
  /** 0 = Schnorr, 1 = ECDSA */
  key_type?: number;
  /**
   * Schnorr: the key, 80 hex chars (all zeros = not registered). ECDSA: since 2026-12-08 the key's address
   * `0x` + 40 hex, EIP-55 (`lighterEcdsaKeyAddress`); 02‖0…0 = revoked. Compare with `lighterApiKeyMatches`.
   */
  public_key: string;
  [k: string]: unknown;
}

/** sendTx response. code 200 means **accepted**, not executed */
export interface LighterSendTxResponse extends LighterResultCode {
  tx_hash: string;
  /** predicted execution time (ms), includes the tier's speed bump */
  predicted_execution_time_ms: number;
  volume_quota_remaining?: number;
}

export interface LighterSendTxBatchResponse extends LighterResultCode {
  tx_hash: string[];
  predicted_execution_time_ms: number;
  volume_quota_remaining?: number;
}

export interface LighterTx extends LighterResultCode {
  hash: string;
  type: number;
  /** tx_info JSON string (Sig comes back empty) */
  info: string;
  /** execution result JSON string; non-empty `ae` = failed no-op */
  event_info: string;
  status: number;
  account_index: number;
  nonce: number;
  [k: string]: unknown;
}
