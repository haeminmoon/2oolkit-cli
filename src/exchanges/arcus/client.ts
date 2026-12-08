import { HttpError, request, type HttpMethod, type QueryParams } from '../../core/http';
import { ActionableError, ExchangeError, MissingCredentialsError } from '../../core/errors';
import {
  ARCUS_BRIDGE_VAULT,
  ARCUS_CHAIN_ID,
  ARCUS_HTTP_URL,
  ARCUS_WS_URL,
  DEFAULT_API_WALLET_NAME,
  DEFAULT_GOOD_TIL_DAYS,
  DEFAULT_KEY_LABEL,
  DEFAULT_KEY_VALID_DAYS,
  ORDERSIGN_OP,
  type ArcusEnv,
  type BatchGrouping,
  type CandleTimeframe,
  type TimeInForce,
  type WsPostType,
} from './constants';
import { marketProtectivePrice } from './margin';
import { hideFromInspection } from '../../core/inspect';
import { rememberSecret } from '../../core/redaction';
import {
  actionFromPath,
  apiKeyFromSecret,
  cancelOrderPayload,
  canonicalJson,
  createApiKeyTypedData,
  defaultGoodTilTimeUs,
  deriveApiKeyPair,
  ed25519PrivateKey,
  legacyMessage,
  modifyOrderPayload,
  normalizeAddress,
  normalizeApiKey,
  NsClock,
  placeOrderPayload,
  revokeApiKeyTypedData,
  signEd25519,
  signTypedData,
  toEngineInt,
  transferPayload,
  transferTypedData,
  validateAccountIndex,
  validateClientId,
  validateEpochUs,
  validateQuantums,
  walletAddress,
  withdrawPayload,
  withdrawTypedData,
} from './signing';
import type {
  AccountSelector,
  AdjustIsolatedMarginParams,
  ApiKeyEntry,
  ArcusMarketInfo,
  BatchPlaceOrdersParams,
  CancelAllOrdersParams,
  CancelOrderParams,
  CreateApiKeyParams,
  GetApiKeysResponse,
  GetBboResponse,
  GetCandlesParams,
  GetFillsParams,
  GetMarketsResponse,
  GetOrdersParams,
  GetPositionsResponse,
  GetServerTimeResponse,
  MarketRef,
  ModifyOrderParams,
  PlaceOrderParams,
  RevokeApiKeyParams,
  ScheduleCancelParams,
  SetLeverageParams,
  SettleLoanParams,
  TimeWindowUs,
  TransferParams,
  WithdrawParams,
} from './types';

/**
 * Arcus REST client (perpetuals DEX on Robinhood Chain).
 * Docs: https://docs.arcus.xyz/api-reference/introduction
 *
 * Auth summary (see signing.ts):
 *  - Reads are public and take `?address=` (+ `accountIndex`); no auth headers (docs: "Reads are public and need no auth headers").
 *  - Order writes sign with the Ed25519 API key: X-API-Key / X-Timestamp (ns) / X-Signature.
 *  - createApiKey / revokeApiKey and (by default) withdraw / transfer are signed by the wallet (EIP-712).
 *
 * Credentials: `secretKey` is the Ed25519 seed. When it is missing but `walletPrivateKey` is set, the trading
 * key is derived deterministically from the wallet key with `keyLabel`. `address`
 * defaults to the wallet key's address; `apiKey` defaults to the secret key's public key.
 */
export interface ArcusCredentials {
  /** Ed25519 public key, 64 hex. Derived from secretKey when omitted. */
  apiKey?: string;
  /** Ed25519 seed, 64 hex. Derived from walletPrivateKey + keyLabel when omitted. */
  secretKey?: string;
  /** Master wallet private key (0x + 64 hex) — EIP-712 key management, withdraw, transfer, key derivation. */
  walletPrivateKey?: string;
  /** Master Ethereum address. Derived from walletPrivateKey when omitted. */
  address?: string;
  /** Subaccount 0–9 (default 0). */
  accountIndex?: number;
  /** Label for wallet-derived API keys (default `arcus-api-key-v1`). */
  keyLabel?: string;
}

export interface ArcusClientOptions {
  env?: ArcusEnv;
  /** Override the REST host (e.g. a proxy). */
  baseUrl?: string;
  timeoutMs?: number;
  /** Market metadata cache TTL (default 10 min). Signing needs marketId / tickSize / stepSize. */
  marketsTtlMs?: number;
  /** Injectable clock (epoch ms) for deterministic tests. */
  nowMs?: () => number;
}

type Json = Record<string, unknown>;

/** Placeholder replaced by the raw int64 ns timestamp after JSON.stringify (exceeds 2^53). */
const TS_SENTINEL = '__ARCUS_TIMESTAMP_NS__';

/** A signed WebSocket `post` request (wrap as `{ type: 'post', id, request }`). */
export interface ArcusWsSignedRequest {
  type: WsPostType;
  payload: Json;
  apiKey: string;
  timestamp: string;
  /** Absent on batch requests (each element carries its own signature). */
  signature?: string;
}

interface Prepared {
  body: Json;
  signature: string;
}

export class ArcusClient {
  readonly env: ArcusEnv;
  readonly baseUrl: string;
  private readonly timeoutMs?: number;
  private readonly marketsTtlMs: number;
  private readonly nowMs: () => number;
  private readonly clock: NsClock;
  private readonly accountIndex: number;

  private secretCache?: { seed: string; key: ReturnType<typeof ed25519PrivateKey>; apiKey: string };
  private marketsByKey = new Map<string, ArcusMarketInfo>();
  private marketsAt = 0;

  constructor(
    private readonly creds: ArcusCredentials = {},
    private readonly opts: ArcusClientOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'secretCache'); // not listed by console.log / JSON.stringify — nor the trading secret derived later
    this.env = opts.env ?? 'mainnet';
    this.baseUrl = (opts.baseUrl ?? ARCUS_HTTP_URL[this.env]).replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs;
    this.marketsTtlMs = opts.marketsTtlMs ?? 10 * 60_000;
    this.nowMs = opts.nowMs ?? Date.now;
    this.clock = new NsClock(this.nowMs);
    this.accountIndex = validateAccountIndex(creds.accountIndex ?? 0);
  }

  // ─── Identity ─────────────────────────────────────────────────────────

  get wsUrl(): string {
    return ARCUS_WS_URL[this.env];
  }

  get chainId(): number {
    return ARCUS_CHAIN_ID[this.env];
  }

  get bridgeVault(): string {
    return ARCUS_BRIDGE_VAULT[this.env];
  }

  getAccountIndex(): number {
    return this.accountIndex;
  }

  /** Same credentials, another subaccount (the index is part of every signed payload). */
  withAccountIndex(accountIndex: number): ArcusClient {
    const next = new ArcusClient({ ...this.creds, accountIndex: validateAccountIndex(accountIndex) }, this.opts);
    next.marketsByKey = this.marketsByKey;
    next.marketsAt = this.marketsAt;
    return next;
  }

  /** True when the client can sign Ed25519 requests (secret key or wallet key available). */
  canSign(): boolean {
    return !!(this.creds.secretKey || this.creds.walletPrivateKey);
  }

  /** Master address (lowercase), from `address` or the wallet key. Throws when neither is set or they disagree. */
  getAddress(): string {
    const { address, walletPrivateKey } = this.creds;
    if (walletPrivateKey) {
      const derived = walletAddress(walletPrivateKey).toLowerCase();
      if (address && normalizeAddress(address) !== derived) {
        throw new ActionableError(
          `address ${address} is not the address of the wallet private key (${derived}); reads would hit one account while signatures came from another`,
          'remove the address setting — it is derived from the wallet key',
        );
      }
      return derived;
    }
    if (address) return normalizeAddress(address);
    throw new MissingCredentialsError('Arcus address is not set', '2oolkit config set arcus address <0x…> (or set walletPrivateKey)', 'arcus', undefined, ['address']);
  }

  hasAddress(): boolean {
    return !!(this.creds.address || this.creds.walletPrivateKey);
  }

  /** The Ed25519 seed in use and whether it was derived from the wallet key. */
  private secret(): { seed: string; key: ReturnType<typeof ed25519PrivateKey>; apiKey: string } {
    if (this.secretCache) return this.secretCache;
    let seed = this.creds.secretKey;
    if (!seed && this.creds.walletPrivateKey) {
      seed = deriveApiKeyPair(this.creds.walletPrivateKey, this.creds.keyLabel ?? DEFAULT_KEY_LABEL).secretKey;
      rememberSecret(seed); // a trading secret made here, not read from a profile: the masking net learns it too
    }
    if (!seed) {
      throw new MissingCredentialsError(
        'Arcus API secret key is not set',
        '2oolkit config set arcus secretKey  (or set walletPrivateKey to derive one, then `2oolkit arcus apikey create`)',
        'arcus',
        undefined,
        ['secretKey'],
      );
    }
    const key = ed25519PrivateKey(seed);
    const apiKey = apiKeyFromSecret(seed);
    if (this.creds.apiKey && normalizeApiKey(this.creds.apiKey) !== apiKey) {
      throw new ActionableError(`apiKey ${this.creds.apiKey.slice(0, 12)}… is not the public key of the configured secret key (${apiKey.slice(0, 12)}…)`, 'unset apiKey — it is derived from secretKey');
    }
    this.secretCache = { seed, key, apiKey };
    return this.secretCache;
  }

  /** API key (64-hex Ed25519 public key) — configured, or derived from the secret / wallet key. */
  getApiKey(): string {
    if (this.creds.apiKey && !this.canSign()) return normalizeApiKey(this.creds.apiKey);
    return this.secret().apiKey;
  }

  /** True when the trading key comes from the wallet key (no explicit secretKey). */
  isDerivedKey(): boolean {
    return !this.creds.secretKey && !!this.creds.walletPrivateKey;
  }

  private wallet(): string {
    if (!this.creds.walletPrivateKey) {
      throw new MissingCredentialsError('this operation is signed by the wallet: walletPrivateKey is not set', '2oolkit config set arcus walletPrivateKey', 'arcus', undefined, ['walletPrivateKey']);
    }
    return this.creds.walletPrivateKey;
  }

  /** Next X-Timestamp (ns). Monotonic per client. */
  nextTimestamp(): string {
    return this.clock.next();
  }

  // ─── Public: service / market data ────────────────────────────────────

  /** GET / — service metadata and endpoint list. */
  getServiceInfo() {
    return this.call('GET', '/');
  }

  /** GET /health — liveness (weight 0). */
  getHealth() {
    return this.call<{ status: string }>('GET', '/health');
  }

  /** GET /v1/time — server wall clock in ns. Read from the raw text: the integer exceeds 2^53. */
  async getServerTime(): Promise<GetServerTimeResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs ?? 30_000);
    try {
      const res = await fetch(`${this.baseUrl}/v1/time`, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const text = await res.text();
      if (!res.ok) throw toExchangeError(new HttpError(res.status, 'GET', `${this.baseUrl}/v1/time`, safeParse(text)));
      const match = /"timeNs"\s*:\s*"?(\d+)"?/.exec(text);
      if (!match) throw new ExchangeError('arcus', undefined, `unexpected /v1/time response: ${text.slice(0, 200)}`);
      return { timeNs: match[1] };
    } finally {
      clearTimeout(timer);
    }
  }

  /** GET /v1/markets — every market, or one (`market` = display name or id). */
  getMarkets(market?: MarketRef) {
    return this.call<GetMarketsResponse>('GET', '/v1/markets', { query: { market } });
  }

  /** One market's full info (fresh, uncached). */
  async getMarket(market: MarketRef): Promise<ArcusMarketInfo> {
    const res = await this.getMarkets(market);
    const info = res.markets?.[0];
    if (!info) throw new ActionableError(`unknown Arcus market: ${market}`, '2oolkit arcus market list');
    return info;
  }

  /** Seed the market cache (e.g. from a `markets` WS frame) so signing needs no extra fetch. */
  primeMarkets(markets: ArcusMarketInfo[]): void {
    this.marketsByKey.clear();
    for (const m of markets) {
      this.marketsByKey.set(m.marketDisplayName.toUpperCase(), m);
      this.marketsByKey.set(String(m.marketId), m);
    }
    this.marketsAt = this.nowMs();
  }

  /** Cached market lookup by display name (case-insensitive) or id — used to resolve signing units. */
  async resolveMarket(market: MarketRef): Promise<ArcusMarketInfo> {
    const key = String(market).trim().toUpperCase();
    if (this.nowMs() - this.marketsAt > this.marketsTtlMs || !this.marketsByKey.has(key)) {
      this.primeMarkets((await this.getMarkets()).markets ?? []);
    }
    const info = this.marketsByKey.get(key);
    if (!info) throw new ActionableError(`unknown Arcus market: ${market}`, '2oolkit arcus market list');
    return info;
  }

  /** GET /v1/mids — precomputed mids by display name ("" when one side is empty). */
  getMids(market?: MarketRef) {
    return this.call('GET', '/v1/mids', { query: { market } });
  }

  /** GET /v1/prices — oracle/mark per marketId. */
  getPrices(market?: MarketRef) {
    return this.call('GET', '/v1/prices', { query: { market } });
  }

  /** GET /v1/bbo/{market} */
  getBbo(market: MarketRef) {
    return this.call<GetBboResponse>('GET', `/v1/bbo/${encodeURIComponent(String(market))}`);
  }

  /** GET /v1/l2OrderBook/{market} — nLevels 1–100 (default 20); sigFigs 2–5; roundStep 1|2|5 (with sigFigs 5). */
  getOrderbook(params: { market: MarketRef; nLevels?: number; sigFigs?: number; roundStep?: number }) {
    return this.call('GET', `/v1/l2OrderBook/${encodeURIComponent(String(params.market))}`, {
      query: { nLevels: params.nLevels, sigFigs: params.sigFigs, roundStep: params.roundStep },
    });
  }

  /** GET /v1/trades — recent public trades, newest first. from/to epoch µs; limit ≤ 1000. */
  getTrades(params: { market: MarketRef } & TimeWindowUs) {
    return this.call('GET', '/v1/trades', { query: { market: params.market, limit: params.limit, from: params.from, to: params.to } });
  }

  /** GET /v1/trade/{tradeId}?market= */
  getTrade(tradeId: string, market: MarketRef) {
    return this.call('GET', `/v1/trade/${encodeURIComponent(tradeId)}`, { query: { market } });
  }

  /**
   * GET /v1/candles — `to` (µs) is required by the API; defaults to now. `from` XOR `countback` (≤ 1500).
   * Production observation: returns newest first with the forming bar (isFinal=false) at [0] — sort by
   * openTime before series math.
   */
  getCandles(params: GetCandlesParams) {
    if (params.from !== undefined && params.countback !== undefined) throw new ActionableError('from and countback are mutually exclusive');
    return this.call('GET', '/v1/candles', {
      query: { market: params.market, timeframe: params.timeframe, to: params.to ?? this.nowMs() * 1000, from: params.from, countback: params.countback },
    });
  }

  /** GET /v1/fundingRates — historical hourly funding rates for one market. */
  getFundingRates(params: { market: MarketRef } & TimeWindowUs) {
    return this.call('GET', '/v1/fundingRates', { query: { market: params.market, from: params.from, to: params.to, limit: params.limit } });
  }

  /** GET /v1/feetiers — exchange-wide fee tier table (snake_case fields). */
  getFeeTiers() {
    return this.call('GET', '/v1/feetiers');
  }

  /** GET /v1/markets/feeSchedules — per-market maker/taker ppm by tier. */
  getMarketFeeSchedules(market?: MarketRef) {
    return this.call('GET', '/v1/markets/feeSchedules', { query: { market } });
  }

  /** GET /v1/commissionrates — referral commission schedule. */
  getCommissionRates() {
    return this.call('GET', '/v1/commissionrates');
  }

  /** GET /v1/corporateActions — splits / stock dividends on every market, paged by cursor. */
  getCorporateActions(params: { limit?: number; cursor?: string } = {}) {
    return this.call('GET', '/v1/corporateActions', { query: { limit: params.limit, cursor: params.cursor } });
  }

  /** GET /v1/corporateActions/{market_id} */
  getMarketCorporateActions(market: MarketRef) {
    return this.call('GET', `/v1/corporateActions/${encodeURIComponent(String(market))}`);
  }

  /** GET /v1/spotAssets — spot collateral assets (LTVs, caps, contractId, stepSize). */
  getSpotAssets(spotAsset?: string | number) {
    return this.call('GET', '/v1/spotAssets', { query: { spotAsset } });
  }

  /** GET /v1/lendingAttributes — borrow caps, rate/APR, borrow index, utilization. */
  getLendingAttributes() {
    return this.call('GET', '/v1/lendingAttributes');
  }

  /** GET /v1/leaderboard — all-traders leaderboard. */
  getLeaderboard(params: { window?: 'all' | '30d' | '24h'; sortBy?: 'volume' | 'pnl' | 'fees'; address?: string; limit?: number } = {}) {
    return this.call('GET', '/v1/leaderboard', { query: { window: params.window, sortBy: params.sortBy, address: params.address, limit: params.limit } });
  }

  // ─── Public: account-scoped reads (any address) ───────────────────────

  private sel(sel: AccountSelector = {}): QueryParams {
    return { address: sel.address ? normalizeAddress(sel.address) : this.getAddress(), accountIndex: sel.accountIndex ?? this.accountIndex };
  }

  /**
   * Account-scoped reads carry no auth headers: "Reads are public and need no auth headers, except the signed
   * affiliate reads" (AddressQuery parameter, every Public endpoint: "No authentication header is required").
   * The read budget is keyed on the source IP, not the key (rate-limits page), so X-API-Key buys nothing.
   */
  private read<T = unknown>(path: string, query: QueryParams) {
    return this.call<T>('GET', path, { query });
  }

  /** GET /v1/account — balances, collateral, positions. 404 until the first deposit. */
  getAccount(sel: AccountSelector = {}) {
    return this.read('/v1/account', this.sel(sel));
  }

  /** GET /v1/account/stats — fee tier and volumes. include: feeTier|volumes; windows: 24h,7d,30d. */
  getAccountStats(params: { address?: string; include?: Array<'feeTier' | 'volumes'>; windows?: Array<'24h' | '7d' | '30d'> } = {}) {
    return this.read('/v1/account/stats', {
      address: params.address ? normalizeAddress(params.address) : this.getAddress(),
      include: params.include,
      windows: params.windows,
    });
  }

  /** GET /v1/positions — keyed by marketId. */
  getPositions(params: AccountSelector & { market?: MarketRef } = {}) {
    return this.read<GetPositionsResponse>('/v1/positions', { ...this.sel(params), market: params.market });
  }

  /** GET /v1/spotPositions — spot collateral holdings. */
  getSpotPositions(sel: AccountSelector = {}) {
    return this.read('/v1/spotPositions', this.sel(sel));
  }

  /** GET /v1/leverages — effective leverage and margin mode per market. */
  getLeverages(params: AccountSelector & { market?: MarketRef } = {}) {
    return this.read('/v1/leverages', { ...this.sel(params), market: params.market });
  }

  /** GET /v1/rateLimit — per-subaccount order/cancel pools. */
  getRateLimit(sel: AccountSelector = {}) {
    return this.read('/v1/rateLimit', this.sel(sel));
  }

  /** GET /v1/openOrders — resting (OPEN) and untriggered TPSL orders. */
  getOpenOrders(params: GetOrdersParams = {}) {
    return this.read('/v1/openOrders', {
      ...this.sel(params),
      market: params.market,
      status: params.status,
      limit: params.limit,
      from: params.from,
      to: params.to,
    });
  }

  /** GET /v1/orders — order history (updatedAt window, µs). */
  getOrderHistory(params: GetOrdersParams = {}) {
    return this.read('/v1/orders', {
      ...this.sel(params),
      market: params.market,
      side: params.side,
      status: params.status,
      limit: params.limit,
      from: params.from,
      to: params.to,
    });
  }

  /** GET /v1/order/{orderId} */
  getOrder(orderId: string, sel: AccountSelector = {}) {
    return this.read(`/v1/order/${encodeURIComponent(orderId)}`, this.sel(sel));
  }

  /** GET /v1/fills — fill history, newest first (≤ 1000 per page; page back with from/to µs). */
  getFills(params: GetFillsParams = {}) {
    return this.read('/v1/fills', {
      ...this.sel(params),
      market: params.market,
      role: params.role,
      side: params.side,
      limit: params.limit,
      from: params.from,
      to: params.to,
    });
  }

  /** GET /v1/fill/{tradeId} — the leg owned by the account. */
  getFill(tradeId: string, sel: AccountSelector = {}) {
    return this.read(`/v1/fill/${encodeURIComponent(tradeId)}`, this.sel(sel));
  }

  /** GET /v1/spotFills — seizure and loan-settle executions. */
  getSpotFills(params: AccountSelector & TimeWindowUs = {}) {
    return this.read('/v1/spotFills', { ...this.sel(params), limit: params.limit, from: params.from, to: params.to });
  }

  /** GET /v1/funding — funding payments (+ received, − paid). */
  getFundingPayments(params: AccountSelector & TimeWindowUs & { market?: MarketRef } = {}) {
    return this.read('/v1/funding', { ...this.sel(params), market: params.market, from: params.from, to: params.to, limit: params.limit });
  }

  /** GET /v1/interest — borrow-interest settlements. */
  getInterestPayments(params: AccountSelector & TimeWindowUs = {}) {
    return this.read('/v1/interest', { ...this.sel(params), from: params.from, to: params.to, limit: params.limit });
  }

  /**
   * GET /v1/accountTransferUpdates — deposits, withdrawals, transfers.
   * Note: `amount` here is a USD decimal string (not quote quantums like the request bodies).
   */
  getAccountTransferUpdates(params: AccountSelector & TimeWindowUs = {}) {
    return this.read('/v1/accountTransferUpdates', { ...this.sel(params), limit: params.limit, from: params.from, to: params.to });
  }

  /** GET /v1/portfolio — equity/PnL history series. */
  getPortfolio(sel: AccountSelector = {}) {
    return this.read('/v1/portfolio', this.sel(sel));
  }

  /** GET /v1/apiKeys — keys of an address (public). from/to are epoch **ms** on createdAt. */
  getApiKeys(params: { address?: string; accountIndex?: number; limit?: number; from?: number; to?: number } = {}) {
    return this.call<GetApiKeysResponse>('GET', '/v1/apiKeys', {
      query: {
        address: params.address ? normalizeAddress(params.address) : this.getAddress(),
        accountIndex: params.accountIndex,
        limit: params.limit,
        from: params.from,
        to: params.to,
      },
    });
  }

  /** Polls GET /v1/apiKeys until `publicKey` is ACTIVE (createApiKey is asynchronous, 202). */
  async waitForApiKeyActive(publicKey: string, opts: { address?: string; timeoutMs?: number; intervalMs?: number } = {}): Promise<ApiKeyEntry | null> {
    const target = normalizeApiKey(publicKey);
    const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      try {
        const res = await this.getApiKeys({ address: opts.address });
        const entry = res.apiKeys?.find((k) => k.apiKey?.toLowerCase() === target && k.status === 'ACTIVE');
        if (entry) return entry;
      } catch {
        // transient errors before ingestion — keep polling
      }
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 1000));
    }
    return null;
  }

  // ─── Scheme 1 builders ────────────────────────────────────────────────

  private addressAndIndex(accountIndex?: number): { address: string; accountIndex: number } {
    return { address: this.getAddress(), accountIndex: validateAccountIndex(accountIndex ?? this.accountIndex) };
  }

  /** Validates a place-order request and builds its body (without timestamp) + Ed25519 signature. */
  async preparePlaceOrder(params: PlaceOrderParams, ct: string): Promise<Prepared> {
    const market = await this.resolveMarket(params.market);
    const { address, accountIndex } = this.addressAndIndex(params.accountIndex);
    const timeInForce: TimeInForce = params.timeInForce ?? (params.type === 'MARKET' ? 'IOC' : 'GTT');
    if (params.type === 'MARKET' && timeInForce !== 'IOC') throw new ActionableError('MARKET orders must use timeInForce IOC');
    if (params.tpslType) {
      if (!params.stopPrice) throw new ActionableError('stopPrice (trigger price) is required for TPSL orders');
      if (params.tpslType === 'TAKE_PROFIT' && params.reduceOnly !== true) throw new ActionableError('TAKE_PROFIT orders must be reduceOnly');
      if (params.type === 'LIMIT' && timeInForce !== 'GTT') throw new ActionableError('TPSL LIMIT orders must use timeInForce GTT');
    } else if (params.stopPrice !== undefined || params.isPositionTPSL !== undefined || params.parentOrderId !== undefined) {
      // Guard: without tpslType the trigger fields would be dropped and the order would execute immediately.
      throw new ActionableError('tpslType is required when stopPrice / isPositionTPSL / parentOrderId is set');
    }
    const clientId = params.clientId !== undefined ? validateClientId(params.clientId) : undefined;
    const goodTilTimeUs = params.goodTilTimeUs ? validateEpochUs(params.goodTilTimeUs, 'goodTilTime') : defaultGoodTilTimeUs(DEFAULT_GOOD_TIL_DAYS, this.nowMs());

    const signature = signEd25519(
      this.secret().key,
      placeOrderPayload({
        address,
        accountIndex,
        clientId,
        ct,
        goodTilTimeUs,
        marketId: market.marketId,
        op: params.tpslType ? ORDERSIGN_OP.PLACE_UNTRIGGERED : ORDERSIGN_OP.PLACE,
        priceTicks: toEngineInt(params.price, market.tickSize, 'price'),
        quantityQuantums: toEngineInt(params.quantity, market.stepSize, 'quantity'),
        reduceOnly: params.reduceOnly === true,
        side: params.side,
        timeInForce,
      }),
    );
    const body: Json = {
      address,
      accountIndex,
      marketId: market.marketId,
      orderSide: params.side,
      orderType: params.type,
      quantity: params.quantity,
      price: params.price,
      timeInForce,
      goodTilTime: goodTilTimeUs,
      timestamp: TS_SENTINEL,
    };
    if (clientId) body.clientId = clientId;
    if (params.reduceOnly !== undefined) body.reduceOnly = params.reduceOnly;
    if (params.minSize) body.minSize = params.minSize;
    if (params.tpslType) {
      body.tpslType = params.tpslType;
      body.stopPrice = params.stopPrice;
      if (params.isPositionTPSL !== undefined) body.isPositionTPSL = params.isPositionTPSL;
      if (params.parentOrderId) body.parentOrderId = params.parentOrderId;
    }
    return { body, signature };
  }

  async prepareCancelOrder(params: CancelOrderParams, ct: string): Promise<Prepared> {
    if (!params.orderId === !params.clientId) throw new ActionableError('provide exactly one of orderId or clientId');
    const market = await this.resolveMarket(params.market);
    const { address, accountIndex } = this.addressAndIndex(params.accountIndex);
    const clientId = params.clientId ? validateClientId(params.clientId) : undefined;
    const signature = signEd25519(this.secret().key, cancelOrderPayload({ address, accountIndex, clientId, ct, orderId: params.orderId, marketId: market.marketId }));
    const body: Json = { address, accountIndex, marketId: market.marketId, kind: params.orderId ? 'orderId' : 'clientId', timestamp: TS_SENTINEL };
    if (params.orderId) body.orderId = params.orderId;
    if (clientId) body.clientId = clientId;
    return { body, signature };
  }

  async prepareModifyOrder(params: ModifyOrderParams, ct: string): Promise<Prepared> {
    if (!params.orderId === !params.clientId) throw new ActionableError('provide exactly one of orderId or clientId');
    if (typeof params.reduceOnly !== 'boolean') throw new ActionableError('reduceOnly must be set explicitly on modify (echo the resting order)');
    const market = await this.resolveMarket(params.market);
    const { address, accountIndex } = this.addressAndIndex(params.accountIndex);
    const clientId = params.clientId ? validateClientId(params.clientId) : undefined;
    const goodTilTimeUs = validateEpochUs(params.goodTilTimeUs, 'goodTilTime');
    const signature = signEd25519(
      this.secret().key,
      modifyOrderPayload({
        address,
        accountIndex,
        clientId,
        ct,
        goodTilTimeUs,
        orderId: params.orderId,
        marketId: market.marketId,
        priceTicks: toEngineInt(params.price, market.tickSize, 'price'),
        quantityQuantums: toEngineInt(params.quantity, market.stepSize, 'quantity'),
        reduceOnly: params.reduceOnly,
        side: params.side,
        timeInForce: params.timeInForce,
      }),
    );
    // ModifyOrderRequest has additionalProperties: false — only defined fields, no timestamp.
    const body: Json = {
      address,
      accountIndex,
      marketId: market.marketId,
      quantity: params.quantity,
      price: params.price,
      side: params.side,
      timeInForce: params.timeInForce,
      reduceOnly: params.reduceOnly,
      goodTilTime: goodTilTimeUs,
    };
    if (params.orderId) body.orderId = params.orderId;
    if (clientId) body.clientId = clientId;
    return { body, signature };
  }

  private signedHeaders(ct: string, signature: string): Record<string, string> {
    return { 'X-API-Key': this.secret().apiKey, 'X-Timestamp': ct, 'X-Signature': signature };
  }

  // ─── Trading (Ed25519) ────────────────────────────────────────────────

  /**
   * POST /v1/placeOrder — asynchronous: usually 202 `status: ACK`; follow the `orders` WS channel for the
   * lifecycle. With `tpslType` it places one standalone trigger order (signed with op 4).
   */
  async placeOrder(params: PlaceOrderParams) {
    const ct = this.nextTimestamp();
    const prep = await this.preparePlaceOrder(params, ct);
    return this.signedPost('/v1/placeOrder', withTimestamp(prep.body, ct), this.signedHeaders(ct, prep.signature));
  }

  /**
   * MARKET order with a computed protective price: best opposite level ± slippage
   * (default 1%, max 9%), clamped to a fresh mark ±9% so the server's ±10% rule always holds.
   */
  async placeMarketOrder(params: Omit<PlaceOrderParams, 'type' | 'price' | 'timeInForce'> & { slippagePercent?: number | string }) {
    const price = await this.marketOrderPrice(params.market, params.side, params.slippagePercent);
    const { slippagePercent: _s, ...rest } = params;
    return this.placeOrder({ ...rest, type: 'MARKET', price, timeInForce: 'IOC' });
  }

  /** Protective price for a MARKET order from a fresh mark and the BBO (see placeMarketOrder). */
  async marketOrderPrice(market: MarketRef, side: 'BUY' | 'SELL', slippagePercent?: number | string): Promise<string> {
    const [info, bbo] = await Promise.all([this.getMarket(market), this.getBbo(market).catch(() => null)]);
    return marketProtectivePrice({
      market: info,
      side,
      markPrice: info.markPrice,
      bestBid: bbo?.bestBid?.price,
      bestAsk: bbo?.bestAsk?.price,
      slippagePct: slippagePercent,
    });
  }

  /**
   * POST /v1/batchPlaceOrders — 1–100 orders, one subaccount, each element signed (op 1, TPSL op 4) with the
   * shared X-Timestamp. X-Signature must be present: set to the first element's signature (not verified).
   * `grouping`: partialTpsl / positionTpsl (1–2 TPSL legs), entryTpsl (entry + 1–2 legs), na (plain).
   */
  async batchPlaceOrders(params: BatchPlaceOrdersParams) {
    const { body, ct, firstSignature } = await this.prepareBatchPlace(params);
    return this.signedPost('/v1/batchPlaceOrders', withTimestamp(body, ct), this.signedHeaders(ct, firstSignature));
  }

  private async prepareBatchPlace(params: BatchPlaceOrdersParams, ct = this.nextTimestamp()) {
    if (!params.orders?.length || params.orders.length > 100) throw new ActionableError('batchPlaceOrders takes 1-100 orders');
    validateGrouping(params.orders, params.grouping);
    const orders: Json[] = [];
    for (const o of params.orders) {
      const prep = await this.preparePlaceOrder(o, ct);
      orders.push({ ...prep.body, signature: prep.signature });
    }
    const body: Json = { orders };
    if (params.grouping && params.grouping !== 'na') body.grouping = params.grouping;
    return { body, ct, firstSignature: orders[0].signature as string };
  }

  /** POST /v1/cancelOrder — by orderId or clientId (exactly one). */
  async cancelOrder(params: CancelOrderParams) {
    const ct = this.nextTimestamp();
    const prep = await this.prepareCancelOrder(params, ct);
    return this.signedPost('/v1/cancelOrder', withTimestamp(prep.body, ct), this.signedHeaders(ct, prep.signature));
  }

  /** POST /v1/batchCancelOrders — 1–100 cancels, per-element signatures (op 2). */
  async batchCancelOrders(params: { cancels: CancelOrderParams[] }) {
    if (!params.cancels?.length || params.cancels.length > 100) throw new ActionableError('batchCancelOrders takes 1-100 cancels');
    const ct = this.nextTimestamp();
    const cancels: Json[] = [];
    for (const c of params.cancels) {
      const prep = await this.prepareCancelOrder(c, ct);
      cancels.push({ ...prep.body, signature: prep.signature });
    }
    return this.signedPost('/v1/batchCancelOrders', withTimestamp({ cancels }, ct), this.signedHeaders(ct, cancels[0].signature as string));
  }

  /** POST /v1/modifyOrder — new price / total size; side, tif, reduceOnly, goodTilTime echo the resting order. */
  async modifyOrder(params: ModifyOrderParams) {
    const ct = this.nextTimestamp();
    const prep = await this.prepareModifyOrder(params, ct);
    return this.signedPost('/v1/modifyOrder', JSON.stringify(prep.body), this.signedHeaders(ct, prep.signature));
  }

  /** POST /v1/batchModifyOrders — 1–100 modifies, per-element signatures (op 3). */
  async batchModifyOrders(params: { modifies: ModifyOrderParams[] }) {
    if (!params.modifies?.length || params.modifies.length > 100) throw new ActionableError('batchModifyOrders takes 1-100 modifies');
    const ct = this.nextTimestamp();
    const modifies: Json[] = [];
    for (const m of params.modifies) {
      const prep = await this.prepareModifyOrder(m, ct);
      modifies.push({ ...prep.body, signature: prep.signature });
    }
    return this.signedPost('/v1/batchModifyOrders', JSON.stringify({ modifies }), this.signedHeaders(ct, modifies[0].signature as string));
  }

  // ─── Scheme 2 (legacy) writes ─────────────────────────────────────────

  private async legacyBody(base: { accountIndex?: number; market?: MarketRef }, extra: Json): Promise<Json> {
    const { address, accountIndex } = this.addressAndIndex(base.accountIndex);
    const body: Json = { address, accountIndex };
    if (base.market !== undefined) body.marketId = (await this.resolveMarket(base.market)).marketId;
    for (const [k, v] of Object.entries(extra)) if (v !== undefined) body[k] = v;
    return body;
  }

  /** Signs `ts + action + canonicalJson(body)` and POSTs the canonical body with `?address=`. */
  private async legacyPost(path: string, body: Json, opts: { allow422?: boolean } = {}) {
    const ct = this.nextTimestamp();
    const signature = signEd25519(this.secret().key, legacyMessage(ct, actionFromPath(path), body));
    return this.call('POST', path, {
      query: { address: this.getAddress() },
      body: canonicalJson(body),
      headers: this.signedHeaders(ct, signature),
      allowStatus: opts.allow422 ? [422] : undefined,
    });
  }

  /** POST /v1/cancelAllOrders — whole subaccount, or one market. Untriggered TPSL in scope are canceled too. */
  async cancelAllOrders(params: CancelAllOrdersParams = {}) {
    return this.legacyPost('/v1/cancelAllOrders', await this.legacyBody(params, { validUntil: params.validUntil }));
  }

  /**
   * POST /v1/scheduleCancel — dead man's switch. `timeUs` = absolute deadline (5 s – 5 min ahead); omit/null to
   * disarm. `market` selects a per-market switch (independent of the account-wide one).
   */
  async scheduleCancel(params: ScheduleCancelParams = {}) {
    return this.legacyPost('/v1/scheduleCancel', await this.legacyBody(params, { time: params.timeUs ?? undefined }));
  }

  /** POST /v1/setLeverage — 200 APPLIED, 202 ACK (confirm via WS), 422 REJECTED (body returned). */
  async setLeverage(params: SetLeverageParams) {
    if (!Number.isInteger(params.leverage) || params.leverage < 1 || params.leverage > 1000) {
      throw new ActionableError('leverage must be an integer between 1 and the market max (1 / initialMarginFraction)');
    }
    return this.legacyPost('/v1/setLeverage', await this.legacyBody(params, { leverage: params.leverage, isolated: params.isolated }), { allow422: true });
  }

  /** POST /v1/adjustIsolatedMargin — dollars (+ add to the isolated leg, − remove). 422 body returned. */
  async adjustIsolatedMargin(params: AdjustIsolatedMarginParams) {
    if (!/^-?\d+(\.\d+)?$/.test(params.amount) || /^-?0+(\.0+)?$/.test(params.amount)) {
      throw new ActionableError(`amount must be a non-zero dollar decimal string, got "${params.amount}"`);
    }
    return this.legacyPost('/v1/adjustIsolatedMargin', await this.legacyBody(params, { amount: params.amount }), { allow422: true });
  }

  /** POST /v1/settleLoan — sell spot collateral to repay the USDG loan. 422 body returned. */
  async settleLoan(params: SettleLoanParams) {
    if (!Number.isInteger(params.spotAssetId) || params.spotAssetId < 1) throw new ActionableError('spotAssetId must be a positive integer (see market spot-assets)');
    const { address, accountIndex } = this.addressAndIndex(params.accountIndex);
    const body: Json = { address, accountIndex, spotAssetId: params.spotAssetId, maxQuantity: params.maxQuantity, minPrice: params.minPrice };
    return this.legacyPost('/v1/settleLoan', body, { allow422: true });
  }

  // ─── Withdraw / transfer ──────────────────────────────────────────────

  /**
   * POST /v1/withdraw — to the owner's own address. Default: wallet-signed EIP-712 (`Withdraw`, or
   * `SpotAssetWithdraw` when spotAssetId > 0). `auth: 'apiKey'` signs WithdrawV1 (op 5) with the Ed25519 key,
   * which needs the operator-granted `withdraw` permission (createApiKey keys get 403).
   */
  async withdraw(params: WithdrawParams) {
    const amount = validateQuantums(params.amount);
    const accountIndex = validateAccountIndex(params.accountIndex ?? this.accountIndex);
    const nonce = validateNonce(params.nonce ?? this.nextTimestamp());
    const spotAssetId = params.spotAssetId && params.spotAssetId > 0 ? params.spotAssetId : undefined;
    // Docs (withdraw `amount`): USDG between $1 (1e9) and $1,000,000 (1e15) quote quantums; any amount fits int64.
    if (!spotAssetId) checkQuantumRange(amount, WITHDRAW_MIN_QUANTUMS, WITHDRAW_MAX_QUANTUMS, 'USDG withdrawal');
    else checkQuantumRange(amount, 1n, INT64_MAX, 'spot withdrawal');
    if (params.auth === 'apiKey') {
      const address = this.getAddress();
      const ct = this.nextTimestamp();
      const signature = signEd25519(this.secret().key, withdrawPayload({ address, accountIndex, ct, nonce, amount, spotAssetId }));
      const body: Json = { ethereumAddress: address, accountIndex, amount, nonce };
      if (spotAssetId) body.spotAssetId = spotAssetId;
      return this.call('POST', '/v1/withdraw', { body: JSON.stringify(body), headers: this.signedHeaders(ct, signature) });
    }
    const wallet = this.wallet();
    const ethereumAddress = walletAddress(wallet);
    const signature = await signTypedData(
      wallet,
      withdrawTypedData({ chainId: this.chainId, verifyingContract: this.bridgeVault, ethereumAddress, accountIndex, amount, nonce, spotAssetId }),
    );
    const body: Json = { ethereumAddress, accountIndex, amount, nonce, signature };
    if (spotAssetId) body.spotAssetId = spotAssetId;
    return this.call('POST', '/v1/withdraw', { body: JSON.stringify(body) });
  }

  /**
   * POST /v1/transfer — between two subaccounts of the same wallet (quote quantums, ≤ $20M). Default:
   * wallet-signed EIP-712 `Transfer`; `auth: 'apiKey'` signs TransferV1 (op 6) with the Ed25519 key.
   */
  async transfer(params: TransferParams) {
    const amount = validateQuantums(params.amount);
    const fromAccountIndex = validateAccountIndex(params.fromAccountIndex);
    const toAccountIndex = validateAccountIndex(params.toAccountIndex);
    if (fromAccountIndex === toAccountIndex) throw new ActionableError('fromAccountIndex and toAccountIndex must differ');
    // Max $20M (docs); min $1 = 1e9 (live probe: "must be at least 1000000000 quote quantums").
    checkQuantumRange(amount, TRANSFER_MIN_QUANTUMS, TRANSFER_MAX_QUANTUMS, 'transfer');
    const nonce = validateNonce(params.nonce ?? this.nextTimestamp());
    if (params.auth === 'apiKey') {
      const address = this.getAddress();
      const ct = this.nextTimestamp();
      const signature = signEd25519(this.secret().key, transferPayload({ address, fromAccountIndex, toAccountIndex, ct, nonce, amount }));
      const body = { ethereumAddress: address, fromAccountIndex, toAccountIndex, amount, nonce };
      return this.call('POST', '/v1/transfer', { body: JSON.stringify(body), headers: this.signedHeaders(ct, signature) });
    }
    const wallet = this.wallet();
    const ethereumAddress = walletAddress(wallet);
    const signature = await signTypedData(
      wallet,
      transferTypedData({ chainId: this.chainId, verifyingContract: this.bridgeVault, ethereumAddress, fromAccountIndex, toAccountIndex, amount, nonce }),
    );
    return this.call('POST', '/v1/transfer', { body: JSON.stringify({ ethereumAddress, fromAccountIndex, toAccountIndex, amount, nonce, signature }) });
  }

  // ─── API key management (wallet EIP-712) ──────────────────────────────

  /**
   * POST /v1/createApiKey — registers an Ed25519 public key for the wallet. Asynchronous (202): poll
   * waitForApiKeyActive(). validUntil defaults to *server* time + 179 days (a local clock that runs
   * ahead otherwise trips "must be at most 180 days from now"). Signs the nonce-bearing type unless nonce=false.
   */
  async createApiKey(params: CreateApiKeyParams = {}) {
    const wallet = this.wallet();
    const publicKey = normalizeApiKey(params.publicKey ?? this.getApiKey());
    const apiWalletName = params.apiWalletName ?? DEFAULT_API_WALLET_NAME;
    const accountIndex = validateAccountIndex(params.accountIndex ?? 0, { allowAll: true });
    const validUntil = params.validUntilMs ?? (await this.serverNowMs()) + DEFAULT_KEY_VALID_DAYS * 86_400_000;
    const nonce = params.nonce === false ? undefined : (params.nonce ?? this.nextTimestamp());
    const signature = await signTypedData(wallet, createApiKeyTypedData({ chainId: this.chainId, apiWalletName, publicKey, validUntil, accountIndex, nonce }));
    const body: Json = { address: walletAddress(wallet), publicKey, apiWalletName, validUntil };
    if (nonce !== undefined) body.nonce = nonce;
    if (nonce !== undefined || accountIndex !== 0) body.accountIndex = accountIndex;
    body.signature = signature;
    return this.call('POST', '/v1/createApiKey', { body: JSON.stringify(body) });
  }

  /** POST /v1/revokeApiKey — wallet-signed; works without the key itself (lost/compromised keys). */
  async revokeApiKey(params: RevokeApiKeyParams) {
    const wallet = this.wallet();
    const publicKey = normalizeApiKey(params.publicKey);
    const accountIndex = validateAccountIndex(params.accountIndex ?? 0, { allowAll: true });
    const nonce = params.nonce === false ? undefined : (params.nonce ?? this.nextTimestamp());
    const signature = await signTypedData(wallet, revokeApiKeyTypedData({ chainId: this.chainId, apiWalletName: params.apiWalletName, publicKey, accountIndex, nonce }));
    const body: Json = { address: walletAddress(wallet), publicKey, apiWalletName: params.apiWalletName };
    if (nonce !== undefined) body.nonce = nonce;
    if (nonce !== undefined || accountIndex !== 0) body.accountIndex = accountIndex;
    body.signature = signature;
    return this.call('POST', '/v1/revokeApiKey', { body: JSON.stringify(body) });
  }

  /** Server clock in ms, falling back to the local clock when /v1/time is unreachable. */
  async serverNowMs(): Promise<number> {
    try {
      const t = await this.getServerTime();
      const ms = Number(BigInt(t.timeNs) / 1_000_000n);
      if (ms > 0) return ms;
    } catch {
      // fall through
    }
    return this.nowMs();
  }

  // ─── Referral / affiliate (reads) ─────────────────────────────────────

  /** GET /v1/affiliate/myReferrer — the code this address registered under; null when none (404). */
  async getMyReferrer(address?: string) {
    try {
      return await this.call('GET', '/v1/affiliate/myReferrer', { query: { address: address ? normalizeAddress(address) : this.getAddress() }, rawHttpErrors: true });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err instanceof HttpError ? toExchangeError(err) : err;
    }
  }

  /** GET /v1/affiliate/codeAvailable — advisory availability of a referral code. */
  checkReferralCodeAvailable(code: string) {
    return this.call('GET', '/v1/affiliate/codeAvailable', { query: { code } });
  }

  /** GET /v1/affiliate/leaderboard — top affiliates by lifetime commission. */
  getAffiliateLeaderboard(limit?: number) {
    return this.call('GET', '/v1/affiliate/leaderboard', { query: { limit } });
  }

  /** Signed GET (Scheme 2, no body: `ts + action`); `address` must be the key's master address. */
  private signedGet(path: string, query: QueryParams = {}) {
    const ct = this.nextTimestamp();
    const signature = signEd25519(this.secret().key, legacyMessage(ct, actionFromPath(path)));
    return this.call('GET', path, { query: { address: this.getAddress(), ...query }, headers: this.signedHeaders(ct, signature) });
  }

  /** GET /v1/affiliate/info (signed) — own code, tier, commission totals, referee count. */
  getAffiliateInfo() {
    return this.signedGet('/v1/affiliate/info');
  }

  /** GET /v1/affiliate/code (signed) — own referral code (`code: ""` when not an affiliate). */
  getAffiliateCode() {
    return this.signedGet('/v1/affiliate/code');
  }

  /** GET /v1/affiliate/referees (signed) — T1/T2/T3 downline; from/to epoch ms on boundAt. */
  getReferees(params: { parent?: string; from?: number; to?: number; limit?: number; cursor?: string } = {}) {
    return this.signedGet('/v1/affiliate/referees', { parent: params.parent, from: params.from, to: params.to, limit: params.limit, cursor: params.cursor });
  }

  /** GET /v1/affiliate/commissions (signed) — per-fill commission events; from/to epoch ms. */
  getReferralCommissions(params: { from?: number; to?: number; limit?: number; cursor?: string } = {}) {
    return this.signedGet('/v1/affiliate/commissions', { from: params.from, to: params.to, limit: params.limit, cursor: params.cursor });
  }

  /** GET /v1/affiliate/claims (signed) — claim history; from/to epoch ms. */
  getReferralClaims(params: { from?: number; to?: number; limit?: number } = {}) {
    return this.signedGet('/v1/affiliate/claims', { from: params.from, to: params.to, limit: params.limit });
  }

  /** GET /v1/affiliate/claimStatus (signed) — one claim by id (= on-chain transferId). */
  getReferralClaimStatus(id: string) {
    return this.signedGet('/v1/affiliate/claimStatus', { id });
  }

  /** GET /v1/affiliate/inviteCodes (signed) — earned invite codes. */
  getInviteCodes(params: { status?: 'available' | 'used'; limit?: number; offset?: number } = {}) {
    return this.signedGet('/v1/affiliate/inviteCodes', { status: params.status, limit: params.limit, offset: params.offset });
  }

  // ─── Referral / affiliate (writes, Scheme 2) ──────────────────────────

  /**
   * Signed referral POST: body `address` = the key's master address (docs: "must match signer"); signs
   * `ts + action + canonicalJson(body)`. The referral POSTs document no `?address=` query parameter.
   */
  private async affiliatePost(path: string, extra: Json) {
    const body: Json = { address: this.getAddress() };
    for (const [k, v] of Object.entries(extra)) if (v !== undefined) body[k] = v;
    const ct = this.nextTimestamp();
    const signature = signEd25519(this.secret().key, legacyMessage(ct, actionFromPath(path), body));
    return this.call('POST', path, { body: canonicalJson(body), headers: this.signedHeaders(ct, signature) });
  }

  /** POST /v1/affiliate/createCode — become an affiliate with `code` (A-Z0-9_-, 1-32) and a 0-5000 bps kickback. */
  createReferralCode(params: { code: string; kickbackBps: number }) {
    return this.affiliatePost('/v1/affiliate/createCode', { code: validateReferralCode(params.code), kickbackBps: validateKickbackBps(params.kickbackBps) });
  }

  /** POST /v1/affiliate/registerAffiliate — bind this address as a referee of `code`'s owner (may also grant trading access). */
  registerAffiliate(params: { code: string }) {
    return this.affiliatePost('/v1/affiliate/registerAffiliate', { code: validateReferralCode(params.code) });
  }

  /** POST /v1/affiliate/redeemInvite — spend a single-use invite code to gain trading access (409 when already whitelisted). */
  redeemInvite(params: { inviteCode: string }) {
    const inviteCode = params.inviteCode.trim();
    if (inviteCode.length < 1 || inviteCode.length > 32) throw new ActionableError('inviteCode must be 1-32 characters');
    return this.affiliatePost('/v1/affiliate/redeemInvite', { inviteCode });
  }

  /** POST /v1/affiliate/claim — claim accrued commission; optional optimistic checks against the server state. */
  claimCommission(params: { cutoffFillId?: number; amountQuantums?: number } = {}) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && (!Number.isSafeInteger(v) || v < 1)) throw new ActionableError(`${k} must be a positive integer`);
    }
    return this.affiliatePost('/v1/affiliate/claim', { cutoffFillId: params.cutoffFillId, amountQuantums: params.amountQuantums });
  }

  /** POST /v1/affiliate/modifyCode — rename the caller's referral code in place. */
  modifyReferralCode(params: { code: string }) {
    return this.affiliatePost('/v1/affiliate/modifyCode', { code: validateReferralCode(params.code) });
  }

  /** POST /v1/affiliate/revokeCode — revoke the caller's referral code (existing bindings remain). */
  revokeReferralCode() {
    return this.affiliatePost('/v1/affiliate/revokeCode', {});
  }

  /** POST /v1/affiliate/kickback — set the referee kickback (0-5000 bps). */
  updateKickback(params: { kickbackBps: number }) {
    return this.affiliatePost('/v1/affiliate/kickback', { kickbackBps: validateKickbackBps(params.kickbackBps) });
  }

  // ─── Raw ──────────────────────────────────────────────────────────────

  /**
   * Any documented endpoint. GET params → query; other methods → JSON body. `signed` applies Scheme 2
   * (`ts + lastPathSegment + canonicalJson(body)`) with the key triple and adds `?address=` when missing —
   * valid for cancelAllOrders, scheduleCancel, setLeverage, adjustIsolatedMargin, settleLoan and every
   * /v1/affiliate/* endpoint. Typed-payload (Scheme 1) and wallet-signed endpoints need their dedicated methods.
   */
  async rawRequest(method: HttpMethod, path: string, opts: { params?: Json; signed?: boolean } = {}) {
    const p = path.startsWith('/') ? path : `/${path}`;
    const action = actionFromPath(p);
    if (opts.signed && SCHEME1_OR_WALLET_ACTIONS.has(action)) {
      throw new ActionableError(`${action} is not signed with the legacy scheme — use the dedicated command/method`);
    }
    const params = opts.params ?? {};
    if (method === 'GET' || method === 'DELETE') {
      if (!opts.signed) return this.call(method, p, { query: params as QueryParams });
      const ct = this.nextTimestamp();
      const signature = signEd25519(this.secret().key, legacyMessage(ct, action));
      return this.call(method, p, { query: { address: this.getAddress(), ...(params as QueryParams) }, headers: this.signedHeaders(ct, signature) });
    }
    if (!opts.signed) return this.call(method, p, { body: JSON.stringify(params) });
    const ct = this.nextTimestamp();
    const signature = signEd25519(this.secret().key, legacyMessage(ct, action, params));
    const query = p.includes('address=') ? undefined : { address: this.getAddress() };
    return this.call(method, p, { query, body: canonicalJson(params), headers: this.signedHeaders(ct, signature), allowStatus: [422] });
  }

  // ─── WebSocket post builders (sign only; send with ArcusWsClient.post) ─────

  /**
   * Builds a signed WebSocket `post` request. Order methods sign the typed payload (envelope `timestamp` = ct;
   * the payload has no timestamp); legacy methods sign `ts + type + canonicalJson(payload)`; batches carry
   * per-element signatures and no envelope signature.
   */
  async buildWsRequest(type: 'placeOrder', params: PlaceOrderParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'cancelOrder', params: CancelOrderParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'modifyOrder', params: ModifyOrderParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'batchPlaceOrders', params: BatchPlaceOrdersParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'batchCancelOrders', params: { cancels: CancelOrderParams[] }): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'batchModifyOrders', params: { modifies: ModifyOrderParams[] }): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'cancelAllOrders', params?: CancelAllOrdersParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'scheduleCancel', params?: ScheduleCancelParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'setLeverage', params: SetLeverageParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: 'adjustIsolatedMargin', params: AdjustIsolatedMarginParams): Promise<ArcusWsSignedRequest>;
  async buildWsRequest(type: WsPostType, params: any = {}): Promise<ArcusWsSignedRequest> {
    const apiKey = this.secret().apiKey;
    const ct = this.nextTimestamp();
    const strip = (b: Json) => {
      const { timestamp: _t, ...rest } = b;
      return rest;
    };
    switch (type) {
      case 'placeOrder': {
        // TPSL is allowed: the AsyncAPI placeOrder payload documents tpslType / stopPrice (op 4 signature).
        const p = await this.preparePlaceOrder(params, ct);
        return { type, payload: strip(p.body), apiKey, timestamp: ct, signature: p.signature };
      }
      case 'cancelOrder': {
        const p = await this.prepareCancelOrder(params, ct);
        return { type, payload: strip(p.body), apiKey, timestamp: ct, signature: p.signature };
      }
      case 'modifyOrder': {
        const p = await this.prepareModifyOrder(params, ct);
        return { type, payload: p.body, apiKey, timestamp: ct, signature: p.signature };
      }
      case 'batchPlaceOrders': {
        const { body } = await this.prepareBatchPlace(params, ct);
        const orders = (body.orders as Json[]).map(strip);
        return { type, payload: { ...body, orders }, apiKey, timestamp: ct };
      }
      case 'batchCancelOrders': {
        const cancels: Json[] = [];
        for (const c of params.cancels ?? []) {
          const p = await this.prepareCancelOrder(c, ct);
          cancels.push({ ...strip(p.body), signature: p.signature });
        }
        if (!cancels.length || cancels.length > 100) throw new ActionableError('batchCancelOrders takes 1-100 cancels');
        return { type, payload: { cancels }, apiKey, timestamp: ct };
      }
      case 'batchModifyOrders': {
        const modifies: Json[] = [];
        for (const m of params.modifies ?? []) {
          const p = await this.prepareModifyOrder(m, ct);
          modifies.push({ ...p.body, signature: p.signature });
        }
        if (!modifies.length || modifies.length > 100) throw new ActionableError('batchModifyOrders takes 1-100 modifies');
        return { type, payload: { modifies }, apiKey, timestamp: ct };
      }
      case 'cancelAllOrders':
      case 'scheduleCancel':
      case 'setLeverage':
      case 'adjustIsolatedMargin': {
        const extra: Json =
          type === 'cancelAllOrders'
            ? { validUntil: params.validUntil }
            : type === 'scheduleCancel'
              ? { time: params.timeUs ?? undefined }
              : type === 'setLeverage'
                ? { leverage: params.leverage, isolated: params.isolated }
                : { amount: params.amount };
        const payload = await this.legacyBody(params, extra);
        return { type, payload, apiKey, timestamp: ct, signature: signEd25519(this.secret().key, legacyMessage(ct, type, payload)) };
      }
      default:
        throw new ActionableError(`unsupported WebSocket post type: ${type as string}`);
    }
  }

  // ─── Transport ────────────────────────────────────────────────────────

  private signedPost(path: string, body: string, headers: Record<string, string>) {
    return this.call('POST', path, { query: { address: this.getAddress() }, body, headers });
  }

  private async call<T = unknown>(
    method: HttpMethod,
    path: string,
    o: { query?: QueryParams; body?: string; headers?: Record<string, string>; allowStatus?: number[]; rawHttpErrors?: boolean } = {},
  ): Promise<T> {
    try {
      return await request<T>(`${this.baseUrl}${path}`, { method, query: o.query, body: o.body, headers: o.headers, timeoutMs: this.timeoutMs });
    } catch (err) {
      if (err instanceof HttpError) {
        if (o.allowStatus?.includes(err.status) && err.body && typeof err.body === 'object') return err.body as T;
        if (o.rawHttpErrors) throw err;
        throw toExchangeError(err);
      }
      throw err;
    }
  }
}

/** Endpoints that are NOT Scheme 2 (refused by rawRequest's signer). */
const SCHEME1_OR_WALLET_ACTIONS = new Set([
  'placeOrder',
  'cancelOrder',
  'modifyOrder',
  'batchPlaceOrders',
  'batchCancelOrders',
  'batchModifyOrders',
  'withdraw',
  'transfer',
  'createApiKey',
  'revokeApiKey',
]);

const WITHDRAW_MIN_QUANTUMS = 1_000_000_000n;
const WITHDRAW_MAX_QUANTUMS = 1_000_000_000_000_000n;
const TRANSFER_MIN_QUANTUMS = 1_000_000_000n;
const TRANSFER_MAX_QUANTUMS = 20_000_000_000_000_000n;
const INT64_MAX = 9_223_372_036_854_775_807n;

function checkQuantumRange(amount: string, min: bigint, max: bigint, what: string): void {
  const q = BigInt(amount);
  if (q < min || q > max) throw new ActionableError(`${what} amount must be between ${min} and ${max} quantums, got ${amount}`);
}

/** Referral code: `^[A-Z0-9_-]{1,32}$` (docs: createCode / registerAffiliate / codeAvailable). */
export function validateReferralCode(code: string): string {
  if (!/^[A-Z0-9_-]{1,32}$/.test(code)) throw new ActionableError(`referral code must be 1-32 characters of A-Z 0-9 _ - (uppercase), got "${code}"`);
  return code;
}

function validateKickbackBps(bps: number): number {
  if (!Number.isInteger(bps) || bps < 0 || bps > 5000) throw new ActionableError(`kickbackBps must be an integer 0-5000, got ${bps}`);
  return bps;
}

/** Withdraw / transfer nonce: 1-64 characters (docs); default is the current time in ns. */
function validateNonce(nonce: string): string {
  if (!nonce || nonce.length > 64) throw new ActionableError(`nonce must be 1-64 characters, got "${nonce}"`);
  return nonce;
}

/** JSON body with the int64 ns timestamp written as a bare integer (the sentinel string is replaced). */
export function withTimestamp(body: Json, tsNs: string): string {
  return JSON.stringify(body).split(`"${TS_SENTINEL}"`).join(tsNs);
}

/** Request-level grouping shape checks (docs: batchPlaceOrders BatchOrdersRequest). */
export function validateGrouping(orders: PlaceOrderParams[], grouping: BatchGrouping | undefined): void {
  const g = grouping ?? 'na';
  const legs = orders.filter((o) => o.tpslType);
  const dupTypes = (xs: PlaceOrderParams[]) => new Set(xs.map((o) => o.tpslType)).size !== xs.length;
  if (g === 'na') {
    if (legs.length) throw new ActionableError('a plain batch (grouping na) rejects TPSL rows — use partialTpsl, positionTpsl or entryTpsl');
    return;
  }
  if (g === 'partialTpsl' || g === 'positionTpsl') {
    if (orders.length < 1 || orders.length > 2 || legs.length !== orders.length) throw new ActionableError(`${g} takes 1-2 orders and every order must set tpslType`);
    if (dupTypes(legs)) throw new ActionableError(`${g}: two legs must be one STOP_LOSS and one TAKE_PROFIT`);
  } else if (g === 'entryTpsl') {
    const entries = orders.filter((o) => !o.tpslType);
    if (entries.length !== 1 || legs.length < 1 || legs.length > 2) throw new ActionableError('entryTpsl takes exactly one entry order (no tpslType) plus 1-2 TPSL legs');
    if (dupTypes(legs)) throw new ActionableError('entryTpsl: TPSL legs must be one STOP_LOSS and one TAKE_PROFIT');
  }
  for (const leg of legs) if (leg.reduceOnly !== true) throw new ActionableError('every TPSL leg in a batch grouping must be reduceOnly');
}

/** Non-2xx → ExchangeError carrying the API's errorType / rejectionReason / reason when present. */
export function toExchangeError(err: HttpError): ExchangeError {
  const body = err.body as { error?: string; errorType?: string; code?: string; reason?: string; rejectionReason?: string; retryAfterMs?: number } | string | null;
  if (body && typeof body === 'object' && typeof body.error === 'string') {
    const code = body.rejectionReason ?? body.errorType ?? body.code ?? body.reason ?? err.status;
    const retry = body.retryAfterMs !== undefined ? ` (retry after ${body.retryAfterMs} ms)` : '';
    return new ExchangeError('arcus', code, `${body.error}${retry} [HTTP ${err.status} ${err.method} ${stripQuery(err.url)}]`, body);
  }
  return new ExchangeError('arcus', err.status, err.message, body);
}

function stripQuery(url: string): string {
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export type { CandleTimeframe };
