import { randomInt } from 'crypto';
import { Wallet } from 'ethers';
import { ExchangeError } from '../../core/errors';
import { HttpError, request, type HttpMethod, type QueryParams } from '../../core/http';
import { hexPrivateKey } from '../../core/keys';
import {
  buildOrderParams,
  marketMeta,
  type LighterMarketMeta,
  type LighterOrderInput,
  toScaledInt,
  worstPrice,
} from './orders';
import {
  attachLighterL1Signature,
  buildApiKeyRestrictionsMessage,
  fastWithdrawMemo,
  lighterApiKeyMatches,
  lighterApiKeySlotEmpty,
  lighterKeyTypeOf,
  LighterSigner,
} from './signing';
import {
  LIGHTER_ASSET_ID,
  LIGHTER_CANCEL_ALL_TIF,
  LIGHTER_CHAIN_ID,
  LIGHTER_ERROR,
  LIGHTER_EXPLORER_URL,
  LIGHTER_HTTP_URL,
  LIGHTER_LIMITS,
  LIGHTER_ROUTE_TYPE,
  LIGHTER_TX_STATUS,
  LIGHTER_VOLUME_QUOTA_ACCOUNT,
  LIGHTER_VOLUME_QUOTA_PRICE_UNITS,
  LIGHTER_WSS_URL,
  type LighterAccount,
  type LighterAccountsResponse,
  type LighterApiKey,
  type LighterApproveIntegratorParams,
  type LighterAssetDetail,
  type LighterBoCreateMarketParams,
  type LighterBoSettleMarketParams,
  type LighterBoUpdateMarketParams,
  type LighterCreatePublicPoolParams,
  type LighterEnv,
  type LighterInt,
  type LighterMarketDetail,
  type LighterModifyOrderParams,
  type LighterOrderBookDetailsResponse,
  type LighterOrderBooksResponse,
  type LighterOrderParams,
  type LighterPoolSharesParams,
  type LighterResolution,
  type LighterSendTxBatchResponse,
  type LighterSendTxResponse,
  type LighterSignedTx,
  type LighterStakingParams,
  type LighterTx,
  type LighterTxOptions,
  type LighterUpdateLeverageParams,
  type LighterUpdateMarginParams,
  type LighterUpdatePublicPoolParams,
  type LighterWithdrawParams,
} from './types';

/**
 * Lighter (zkLighter) REST client + transaction submitter.
 * Docs: https://docs.lighter.xyz/api (REST), /developers (signing, nonces, auth tokens, tiers).
 *
 * - Public reads need nothing. Private reads send `Authorization: <auth token>` — either a configured
 *   read-only token (`ro:…`) or a token signed on the fly with the API key (cached, ≤ 8 h).
 * - Writes are signed L2 transactions (see signing.ts) sent with POST /api/v1/sendTx (form data).
 *   Nonces are per API key: fetched once from nextNonce, then incremented locally; sends are serialized.
 * - Failures arrive as HTTP 400 + {code, message} (or 200 with code ≠ 200) → LighterApiError (an ExchangeError).
 * - 64-bit ids (order_index …) lose precision in JSON numbers: use the *_id / *_str string fields.
 */

export interface LighterCredentials {
  /** API private key: 64 hex chars (secp256k1 ECDSA) or 80 (Schnorr). Not the Ethereum wallet key. */
  apiPrivateKey?: string;
  accountIndex?: LighterInt;
  /** 4–254 (0–3 are Lighter's apps; 157 is also reserved on Robinhood Chain) */
  apiKeyIndex?: number;
  /** L1 (Ethereum) wallet key — only for ChangePubKey, transfers to other owners, fast withdrawals,
   *  integrator approvals with fees and API-key restrictions. */
  ethPrivateKey?: string;
  /** Read-only token (`ro:…`) or a pre-made auth token, used for private reads. */
  authToken?: string;
}

export interface LighterClientOptions {
  env?: LighterEnv;
  baseUrl?: string;
  wsUrl?: string;
  explorerUrl?: string;
  /** overrides the env's chain id (signing) */
  chainId?: number;
  timeoutMs?: number;
  /** partner attribution applied to orders/modifies unless a call sets its own */
  integrator?: { accountIndex: LighterInt; takerFee?: number; makerFee?: number };
}

/** Rejection reported by the Lighter API (HTTP 400 + {code,message}, or 200 with code ≠ 200). */
export class LighterApiError extends ExchangeError {
  constructor(
    code: number,
    message: string,
    public readonly path: string,
    public readonly httpStatus?: number,
    data?: unknown,
  ) {
    super('lighter', code, message, data);
    this.name = 'LighterApiError';
  }

  get numericCode(): number {
    return Number(this.code);
  }

  isRateLimited(): boolean {
    return (
      this.httpStatus === 429 ||
      this.httpStatus === 405 ||
      this.numericCode === LIGHTER_ERROR.TOO_MANY_REQUESTS ||
      this.numericCode === LIGHTER_ERROR.TOO_MANY_PENDING_TXS
    );
  }

  isInvalidNonce(): boolean {
    return this.numericCode === LIGHTER_ERROR.INVALID_NONCE;
  }
}

/**
 * A transaction was sent but the response was lost (timeout, dropped connection, 5xx):
 * it may or may not have been accepted. Never re-sign with a new nonce blindly — check
 * getTxByHash(txHash) / nextNonce first (docs: Core concepts → Retrying safely).
 */
export class LighterUnknownOutcomeError extends Error {
  constructor(
    public readonly txHash: string,
    public readonly nonce: bigint,
    public readonly cause: unknown,
  ) {
    super(`[lighter] tx outcome unknown (hash ${txHash}, nonce ${nonce}): ${(cause as Error)?.message ?? cause}`);
    this.name = 'LighterUnknownOutcomeError';
  }
}

/** sendTx payload + the nonce and tx type that were signed. */
export type LighterSendResult = LighterSendTxResponse & { nonce: string; tx_type: number };

type AuthMode = 'none' | 'read' | 'write' | 'optional';

const MARKET_CACHE_TTL_MS = 10 * 60_000;
const AUTH_TOKEN_TTL_SEC = 3600;
const AUTH_TOKEN_MAX_TTL_SEC = 8 * 3600;
/** clientOrderIndex layout epoch: 2025-01-01T00:00:00Z */
const CLIENT_ORDER_EPOCH_SEC = 1_735_689_600;
const CLIENT_ORDER_SLOTS = 512;
const TIME_BOUND_MARGIN_MS = 10_000;

/** True when a send failure proves the tx was not queued (so its nonce is still unused). */
export function isDefiniteRejection(err: unknown): boolean {
  if (err instanceof LighterApiError) {
    if (err.httpStatus === undefined) return true;
    return err.httpStatus < 500;
  }
  if (err instanceof HttpError) return err.status >= 400 && err.status < 500;
  return false;
}

export class LighterClient {
  readonly env: LighterEnv;
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly explorerUrl: string;
  readonly chainId: number;
  readonly accountIndex?: bigint;
  readonly apiKeyIndex?: number;
  readonly signer?: LighterSigner;
  readonly integrator?: { accountIndex: LighterInt; takerFee?: number; makerFee?: number };
  private readonly timeoutMs?: number;
  // #private: keeps secrets out of console.log / JSON.stringify
  readonly #ethPrivateKey?: string;
  readonly #readToken?: string;
  #signedToken?: { token: string; expiresAtMs: number };
  #wallet?: Wallet;

  private marketsCache?: { at: number; data: LighterMarketDetail[] };
  private readonly marketByRef = new Map<string, { at: number; meta: LighterMarketMeta }>();
  private assetsCache?: { at: number; data: LighterAssetDetail[] };

  private nonceChain: Promise<unknown> = Promise.resolve();
  private localNonce?: bigint;
  private clientOrderSec = 0;
  private clientOrderSlot = 0;

  constructor(creds: LighterCredentials = {}, options: LighterClientOptions = {}) {
    this.env = options.env ?? 'mainnet';
    if (!LIGHTER_HTTP_URL[this.env]) throw new Error(`Lighter env must be one of mainnet, testnet, rh, rh-testnet: ${this.env}`);
    this.baseUrl = (options.baseUrl ?? LIGHTER_HTTP_URL[this.env]).replace(/\/+$/, '');
    this.wsUrl = options.wsUrl ?? LIGHTER_WSS_URL[this.env];
    this.explorerUrl = (options.explorerUrl ?? LIGHTER_EXPLORER_URL[this.env]).replace(/\/+$/, '');
    this.chainId = options.chainId ?? LIGHTER_CHAIN_ID[this.env];
    this.timeoutMs = options.timeoutMs;
    this.integrator = options.integrator;

    if (creds.accountIndex !== undefined && creds.accountIndex !== '') {
      let idx: bigint;
      try {
        idx = BigInt(creds.accountIndex);
      } catch {
        idx = -1n;
      }
      // never echo the value: a key pasted into the wrong setting must not end up in logs
      if (idx <= 0n || idx > LIGHTER_LIMITS.MAX_ACCOUNT_INDEX) throw new Error('Lighter accountIndex must be a positive integer');
      this.accountIndex = idx;
    }
    if (creds.apiKeyIndex !== undefined) {
      if (!Number.isInteger(creds.apiKeyIndex) || creds.apiKeyIndex < 0 || creds.apiKeyIndex > LIGHTER_LIMITS.MAX_API_KEY_INDEX) {
        throw new Error('Lighter apiKeyIndex must be an integer 0-254');
      }
      this.apiKeyIndex = creds.apiKeyIndex;
    }
    if (creds.apiPrivateKey) {
      if (this.accountIndex === undefined || this.apiKeyIndex === undefined) {
        throw new Error('Lighter apiPrivateKey requires accountIndex and apiKeyIndex');
      }
      this.signer = new LighterSigner({
        privateKey: creds.apiPrivateKey,
        chainId: this.chainId,
        accountIndex: this.accountIndex,
        apiKeyIndex: this.apiKeyIndex,
      });
    }
    this.#ethPrivateKey = creds.ethPrivateKey || undefined;
    this.#readToken = creds.authToken || undefined;
  }

  /** Summary without secrets (and without bigint, so JSON.stringify works). */
  toJSON(): Record<string, unknown> {
    return {
      env: this.env,
      baseUrl: this.baseUrl,
      chainId: this.chainId,
      accountIndex: this.accountIndex?.toString(),
      apiKeyIndex: this.apiKeyIndex,
      publicKey: this.signer?.publicKey,
    };
  }

  // ─── identity helpers ────────────────────────────────────────────

  requireAccountIndex(): bigint {
    if (this.accountIndex === undefined) throw new Error('Lighter accountIndex is not configured');
    return this.accountIndex;
  }

  requireSigner(): LighterSigner {
    if (!this.signer) throw new Error('Lighter apiPrivateKey / accountIndex / apiKeyIndex are not configured');
    return this.signer;
  }

  private wallet(): Wallet {
    if (!this.#ethPrivateKey) throw new Error('Lighter ethPrivateKey (L1 wallet key) is required for this action');
    this.#wallet ??= new Wallet(hexPrivateKey(this.#ethPrivateKey, 'Lighter ethPrivateKey'));
    return this.#wallet;
  }

  hasEthKey(): boolean {
    return !!this.#ethPrivateKey;
  }

  /** L1 address of the configured wallet key (undefined without one). */
  get l1Address(): string | undefined {
    return this.#ethPrivateKey ? this.wallet().address : undefined;
  }

  /** personal_sign (EIP-191) with the configured L1 wallet. */
  signL1Message(message: string): string {
    return this.wallet().signMessageSync(message);
  }

  private acct(accountIndex?: LighterInt): string {
    return String(accountIndex ?? this.requireAccountIndex());
  }

  // ─── auth tokens ─────────────────────────────────────────────────

  /**
   * Auth token signed by the API key: "{expiry}:{account}:{apiKeyIndex}:{sig}". Max lifetime 8 h.
   * Not cached — use getAuthToken() for the cached one.
   */
  createAuthToken(ttlSec = AUTH_TOKEN_TTL_SEC): string {
    if (!(ttlSec >= 60) || ttlSec > AUTH_TOKEN_MAX_TTL_SEC) throw new Error(`Lighter auth token lifetime must be 60s-8h: ${ttlSec}`);
    return this.requireSigner().createAuthToken(Math.floor(Date.now() / 1000) + Math.floor(ttlSec));
  }

  /** Cached API-key token, refreshed 5 minutes before expiry. */
  getAuthToken(): string {
    const now = Date.now();
    if (this.#signedToken && this.#signedToken.expiresAtMs - now > 5 * 60_000) return this.#signedToken.token;
    const deadlineSec = Math.floor(now / 1000) + AUTH_TOKEN_TTL_SEC;
    const token = this.requireSigner().createAuthToken(deadlineSec);
    this.#signedToken = { token, expiresAtMs: deadlineSec * 1000 };
    return token;
  }

  /** Token for private reads / WS private channels: the read-only token if configured, else a fresh API-key token. */
  getReadAuthToken(ttlSec = AUTH_TOKEN_MAX_TTL_SEC - 600): string {
    return this.#readToken ?? this.createAuthToken(ttlSec);
  }

  /** Token for a request: reads prefer the configured read-only token; writes need the API key. */
  private tokenFor(mode: AuthMode): string | undefined {
    if (mode === 'none') return undefined;
    if (mode === 'read' || mode === 'optional') {
      if (this.#readToken) return this.#readToken;
      if (this.signer) return this.getAuthToken();
      if (mode === 'optional') return undefined;
      throw new Error('Lighter private read needs an auth token: configure authToken (read-only) or apiPrivateKey');
    }
    return this.getAuthToken();
  }

  // ─── transport ───────────────────────────────────────────────────

  private async call<T>(
    method: HttpMethod,
    path: string,
    opts: { query?: QueryParams; form?: QueryParams; auth?: AuthMode; base?: string } = {},
  ): Promise<T> {
    const url = `${opts.base ?? this.baseUrl}${path}`;
    const headers: Record<string, string> = {};
    const token = this.tokenFor(opts.auth ?? 'none');
    if (token) headers.Authorization = token;
    let data: unknown;
    let status: number | undefined;
    try {
      data = await request<unknown>(url, { method, query: opts.query, form: opts.form, headers, timeoutMs: this.timeoutMs });
      status = 200;
    } catch (err) {
      if (err instanceof HttpError) {
        const body = err.body as { code?: unknown; message?: unknown } | null;
        if (body && typeof body === 'object' && typeof body.code === 'number') {
          throw new LighterApiError(body.code, String(body.message ?? 'request failed'), path, err.status, body);
        }
      }
      throw err;
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const env = data as { code?: unknown; message?: unknown };
      if (typeof env.code === 'number' && env.code !== 200) {
        throw new LighterApiError(env.code, String(env.message ?? 'request failed'), path, status, data);
      }
    }
    return data as T;
  }

  private get<T = unknown>(path: string, query?: QueryParams, auth: AuthMode = 'none'): Promise<T> {
    return this.call<T>('GET', path, { query, auth });
  }

  private post<T = unknown>(path: string, form: QueryParams, auth: AuthMode = 'none'): Promise<T> {
    return this.call<T>('POST', path, { form, auth });
  }

  /**
   * Escape hatch for any documented endpoint. GET params go in the query, others as form data.
   * `auth` adds the Authorization header; `explorer` targets the Explorer API base URL.
   */
  rawRequest(method: HttpMethod, path: string, opts: { params?: QueryParams; auth?: boolean; explorer?: boolean } = {}): Promise<unknown> {
    const p = path.startsWith('/') ? path : `/${path}`;
    const base = opts.explorer ? this.explorerUrl : this.baseUrl;
    const auth: AuthMode = opts.auth ? (method === 'GET' ? 'read' : 'write') : 'none';
    return method === 'GET'
      ? this.call('GET', p, { query: opts.params, auth, base })
      : this.call(method, p, { form: opts.params, auth, base });
  }

  // ─── System ──────────────────────────────────────────────────────

  /** GET / — status, network_id, server time (s) */
  getStatus() {
    return this.get('/');
  }
  /** GET /info — contract address */
  getInfo() {
    return this.get('/info');
  }
  /** GET /api/v1/systemConfig — pool indexes, integrator fee caps, cooldowns */
  getSystemConfig() {
    return this.get('/api/v1/systemConfig');
  }
  /** GET /api/v1/layer1BasicInfo — L1 contracts and RPC info */
  getLayer1BasicInfo() {
    return this.get('/api/v1/layer1BasicInfo');
  }
  /** GET /api/v1/announcement */
  getAnnouncements() {
    return this.get('/api/v1/announcement');
  }

  // ─── Market data ─────────────────────────────────────────────────

  /** GET /api/v1/orderBooks — market list (light) */
  getOrderBooks(p: { marketId?: number; filter?: 'all' | 'spot' | 'perp' } = {}) {
    return this.get<LighterOrderBooksResponse>('/api/v1/orderBooks', { market_id: p.marketId, filter: p.filter });
  }

  /** GET /api/v1/orderBookDetails — full market metadata incl. decimals, margin fractions, mark/index price */
  getOrderBookDetails(p: { marketId?: number; filter?: 'all' | 'spot' | 'perp' } = {}) {
    return this.get<LighterOrderBookDetailsResponse>('/api/v1/orderBookDetails', { market_id: p.marketId, filter: p.filter });
  }

  /** GET /api/v1/orderBookOrders — best resting orders per side (≤ 250) and optional aggregated levels */
  getOrderBookOrders(p: { marketId: number; limit: number; nSigFigs?: number; mantissa?: 1 | 2 | 5 }) {
    return this.get('/api/v1/orderBookOrders', { market_id: p.marketId, limit: p.limit, n_sig_figs: p.nSigFigs, mantissa: p.mantissa });
  }

  /** GET /api/v1/recentTrades (limit 1–100) */
  getRecentTrades(p: { marketId: number; limit: number }) {
    return this.get('/api/v1/recentTrades', { market_id: p.marketId, limit: p.limit });
  }

  /**
   * GET /api/v1/candles — ≤ 500 per call; ms (or s) timestamps. An explicit start/end range takes
   * precedence over count_back (docs); bars without trades are omitted.
   */
  getCandles(p: {
    marketId: number;
    resolution: LighterResolution;
    startTimestamp: number;
    endTimestamp: number;
    countBack: number;
    setTimestampToEnd?: boolean;
    mergeMarkPrice?: boolean;
  }) {
    return this.get('/api/v1/candles', {
      market_id: p.marketId,
      resolution: p.resolution,
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      count_back: p.countBack,
      set_timestamp_to_end: p.setTimestampToEnd,
      merge_mark_price: p.mergeMarkPrice,
    });
  }

  /** GET /api/v1/markPriceCandles */
  getMarkPriceCandles(p: {
    marketId: number;
    resolution: LighterResolution;
    startTimestamp: number;
    endTimestamp: number;
    countBack: number;
    connectOpens?: boolean;
  }) {
    return this.get('/api/v1/markPriceCandles', {
      market_id: p.marketId,
      resolution: p.resolution,
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      count_back: p.countBack,
      connect_opens: p.connectOpens,
    });
  }

  /** GET /api/v1/marketPriceCharts — last 24h hourly prices */
  getMarketPriceCharts(marketIds?: number[]) {
    return this.get('/api/v1/marketPriceCharts', { market_ids: marketIds });
  }

  /** GET /api/v1/fundings — funding history (rate = percent per hour), ≤ 750 per call */
  getFundings(p: { marketId: number; resolution: '1h' | '1d'; startTimestamp: number; endTimestamp: number; countBack: number }) {
    return this.get('/api/v1/fundings', {
      market_id: p.marketId,
      resolution: p.resolution,
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      count_back: p.countBack,
    });
  }

  /** GET /api/v1/funding-rates — current rates across venues (rate = 8h fraction) */
  getFundingRates() {
    return this.get('/api/v1/funding-rates');
  }

  /** GET /api/v1/exchangeStats — 24h stats for every market */
  getExchangeStats() {
    return this.get('/api/v1/exchangeStats');
  }

  /** GET /api/v1/exchangeMetrics */
  getExchangeMetrics(p: { period: string; kind: string; filter?: 'byMarket'; value?: string }) {
    return this.get('/api/v1/exchangeMetrics', { period: p.period, kind: p.kind, filter: p.filter, value: p.value });
  }

  /** GET /api/v1/executeStats — slippage comparison across venues */
  getExecuteStats(period: string) {
    return this.get('/api/v1/executeStats', { period });
  }

  /** GET /api/v1/assetDetails — assets with Lighter decimals, min transfer/withdraw */
  getAssetDetails(assetId?: number) {
    return this.get<{ asset_details: LighterAssetDetail[] }>('/api/v1/assetDetails', { asset_id: assetId });
  }

  /** GET /api/v1/tokenlist */
  getTokenList() {
    return this.get('/api/v1/tokenlist');
  }

  /** GET /api/v1/priceOracleInfo */
  getPriceOracleInfo(symbol?: string) {
    return this.get('/api/v1/priceOracleInfo', { symbol });
  }

  /** GET /api/v1/syntheticSpotInfo */
  getSyntheticSpotInfo(symbol: string) {
    return this.get('/api/v1/syntheticSpotInfo', { symbol });
  }

  /** GET /api/v1/withdrawalDelay — secure withdrawal delay (s) */
  getWithdrawalDelay() {
    return this.get('/api/v1/withdrawalDelay');
  }

  // ─── Market metadata helpers (cached) ────────────────────────────

  /** All perp + spot market details (orderBookDetails, cached 10 min). */
  async getMarkets(force = false): Promise<LighterMarketDetail[]> {
    if (!force && this.marketsCache && Date.now() - this.marketsCache.at < MARKET_CACHE_TTL_MS) return this.marketsCache.data;
    const res = await this.getOrderBookDetails();
    const data = [...(res.order_book_details ?? []), ...(res.spot_order_book_details ?? [])];
    this.marketsCache = { at: Date.now(), data };
    return data;
  }

  /**
   * Market by id ("0") or symbol ("ETH" perp, "ETH/USDC" spot). Symbols are not unique (delisted
   * markets keep them), so only active markets match; ambiguous symbols must be given as ids.
   */
  async resolveMarket(ref: string | number): Promise<LighterMarketMeta> {
    const key = String(ref).trim();
    const hit = this.marketByRef.get(key.toUpperCase());
    if (hit && Date.now() - hit.at < MARKET_CACHE_TTL_MS) return hit.meta;
    let id: number;
    if (/^\d+$/.test(key)) {
      id = Number(key);
    } else {
      const wanted = key.toUpperCase();
      const books = (await this.getOrderBooks()).order_books ?? [];
      const matches = books.filter((m) => m.symbol.toUpperCase() === wanted);
      const active = matches.filter((m) => m.status === 'active');
      if (active.length > 1) {
        throw new Error(`Lighter symbol ${key} is ambiguous (markets ${active.map((m) => m.market_id).join(', ')}) — use the market id`);
      }
      if (active.length === 0) {
        throw new Error(
          matches.length
            ? `Lighter market ${key} is not active (${matches.map((m) => `${m.market_id}:${m.status}`).join(', ')})`
            : `Lighter market ${key} not found (perps use "ETH", spot "ETH/USDC")`,
        );
      }
      id = active[0].market_id;
    }
    const res = await this.getOrderBookDetails({ marketId: id });
    let detail = [...(res.order_book_details ?? []), ...(res.spot_order_book_details ?? [])].find((m) => m.market_id === id);
    if (!detail) {
      // Binary options markets are only in orderBooks; their signing scale is supported_size/price_decimals
      // (equal to size_decimals/price_decimals on every perp/spot market — live check 2026-12-05).
      const row = (await this.getOrderBooks({ marketId: id })).order_books?.find((m) => m.market_id === id);
      if (row && row.market_type === 'binary_options') {
        detail = { ...row, size_decimals: Number(row.supported_size_decimals), price_decimals: Number(row.supported_price_decimals) } as unknown as LighterMarketDetail;
      }
    }
    if (!detail) throw new Error(`Lighter market ${key} not found (binary options markets: find ids with \`bo events\`)`);
    const meta = marketMeta(detail);
    this.marketByRef.set(key.toUpperCase(), { at: Date.now(), meta });
    return meta;
  }

  /** Asset metadata by id or symbol (cached). */
  async resolveAsset(ref: string | number): Promise<LighterAssetDetail> {
    if (!this.assetsCache || Date.now() - this.assetsCache.at > MARKET_CACHE_TTL_MS) {
      this.assetsCache = { at: Date.now(), data: (await this.getAssetDetails()).asset_details ?? [] };
    }
    const key = String(ref).trim().toUpperCase();
    const asset = this.assetsCache.data.find((a) => String(a.asset_id) === key || a.symbol.toUpperCase() === key);
    if (!asset) throw new Error(`Lighter asset ${ref} not found`);
    return asset;
  }

  /** Best bid/ask from orderBookOrders (strings, null when a side is empty). */
  async getBestPrices(marketId: number): Promise<{ bid: string | null; ask: string | null }> {
    const ob = (await this.getOrderBookOrders({ marketId, limit: 1 })) as { bids?: { price: string }[]; asks?: { price: string }[] };
    return { bid: ob.bids?.[0]?.price ?? null, ask: ob.asks?.[0]?.price ?? null };
  }

  // ─── Account ─────────────────────────────────────────────────────

  /** GET /api/v1/account — public account snapshot (collateral, positions, assets, shares) */
  getAccount(p: { by?: 'index' | 'l1_address'; value?: string; activeOnly?: boolean; cursor?: string } = {}) {
    return this.get<LighterAccountsResponse>('/api/v1/account', {
      by: p.by ?? 'index',
      value: p.value ?? this.acct(),
      active_only: p.activeOnly,
      cursor: p.cursor,
    });
  }

  /** First account of GET /api/v1/account (throws 21100 when missing). */
  async getAccountByIndex(accountIndex?: LighterInt, activeOnly = false): Promise<LighterAccount> {
    const res = await this.getAccount({ by: 'index', value: this.acct(accountIndex), activeOnly });
    const account = res.accounts?.[0];
    if (!account) throw new LighterApiError(LIGHTER_ERROR.ACCOUNT_NOT_FOUND, 'account not found', '/api/v1/account', 200, res);
    return account;
  }

  /** GET /api/v1/accountsByL1Address — master (first) + sub-accounts + pools of an L1 address */
  getAccountsByL1Address(l1Address: string, cursor?: string) {
    return this.get('/api/v1/accountsByL1Address', { l1_address: l1Address, cursor });
  }

  /** GET /api/v1/accountLimits — tier, current fee ticks, LLP limits (auth) */
  getAccountLimits(accountIndex?: LighterInt) {
    return this.get('/api/v1/accountLimits', { account_index: this.acct(accountIndex) }, 'read');
  }

  /** GET /api/v1/accountMetadata (auth optional) */
  getAccountMetadata(p: { by?: 'index' | 'l1_address'; value?: string; cursor?: string } = {}) {
    return this.get('/api/v1/accountMetadata', { by: p.by ?? 'index', value: p.value ?? this.acct(), cursor: p.cursor }, 'optional');
  }

  /** GET /api/v1/l1Metadata (auth) */
  getL1Metadata(l1Address: string) {
    return this.get('/api/v1/l1Metadata', { l1_address: l1Address }, 'read');
  }

  /** GET /api/v1/pnl — PnL chart (public) */
  getPnl(p: {
    accountIndex?: LighterInt;
    resolution: '1h' | '1d';
    startTimestamp: number;
    endTimestamp: number;
    countBack: number;
    ignoreTransfers?: boolean;
  }) {
    return this.get(
      '/api/v1/pnl',
      {
        by: 'index',
        value: this.acct(p.accountIndex),
        resolution: p.resolution,
        start_timestamp: p.startTimestamp,
        end_timestamp: p.endTimestamp,
        count_back: p.countBack,
        ignore_transfers: p.ignoreTransfers,
      },
      'optional',
    );
  }

  /** GET /api/v1/liquidations (auth) */
  getLiquidations(p: { accountIndex?: LighterInt; marketId?: number; cursor?: string; limit: number }) {
    return this.get(
      '/api/v1/liquidations',
      { account_index: this.acct(p.accountIndex), market_id: p.marketId, cursor: p.cursor, limit: p.limit },
      'read',
    );
  }

  /** GET /api/v1/positionFunding — funding paid/received by the account's positions (auth) */
  getPositionFunding(p: {
    accountIndex?: LighterInt;
    limit: number;
    cursor?: string;
    side?: 'long' | 'short' | 'all';
    startTimestamp?: number;
    endTimestamp?: number;
    marketIds?: number[];
    marketId?: number;
  }) {
    return this.get(
      '/api/v1/positionFunding',
      {
        account_index: this.acct(p.accountIndex),
        limit: p.limit,
        cursor: p.cursor,
        side: p.side,
        start_timestamp: p.startTimestamp,
        end_timestamp: p.endTimestamp,
        market_ids: p.marketIds,
        market_id: p.marketId,
      },
      'read',
    );
  }

  /** GET /api/v1/partnerStats — integrator stats (public) */
  getPartnerStats(p: { accountIndex?: LighterInt; startTimestamp?: number; endTimestamp?: number; period?: string } = {}) {
    return this.get('/api/v1/partnerStats', {
      account_index: this.acct(p.accountIndex),
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      period: p.period,
    });
  }

  /** GET /api/v2/partnerStats — up to 100 integrator accounts at once (totals + per account); period 7d | 30d */
  getPartnerStatsBatch(p: { accountIndexes: LighterInt[]; startTimestamp?: number; endTimestamp?: number; period?: '7d' | '30d' }) {
    if (p.accountIndexes.length === 0 || p.accountIndexes.length > 100) throw new Error('Lighter partnerStats takes 1-100 account indexes');
    return this.get('/api/v2/partnerStats', {
      account_indexes: p.accountIndexes.map(String).join(','),
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      period: p.period,
    });
  }

  /** GET /api/v1/pnlLeaderboard (public) */
  getPnlLeaderboard(
    p: {
      timeWindow?: '24h' | '7d' | '30d' | 'all';
      sortBy?: 'pnl' | 'roi' | 'volume' | 'account_value' | 'streak';
      sortDir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
      search?: string;
      l1Addresses?: string[];
      integratorAccountIndex?: LighterInt;
    } = {},
  ) {
    return this.get('/api/v1/pnlLeaderboard', {
      time_window: p.timeWindow,
      sort_by: p.sortBy,
      sort_dir: p.sortDir,
      limit: p.limit,
      offset: p.offset,
      search: p.search,
      l1_addresses: p.l1Addresses?.join(','),
      integrator_account_index: p.integratorAccountIndex === undefined ? undefined : String(p.integratorAccountIndex),
    });
  }

  /** POST /api/v1/changeAccountTier — standard | plus | premium (downgrades once per 24 h) */
  changeAccountTier(newTier: string, accountIndex?: LighterInt) {
    return this.post('/api/v1/changeAccountTier', { account_index: this.acct(accountIndex), new_tier: newTier }, 'write');
  }

  /** POST /api/v1/setAccountMetadata — name/description/color for an account under the same L1 address */
  setAccountMetadata(p: { targetAccountIndex?: LighterInt; masterAccountIndex?: LighterInt; metadata: string | Record<string, unknown> }) {
    const target = this.acct(p.targetAccountIndex);
    return this.post(
      '/api/v1/setAccountMetadata',
      {
        master_account_index: String(p.masterAccountIndex ?? this.requireAccountIndex()),
        target_account_index: target,
        api_key_index: this.requireSigner().apiKeyIndex,
        metadata: typeof p.metadata === 'string' ? p.metadata : JSON.stringify(p.metadata),
      },
      'write',
    );
  }

  /** GET /api/v1/notification/history (auth; read-only tokens work) */
  getNotifications(p: { accountIndex?: LighterInt; kind?: string; cursor?: string; limit?: number } = {}) {
    return this.get(
      '/api/v1/notification/history',
      { account_index: this.acct(p.accountIndex), kind: p.kind, cursor: p.cursor, limit: p.limit },
      'read',
    );
  }

  /** POST /api/v1/notification/ack */
  ackNotification(p: { notifId?: string; ackAll?: boolean; accountIndex?: LighterInt }) {
    return this.post(
      '/api/v1/notification/ack',
      { notif_id: p.notifId, account_index: this.acct(p.accountIndex), ack_all: p.ackAll },
      'write',
    );
  }

  // ─── Orders & trades (reads) ─────────────────────────────────────

  /** GET /api/v1/accountActiveOrders (auth) */
  getActiveOrders(p: { accountIndex?: LighterInt; marketId?: number; marketType?: string } = {}) {
    return this.get(
      '/api/v1/accountActiveOrders',
      { account_index: this.acct(p.accountIndex), market_id: p.marketId, market_type: p.marketType },
      'read',
    );
  }

  /** GET /api/v1/accountInactiveOrders (auth). betweenTimestamps: "startSec-endSec" */
  getInactiveOrders(p: {
    accountIndex?: LighterInt;
    marketId?: number;
    askFilter?: -1 | 0 | 1;
    betweenTimestamps?: string;
    cursor?: string;
    limit: number;
    marketType?: string;
  }) {
    return this.get(
      '/api/v1/accountInactiveOrders',
      {
        account_index: this.acct(p.accountIndex),
        market_id: p.marketId,
        ask_filter: p.askFilter,
        between_timestamps: p.betweenTimestamps,
        cursor: p.cursor,
        limit: p.limit,
        market_type: p.marketType,
      },
      'read',
    );
  }

  /** GET /api/v1/accountOrders — by client order indexes (≤ 20; auth) */
  getAccountOrders(p: { clientOrderIndexes: LighterInt[]; accountIndex?: LighterInt }) {
    if (p.clientOrderIndexes.length === 0 || p.clientOrderIndexes.length > 20) {
      throw new Error('Lighter accountOrders takes 1-20 client order indexes');
    }
    return this.get(
      '/api/v1/accountOrders',
      { account_index: this.acct(p.accountIndex), client_order_indexes: p.clientOrderIndexes.map(String).join(',') },
      'read',
    );
  }

  /** GET /api/v1/accountOrderFills — filled orders in a market and time range (auth) */
  getAccountOrderFills(p: { accountIndex?: LighterInt; marketId: number; betweenTimestamps: string; cursor?: string; limit: number }) {
    return this.get(
      '/api/v1/accountOrderFills',
      {
        account_index: this.acct(p.accountIndex),
        market_id: p.marketId,
        between_timestamps: p.betweenTimestamps,
        cursor: p.cursor,
        limit: p.limit,
      },
      'read',
    );
  }

  /** GET /api/v1/trades — fills (any account, public; auth optional) */
  getTrades(p: {
    accountIndex?: LighterInt;
    marketId?: number;
    marketType?: string;
    orderIndex?: string;
    sortBy?: 'block_height' | 'timestamp' | 'trade_id';
    cursor?: string;
    from?: number;
    askFilter?: -1 | 0 | 1;
    role?: 'all' | 'maker' | 'taker';
    type?: string;
    limit: number;
    aggregate?: boolean;
    integratorAccountIndex?: LighterInt;
    sortDir?: 'desc';
    skipAskOrderId?: string;
    skipBidOrderId?: string;
  }) {
    return this.get(
      '/api/v1/trades',
      {
        account_index: p.accountIndex === undefined ? undefined : String(p.accountIndex),
        market_id: p.marketId,
        market_type: p.marketType,
        order_index_str: p.orderIndex,
        sort_by: p.sortBy ?? 'timestamp',
        sort_dir: p.sortDir,
        skip_ask_order_id: p.skipAskOrderId,
        skip_bid_order_id: p.skipBidOrderId,
        cursor: p.cursor,
        from: p.from,
        ask_filter: p.askFilter,
        role: p.role,
        type: p.type,
        limit: p.limit,
        aggregate: p.aggregate,
        integrator_account_index: p.integratorAccountIndex === undefined ? undefined : String(p.integratorAccountIndex),
      },
      'optional',
    );
  }

  /** GET /api/v1/aggregatedTrades — fills grouped by order (public) */
  getAggregatedTrades(p: {
    accountIndex?: LighterInt;
    marketId?: number;
    marketType?: string;
    orderIndex?: string;
    cursor?: string;
    askFilter?: -1 | 0 | 1;
    role?: 'maker' | 'taker';
    type?: string;
    startTimestamp?: number;
    endTimestamp?: number;
    limit?: number;
  } = {}) {
    return this.get('/api/v1/aggregatedTrades', {
      account_index: this.acct(p.accountIndex),
      market_id: p.marketId,
      market_type: p.marketType,
      order_index_str: p.orderIndex,
      cursor: p.cursor,
      ask_filter: p.askFilter,
      role: p.role,
      type: p.type,
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      limit: p.limit,
    });
  }

  /** GET /api/v1/export — async trade/funding export (auth); returns a download URL when ready */
  getExport(p: {
    type: 'trade' | 'funding';
    accountIndex?: LighterInt;
    marketId?: number;
    startTimestamp?: number;
    endTimestamp?: number;
    side?: 'all' | 'long' | 'short';
    role?: 'all' | 'maker' | 'taker';
    tradeType?: string;
    aggregate?: boolean;
  }) {
    return this.get(
      '/api/v1/export',
      {
        account_index: this.acct(p.accountIndex),
        market_id: p.marketId,
        type: p.type,
        start_timestamp: p.startTimestamp,
        end_timestamp: p.endTimestamp,
        side: p.side,
        role: p.role,
        trade_type: p.tradeType,
        aggregate: p.aggregate,
      },
      'read',
    );
  }

  /** GET /api/v1/export/historicalTrades — global trades for a UTC day (paid, auth) */
  getHistoricalTradesExport(p: { l1Address: string; date: string }) {
    return this.get('/api/v1/export/historicalTrades', { l1_address: p.l1Address, date: p.date }, 'read');
  }

  // ─── Transactions (reads) ────────────────────────────────────────

  /** GET /api/v1/tx */
  getTx(p: { by: 'hash' | 'sequence_index'; value: string }) {
    return this.get<LighterTx>('/api/v1/tx', { by: p.by, value: p.value });
  }

  /** Tx by hash, or null while unknown (21500). Other failures throw (never mistaken for "not found"). */
  async getTxByHash(txHash: string): Promise<LighterTx | null> {
    try {
      return await this.getTx({ by: 'hash', value: txHash });
    } catch (e) {
      if (e instanceof LighterApiError && e.numericCode === LIGHTER_ERROR.TX_NOT_FOUND) return null;
      throw e;
    }
  }

  /**
   * Poll until the tx executes or fails. executed=false on timeout. A non-empty appError means the tx
   * executed as a no-op (nonce consumed).
   */
  async waitTx(txHash: string, timeoutMs = 10_000, pollMs = 1000): Promise<{ executed: boolean; failed: boolean; appError: string; tx: LighterTx | null }> {
    const deadline = Date.now() + timeoutMs;
    let tx: LighterTx | null = null;
    for (;;) {
      tx = (await this.getTxByHash(txHash)) ?? tx;
      if (tx) {
        let appError = '';
        try {
          appError = (JSON.parse(tx.event_info || '{}') as { ae?: string }).ae ?? '';
        } catch {
          appError = '';
        }
        if (tx.status === LIGHTER_TX_STATUS.FAILED) return { executed: false, failed: true, appError, tx };
        if (tx.status >= LIGHTER_TX_STATUS.EXECUTED) return { executed: true, failed: appError !== '', appError, tx };
      }
      if (Date.now() + pollMs > deadline) return { executed: false, failed: false, appError: '', tx };
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /** GET /api/v1/txFromL1TxHash */
  getTxFromL1TxHash(hash: string) {
    return this.get('/api/v1/txFromL1TxHash', { hash });
  }

  /** GET /api/v1/deposit/history (auth) */
  getDepositHistory(p: { l1Address: string; accountIndex?: LighterInt; cursor?: string; filter?: 'all' | 'pending' | 'claimable' }) {
    return this.get(
      '/api/v1/deposit/history',
      { account_index: this.acct(p.accountIndex), l1_address: p.l1Address, cursor: p.cursor, filter: p.filter },
      'read',
    );
  }

  /** GET /api/v1/withdraw/history (auth) */
  getWithdrawHistory(p: { accountIndex?: LighterInt; cursor?: string; filter?: 'all' | 'pending' | 'claimable' } = {}) {
    return this.get('/api/v1/withdraw/history', { account_index: this.acct(p.accountIndex), cursor: p.cursor, filter: p.filter }, 'read');
  }

  /** GET /api/v1/transfer/history (auth unless a public pool) */
  getTransferHistory(p: { accountIndex?: LighterInt; cursor?: string; type?: string[] } = {}) {
    return this.get('/api/v1/transfer/history', { account_index: this.acct(p.accountIndex), cursor: p.cursor, type: p.type }, 'read');
  }

  // ─── Bridge / wallet (reads + REST writes) ───────────────────────

  /** GET /api/v1/transferFeeInfo — fee (USDC units) that must be signed exactly into a transfer */
  getTransferFeeInfo(p: { toAccountIndex?: LighterInt; accountIndex?: LighterInt } = {}) {
    return this.get<{ transfer_fee_usdc: number }>(
      '/api/v1/transferFeeInfo',
      { account_index: this.acct(p.accountIndex), to_account_index: p.toAccountIndex === undefined ? undefined : String(p.toAccountIndex) },
      'optional',
    );
  }

  /** GET /api/v1/fastbridge/info */
  getFastBridgeInfo() {
    return this.get('/api/v1/fastbridge/info');
  }

  /** GET /api/v1/fastwithdraw/info — pool account (to_account_index) and withdraw_limit (auth) */
  getFastWithdrawInfo(accountIndex?: LighterInt) {
    return this.get<{ to_account_index: number; withdraw_limit?: unknown }>(
      '/api/v1/fastwithdraw/info',
      { account_index: this.acct(accountIndex) },
      'read',
    );
  }

  /** GET /api/v1/deposit/networks — chains supported by intent addresses */
  getDepositNetworks() {
    return this.get('/api/v1/deposit/networks');
  }

  /** GET /api/v1/deposit/latest — latest bridge deposit for an L1 address */
  getDepositLatest(l1Address: string) {
    return this.get('/api/v1/deposit/latest', { l1_address: l1Address });
  }

  /** POST /api/v1/createIntentAddress — CCTP deposit address (legacy route / RH intents) */
  createIntentAddress(p: { chainId: string; fromAddr: string; amount?: string; isExternalDeposit?: boolean }) {
    return this.post('/api/v1/createIntentAddress', {
      chain_id: p.chainId,
      from_addr: p.fromAddr,
      amount: p.amount ?? '0',
      is_external_deposit: p.isExternalDeposit ?? true,
    });
  }

  // ─── API keys & tokens ───────────────────────────────────────────

  /** GET /api/v1/apikeys — 255 = all keys; restrictions included when authenticated */
  getApiKeys(p: { accountIndex?: LighterInt; apiKeyIndex?: number; auth?: boolean } = {}) {
    return this.get<{ api_keys: LighterApiKey[] }>(
      '/api/v1/apikeys',
      { account_index: this.acct(p.accountIndex), api_key_index: p.apiKeyIndex ?? 255 },
      p.auth === false ? 'none' : 'optional',
    );
  }

  /** GET /api/v1/nextNonce */
  async getNextNonce(p: { accountIndex?: LighterInt; apiKeyIndex?: number } = {}): Promise<number> {
    const apiKeyIndex = p.apiKeyIndex ?? this.apiKeyIndex;
    if (apiKeyIndex === undefined) throw new Error('Lighter apiKeyIndex is not configured');
    const res = await this.get<{ nonce: number }>('/api/v1/nextNonce', { account_index: this.acct(p.accountIndex), api_key_index: apiKeyIndex });
    return res.nonce;
  }

  /**
   * Is the configured API key the one registered on-chain? Returns the registered key or throws with
   * the reason (unregistered index answers 21109).
   */
  async verifyApiKey(): Promise<LighterApiKey> {
    const signer = this.requireSigner();
    let keys: LighterApiKey[] = [];
    try {
      keys = (await this.getApiKeys({ apiKeyIndex: signer.apiKeyIndex })).api_keys ?? [];
    } catch (e) {
      if (!(e instanceof LighterApiError) || e.numericCode !== LIGHTER_ERROR.API_KEY_NOT_FOUND) throw e;
    }
    const key = keys.find((k) => k.api_key_index === signer.apiKeyIndex);
    if (!key || lighterApiKeySlotEmpty(key.public_key)) {
      throw new Error(`Lighter API key index ${signer.apiKeyIndex} is not registered on account ${signer.accountIndex}`);
    }
    // an ECDSA key is listed by its address (keccak256("LIGHTER_L2_ECDSA_V1" ‖ x ‖ y)[12:]), not by its public key
    if (!lighterApiKeyMatches(key.public_key, signer.publicKey)) {
      throw new Error(`Lighter private key does not match API key index ${signer.apiKeyIndex} on account ${signer.accountIndex}`);
    }
    return key;
  }

  /** GET /api/v1/tokens — read-only tokens (auth) */
  getTokens(accountIndex?: LighterInt) {
    return this.get('/api/v1/tokens', { account_index: this.acct(accountIndex) }, 'read');
  }

  /** POST /api/v1/tokens/create — read-only token (expiry: unix s, 5 min … 10 years; weight 10,000) */
  createToken(p: { name: string; expiry: number; subAccountAccess: boolean; scopes?: string; accountIndex?: LighterInt }) {
    return this.post(
      '/api/v1/tokens/create',
      { name: p.name, account_index: this.acct(p.accountIndex), expiry: p.expiry, sub_account_access: p.subAccountAccess, scopes: p.scopes },
      'write',
    );
  }

  /** POST /api/v1/tokens/revoke */
  revokeToken(tokenId: LighterInt, accountIndex?: LighterInt) {
    return this.post('/api/v1/tokens/revoke', { token_id: String(tokenId), account_index: this.acct(accountIndex) }, 'write');
  }

  /** GET /api/v1/getMakerOnlyApiKeys (auth) */
  getMakerOnlyApiKeys(accountIndex?: LighterInt) {
    return this.get('/api/v1/getMakerOnlyApiKeys', { account_index: this.acct(accountIndex) }, 'read');
  }

  /** POST /api/v1/setMakerOnlyApiKeys — replaces the list ([] clears); Premium/Advanced only */
  setMakerOnlyApiKeys(apiKeyIndexes: number[], accountIndex?: LighterInt) {
    return this.post(
      '/api/v1/setMakerOnlyApiKeys',
      { account_index: this.acct(accountIndex), api_key_indexes: JSON.stringify(apiKeyIndexes) },
      'write',
    );
  }

  /** Form + message for setApiKeyRestrictions (pure; the L1 wallet signs `message`). */
  buildApiKeyRestrictions(p: {
    apiKeyIndex: number;
    publicKey: string;
    marketIds?: number[];
    series?: { creator_account_index: number; tag: string }[];
    allowedIps?: string[];
    validUntil?: number;
    timestamp?: number;
    accountIndex?: LighterInt;
  }): { form: Record<string, string>; message: string } {
    const json = (v: unknown[]) => JSON.stringify(v);
    const marketIds = json(p.marketIds ?? []);
    const series = json(p.series ?? []);
    const allowedIps = json(p.allowedIps ?? []);
    const validUntil = p.validUntil ?? 0;
    const timestamp = p.timestamp ?? Math.floor(Date.now() / 1000);
    const accountIndex = this.acct(p.accountIndex);
    const publicKey = p.publicKey.replace(/^0x/i, '').toLowerCase();
    const message = buildApiKeyRestrictionsMessage({
      accountIndex,
      apiKeyIndex: p.apiKeyIndex,
      publicKey,
      marketIds,
      series,
      allowedIps,
      validUntil,
      timestamp,
      chainId: this.chainId,
    });
    return {
      message,
      form: {
        account_index: accountIndex,
        api_key_index: String(p.apiKeyIndex),
        public_key: publicKey,
        market_ids: marketIds,
        series,
        allowed_ips: allowedIps,
        valid_until: String(validUntil),
        timestamp: String(timestamp),
      },
    };
  }

  /** POST /api/v1/setApiKeyRestrictions — replaces every restriction; signed by the L1 wallet */
  async setApiKeyRestrictions(p: Parameters<LighterClient['buildApiKeyRestrictions']>[0]) {
    const { form, message } = this.buildApiKeyRestrictions(p);
    return this.post('/api/v1/setApiKeyRestrictions', { ...form, signature: this.signL1Message(message) });
  }

  // ─── RFQ ─────────────────────────────────────────────────────────

  /** POST /api/v1/rfq/create — direction 0 = buy, 1 = sell (base_amount or quote_amount, integers) */
  rfqCreate(p: { marketIndex: number; direction: number; baseAmount?: string; quoteAmount?: string; metadata?: string }) {
    return this.post(
      '/api/v1/rfq/create',
      { market_index: p.marketIndex, direction: p.direction, base_amount: p.baseAmount, quote_amount: p.quoteAmount, metadata: p.metadata },
      'write',
    );
  }
  /** POST /api/v1/rfq/update — requester: order_created | closed */
  rfqUpdate(rfqId: LighterInt, status: string) {
    return this.post('/api/v1/rfq/update', { rfq_id: String(rfqId), status }, 'write');
  }
  /** POST /api/v1/rfq/respond — whitelisted makers: acknowledged | liquidity_provided | not_interested */
  rfqRespond(rfqId: LighterInt, status: string) {
    return this.post('/api/v1/rfq/respond', { rfq_id: String(rfqId), status }, 'write');
  }
  /** GET /api/v1/rfq/get */
  rfqGet(rfqId: LighterInt) {
    return this.get('/api/v1/rfq/get', { rfq_id: String(rfqId) }, 'read');
  }
  /** GET /api/v1/rfq/list */
  rfqList(p: { accountIndex?: LighterInt; status?: string; cursor?: string; limit?: number } = {}) {
    return this.get(
      '/api/v1/rfq/list',
      { account_index: p.accountIndex === undefined ? undefined : String(p.accountIndex), status: p.status, cursor: p.cursor, limit: p.limit },
      'read',
    );
  }

  // ─── Public pools ────────────────────────────────────────────────

  /**
   * GET /api/v1/publicPoolsMetadata — descending account index starting below `index`
   * (281474976710655 = from the top; one pool: index = pool + 1, limit 1).
   */
  getPublicPoolsMetadata(p: { index?: LighterInt; limit: number; filter?: string; accountIndex?: LighterInt }) {
    return this.get(
      '/api/v1/publicPoolsMetadata',
      {
        index: String(p.index ?? LIGHTER_LIMITS.MAX_MARKET_INDEX),
        limit: p.limit,
        filter: p.filter,
        account_index: p.accountIndex === undefined ? undefined : String(p.accountIndex),
      },
      'optional',
    );
  }

  // ─── Explorer API ────────────────────────────────────────────────

  /** GET on the Explorer API (blocks, batches, logs, account logs/assets/positions, markets, search, stats). */
  explorerGet(path: string, query?: QueryParams) {
    return this.call('GET', path.startsWith('/') ? path : `/${path}`, { query, base: this.explorerUrl });
  }
  /** Explorer GET /blocks — recent blocks */
  getExplorerBlocks() {
    return this.explorerGet('/blocks');
  }
  /** Explorer GET /blocks/{blockId} */
  getExplorerBlock(blockId: LighterInt) {
    return this.explorerGet(`/blocks/${encodeURIComponent(String(blockId))}`);
  }
  /** Explorer GET /batches — recent batches */
  getExplorerBatches() {
    return this.explorerGet('/batches');
  }
  /** Explorer GET /batches/{batchId} */
  getExplorerBatch(batchId: LighterInt) {
    return this.explorerGet(`/batches/${encodeURIComponent(String(batchId))}`);
  }
  /** Explorer GET /logs/{hash} — one transaction log */
  getExplorerLog(hash: string) {
    return this.explorerGet(`/logs/${encodeURIComponent(hash)}`);
  }
  /** Explorer GET /accounts/{param}/logs — param = L1 address or account index */
  getExplorerAccountLogs(param: string, p: { pubDataType?: string[]; limit?: number; offset?: number } = {}) {
    return this.explorerGet(`/accounts/${encodeURIComponent(param)}/logs`, { pub_data_type: p.pubDataType, limit: p.limit, offset: p.offset });
  }
  /** Explorer GET /accounts/{param}/assets */
  getExplorerAccountAssets(param: string) {
    return this.explorerGet(`/accounts/${encodeURIComponent(param)}/assets`);
  }
  /** Explorer GET /accounts/{param}/positions */
  getExplorerAccountPositions(param: string) {
    return this.explorerGet(`/accounts/${encodeURIComponent(param)}/positions`);
  }
  /** Explorer GET /markets */
  getExplorerMarkets() {
    return this.explorerGet('/markets');
  }
  /** Explorer GET /markets/{symbol}/logs — perps by symbol ("eth"), spot as "eth-usdc" */
  getExplorerMarketLogs(symbol: string, p: { limit?: number; offset?: number } = {}) {
    return this.explorerGet(`/markets/${encodeURIComponent(symbol)}/logs`, { limit: p.limit, offset: p.offset });
  }
  /** Explorer GET /search?q= — blocks, batches, transactions or accounts */
  explorerSearch(q: string) {
    return this.explorerGet('/search', { q });
  }
  /** Explorer GET /stats/tx?aggregation_period=1h */
  getExplorerTxStats(aggregationPeriod: '1h' = '1h') {
    return this.explorerGet('/stats/tx', { aggregation_period: aggregationPeriod });
  }
  /** Explorer GET /total — totals */
  getExplorerTotal() {
    return this.explorerGet('/total');
  }

  // ─── Binary options (Lighter only; trading uses the normal order txs on BO market ids) ───

  /** GET /api/v1/events — events and their order books (event_ids XOR market_ids, ≤ 50 each) */
  getEvents(
    p: {
      eventIds?: LighterInt[];
      marketIds?: LighterInt[];
      creatorAccountIndex?: LighterInt;
      cursor?: string;
      active?: boolean;
      limit?: number;
      tag?: string;
      eventKind?: 'one_off' | 'recurrent';
      startFrom?: number;
      startBefore?: number;
      sort?: 'id' | 'start_at';
      order?: 'asc' | 'desc';
    } = {},
  ) {
    if (p.eventIds?.length && p.marketIds?.length) throw new Error('Lighter events: event_ids and market_ids are mutually exclusive');
    return this.get('/api/v1/events', {
      event_ids: p.eventIds?.map(String).join(','),
      market_ids: p.marketIds?.map(String).join(','),
      creator_account_index: p.creatorAccountIndex === undefined ? undefined : String(p.creatorAccountIndex),
      cursor: p.cursor,
      active: p.active,
      limit: p.limit,
      tag: p.tag,
      event_kind: p.eventKind,
      start_from: p.startFrom,
      start_before: p.startBefore,
      sort: p.sort,
      order: p.order,
    });
  }

  /** GET /api/v1/operatorMarkets — slots of an operator account and the market on each (Lighter Core only) */
  getOperatorMarkets(p: { operatorAccountIndex?: LighterInt; cursor?: string; limit?: number } = {}) {
    return this.get('/api/v1/operatorMarkets', {
      operator_account_index: this.acct(p.operatorAccountIndex),
      cursor: p.cursor,
      limit: p.limit,
    });
  }

  /** GET /api/v1/feeTiers — filter all | bo | perps | spot (bo: BO volume + LIT staking tiers) */
  getFeeTiers(filter?: 'all' | 'bo' | 'perps' | 'spot') {
    return this.get('/api/v1/feeTiers', { filter });
  }

  /** GET /api/v1/portfolio/boPnl — realized binary options PnL by event (auth) */
  getBoPnl(p: { accountIndex?: LighterInt; eventId?: LighterInt; cursor?: string; limit?: number } = {}) {
    return this.get(
      '/api/v1/portfolio/boPnl',
      {
        account_index: this.acct(p.accountIndex),
        event_id: p.eventId === undefined ? undefined : String(p.eventId),
        cursor: p.cursor,
        limit: p.limit,
      },
      'read',
    );
  }

  /** GET /api/v1/upDownCandles — underlying price of an Up/Down series; Unix **seconds**, ≤ 24 h per call */
  getUpDownCandles(p: { symbol: string; duration: string; resolution?: '1s' | '30s'; startTimestamp: number; endTimestamp: number; limit?: number }) {
    return this.get('/api/v1/upDownCandles', {
      symbol: p.symbol,
      duration: p.duration,
      resolution: p.resolution,
      start_timestamp: p.startTimestamp,
      end_timestamp: p.endTimestamp,
      limit: p.limit,
    });
  }

  private eventForm(p: {
    title: string;
    startAt: number;
    endAt: number;
    description?: string;
    tag?: string;
    eventKind?: 'one_off' | 'recurrent';
    recurrencePeriodSeconds?: number;
    metadata?: string | Record<string, unknown>;
    accountIndex?: LighterInt;
  }): QueryParams {
    return {
      account_index: this.acct(p.accountIndex),
      title: p.title,
      description: p.description,
      tag: p.tag,
      event_kind: p.eventKind,
      recurrence_period_seconds: p.recurrencePeriodSeconds,
      start_at: p.startAt,
      end_at: p.endAt,
      metadata: p.metadata === undefined ? undefined : typeof p.metadata === 'string' ? p.metadata : JSON.stringify(p.metadata),
    };
  }

  /** POST /api/v1/event/create — slot operators; auth must be API-key signed (read-only tokens are rejected) */
  createEvent(p: Parameters<LighterClient['eventForm']>[0]) {
    return this.post('/api/v1/event/create', this.eventForm(p), 'write');
  }

  /** POST /api/v1/event/update — replaces the event details (creator; not while a market is trading) */
  updateEvent(p: Parameters<LighterClient['eventForm']>[0] & { eventId: LighterInt }) {
    return this.post('/api/v1/event/update', { ...this.eventForm(p), event_id: String(p.eventId) }, 'write');
  }

  /** POST /api/v1/event/registerOrderBook — attach a deployed BO market (market_id) to an event */
  registerEventOrderBook(p: { eventId: LighterInt; marketIndex: LighterInt; accountIndex?: LighterInt }) {
    return this.post(
      '/api/v1/event/registerOrderBook',
      { account_index: this.acct(p.accountIndex), event_id: String(p.eventId), market_index: String(p.marketIndex) },
      'write',
    );
  }

  // ─── Transaction sending ─────────────────────────────────────────

  /**
   * POST /api/v1/sendTx. code 200 = **accepted**, not executed — confirm with waitTx / account_tx.
   * price_protection (fat-finger check) defaults to true server-side.
   */
  sendTx(tx: Pick<LighterSignedTx, 'txType' | 'txInfo'>, priceProtection?: boolean) {
    return this.post<LighterSendTxResponse>('/api/v1/sendTx', {
      tx_type: tx.txType,
      tx_info: tx.txInfo,
      price_protection: priceProtection,
    });
  }

  /**
   * POST /api/v1/sendTxBatch (≤ 50, same account + key, consecutive nonces). Validation is
   * all-or-nothing, execution is not atomic. REST is safe up to ~15 orders (CDN body limit).
   */
  sendTxBatch(txs: Pick<LighterSignedTx, 'txType' | 'txInfo'>[]) {
    if (txs.length === 0 || txs.length > LIGHTER_LIMITS.MAX_BATCH_SIZE) throw new Error(`Lighter batch size must be 1-${LIGHTER_LIMITS.MAX_BATCH_SIZE}`);
    return this.post<LighterSendTxBatchResponse>('/api/v1/sendTxBatch', {
      tx_types: JSON.stringify(txs.map((t) => t.txType)),
      tx_infos: JSON.stringify(txs.map((t) => t.txInfo)),
    });
  }

  /** Forget the local nonce so the next send re-reads nextNonce (after an unknown outcome). */
  resetNonce(): void {
    this.localNonce = undefined;
  }

  // one queue per API key: interleaved nonces would make every later tx fail
  private withNonceLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.nonceChain.then(fn, fn);
    this.nonceChain = run.catch(() => undefined);
    return run;
  }

  private toSendError(e: unknown, tx: LighterSignedTx): Error {
    if (isDefiniteRejection(e)) return e as Error;
    this.localNonce = undefined;
    return new LighterUnknownOutcomeError(tx.txHash, tx.nonce, e);
  }

  /**
   * Sign with a managed nonce and send.
   *  - nonce fetched once, then incremented locally
   *  - definite API rejection → nonce kept for the next tx
   *  - 21104 invalid nonce → re-read nextNonce and retry once
   *  - lost response → LighterUnknownOutcomeError, never re-signed automatically (double-order guard)
   * `send` defaults to sendTx; fast withdrawals / volume-quota purchases submit through other endpoints.
   */
  async submit<R = LighterSendTxResponse>(
    sign: (nonce: bigint) => LighterSignedTx,
    options: LighterTxOptions = {},
    finish: (tx: LighterSignedTx) => LighterSignedTx = (tx) => tx,
    send: (tx: LighterSignedTx) => Promise<R> = (tx) => this.sendTx(tx) as unknown as Promise<R>,
  ): Promise<{ tx: LighterSignedTx; response: R }> {
    this.requireSigner();
    return this.withNonceLock(async () => {
      if (options.nonce !== undefined) {
        const tx = finish(sign(BigInt(options.nonce)));
        this.localNonce = undefined;
        try {
          return { tx, response: await send(tx) };
        } catch (e) {
          throw this.toSendError(e, tx);
        }
      }
      for (let attempt = 0; ; attempt++) {
        if (this.localNonce === undefined) this.localNonce = BigInt(await this.getNextNonce());
        const nonce = this.localNonce;
        const tx = finish(sign(nonce));
        try {
          const response = await send(tx);
          this.localNonce = nonce + 1n;
          return { tx, response };
        } catch (e) {
          if (e instanceof LighterApiError && e.isInvalidNonce() && attempt === 0) {
            this.localNonce = undefined;
            continue;
          }
          throw this.toSendError(e, tx);
        }
      }
    });
  }

  private result(tx: LighterSignedTx, response: LighterSendTxResponse): LighterSendResult {
    return { ...response, tx_hash: response.tx_hash || tx.txHash, nonce: tx.nonce.toString(), tx_type: tx.txType };
  }

  /** Order/modify options with the configured partner attribution applied (unless the call sets its own). */
  orderOpts(opts: LighterTxOptions): LighterTxOptions {
    if (!this.integrator || opts.integratorAccountIndex !== undefined) return opts;
    return {
      ...opts,
      integratorAccountIndex: this.integrator.accountIndex,
      integratorTakerFee: opts.integratorTakerFee ?? this.integrator.takerFee,
      integratorMakerFee: opts.integratorMakerFee ?? this.integrator.makerFee,
    };
  }

  /**
   * Unique-across-markets client order index (1 … 2^48−1):
   *   [ seconds since 2025-01-01 : 31 bits ][ API key index : 8 bits ][ slot : 9 bits ]
   * Increasing within a process, never clashes between programs on different API keys.
   */
  nextClientOrderIndex(): number {
    const nowSec = Math.floor(Date.now() / 1000) - CLIENT_ORDER_EPOCH_SEC;
    if (nowSec > this.clientOrderSec) {
      this.clientOrderSec = nowSec;
      this.clientOrderSlot = randomInt(CLIENT_ORDER_SLOTS / 2);
    } else if (this.clientOrderSlot >= CLIENT_ORDER_SLOTS) {
      this.clientOrderSec += 1;
      this.clientOrderSlot = 0;
    }
    const slot = this.clientOrderSlot++;
    const keyIndex = this.apiKeyIndex ?? 0;
    return this.clientOrderSec * (256 * CLIENT_ORDER_SLOTS) + keyIndex * CLIENT_ORDER_SLOTS + slot;
  }

  /** Was this client order index produced by nextClientOrderIndex() on this API key? (selection aid, not proof) */
  ownsClientOrderIndex(clientOrderIndex: number): boolean {
    if (this.apiKeyIndex === undefined || !Number.isSafeInteger(clientOrderIndex) || clientOrderIndex <= 0) return false;
    const sec = Math.floor(clientOrderIndex / (256 * CLIENT_ORDER_SLOTS));
    const key = Math.floor(clientOrderIndex / CLIENT_ORDER_SLOTS) % 256;
    const nowSec = Math.floor(Date.now() / 1000) - CLIENT_ORDER_EPOCH_SEC;
    return key === this.apiKeyIndex && sec > 0 && sec <= nowSec + 86_400;
  }

  // ─── Orders (writes) ─────────────────────────────────────────────

  /** CreateOrder (14) with signed integers. */
  async createOrder(order: LighterOrderParams, opts: LighterTxOptions = {}, priceProtection?: boolean): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const o = this.orderOpts(opts);
    const { tx, response } = await this.submit(
      (nonce) => signer.signCreateOrder(order, { ...o, nonce }),
      opts,
      undefined,
      (t) => this.sendTx(t, priceProtection),
    );
    return this.result(tx, response);
  }

  /** CreateGroupedOrders (28): OTO (1) / OCO (2) / OTOCO (3). Counts as one tx for quota. */
  async createGroupedOrders(groupingType: number, orders: LighterOrderParams[], opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const o = this.orderOpts(opts);
    const { tx, response } = await this.submit((nonce) => signer.signCreateGroupedOrders(groupingType, orders, { ...o, nonce }), opts);
    return this.result(tx, response);
  }

  /** CancelOrder (15). index = client order index or server order_index (string for > 2^53). */
  async cancelOrder(p: { marketIndex: LighterInt; index: LighterInt }, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signCancelOrder(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** CancelAllOrders (16) now; marketIndex restricts it to one market. */
  async cancelAllOrders(p: { marketIndex?: LighterInt } = {}, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit(
      (nonce) =>
        signer.signCancelAllOrders(
          { timeInForce: LIGHTER_CANCEL_ALL_TIF.IMMEDIATE },
          { ...opts, cancelAllMarketIndex: p.marketIndex ?? opts.cancelAllMarketIndex, nonce },
        ),
      opts,
    );
    return this.result(tx, response);
  }

  /**
   * Dead man's switch: cancel all orders (every market) at `atMs` — 5 minutes … 15 days ahead.
   * Re-arm it periodically; `null` aborts the scheduled cancel. Market-whitelisted keys cannot use it.
   */
  async scheduleCancelAll(atMs: number | null, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    if (atMs !== null) checkScheduleWindow(atMs);
    const { tx, response } = await this.submit(
      (nonce) =>
        signer.signCancelAllOrders(
          atMs === null ? { timeInForce: LIGHTER_CANCEL_ALL_TIF.ABORT } : { timeInForce: LIGHTER_CANCEL_ALL_TIF.SCHEDULED, time: atMs },
          { ...opts, nonce },
        ),
      opts,
    );
    return this.result(tx, response);
  }

  /** ModifyOrder (17): size, price, trigger price. opts.orderVersion must exceed the stored version. */
  async modifyOrder(p: LighterModifyOrderParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const o = this.orderOpts(opts);
    const { tx, response } = await this.submit((nonce) => signer.signModifyOrder(p, { ...o, nonce }), opts);
    return this.result(tx, response);
  }

  /** Human-unit order (resolves the market, fetches the opposite best quote for market orders without a price). */
  async placeOrder(marketRef: string | number, input: LighterOrderInput, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const market = await this.resolveMarket(marketRef);
    let refPrice = input.refPrice;
    if (input.type === 'market' && input.price === undefined && refPrice === undefined) {
      const best = await this.getBestPrices(market.marketId);
      refPrice = (input.side === 'buy' ? best.ask : best.bid) ?? undefined;
      if (!refPrice) throw new Error(`Lighter ${market.symbol} order book side is empty — pass a worst price`);
    }
    const params = buildOrderParams(market, {
      ...input,
      refPrice,
      clientOrderIndex: input.clientOrderIndex ?? this.nextClientOrderIndex(),
    });
    return this.createOrder(params, opts);
  }

  /** Reduce-only market order that flattens the position (null when flat). */
  async closePosition(marketRef: string | number, slippagePercent = '1', opts: LighterTxOptions = {}): Promise<LighterSendResult | null> {
    const market = await this.resolveMarket(marketRef);
    const account = await this.getAccountByIndex(undefined, true);
    const pos = (account.positions ?? []).find((p) => p.market_id === market.marketId);
    if (!pos || Number(pos.position) === 0) return null;
    const side = pos.sign < 0 ? 'buy' : 'sell';
    const best = await this.getBestPrices(market.marketId);
    const ref = side === 'buy' ? best.ask : best.bid;
    if (!ref) throw new Error(`Lighter ${market.symbol} order book side is empty`);
    return this.createOrder(
      {
        marketIndex: market.marketId,
        clientOrderIndex: this.nextClientOrderIndex(),
        baseAmount: toScaledInt(pos.position, market.sizeDecimals, 'floor', 'position size'),
        price: worstPrice(market, side, ref, slippagePercent),
        isAsk: side === 'sell',
        type: 1,
        timeInForce: 0,
        reduceOnly: true,
        orderExpiry: 0,
      },
      opts,
    );
  }

  // ─── Positions (writes) ──────────────────────────────────────────

  /** UpdateLeverage (20): initial margin fraction (10000/leverage) + margin mode (0 cross, 1 isolated). */
  async updateLeverage(p: LighterUpdateLeverageParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signUpdateLeverage(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** UpdateMargin (29): add (1) / remove (0) isolated margin, USDC ×10^6. */
  async updateMargin(p: LighterUpdateMarginParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signUpdateMargin(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  // ─── Account config (writes) ─────────────────────────────────────

  /** UpdateAccountConfig (41): 0 = Simple, 1 = Unified trading account. */
  async updateAccountConfig(accountTradingMode: number, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signUpdateAccountConfig(accountTradingMode, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** UpdateAccountAssetConfig (42): use an asset as margin (unified mode). */
  async updateAccountAssetConfig(assetIndex: number, assetMarginMode: number, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit(
      (nonce) => signer.signUpdateAccountAssetConfig(assetIndex, assetMarginMode, { ...opts, nonce }),
      opts,
    );
    return this.result(tx, response);
  }

  /** CreateSubAccount (9) — master accounts only. Find the new index with getAccountsByL1Address. */
  async createSubAccount(opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signCreateSubAccount({ ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** Do two accounts belong to the same owner (same L1 address)? */
  async sameOwner(otherAccountIndex: LighterInt): Promise<boolean> {
    const mine = await this.getAccountByIndex();
    try {
      const other = await this.getAccountByIndex(otherAccountIndex);
      return !!mine.l1_address && mine.l1_address.toLowerCase() === String(other.l1_address).toLowerCase();
    } catch (e) {
      if (e instanceof LighterApiError && e.numericCode === LIGHTER_ERROR.ACCOUNT_NOT_FOUND) return false;
      throw e;
    }
  }

  private withL1Signature = (tx: LighterSignedTx): LighterSignedTx => {
    if (!tx.messageToSign) throw new Error('Lighter tx has no L1 message to sign');
    return attachLighterL1Signature(tx, this.signL1Message(tx.messageToSign));
  };

  /**
   * Transfer (12) between Lighter accounts. The fee comes from transferFeeInfo unless given (must match
   * exactly). l1Sign 'auto' signs with the L1 wallet only when the destination has another owner.
   */
  async transfer(
    p: {
      toAccountIndex: LighterInt;
      amount: LighterInt;
      assetIndex?: number;
      fromRouteType?: number;
      toRouteType?: number;
      memo?: string;
      usdcFee?: LighterInt;
      l1Sign?: boolean | 'auto';
    },
    opts: LighterTxOptions = {},
  ): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { params, l1 } = await this.prepareTransfer(p);
    const { tx, response } = await this.submit(
      (nonce) => signer.signTransfer(params, { ...opts, nonce }),
      opts,
      l1 ? this.withL1Signature : undefined,
    );
    return this.result(tx, response);
  }

  private async prepareTransfer(p: {
    toAccountIndex: LighterInt;
    amount: LighterInt;
    assetIndex?: number;
    fromRouteType?: number;
    toRouteType?: number;
    memo?: string;
    usdcFee?: LighterInt;
    l1Sign?: boolean | 'auto';
  }) {
    const usdcFee = p.usdcFee ?? (await this.getTransferFeeInfo({ toAccountIndex: p.toAccountIndex })).transfer_fee_usdc;
    const l1 = p.l1Sign === true || ((p.l1Sign ?? 'auto') === 'auto' && !(await this.sameOwner(p.toAccountIndex)));
    if (l1 && !this.hasEthKey()) {
      throw new Error('Lighter transfer to another owner needs the L1 wallet signature: configure ethPrivateKey');
    }
    return {
      l1,
      params: {
        toAccountIndex: p.toAccountIndex,
        assetIndex: p.assetIndex ?? LIGHTER_ASSET_ID.USDC,
        fromRouteType: p.fromRouteType ?? LIGHTER_ROUTE_TYPE.PERPS,
        toRouteType: p.toRouteType ?? LIGHTER_ROUTE_TYPE.PERPS,
        amount: p.amount,
        usdcFee,
        memo: p.memo,
      },
    };
  }

  /** Withdraw (13) — secure withdrawal to the account owner's L1 address (2/min, 3/2h per L1 address). */
  async withdraw(p: LighterWithdrawParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signWithdraw(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /**
   * Fast withdrawal (USDC on Lighter, USDG on RH): an L1-signed transfer to the fast-withdraw pool with
   * the destination in the memo, submitted through POST /api/v1/fastwithdraw.
   */
  async fastWithdraw(p: { toAddress: string; amount: LighterInt; expectedPool?: number | string; maxFeeUsdc?: LighterInt }, opts: LighterTxOptions = {}) {
    const signer = this.requireSigner();
    if (!this.hasEthKey()) throw new Error('Lighter fast withdrawal needs the L1 wallet signature: configure ethPrivateKey');
    const info = await this.getFastWithdrawInfo();
    // The pool account the transfer is signed to, and its fee, come from the exchange at this moment. A caller that
    // knows the pool (`getFastWithdrawInfo`) can pin it, and can bound the fee.
    if (p.expectedPool !== undefined && String(info.to_account_index) !== String(p.expectedPool)) {
      throw new Error(`Lighter fast-withdraw pool account is ${String(info.to_account_index)}, not the expected ${String(p.expectedPool)}; nothing was signed`);
    }
    const fee = (await this.getTransferFeeInfo({ toAccountIndex: info.to_account_index })).transfer_fee_usdc;
    if (p.maxFeeUsdc !== undefined && BigInt(fee) > BigInt(p.maxFeeUsdc)) {
      throw new Error(`Lighter fast-withdraw transfer fee is ${String(fee)} USDC units, above the accepted ${String(p.maxFeeUsdc)}; nothing was signed`);
    }
    const params = {
      toAccountIndex: info.to_account_index,
      assetIndex: LIGHTER_ASSET_ID.USDC,
      fromRouteType: LIGHTER_ROUTE_TYPE.PERPS,
      toRouteType: LIGHTER_ROUTE_TYPE.PERPS,
      amount: p.amount,
      usdcFee: fee,
      memo: fastWithdrawMemo(p.toAddress),
    };
    const { tx, response } = await this.submit(
      (nonce) => signer.signTransfer(params, { ...opts, nonce }),
      opts,
      this.withL1Signature,
      (t) => this.post<Record<string, unknown>>('/api/v1/fastwithdraw', { tx_info: t.txInfo, to_address: p.toAddress }, 'write'),
    );
    return { ...response, nonce: tx.nonce.toString(), tx_hash: (response as { tx_hash?: string }).tx_hash || tx.txHash };
  }

  /**
   * Buy volume quota (Plus / Premium): signs a USDC transfer of quota × 500 units to the payment account
   * and submits it through POST /api/v1/buyVolumeQuota (never through sendTx).
   */
  async buyVolumeQuota(p: { quota: number; destinationL1Address?: string; l1Sign?: boolean | 'auto' }, opts: LighterTxOptions = {}) {
    const signer = this.requireSigner();
    const to = LIGHTER_VOLUME_QUOTA_ACCOUNT[this.env];
    if (to === undefined) throw new Error(`Lighter buyVolumeQuota is not available on ${this.env}`);
    if (!Number.isSafeInteger(p.quota) || p.quota <= 0) throw new Error('Lighter quota must be a positive integer');
    const { params, l1 } = await this.prepareTransfer({
      toAccountIndex: to,
      amount: BigInt(p.quota) * LIGHTER_VOLUME_QUOTA_PRICE_UNITS,
      l1Sign: p.l1Sign,
    });
    const { tx, response } = await this.submit(
      (nonce) => signer.signTransfer(params, { ...opts, nonce }),
      opts,
      l1 ? this.withL1Signature : undefined,
      (t) =>
        this.post<Record<string, unknown>>(
          '/api/v1/buyVolumeQuota',
          { quota: p.quota, tx_info: t.txInfo, destination_l1_address: p.destinationL1Address },
          'write',
        ),
    );
    return { ...response, nonce: tx.nonce.toString() };
  }

  /** Claim a volume-quota purchase that answered status=pending. */
  claimVolumeQuota(txHash: string) {
    return this.post('/api/v1/buyVolumeQuota', { quota: 0, tx_hash: txHash }, 'write');
  }

  // ─── API key registration ────────────────────────────────────────

  /**
   * Register (or replace) an API key, signed by the **new** key and by the L1 wallet: ChangePubKey (8) for a
   * 40-byte Schnorr key, ChangeECDSAPubKey (54) for a 32-byte secp256k1 key (picked by length, as the SDKs
   * do). Replaces whatever key sits at that index. Use 4–254 (0–3 are Lighter's apps).
   */
  async registerApiKey(p: { privateKey: string; apiKeyIndex: number; accountIndex?: LighterInt; nonce?: LighterInt; expiredAt?: LighterInt }) {
    const tx = await this.buildRegisterApiKeyTx(p);
    const response = await this.sendTx(tx);
    return { ...response, tx_hash: response.tx_hash || tx.txHash, nonce: tx.nonce.toString(), public_key: tx.publicKey, key_type: tx.keyType };
  }

  /** Signed (incl. L1 signature) key-registration tx without sending it. */
  async buildRegisterApiKeyTx(p: { privateKey: string; apiKeyIndex: number; accountIndex?: LighterInt; nonce?: LighterInt; expiredAt?: LighterInt }) {
    if (p.apiKeyIndex < 4) throw new Error('Lighter API key indexes 0-3 are reserved for the Lighter apps — use 4-254');
    if (this.env.startsWith('rh') && p.apiKeyIndex === 157) throw new Error('Lighter API key index 157 is reserved on Robinhood Chain');
    const keyType = lighterKeyTypeOf(p.privateKey);
    // docs (ecdsa-api-keys): "Lighter on Robinhood Chain supports only ECgFp5 Schnorr keys and rejects ChangeECDSAPubKey"
    if (this.env.startsWith('rh') && keyType === 'ecdsa') {
      throw new Error('Lighter on Robinhood Chain takes Schnorr API keys only (it rejects ChangeECDSAPubKey)');
    }
    const accountIndex = this.acct(p.accountIndex);
    const newSigner = new LighterSigner({ privateKey: p.privateKey, chainId: this.chainId, accountIndex, apiKeyIndex: p.apiKeyIndex });
    const nonce = p.nonce ?? (await this.getNextNonce({ accountIndex, apiKeyIndex: p.apiKeyIndex }));
    const opts = { nonce, expiredAt: p.expiredAt };
    const signed =
      keyType === 'ecdsa' ? newSigner.signChangeECDSAPubKey(newSigner.publicKey, opts) : newSigner.signChangePubKey(newSigner.publicKey, opts);
    return { ...this.withL1Signature(signed), publicKey: newSigner.publicKey, keyType };
  }

  /** ApproveIntegrator (45). L1 signature needed when the integrator has another owner and a fee > 0. */
  async approveIntegrator(p: LighterApproveIntegratorParams & { l1Sign?: boolean | 'auto' }, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const anyFee = [p.maxPerpsTakerFee, p.maxPerpsMakerFee, p.maxSpotTakerFee, p.maxSpotMakerFee].some((f) => Number(f) > 0);
    const l1 = p.l1Sign === true || ((p.l1Sign ?? 'auto') === 'auto' && anyFee && !(await this.sameOwner(p.integratorAccountIndex)));
    if (l1 && !this.hasEthKey()) throw new Error('Lighter integrator approval with fees for another owner needs ethPrivateKey');
    const { tx, response } = await this.submit(
      (nonce) => signer.signApproveIntegrator(p, { ...opts, nonce }),
      opts,
      l1 ? this.withL1Signature : undefined,
    );
    return this.result(tx, response);
  }

  // ─── Public pools (writes) ───────────────────────────────────────

  /** CreatePublicPool (10) — whitelisted master accounts. */
  async createPublicPool(p: LighterCreatePublicPoolParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signCreatePublicPool(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** UpdatePublicPool (11) */
  async updatePublicPool(p: LighterUpdatePublicPoolParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signUpdatePublicPool(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** MintShares (18) — deposit into a pool (LLP: 1 request / 15 s). */
  async mintShares(p: LighterPoolSharesParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signMintShares(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** BurnShares (19) — withdraw from a pool. */
  async burnShares(p: LighterPoolSharesParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signBurnShares(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  // ─── LIT staking (writes) ────────────────────────────────────────

  /** StakeAssets (35) — stake into a staking pool (publicPoolsMetadata filter=stake) */
  async stakeAssets(p: LighterStakingParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signStakeAssets(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** UnstakeAssets (36) — redeem staking-pool shares */
  async unstakeAssets(p: LighterStakingParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signUnstakeAssets(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  // ─── Binary options market operators (approved deployers) ────────

  /** L2CreateMarket (49) on an assigned slot; read the minted market_id from the executed tx. */
  async createBinaryOptionsMarket(p: LighterBoCreateMarketParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signBinaryOptionsCreateMarket(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** L2UpdateMarket (52): fees, limits, trading window, freeze */
  async updateBinaryOptionsMarket(p: LighterBoUpdateMarketParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signBinaryOptionsUpdateMarket(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /** L2SettleMarket (50): settle at a price, or refund at the default price */
  async settleBinaryOptionsMarket(p: LighterBoSettleMarketParams, opts: LighterTxOptions = {}): Promise<LighterSendResult> {
    const signer = this.requireSigner();
    const { tx, response } = await this.submit((nonce) => signer.signBinaryOptionsSettleMarket(p, { ...opts, nonce }), opts);
    return this.result(tx, response);
  }

  /**
   * Sign several txs with consecutive nonces and send them as one batch.
   * Each signer callback receives its nonce; the batch shares the slowest speed bump.
   */
  async sendBatch(signers: ((nonce: bigint) => LighterSignedTx)[], opts: LighterTxOptions = {}) {
    this.requireSigner();
    if (signers.length === 0 || signers.length > LIGHTER_LIMITS.MAX_BATCH_SIZE) throw new Error(`Lighter batch size must be 1-${LIGHTER_LIMITS.MAX_BATCH_SIZE}`);
    return this.withNonceLock(async () => {
      const start = opts.nonce !== undefined ? BigInt(opts.nonce) : (this.localNonce ?? BigInt(await this.getNextNonce()));
      const txs = signers.map((s, i) => s(start + BigInt(i)));
      try {
        const response = await this.sendTxBatch(txs);
        this.localNonce = opts.nonce !== undefined ? undefined : start + BigInt(txs.length);
        return { ...response, nonces: txs.map((t) => t.nonce.toString()), tx_hashes_signed: txs.map((t) => t.txHash) };
      } catch (e) {
        if (isDefiniteRejection(e)) throw e;
        this.localNonce = undefined;
        throw new LighterUnknownOutcomeError(txs[0].txHash, txs[0].nonce, e);
      }
    });
  }
}

/** Scheduled cancel-all must be 5 minutes … 15 days ahead (10 s margin on both ends). */
export function checkScheduleWindow(atMs: number, now = Date.now()): void {
  const ahead = atMs - now;
  if (!(ahead >= LIGHTER_LIMITS.MIN_CANCEL_ALL_PERIOD_MS + TIME_BOUND_MARGIN_MS) || ahead > LIGHTER_LIMITS.MAX_CANCEL_ALL_PERIOD_MS - TIME_BOUND_MARGIN_MS) {
    throw new Error('Lighter scheduled cancel-all must be 5 minutes to 15 days ahead');
  }
}
