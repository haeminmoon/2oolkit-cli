/**
 * Arcus request/response types. Responses are typed loosely (the client returns the exchange payload
 * unchanged); fields follow https://docs.arcus.xyz (OpenAPI version openapi-2026.12.01) plus
 * production observations.
 */
import type {
  BatchGrouping,
  CandleTimeframe,
  FillRole,
  OrderSide,
  OrderStatusFilter,
  OrderType,
  TimeInForce,
  TpslType,
} from './constants';

/** Market reference: display name (`BTC-USD`, case-insensitive) or numeric market id. */
export type MarketRef = string | number;

export type OrderStatus =
  | 'PENDING'
  | 'OPEN'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELED'
  | 'MARGIN_CANCELED'
  | 'REJECTED'
  | 'UNTRIGGERED'
  | 'TPSL_PLACED'
  | 'TPSL_TRIGGERED'
  | 'TPSL_CANCELED'
  | 'LIQUIDATED'
  | 'ADL'
  | 'ACK'
  | 'CANCEL_ACKNOWLEDGED'
  | 'CANCEL_ALL_ACKNOWLEDGED'
  | 'CANCEL_PENDING'
  | 'ERROR';

export interface TickTier {
  /** Exclusive upper bound of the band (USD); omitted on the top band. */
  upToPrice?: string;
  tick: string;
}

/** `GET /v1/markets` entry (abridged — the full object is returned unchanged). */
export interface ArcusMarketInfo {
  marketDisplayName: string;
  fullAssetName?: string;
  /** uint16 — the `m` of the signed payload. */
  marketId: number;
  status: 'ONLINE' | 'OFFLINE' | 'POST_ONLY' | string;
  baseAsset: string;
  quoteAsset: string;
  /** Signed `p` = price ÷ tickSize, always this top-level value regardless of tickTiers. */
  tickSize: string;
  /** Signed `q` = size ÷ stepSize. */
  stepSize: string;
  /** Accepted price grid per band (acceptance only — never changes the signed integer). */
  tickTiers?: TickTier[];
  minOrderNotional?: string;
  minOrderSize?: string;
  maxOrderSize?: string;
  oraclePrice?: string;
  /** Risk/liquidation price. `"0"` = unavailable (do not fall back to oracle). */
  markPrice?: string;
  lastTradePrice?: string;
  fundingRate?: string;
  nextFundingRate?: string;
  nextFundingAt?: number;
  initialMarginFraction?: string;
  maintenanceMarginFraction?: string;
  offHoursInitialMarginFraction?: string;
  type?: 'PERPETUAL' | 'SPOT' | string;
  category?: string;
  [key: string]: unknown;
}

export interface GetMarketsResponse {
  markets: ArcusMarketInfo[];
}

export interface GetServerTimeResponse {
  /** Unix nanoseconds as a decimal string (exceeds JS number precision). */
  timeNs: string;
}

export interface BboLevel {
  price: string;
  size: string;
}

export interface GetBboResponse {
  bestBid: BboLevel | null;
  bestAsk: BboLevel | null;
  lastSequenceId: number;
  globalSequenceId: number;
  timestamp: number;
}

export interface ArcusPosition {
  address: string;
  accountIndex: number;
  marketId: number;
  marketDisplayName: string;
  side: 'LONG' | 'SHORT' | 'FLAT';
  /** Signed: long +, short −. */
  size: string;
  averageEntryPrice: string;
  leverage: string;
  marginMode: 'CROSS' | 'ISOLATED';
  markPx?: string;
  unrealizedPnl?: string;
  [key: string]: unknown;
}

export interface GetPositionsResponse {
  /** Keyed by marketId (string). Empty object when flat. */
  positions: Record<string, ArcusPosition>;
  total?: number;
}

export interface ApiKeyEntry {
  apiKey: string;
  address: string;
  /** Omitted on all-subaccount keys (then `allSubaccounts: true`). */
  accountIndex?: number;
  allSubaccounts?: boolean;
  apiWalletName?: string;
  status: 'ACTIVE' | 'PENDING_DELETE' | 'DELETED' | string;
  permissions?: string[];
  /** Epoch ms; 0 = no expiry. */
  validUntil: number;
  createdAt: number;
}

export interface GetApiKeysResponse {
  apiKeys: ApiKeyEntry[];
}

export interface ArcusOrder {
  orderId: string;
  clientId?: string;
  marketId: number;
  marketDisplayName: string;
  side: OrderSide;
  type?: OrderType;
  status: OrderStatus;
  price: string;
  originalSize: string;
  filledSize?: string;
  remainingSize: string;
  avgFillPrice?: string;
  /** Resting GTT orders read back as `GTC`. */
  timeInForce?: TimeInForce | 'GTC';
  /** Epoch µs string. */
  goodTilTime?: string;
  reduceOnly?: boolean;
  triggerPrice?: string;
  stopPrice?: string;
  tpslType?: TpslType;
  isPositionTPSL?: boolean;
  parentOrderId?: string;
  [key: string]: unknown;
}

// ─── Request params (client API, camelCase) ─────────────────────────────────

/** Common account selector for reads. Address defaults to the client's address, index to its accountIndex. */
export interface AccountSelector {
  address?: string;
  accountIndex?: number;
}

/** Time window in epoch **microseconds** (the unit of every Arcus list endpoint except apiKeys/affiliate). */
export interface TimeWindowUs {
  from?: number;
  to?: number;
  limit?: number;
}

export interface PlaceOrderParams {
  market: MarketRef;
  side: OrderSide;
  type: OrderType;
  /** Base-asset decimal string; must be a multiple of stepSize. `"0"` for positionTpsl legs. */
  quantity: string;
  /** USD decimal string; must be a multiple of tickSize. Required for MARKET too (protective bound). */
  price: string;
  /** Default: LIMIT → GTT, MARKET → IOC. */
  timeInForce?: TimeInForce;
  reduceOnly?: boolean;
  /** 1–36 chars of `[A-Za-z0-9_-]`, signed verbatim. */
  clientId?: string;
  /** Epoch µs string, ≥ 1 month ahead. Default now + 40 days. */
  goodTilTimeUs?: string;
  minSize?: string;
  /** Marks a trigger order (signed with op 4). */
  tpslType?: TpslType;
  /** Trigger price; required with tpslType. */
  stopPrice?: string;
  isPositionTPSL?: boolean;
  parentOrderId?: string;
  /** Overrides the client's accountIndex for this order. */
  accountIndex?: number;
}

export interface BatchPlaceOrdersParams {
  orders: PlaceOrderParams[];
  grouping?: BatchGrouping;
}

export interface CancelOrderParams {
  market: MarketRef;
  orderId?: string;
  clientId?: string;
  accountIndex?: number;
}

export interface ModifyOrderParams {
  market: MarketRef;
  /** Exactly one of orderId / clientId. */
  orderId?: string;
  clientId?: string;
  /** New TOTAL size (including filled). */
  quantity: string;
  price: string;
  /** Immutable — echo the resting order. */
  side: OrderSide;
  timeInForce: TimeInForce;
  reduceOnly: boolean;
  /** Echo the resting order's goodTilTime (epoch µs); a different value gives a fresh expiry. */
  goodTilTimeUs: string;
  accountIndex?: number;
}

export interface CancelAllOrdersParams {
  market?: MarketRef;
  accountIndex?: number;
  /** Optional epoch ms after which the request must not be processed. */
  validUntil?: number;
}

export interface ScheduleCancelParams {
  /** Absolute deadline, epoch µs, 5 s – 5 min ahead. Omit/null to disarm. */
  timeUs?: number | null;
  /** Scope the switch to one market (independent of the account-wide switch). */
  market?: MarketRef;
  accountIndex?: number;
}

export interface SetLeverageParams {
  market: MarketRef;
  leverage: number;
  /** true = isolated, false = cross, omit = keep mode. */
  isolated?: boolean;
  accountIndex?: number;
}

export interface AdjustIsolatedMarginParams {
  market: MarketRef;
  /** Dollar decimal string; positive adds to the isolated leg, negative removes. */
  amount: string;
  accountIndex?: number;
}

export interface SettleLoanParams {
  /** Spot collateral asset id (`GET /v1/spotAssets`), not a perp market id. */
  spotAssetId: number;
  maxQuantity: string;
  minPrice: string;
  accountIndex?: number;
}

export interface WithdrawParams {
  /** Integer quantums string: quote quantums (1e9 = $1) for USDG, the asset's base quantums for spot. */
  amount: string;
  /** 0/omitted = USDG; > 0 = spot collateral asset. */
  spotAssetId?: number;
  accountIndex?: number;
  /** Default: current time in ns. Single-use. */
  nonce?: string;
  /** `wallet` (EIP-712, default) or `apiKey` (Ed25519 WithdrawV1; needs a key with the withdraw permission). */
  auth?: 'wallet' | 'apiKey';
}

export interface TransferParams {
  fromAccountIndex: number;
  toAccountIndex: number;
  /** Integer quote quantums string (1e9 = $1). */
  amount: string;
  nonce?: string;
  /** `wallet` (EIP-712, default) or `apiKey` (Ed25519 TransferV1). */
  auth?: 'wallet' | 'apiKey';
}

export interface CreateApiKeyParams {
  /** Ed25519 public key (64 hex). Default: the client's own API key. */
  publicKey?: string;
  apiWalletName?: string;
  /** 0–9 or 255 (all subaccounts). Default 0. */
  accountIndex?: number;
  /** Epoch ms in [now+1d, now+180d]. Default: server time + 179 days. */
  validUntilMs?: number;
  /** Replay-protection nonce (recommended). Default: current ns. Pass `false` to sign the legacy nonce-less type. */
  nonce?: string | false;
}

export interface RevokeApiKeyParams {
  publicKey: string;
  apiWalletName: string;
  accountIndex?: number;
  nonce?: string | false;
}

export interface GetOrdersParams extends AccountSelector, TimeWindowUs {
  market?: MarketRef;
  side?: OrderSide;
  status?: OrderStatusFilter[];
}

export interface GetFillsParams extends AccountSelector, TimeWindowUs {
  market?: MarketRef;
  role?: FillRole;
  side?: OrderSide;
}

export interface GetCandlesParams {
  market: MarketRef;
  timeframe: CandleTimeframe;
  /** Epoch µs. Default: now. */
  to?: number;
  /** Epoch µs; mutually exclusive with countback. */
  from?: number;
  countback?: number;
}

export interface EthSignature {
  r: string;
  s: string;
  v: string;
}
