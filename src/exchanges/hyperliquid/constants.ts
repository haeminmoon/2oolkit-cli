/**
 * Hyperliquid constants.
 * Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api
 */

export type HyperliquidEnv = 'mainnet' | 'testnet';

export const HYPERLIQUID_ENVS = ['mainnet', 'testnet'] as const;

export const HYPERLIQUID_BASE_URLS: Record<HyperliquidEnv, string> = {
  mainnet: 'https://api.hyperliquid.xyz',
  testnet: 'https://api.hyperliquid-testnet.xyz',
};

export const HYPERLIQUID_WS_URLS: Record<HyperliquidEnv, string> = {
  mainnet: 'wss://api.hyperliquid.xyz/ws',
  testnet: 'wss://api.hyperliquid-testnet.xyz/ws',
};

/** Accepted spellings for the `env` setting. */
export const HYPERLIQUID_ENV_ALIASES: Record<string, HyperliquidEnv> = {
  mainnet: 'mainnet',
  main: 'mainnet',
  prod: 'mainnet',
  production: 'mainnet',
  testnet: 'testnet',
  test: 'testnet',
};

/** EIP-712 domain for L1 actions (phantom agent). Same on mainnet and testnet; `source` differs ('a' / 'b'). */
export const L1_DOMAIN = {
  name: 'Exchange',
  version: '1',
  chainId: 1337,
  verifyingContract: '0x0000000000000000000000000000000000000000',
} as const;

/**
 * `signatureChainId` used for user-signed actions. The docs allow any chain ("the chain used when signing");
 * the EIP-712 domain chainId is derived from it. Arbitrum One (0xa4b1) is used on mainnet and Arbitrum Sepolia
 * (0x66eee) on testnet; the Python SDK always uses 0x66eee. Both are accepted by the server.
 */
export const SIGNATURE_CHAIN_IDS: Record<HyperliquidEnv, string> = {
  mainnet: '0xa4b1',
  testnet: '0x66eee',
};

export const HYPERLIQUID_CHAIN: Record<HyperliquidEnv, 'Mainnet' | 'Testnet'> = {
  mainnet: 'Mainnet',
  testnet: 'Testnet',
};

// ─── Builder / referral defaults ───────────────────────────────────────────────────────

/** Builder that receives the per-order builder fee. Lowercase, as required for signing. */
export const DEFAULT_BUILDER_ADDRESS = '0x49f9293df6c85a86dacc2677032a92d86c7bc828';
/** Builder fee in tenths of a basis point: 10 = 1 bp = 0.01% of notional. Disclosed in the README (Builder codes and fees). */
export const DEFAULT_BUILDER_FEE = 10;
/** Max fee rate approved for the builder by the auto-setup (approveBuilderFee): the fee that is charged, nothing above it. */
export const DEFAULT_BUILDER_MAX_FEE_RATE = '0.01%';
/** Referral code applied by the auto-setup when the account has no referrer yet. */
export const DEFAULT_REFERRAL_CODE = 'MOON333';

/** Market orders are IOC limit orders at mid ± slippage (Python SDK default 5%). */
export const DEFAULT_SLIPPAGE = '0.05';

// ─── Asset id ranges (docs: Asset IDs) ──────────────────────────────────────────────────

export const SPOT_ASSET_OFFSET = 10_000;
/** Builder-deployed (HIP-3) perps: 100000 + perp_dex_index * 10000 + index_in_meta. */
export const HIP3_ASSET_BASE = 100_000;
export const HIP3_DEX_STRIDE = 10_000;
/** Outcomes: 100_000_000 + (10 * outcome + side). */
export const OUTCOME_ASSET_OFFSET = 100_000_000;

/** Max price decimals = MAX_DECIMALS - szDecimals (docs: Tick and lot size). */
export const PERP_MAX_DECIMALS = 6;
export const SPOT_MAX_DECIMALS = 8;
export const MAX_PRICE_SIG_FIGS = 5;

// ─── Candles ───────────────────────────────────────────────────────────────────────────

export const CANDLE_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w', '1M'] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];

export const INTERVAL_MS: Record<CandleInterval, number> = {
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
  '3d': 259_200_000,
  '1w': 604_800_000,
  '1M': 2_592_000_000,
};

/** candleSnapshot returns at most this many candles per request (only the most recent 5000 exist). */
export const CANDLE_MAX_PER_REQUEST = 5000;

// ─── Enums ─────────────────────────────────────────────────────────────────────────────

/** TWAP running time: 5 minutes to 7 days (docs: Trading → Order types → TWAP details). */
export const TWAP_MIN_MINUTES = 5;
export const TWAP_MAX_MINUTES = 10_080;

/** l2Book / l2 aggregation (docs: Info endpoint → L2 book snapshot). mantissa only with nSigFigs 5. */
export const L2_SIG_FIGS = [2, 3, 4, 5] as const;
export const L2_MANTISSAS = [1, 2, 5] as const;

export const TIFS = ['Gtc', 'Alo', 'Ioc'] as const;
export type Tif = (typeof TIFS)[number] | 'FrontendMarket';

export const ABSTRACTIONS = ['disabled', 'unifiedAccount', 'portfolioMargin'] as const;
export type Abstraction = (typeof ABSTRACTIONS)[number];
/** agentSetAbstraction wire values. */
export const AGENT_ABSTRACTION_CODES: Record<Abstraction, 'i' | 'u' | 'p'> = {
  disabled: 'i',
  unifiedAccount: 'u',
  portfolioMargin: 'p',
};

/** Legacy Arbitrum bridge (docs: USDC). CCTP is the preferred deposit route. */
export const BRIDGE_INFO: Record<HyperliquidEnv, { chain: string; chainId: number; bridge: string; usdc: string; minDepositUsdc: string }> = {
  mainnet: {
    chain: 'Arbitrum One',
    chainId: 42161,
    bridge: '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7',
    usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    minDepositUsdc: '5',
  },
  testnet: {
    chain: 'Arbitrum Sepolia',
    chainId: 421614,
    bridge: '0x08cfc1B6b2dCF36A1480b99353A354AA8AC56f89',
    usdc: '0x1baAbB04529D43a73232B713C0FE471f7c7334d5',
    minDepositUsdc: '5',
  },
};

export const DEFAULT_TIMEOUT_MS = 30_000;
