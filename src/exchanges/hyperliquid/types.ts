import type { Abstraction, CandleInterval, HyperliquidEnv, Tif } from './constants';
import type { HyperliquidSignature } from './signing';

export interface HyperliquidCredentials {
  /** Private key of the account itself or of an approved API (agent) wallet. */
  privateKey?: string;
  /** Account address. Required when `privateKey` belongs to an API wallet (agents only sign). */
  walletAddress?: string;
}

/** Builder fee attached to orders: `fee` is in tenths of a basis point (1 = 0.001%). */
export interface HyperliquidBuilder {
  address: string;
  fee: number;
  /** Optional sub-builders (≤ 5): `share` in units of 0.001% of the builder fee (50000 = half). */
  subBuilders?: Array<{ address: string; share: number }>;
}

export interface HyperliquidClientOptions {
  env?: HyperliquidEnv;
  /** Override the REST base URL (defaults to the env's URL). */
  baseUrl?: string;
  /** Sub-account or vault to act for: sent as `vaultAddress` on L1 actions that support it, and used as default reader. */
  vaultAddress?: string;
  /** Builder attached to every order. Defaults to the built-in builder (`HYPERLIQUID_DEFAULT_BUILDER`); `null` disables. */
  builder?: HyperliquidBuilder | null;
  /** Max fee rate approved by ensureSetup() when the builder is not approved yet. */
  builderMaxFeeRate?: string;
  /** Referral code set by ensureSetup() when the account has no referrer. `null` disables. */
  referralCode?: string | null;
  /** Run ensureSetup() (builder approval + referral) once before the first order. Default true. */
  autoSetup?: boolean;
  /** signatureChainId for user-signed actions (default 0xa4b1 mainnet / 0x66eee testnet). */
  signatureChainId?: string;
  timeoutMs?: number;
}

export interface LimitOrderType {
  limit: { tif: Tif };
}
export interface TriggerOrderType {
  trigger: { triggerPx: string; isMarket: boolean; tpsl: 'tp' | 'sl' };
}
export type OrderType = LimitOrderType | TriggerOrderType;

/** One order, already resolved to an asset id. Prices/sizes are decimal strings. */
export interface OrderSpec {
  asset: number;
  isBuy: boolean;
  price: string;
  size: string;
  reduceOnly?: boolean;
  orderType: OrderType;
  /** 128-bit hex client order id, e.g. 0x1234567890abcdef1234567890abcdef */
  cloid?: string;
}

/** Wire order (`a,b,p,s,r,t,c` in this exact order — msgpack is order-sensitive). */
export interface OrderWire {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: { limit: { tif: Tif } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: 'tp' | 'sl' } };
  c?: string;
}

export type Grouping = 'na' | 'normalTpsl' | 'positionTpsl' | { p: number };

export interface BuilderWire {
  b: string;
  f: number;
  s?: Array<{ b: string; s: number }>;
}

export interface ActionOptions {
  /** Act for this sub-account / vault (overrides the client default; `null` forces none). */
  vaultAddress?: string | null;
  /** Reject the action after this timestamp (ms). L1 actions only. */
  expiresAfter?: number;
  /** Explicit nonce (defaults to a monotonic ms timestamp). */
  nonce?: number;
}

export interface ExchangeRequestBody {
  action: Record<string, unknown>;
  nonce: number;
  signature: HyperliquidSignature;
  vaultAddress?: string;
  expiresAfter?: number;
}

export interface AssetInfo {
  /** Coin name as used by info endpoints / websocket (e.g. BTC, xyz:CL, @107, PURR/USDC, #10). */
  coin: string;
  /** Asset id used by exchange actions. */
  asset: number;
  kind: 'perp' | 'spot' | 'outcome';
  /** Perp dex name ('' = first perp dex). Spot/outcomes: ''. */
  dex: string;
  szDecimals: number;
  maxLeverage?: number;
  onlyIsolated?: boolean;
  /** Spot: base/quote token names. */
  base?: string;
  quote?: string;
}

export interface TimeRange {
  startTime: number;
  endTime?: number;
}

export interface CandleRequest extends TimeRange {
  coin: string;
  interval: CandleInterval;
}

export interface TwapSpec {
  asset: number;
  isBuy: boolean;
  size: string;
  reduceOnly?: boolean;
  minutes: number;
  randomize?: boolean;
}

export interface TrailingStopSpec {
  asset: number;
  isBuy: boolean;
  size: string;
  reduceOnly?: boolean;
  /** Retracement as a percent ("1.5" → "1.5%") or an absolute price distance. */
  retracement: { pct: string } | { px: string };
  activationPx?: string | null;
}

export interface SendAssetParams {
  destination: string;
  /** '' = first perp dex (USDC), 'spot' = spot balance, or a HIP-3 dex name. */
  sourceDex: string;
  destinationDex: string;
  /** tokenName:tokenId, e.g. USDC:0x6d1e7cde53ba9467b783cb7c530ce054 */
  token: string;
  amount: string;
  /** Sub-account to send from ('' = none). */
  fromSubAccount?: string;
}

export interface SendToEvmWithDataParams {
  /** tokenName:tokenId, e.g. PURR:0xc4bf3f870c0e9465323c0b6ed28096c2 */
  token: string;
  amount: string;
  /** Perp dex to transfer from ('' = first perp dex, 'spot' = spot balance). */
  sourceDex: string;
  /** Recipient on the destination chain, encoded per `addressEncoding`. */
  destinationRecipient: string;
  addressEncoding: 'hex' | 'base58';
  destinationChainId: number;
  gasLimit: number;
  /** 0x-prefixed hex payload passed to coreReceiveWithData. */
  data: string;
}

export type OutcomeOperation =
  | { splitOutcome: { outcome: number; amount: string } }
  | { mergeOutcome: { outcome: number; amount: string | null } }
  | { mergeQuestion: { question: number; amount: string | null } }
  | { negateOutcome: { question: number; outcome: number; amount: string } };

export type { Abstraction, CandleInterval, HyperliquidEnv, Tif };
