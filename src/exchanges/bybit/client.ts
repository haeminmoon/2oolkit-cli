import { randomUUID } from 'crypto';
import Decimal from 'decimal.js';
import { HttpError, requestRaw, type RawResponse } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { BATCH_LIMIT, BYBIT_ERROR, BYBIT_REST_URL, DEFAULT_RECV_WINDOW, FINAL_ORDER_STATUSES, type BybitEnv } from './constants';
import { BybitAlphaApi } from './alpha';
import { BybitBotApi } from './bot';
import { BybitEventApi } from './event';
import { hedgePositionIdx } from './helpers';
import { BybitRfqApi } from './rfq';
import { buildRestAuthHeaders, buildSignedBody, buildSignedQuery, detectSignType, type BybitSignType } from './signing';
import { hideFromInspection } from '../../core/inspect';
import type {
  AccountInfo,
  ApiRateLimitSetItem,
  BybitPositionCategory,
  GetPreUpgradeExecutionsRequest,
  GetPreUpgradeOrderHistoryRequest,
  AccountMarginMode,
  AddOrReduceMarginRequest,
  AmendOrderRequest,
  ApiKeyInfo,
  ApiKeyPermissions,
  BatchAmendOrderItem,
  BatchCancelOrderItem,
  BatchOrdersResponse,
  BatchPlaceOrderItem,
  BatchRequest,
  BybitAccountType,
  BybitCategory,
  BybitDerivCategory,
  BybitOrder,
  BybitPage,
  BybitPosition,
  BybitRateLimit,
  BybitResponse,
  BybitTickerQuote,
  CancelAllOrdersRequest,
  CancelAllOrdersResponse,
  CancelOrderRequest,
  CreateStrategyRequest,
  DcpInfo,
  DcpProduct,
  Execution,
  FeeRate,
  GetAdlAlertResponse,
  GetClosedPnlRequest,
  GetDeliveryPriceRequest,
  GetExecutionsRequest,
  GetExecutionsResponse,
  GetFundingRateHistoryRequest,
  GetFundingRateHistoryResponse,
  GetInstrumentsInfoRequest,
  GetInstrumentsInfoResponse,
  GetInsuranceResponse,
  GetKlineRequest,
  GetKlineResponse,
  GetLongShortRatioRequest,
  GetLongShortRatioResponse,
  GetMovePositionHistoryRequest,
  GetOpenInterestRequest,
  GetOpenInterestResponse,
  GetOpenOrdersRequest,
  GetOrderbookRequest,
  GetOrderbookResponse,
  GetOrderHistoryRequest,
  GetOrdersResponse,
  GetPositionsRequest,
  GetPositionsResponse,
  GetPriceKlineRequest,
  GetPriceKlineResponse,
  GetRecentTradesRequest,
  GetRecentTradesResponse,
  GetRiskLimitRequest,
  GetRiskLimitResponse,
  GetServerTimeResponse,
  GetTickersRequest,
  GetTickersResponse,
  GetTransactionLogRequest,
  GetWalletBalanceResponse,
  InstrumentInfo,
  InstrumentStatus,
  InternalTransferRequest,
  MovePositionsRequest,
  OrderPriceLimit,
  OrderSide,
  PlaceOrderRequest,
  PlaceOrderResponse,
  PositionIdx,
  PositionModeValue,
  PreCheckOrderResponse,
  SetAutoAddMarginRequest,
  SetLeverageRequest,
  SetMarginModeResponse,
  SetMmpRequest,
  SetTradingStopRequest,
  TpslMode,
  TransactionLog,
  TransferableAmountResponse,
  TransferResponse,
  UniversalTransferRequest,
  WalletAccount,
  WithdrawRequest,
} from './types';

/**
 * Bybit V5 REST client — spot, linear (USDT/USDC perps & futures) and inverse.
 * Docs: https://bybit-exchange.github.io/docs/v5/intro
 *
 * Auth (private endpoints): headers X-BAPI-API-KEY / -TIMESTAMP / -RECV-WINDOW / -SIGN where
 *   sign = HMAC_SHA256(secret, ts + apiKey + recvWindow + (GET ? queryString : jsonBody)) → hex
 *   or RSA_SHA256 → base64 for self-generated RSA keys (secretKey = PEM private key).
 * Every method returns `result` from the `{retCode, retMsg, result, retExtInfo, time}` envelope;
 * retCode !== 0 throws BybitApiError (an ExchangeError).
 */

export interface BybitCredentials {
  apiKey?: string;
  /** HMAC secret, or an RSA private key (PEM; literal `\n` accepted) for self-generated keys. */
  secretKey?: string;
}

export interface BybitClientOptions {
  /** mainnet (default) | testnet | demo */
  env?: BybitEnv;
  /** Overrides the env host, e.g. https://api.bytick.com or a regional host (api.bybit.tr …). */
  baseUrl?: string;
  /** X-BAPI-RECV-WINDOW in ms (default 10000). */
  recvWindow?: number;
  /** Force the signature algorithm; detected from secretKey by default. */
  signType?: BybitSignType;
  /** X-Referer header — API broker users only. */
  referer?: string;
  timeoutMs?: number;
  /** server − local clock offset in ms (see syncServerTime()). */
  timeOffsetMs?: number;
}

type HttpMethod = 'GET' | 'POST';
type Params = Record<string, unknown>;

/**
 * Business error (HTTP 200 + retCode !== 0, or a non-2xx carrying a retCode body).
 * Branch on `retCode`, never on the message text. Some endpoints return reasons in `result`
 * even on failure (e.g. set-margin-mode → result.reasons).
 */
export class BybitApiError extends ExchangeError {
  constructor(
    public readonly retCode: number,
    public readonly retMsg: string,
    public readonly path: string,
    public readonly retExtInfo?: Record<string, any>,
    public readonly result?: any,
  ) {
    super('bybit', retCode, `${retMsg} (${path})`, { retExtInfo, result });
    this.name = 'BybitApiError';
  }

  isRateLimited(): boolean {
    return this.retCode === BYBIT_ERROR.RATE_LIMIT;
  }

  isTimestampError(): boolean {
    return this.retCode === BYBIT_ERROR.TIMESTAMP_OUT_OF_WINDOW;
  }
}

/** Validates an orderLinkId client-side (server: 1-36 chars of [A-Za-z0-9_-], unique → else 110072). */
export function assertOrderLinkId(id: string | undefined): void {
  if (id !== undefined && !/^[A-Za-z0-9_-]{1,36}$/.test(id)) {
    throw new Error(`orderLinkId must be 1-36 chars of [A-Za-z0-9_-]: ${id}`);
  }
}

/**
 * Client-side checks run before /v5/order/create (and pre-check): server rules from the docs that
 * otherwise cost a round trip. Throws on violation.
 */
export function validatePlaceOrder(params: PlaceOrderRequest): void {
  const option = params.category === 'option';
  if (params.orderType === 'Limit' && !params.price && !(option && params.orderIv)) {
    throw new Error(option ? 'price or orderIv is required for a Limit option order' : 'price is required for a Limit order');
  }
  // docs /v5/order/create: "Options orderLinkId rules: required param, always unique"
  if (option && !params.orderLinkId) throw new Error('orderLinkId is required for option orders');
  if (!option && (params.orderIv !== undefined || params.mmp !== undefined)) throw new Error('orderIv / mmp are option-only fields');
  const qty = new Decimal(params.qty);
  // qty "0" is allowed only for reduceOnly + closeOnTrigger (close up to maxMktOrderQty)
  if (!(qty.gt(0) || (qty.isZero() && params.reduceOnly && params.closeOnTrigger))) {
    throw new Error(`Invalid order qty: ${params.qty}`);
  }
  assertOrderLinkId(params.orderLinkId);
  if (params.reduceOnly && (params.takeProfit || params.stopLoss)) {
    throw new Error('takeProfit/stopLoss cannot be set on a reduceOnly order');
  }
  if (params.slippageToleranceType === 'TickSize' && !/^\d+$/.test(params.slippageTolerance ?? '')) {
    throw new Error('TickSize slippageTolerance must be an integer 1-10000');
  }
}

function assertBatch(name: string, category: string, items: unknown[] | undefined): void {
  const max = BATCH_LIMIT[category] ?? 20;
  if (!items?.length || items.length > max) throw new Error(`${name} requires 1-${max} orders for ${category}`);
}

function assertOneOf(params: Params, keys: string[], what: string): void {
  if (!keys.some((k) => params[k] !== undefined && params[k] !== '')) {
    throw new Error(`${what} requires one of: ${keys.join(', ')}`);
  }
}

export class BybitClient {
  readonly env: BybitEnv;
  readonly baseUrl: string;
  readonly recvWindow: number;
  /** server − local clock offset (ms) added to signed timestamps. */
  timeOffsetMs: number;
  /** Rate-limit headers of the most recent response that carried them. */
  lastRateLimit?: BybitRateLimit;

  private readonly instrumentCache = new Map<string, { info: InstrumentInfo; at: number }>();
  private readonly instrumentCacheTtlMs = 10 * 60_000;

  constructor(
    private readonly creds: BybitCredentials = {},
    private readonly opts: BybitClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'mainnet';
    this.baseUrl = (opts.baseUrl ?? BYBIT_REST_URL[this.env]).replace(/\/+$/, '');
    this.recvWindow = opts.recvWindow ?? DEFAULT_RECV_WINDOW;
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
  }

  private _rfq?: BybitRfqApi;
  private _event?: BybitEventApi;
  private _bot?: BybitBotApi;
  private _alpha?: BybitAlphaApi;

  /** RFQ / block trading (docs /v5/rfq). */
  get rfq(): BybitRfqApi {
    return (this._rfq ??= new BybitRfqApi(this));
  }

  /** Event Contract trading — market makers only (docs /v5/event). */
  get event(): BybitEventApi {
    return (this._event ??= new BybitEventApi(this));
  }

  /** Trading bots: futures grid / combo / martingale, spot grid, DCA (docs /v5/bot). */
  get bot(): BybitBotApi {
    return (this._bot ??= new BybitBotApi(this));
  }

  /** Web3 (Bybit Alpha): on-chain token trade and prediction markets (docs /v5/alpha). */
  get alpha(): BybitAlphaApi {
    return (this._alpha ??= new BybitAlphaApi(this));
  }

  get hasCredentials(): boolean {
    return !!(this.creds.apiKey && this.creds.secretKey);
  }

  /** The key's signature algorithm (explicit option, else detected from the secret). */
  get signType(): BybitSignType {
    return this.opts.signType ?? detectSignType(this.creds.secretKey ?? '');
  }

  // ─── Transport ────────────────────────────────────────────────────

  /** X-BAPI-* headers for `payload` (exact query string or JSON body). Exposed for tests. */
  signHeaders(payload: string, timestamp: number = Date.now() + this.timeOffsetMs): Record<string, string> {
    const { apiKey, secretKey } = this.creds;
    if (!apiKey || !secretKey) {
      throw new ExchangeError('bybit', undefined, 'apiKey and secretKey are required for private endpoints');
    }
    return buildRestAuthHeaders({
      apiKey,
      secret: secretKey,
      timestamp,
      recvWindow: this.recvWindow,
      payload,
      signType: this.opts.signType,
    });
  }

  /**
   * Generic request returning the whole envelope. GET params go in the (sorted) query string,
   * POST params in the JSON body; signed when `auth`. GET never carries a body (an empty JSON body → 403).
   */
  async requestEnvelope<T = unknown>(
    method: HttpMethod,
    path: string,
    params: Params = {},
    opts: { auth?: boolean } = {},
  ): Promise<BybitResponse<T>> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {};
    if (this.opts.referer) headers['X-Referer'] = this.opts.referer;
    let res: RawResponse<BybitResponse<T>>;
    try {
      if (method === 'GET') {
        const qs = buildSignedQuery(params);
        if (opts.auth) Object.assign(headers, this.signHeaders(qs));
        res = await requestRaw<BybitResponse<T>>(url, { method, headers, query: qs, timeoutMs: this.opts.timeoutMs });
      } else {
        const body = buildSignedBody(params);
        if (opts.auth) Object.assign(headers, this.signHeaders(body));
        headers['Content-Type'] = 'application/json';
        res = await requestRaw<BybitResponse<T>>(url, { method, headers, body, timeoutMs: this.opts.timeoutMs });
      }
    } catch (err) {
      // 4xx/5xx carrying a retCode body → BybitApiError. A signed GET with bad auth comes back as an
      // empty-bodied HTTP 401 (POST gets 200 + retCode 10003) — that stays an HttpError.
      if (err instanceof HttpError) {
        const b = err.body as Partial<BybitResponse<T>> | null;
        if (b && typeof b === 'object' && typeof b.retCode === 'number') {
          throw new BybitApiError(b.retCode, b.retMsg ?? 'request failed', path, b.retExtInfo, b.result);
        }
      }
      throw err;
    }
    this.captureRateLimit(res.headers);
    const env = res.data;
    if (!env || typeof env !== 'object' || typeof env.retCode !== 'number') {
      throw new ExchangeError('bybit', undefined, `unexpected response from ${path}`, env);
    }
    if (env.retCode !== 0) {
      throw new BybitApiError(env.retCode, env.retMsg ?? 'unknown error', path, env.retExtInfo, env.result);
    }
    return env;
  }

  /** Generic request returning `result` (used by every method and by the CLI `raw` command). */
  async request<T = unknown>(method: HttpMethod, path: string, params: Params = {}, opts: { auth?: boolean } = {}): Promise<T> {
    return (await this.requestEnvelope<T>(method, path, params, opts)).result;
  }

  private publicGet<T>(path: string, params: Params = {}): Promise<T> {
    return this.request<T>('GET', path, params);
  }

  private privateGet<T>(path: string, params: Params = {}): Promise<T> {
    return this.request<T>('GET', path, params, { auth: true });
  }

  private privatePost<T>(path: string, params: Params = {}): Promise<T> {
    return this.request<T>('POST', path, params, { auth: true });
  }

  private captureRateLimit(headers: Headers): void {
    const limit = headers.get('x-bapi-limit');
    const remaining = headers.get('x-bapi-limit-status');
    const reset = headers.get('x-bapi-limit-reset-timestamp');
    if (limit === null && remaining === null && reset === null) return;
    this.lastRateLimit = {
      limit: limit === null ? undefined : Number(limit),
      remaining: remaining === null ? undefined : Number(remaining),
      resetTimestamp: reset === null ? undefined : Number(reset),
    };
  }

  /** Absorb "already in that state" retCodes (idempotent settings re-applied at boot). */
  private async ignoreRetCodes<T>(fn: () => Promise<T>, codes: number[]): Promise<T | Record<string, never>> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof BybitApiError && codes.includes(e.retCode)) return {};
      throw e;
    }
  }

  /**
   * Measure server − local clock and apply it to signed timestamps (fixes 10002).
   * Call at boot and periodically where clocks drift. Returns the offset in ms.
   */
  async syncServerTime(): Promise<number> {
    const before = Date.now();
    const res = await this.getServerTime();
    const after = Date.now();
    const serverMs = Number(BigInt(res.timeNano) / 1_000_000n);
    if (!Number.isFinite(serverMs) || serverMs <= 0) throw new Error(`Invalid Bybit server time: ${res.timeNano}`);
    this.timeOffsetMs = serverMs - Math.round((before + after) / 2);
    return this.timeOffsetMs;
  }

  // ─── Market (public) ──────────────────────────────────────────────

  /** GET /v5/market/time */
  async getServerTime() {
    return this.publicGet<GetServerTimeResponse>('/v5/market/time');
  }

  /** GET /v5/market/kline — list is newest first; reverse before computing indicators. */
  async getKline(params: GetKlineRequest) {
    if (params.limit !== undefined && (params.limit < 1 || params.limit > 1000)) throw new Error('kline limit must be 1-1000');
    return this.publicGet<GetKlineResponse>('/v5/market/kline', { ...params });
  }

  /** GET /v5/market/mark-price-kline */
  async getMarkPriceKline(params: GetPriceKlineRequest) {
    return this.publicGet<GetPriceKlineResponse>('/v5/market/mark-price-kline', { ...params });
  }

  /** GET /v5/market/index-price-kline */
  async getIndexPriceKline(params: GetPriceKlineRequest) {
    return this.publicGet<GetPriceKlineResponse>('/v5/market/index-price-kline', { ...params });
  }

  /** GET /v5/market/premium-index-price-kline (linear only; OHLC are ratios) */
  async getPremiumIndexPriceKline(params: Omit<GetPriceKlineRequest, 'category'> & { category?: 'linear' }) {
    return this.publicGet<GetPriceKlineResponse>('/v5/market/premium-index-price-kline', { ...params });
  }

  /** GET /v5/market/instruments-info — returns 500 rows by default; use getAllInstruments() for every symbol. */
  async getInstrumentsInfo(params: GetInstrumentsInfoRequest) {
    return this.publicGet<GetInstrumentsInfoResponse>('/v5/market/instruments-info', { ...params });
  }

  /** Every instrument of a category (follows nextPageCursor; spot is unpaginated). */
  async getAllInstruments(
    category: BybitCategory,
    filter: { status?: InstrumentStatus; baseCoin?: string; symbolType?: string } = {},
  ): Promise<InstrumentInfo[]> {
    const out: InstrumentInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.getInstrumentsInfo({ category, ...filter, limit: category === 'spot' ? undefined : 1000, cursor });
      out.push(...(res.list ?? []));
      cursor = res.nextPageCursor || undefined;
      if (!cursor || category === 'spot') break;
    }
    return out;
  }

  /**
   * One instrument or null when not listed. Bybit answers an unknown symbol with 10001
   * (not an empty list), so 10001 here is treated as "not listed".
   */
  async findInstrument(category: BybitCategory, symbol: string): Promise<InstrumentInfo | null> {
    try {
      const res = await this.getInstrumentsInfo({ category, symbol: symbol.toUpperCase() });
      return res.list?.[0] ?? null;
    } catch (e) {
      if (e instanceof BybitApiError && e.retCode === BYBIT_ERROR.PARAM_ERROR) return null;
      throw e;
    }
  }

  /** Like findInstrument but throws when the symbol is not listed. */
  async getInstrument(category: BybitCategory, symbol: string): Promise<InstrumentInfo> {
    const info = await this.findInstrument(category, symbol);
    if (!info) throw new Error(`Unknown Bybit ${category} symbol: ${symbol}`);
    return info;
  }

  /** getInstrument with a 10-minute in-memory cache (for tick/qty rounding on every order). */
  async getInstrumentCached(category: BybitCategory, symbol: string): Promise<InstrumentInfo> {
    const key = `${category}:${symbol.toUpperCase()}`;
    const hit = this.instrumentCache.get(key);
    if (hit && Date.now() - hit.at < this.instrumentCacheTtlMs) return hit.info;
    const info = await this.getInstrument(category, symbol);
    this.instrumentCache.set(key, { info, at: Date.now() });
    return info;
  }

  /** Throws listing every symbol that is not listed or not in `Trading` status. */
  async assertSymbolsTradable(category: BybitCategory, symbols: string[]): Promise<void> {
    const problems: string[] = [];
    for (const symbol of Array.from(new Set(symbols.map((s) => s.toUpperCase())))) {
      const info = await this.findInstrument(category, symbol);
      if (!info) problems.push(`${symbol}: not listed`);
      else if (info.status !== 'Trading') problems.push(`${symbol}: status ${info.status}`);
    }
    if (problems.length) throw new Error(`Untradable Bybit ${category} symbols — ${problems.join(', ')}`);
  }

  /** Funding interval of a linear perp in minutes (null when unknown). */
  async getFundingIntervalMin(symbol: string, category: BybitDerivCategory = 'linear'): Promise<number | null> {
    const info = await this.findInstrument(category, symbol);
    const min = Number(info?.fundingInterval);
    return min > 0 ? min : null;
  }

  /** GET /v5/market/orderbook */
  async getOrderbook(params: GetOrderbookRequest) {
    return this.publicGet<GetOrderbookResponse>('/v5/market/orderbook', { ...params });
  }

  /** GET /v5/market/full_orderbook — full depth snapshot (seed for the orderbook.full WS stream). */
  async getFullOrderbook(params: { category: BybitCategory; symbol: string }) {
    return this.publicGet<GetOrderbookResponse>('/v5/market/full_orderbook', { ...params });
  }

  /** GET /v5/market/rpi_orderbook — orderbook including RPI quotes (limit 1-50). */
  async getRpiOrderbook(params: { category?: BybitCategory; symbol: string; limit: number }) {
    return this.publicGet<Record<string, unknown>>('/v5/market/rpi_orderbook', { ...params });
  }

  /** GET /v5/market/tickers */
  async getTickers(params: GetTickersRequest) {
    return this.publicGet<GetTickersResponse>('/v5/market/tickers', { ...params });
  }

  /**
   * Best bid/ask quote for one symbol, or null when unlisted / no quote / request failed.
   * Monitoring helper (never throws); strings are passed through unchanged.
   */
  async getTicker(category: BybitCategory, symbol: string): Promise<BybitTickerQuote | null> {
    try {
      const res = await this.getTickers({ category, symbol: symbol.toUpperCase() });
      const row = res.list?.[0];
      if (!row || !row.bid1Price || !row.ask1Price) return null;
      return {
        symbol: row.symbol || symbol,
        bidPrice: row.bid1Price,
        askPrice: row.ask1Price,
        lastPrice: row.lastPrice ?? '',
        markPrice: row.markPrice ?? '',
        fundingRate: row.fundingRate ?? '',
        nextFundingTime: row.nextFundingTime ?? '',
      };
    } catch {
      return null;
    }
  }

  /** GET /v5/market/funding/history — startTime alone is rejected by the server (pass endTime too). */
  async getFundingRateHistory(params: GetFundingRateHistoryRequest) {
    if (params.startTime !== undefined && params.endTime === undefined) {
      throw new Error('getFundingRateHistory: startTime requires endTime');
    }
    return this.publicGet<GetFundingRateHistoryResponse>('/v5/market/funding/history', { ...params });
  }

  /** GET /v5/market/recent-trade — symbol required except for option (baseCoin / optionType filters). */
  async getRecentTrades(params: GetRecentTradesRequest) {
    if (params.category !== 'option' && !params.symbol) throw new Error('getRecentTrades: symbol is required for spot/linear/inverse');
    return this.publicGet<GetRecentTradesResponse>('/v5/market/recent-trade', { ...params });
  }

  /** GET /v5/market/open-interest */
  async getOpenInterest(params: GetOpenInterestRequest) {
    return this.publicGet<GetOpenInterestResponse>('/v5/market/open-interest', { ...params });
  }

  /** GET /v5/market/insurance — all insurance pools, or one coin. */
  async getInsurance(params: { coin?: string } = {}) {
    return this.publicGet<GetInsuranceResponse>('/v5/market/insurance', { ...params });
  }

  /** GET /v5/market/risk-limit — without symbol it paginates over every symbol. */
  async getRiskLimit(params: GetRiskLimitRequest) {
    return this.publicGet<GetRiskLimitResponse>('/v5/market/risk-limit', { ...params });
  }

  /** GET /v5/market/delivery-price — delivery price of expiring futures / options (option: baseCoin, default BTC). */
  async getDeliveryPrice(params: GetDeliveryPriceRequest) {
    return this.publicGet<BybitPage<{ symbol: string; deliveryPrice: string; deliveryTime: string }>>('/v5/market/delivery-price', {
      ...params,
    });
  }

  /** GET /v5/market/account-ratio — long/short account ratio. */
  async getLongShortRatio(params: GetLongShortRatioRequest) {
    return this.publicGet<GetLongShortRatioResponse>('/v5/market/account-ratio', { ...params });
  }

  /** GET /v5/market/price-limit — current max buy / min sell price for limit orders. */
  async getOrderPriceLimit(params: { category?: BybitCategory; symbol: string }) {
    return this.publicGet<OrderPriceLimit>('/v5/market/price-limit', { ...params });
  }

  /** GET /v5/market/adlAlert — ADL alert and insurance pool state (updated every minute). */
  async getAdlAlert(params: { symbol?: string } = {}) {
    return this.publicGet<GetAdlAlertResponse>('/v5/market/adlAlert', { ...params });
  }

  /** GET /v5/market/index-price-components */
  async getIndexPriceComponents(params: { indexName: string }) {
    return this.publicGet<Record<string, unknown>>('/v5/market/index-price-components', { ...params });
  }

  /** GET /v5/market/fee-group-info — fee group structure (productType `contract`). */
  async getFeeGroupInfo(params: { productType?: 'contract'; groupId?: string } = {}) {
    return this.publicGet<Record<string, unknown>>('/v5/market/fee-group-info', { productType: 'contract', ...params });
  }

  /** GET /v5/market/instrument-summary — linear / option instrument summary and trading increments. */
  async getInstrumentSummary(params: {
    category: 'linear' | 'option';
    symbol?: string;
    symbolType?: string;
    marketRegion?: string;
    baseCoin?: string;
    limit?: number;
    cursor?: string;
  }) {
    return this.publicGet<BybitPage<Record<string, unknown>>>('/v5/market/instrument-summary', { ...params });
  }

  /** GET /v5/announcements/index */
  async getAnnouncements(params: { locale: string; type?: string; tag?: string; page?: number; limit?: number }) {
    return this.publicGet<{ total: number; list: Record<string, unknown>[] }>('/v5/announcements/index', { ...params });
  }

  /** GET /v5/system/status — platform maintenance / incidents. */
  async getSystemStatus(params: { id?: string; state?: string } = {}) {
    return this.publicGet<{ list: Record<string, unknown>[] }>('/v5/system/status', { ...params });
  }

  /** GET /v5/market/historical-volatility — option historical volatility (period in days, default 7). */
  async getHistoricalVolatility(params: { category?: 'option'; baseCoin?: string; quoteCoin?: 'USD' | 'USDT'; period?: number; startTime?: number; endTime?: number } = {}) {
    return this.publicGet<{ period: number; value: string; time: string }[]>('/v5/market/historical-volatility', { category: 'option', ...params });
  }

  /** GET /v5/market/new-delivery-price — the latest 50 option delivery prices of a base coin (settleCoin default USDT). */
  async getNewDeliveryPrice(params: { category?: 'option'; baseCoin: string; settleCoin?: string }) {
    return this.publicGet<{ category: string; list: { deliveryPrice: string; deliveryTime: string }[] }>('/v5/market/new-delivery-price', {
      category: 'option',
      ...params,
    });
  }

  /** GET /v5/market/option-base-coins — option base coins; underlyingType 0 crypto, 1 commodity, 2 stock, 3 forex, 4 oil (comma list). */
  async getOptionBaseCoins(params: { underlyingType?: string } = {}) {
    return this.publicGet<Record<string, unknown>>('/v5/market/option-base-coins', { ...params });
  }

  /** GET /v5/market/corporate-action — TradFi option corporate actions (splits, dividends), kept 14 days. */
  async getCorporateActions(params: { category?: 'option'; baseCoin?: string; actionType?: 'ForwardSplit' | 'ReverseSplit' | 'Dividend'; limit?: number; cursor?: string } = {}) {
    return this.publicGet<BybitPage<Record<string, unknown>>>('/v5/market/corporate-action', { ...params });
  }

  // ─── Trade ────────────────────────────────────────────────────────

  /**
   * POST /v5/order/create — acknowledgement only (not a fill). Confirm with getOrder /
   * getExecutions / the order WS stream. Hedge mode requires positionIdx (see hedgePositionIdx()).
   */
  async placeOrder(params: PlaceOrderRequest) {
    validatePlaceOrder(params);
    return this.privatePost<PlaceOrderResponse>('/v5/order/create', params);
  }

  /**
   * Market order with server-side slippage protection (Percent, clamped to 0.01-10).
   * Spot market orders force marketUnit=baseCoin (otherwise a spot market buy qty is in quote coin).
   * Derivatives default to positionIdx 0 — in hedge mode pass hedgePositionIdx(side, reduceOnly).
   */
  async placeMarketOrder(params: {
    category: BybitCategory;
    symbol: string;
    side: OrderSide;
    qty: string;
    slippagePercent?: string | number;
    reduceOnly?: boolean;
    positionIdx?: PositionIdx;
    orderLinkId?: string;
  }) {
    const order: PlaceOrderRequest = {
      category: params.category,
      symbol: params.symbol,
      side: params.side,
      orderType: 'Market',
      qty: params.qty,
      orderLinkId: params.orderLinkId,
    };
    if (params.category === 'spot') {
      order.marketUnit = 'baseCoin';
    } else {
      order.positionIdx = params.positionIdx ?? 0;
      if (params.reduceOnly) order.reduceOnly = true;
    }
    if (params.slippagePercent !== undefined) {
      const slip = Decimal.min(Decimal.max(new Decimal(params.slippagePercent).abs(), '0.01'), 10);
      order.slippageToleranceType = 'Percent';
      order.slippageTolerance = slip.toFixed(2);
    }
    return this.placeOrder(order);
  }

  /** Hedge-mode positionIdx helper (entry: order side; close: opposite side). */
  hedgePositionIdx(side: OrderSide, reduceOnly = false): PositionIdx {
    return hedgePositionIdx(side, reduceOnly);
  }

  /**
   * Market-close a symbol's position(s) with reduceOnly orders. Without positionIdx, every open
   * side is closed (both legs in hedge mode). Returns [] when flat. The server splits reduceOnly
   * orders above maxMktOrderQty automatically.
   */
  async closePosition(params: {
    category: BybitDerivCategory;
    symbol: string;
    positionIdx?: PositionIdx;
    slippagePercent?: string | number;
  }): Promise<PlaceOrderResponse[]> {
    const res = await this.getPositions({ category: params.category, symbol: params.symbol.toUpperCase() });
    const targets = (res.list ?? []).filter(
      (p) =>
        new Decimal(p.size || 0).gt(0) &&
        (p.side === 'Buy' || p.side === 'Sell') &&
        (params.positionIdx === undefined || p.positionIdx === params.positionIdx),
    );
    const results: PlaceOrderResponse[] = [];
    for (const p of targets) {
      results.push(
        await this.placeMarketOrder({
          category: params.category,
          symbol: p.symbol,
          side: p.side === 'Buy' ? 'Sell' : 'Buy',
          qty: p.size,
          reduceOnly: true,
          positionIdx: p.positionIdx,
          slippagePercent: params.slippagePercent,
        }),
      );
    }
    return results;
  }

  /** POST /v5/order/amend */
  async amendOrder(params: AmendOrderRequest) {
    assertOneOf(params, ['orderId', 'orderLinkId'], 'amendOrder');
    return this.privatePost<PlaceOrderResponse>('/v5/order/amend', params);
  }

  /** POST /v5/order/cancel */
  async cancelOrder(params: CancelOrderRequest) {
    assertOneOf(params as unknown as Params, ['orderId', 'orderLinkId'], 'cancelOrder');
    return this.privatePost<PlaceOrderResponse>('/v5/order/cancel', { ...params });
  }

  /**
   * POST /v5/order/cancel-all. linear/inverse require symbol, baseCoin or settleCoin (also guards
   * against an accidental account-wide cancel); spot and option may cancel everything.
   */
  async cancelAllOrders(params: CancelAllOrdersRequest) {
    if (params.category === 'linear' || params.category === 'inverse') assertOneOf(params as unknown as Params, ['symbol', 'baseCoin', 'settleCoin'], 'cancelAllOrders');
    return this.privatePost<CancelAllOrdersResponse>('/v5/order/cancel-all', { ...params });
  }

  /** GET /v5/order/realtime — open orders (openOnly=1: up to 500 recently closed). */
  async getOpenOrders(params: GetOpenOrdersRequest) {
    return this.privateGet<GetOrdersResponse>('/v5/order/realtime', { ...params });
  }

  /** GET /v5/order/history — up to 2 years; default last 7 days. */
  async getOrderHistory(params: GetOrderHistoryRequest) {
    return this.privateGet<GetOrdersResponse>('/v5/order/history', { ...params });
  }

  /** One order by id: open list first, then history. null when not found yet (propagation lag). */
  async getOrder(category: BybitCategory, symbol: string, orderId: string): Promise<BybitOrder | null> {
    const open = await this.getOpenOrders({ category, symbol, orderId });
    const found = open.list?.find((o) => o.orderId === orderId);
    if (found) return found;
    const history = await this.getOrderHistory({ category, symbol, orderId });
    return history.list?.find((o) => o.orderId === orderId) ?? null;
  }

  /**
   * Poll until the order reaches a terminal status (Filled / Cancelled / PartiallyFilledCanceled /
   * Rejected / Deactivated). Market orders are converted to IOC limits, so "Cancelled after a
   * partial fill" is normal — read cumExecQty. Returns the last seen state (or null) on timeout.
   */
  async waitOrderFinal(category: BybitCategory, symbol: string, orderId: string, timeoutMs = 5000, pollMs = 250): Promise<BybitOrder | null> {
    const deadline = Date.now() + timeoutMs;
    const final = new Set<string>(FINAL_ORDER_STATUSES);
    let last: BybitOrder | null = null;
    for (;;) {
      try {
        last = await this.getOrder(category, symbol, orderId);
      } catch (e) {
        if (Date.now() >= deadline) throw e;
      }
      if (last && final.has(last.orderStatus)) return last;
      if (Date.now() >= deadline) return last;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /** GET /v5/execution/list — fills (trade history). */
  async getExecutions(params: GetExecutionsRequest) {
    return this.privateGet<GetExecutionsResponse>('/v5/execution/list', { ...params });
  }

  /** POST /v5/order/create-batch — max 20 (linear/inverse), 10 (spot). Check extInfo[i].code per item. */
  async batchPlaceOrders(params: BatchRequest<BatchPlaceOrderItem>) {
    assertBatch('batchPlaceOrders', params.category, params.request);
    for (const item of params.request) assertOrderLinkId(item.orderLinkId);
    return this.requestBatch('/v5/order/create-batch', params);
  }

  /** POST /v5/order/amend-batch — conditional orders cannot be batch-amended. */
  async batchAmendOrders(params: BatchRequest<BatchAmendOrderItem>) {
    assertBatch('batchAmendOrders', params.category, params.request);
    for (const item of params.request) assertOneOf(item, ['orderId', 'orderLinkId'], 'each amend item');
    return this.requestBatch('/v5/order/amend-batch', params);
  }

  /** POST /v5/order/cancel-batch */
  async batchCancelOrders(params: BatchRequest<BatchCancelOrderItem>) {
    assertBatch('batchCancelOrders', params.category, params.request);
    for (const item of params.request) assertOneOf(item as unknown as Params, ['orderId', 'orderLinkId'], 'each cancel item');
    return this.requestBatch('/v5/order/cancel-batch', params);
  }

  private async requestBatch(path: string, body: BatchRequest<unknown>): Promise<BatchOrdersResponse> {
    const res = await this.requestEnvelope<{ list: BatchOrdersResponse['list'] }>('POST', path, { ...body }, { auth: true });
    return { list: res.result?.list ?? [], extInfo: res.retExtInfo?.list ?? [] };
  }

  /** GET /v5/order/spot-borrow-check — max buy/sell qty incl. borrowable amount (spot margin). */
  async getSpotBorrowQuota(params: { category?: 'spot'; symbol: string; side: OrderSide }) {
    return this.privateGet<Record<string, unknown>>('/v5/order/spot-borrow-check', { category: 'spot', ...params });
  }

  /**
   * POST /v5/order/disconnected-cancel-all — DCP time window (3-300 s). Institutional accounts only.
   * Server default product is OPTIONS: pass DERIVATIVES for perps/futures. Takes effect only while a
   * private WS connection subscribes the dcp topic (dcp.future / dcp.spot).
   */
  async setDisconnectCancelAll(params: { product?: DcpProduct; timeWindow: number }) {
    if (!Number.isInteger(params.timeWindow) || params.timeWindow < 3 || params.timeWindow > 300) {
      throw new Error('DCP timeWindow must be an integer 3-300 seconds');
    }
    return this.privatePost<Record<string, unknown>>('/v5/order/disconnected-cancel-all', { ...params });
  }

  /**
   * POST /v5/order/pre-check — IMR/MMR before and after a hypothetical order (no order is placed).
   * linear / inverse / option, cross & portfolio margin only (inverse: portfolio margin only); no conditional
   * orders. Insufficient balance → 110007 (details in retExtInfo).
   */
  async preCheckOrder(params: PlaceOrderRequest) {
    if (params.category === 'spot') throw new Error('preCheckOrder supports linear / inverse / option only');
    validatePlaceOrder(params);
    return this.privatePost<PreCheckOrderResponse>('/v5/order/pre-check', params);
  }

  // ─── Strategy orders (TWAP / chase / iceberg / POV) ───────────────

  /** POST /v5/strategy/create — type-specific fields per the docs (duration, interval, subSize …). */
  async createStrategy(params: CreateStrategyRequest) {
    return this.privatePost<Record<string, unknown>>('/v5/strategy/create', params);
  }

  /** GET /v5/strategy/list */
  async getStrategyList(params: Params = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/strategy/list', params);
  }

  /** GET /v5/strategy/order-list — sub-orders of one strategy. */
  async getStrategyOrderList(params: { strategyId: string; [k: string]: unknown }) {
    return this.privateGet<Record<string, unknown>>('/v5/strategy/order-list', params);
  }

  /** POST /v5/strategy/stop */
  async stopStrategy(params: { strategyId: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/strategy/stop', params);
  }

  // ─── Position ─────────────────────────────────────────────────────

  /** GET /v5/position/list — linear requires symbol or settleCoin; option filters by baseCoin. */
  async getPositions(params: GetPositionsRequest) {
    if (params.category === 'linear') assertOneOf(params as unknown as Params, ['symbol', 'settleCoin'], 'linear getPositions');
    return this.privateGet<GetPositionsResponse>('/v5/position/list', { ...params });
  }

  /** Every open position (all pages, size-0 rows dropped). linear: one settleCoin per call (default USDT). */
  async getAllPositions(category: BybitDerivCategory, settleCoin = 'USDT'): Promise<BybitPosition[]> {
    const out: BybitPosition[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.getPositions({ category, settleCoin: category === 'linear' ? settleCoin : undefined, limit: 200, cursor });
      out.push(...(res.list ?? []).filter((p) => new Decimal(p.size || 0).gt(0)));
      cursor = res.nextPageCursor || undefined;
      if (!cursor) break;
    }
    return out;
  }

  /** The open position of a symbol or null (one-way mode returns a size-0 row when flat). */
  async getPositionBySymbol(category: BybitDerivCategory, symbol: string, positionIdx?: PositionIdx): Promise<BybitPosition | null> {
    const res = await this.getPositions({ category, symbol: symbol.toUpperCase() });
    return (
      res.list?.find((p) => new Decimal(p.size || 0).gt(0) && (positionIdx === undefined || p.positionIdx === positionIdx)) ?? null
    );
  }

  /**
   * POST /v5/position/set-leverage. By default 110043 (already that leverage) is treated as success
   * so boot-time re-application doesn't fail; pass { ignoreNotModified: false } to surface it.
   */
  async setLeverage(params: SetLeverageRequest, opts: { ignoreNotModified?: boolean } = {}) {
    for (const lev of [params.buyLeverage, params.sellLeverage]) {
      const n = new Decimal(lev);
      if (!n.isFinite() || n.lt(1)) throw new Error(`Invalid leverage: ${lev}`);
    }
    const call = () => this.privatePost<Record<string, unknown>>('/v5/position/set-leverage', { ...params });
    return opts.ignoreNotModified === false ? call() : this.ignoreRetCodes(call, [BYBIT_ERROR.LEVERAGE_NOT_MODIFIED]);
  }

  /**
   * POST /v5/position/switch-mode (0 one-way, 3 hedge). 110025 (already that mode) is treated as
   * success unless { ignoreNotModified: false }. Rejected while the symbol/coin has positions or orders.
   */
  async switchPositionMode(params: { category: BybitDerivCategory; mode: PositionModeValue; symbol?: string; coin?: string }, opts: { ignoreNotModified?: boolean } = {}) {
    assertOneOf(params, ['symbol', 'coin'], 'switchPositionMode');
    const call = () => this.privatePost<Record<string, unknown>>('/v5/position/switch-mode', { ...params });
    return opts.ignoreNotModified === false ? call() : this.ignoreRetCodes(call, [BYBIT_ERROR.POSITION_MODE_NOT_MODIFIED]);
  }

  /**
   * POST /v5/position/set-tpsl-mode — deprecated by Bybit (TP/SL is order-level now) but still sets
   * the default tpslMode used when an order/trading-stop omits it.
   */
  async setTpslMode(params: { category: BybitDerivCategory; symbol: string; tpSlMode: TpslMode }) {
    return this.privatePost<{ tpSlMode: string }>('/v5/position/set-tpsl-mode', { ...params });
  }

  /**
   * POST /v5/position/trading-stop — position TP/SL/trailing stop ("0" cancels).
   * Full mode supports Market only; Partial requires tpSize === slSize; option supports Full only.
   * positionIdx defaults to 0.
   */
  async setTradingStop(params: SetTradingStopRequest) {
    if (params.category === 'option' && params.tpslMode !== 'Full') throw new Error('option trading-stop supports tpslMode Full only');
    if (params.tpslMode === 'Partial' && params.tpSize !== undefined && params.slSize !== undefined && params.tpSize !== params.slSize) {
      throw new Error('tpSize must equal slSize in Partial mode');
    }
    return this.privatePost<Record<string, unknown>>('/v5/position/trading-stop', { positionIdx: 0, ...params });
  }

  /** POST /v5/position/set-auto-add-margin — isolated linear only. */
  async setAutoAddMargin(params: SetAutoAddMarginRequest) {
    return this.privatePost<Record<string, unknown>>('/v5/position/set-auto-add-margin', { ...params });
  }

  /** POST /v5/position/add-margin — positive adds, negative reduces (isolated). Returns the position. */
  async addOrReduceMargin(params: AddOrReduceMarginRequest) {
    return this.privatePost<BybitPosition>('/v5/position/add-margin', { positionIdx: 0, ...params });
  }

  /** GET /v5/position/symbol-info — configured leverage per symbol (works without a position). */
  async getFuturesLeverage(params: { category: BybitDerivCategory; symbol?: string }) {
    return this.privateGet<BybitPage<{ symbol: string; leverage: string; positionIdx: PositionIdx }>>('/v5/position/symbol-info', {
      ...params,
    });
  }

  /** GET /v5/position/closed-pnl — default last 7 days. */
  async getClosedPnl(params: GetClosedPnlRequest) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/position/closed-pnl', { ...params });
  }

  /** GET /v5/position/get-closed-positions — closed option positions (default last 1 day, max window 1 day). */
  async getClosedOptionsPositions(params: { category?: 'option'; symbol?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/position/get-closed-positions', { category: 'option', ...params });
  }

  /** POST /v5/position/move-positions — block-trade positions between UIDs (both UTA, one-way). */
  async movePositions(params: MovePositionsRequest) {
    if (!params.list?.length || params.list.length > 25) throw new Error('movePositions requires 1-25 legs');
    return this.privatePost<{ blockTradeId: string; status: string; rejectParty: string }>('/v5/position/move-positions', { ...params });
  }

  /** GET /v5/position/move-history */
  async getMovePositionHistory(params: GetMovePositionHistoryRequest = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/position/move-history', { ...params });
  }

  /**
   * POST /v5/position/confirm-pending-mmr — lift the reduce-only restriction set after a risk-limit
   * change. Re-check isReduceOnly on the position afterwards.
   */
  async confirmPendingMmr(params: { category: BybitDerivCategory; symbol: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/position/confirm-pending-mmr', { ...params });
  }

  // ─── Account ──────────────────────────────────────────────────────

  /** GET /v5/account/wallet-balance (accountType UNIFIED). */
  async getWalletBalance(params: { accountType?: 'UNIFIED' | string; coin?: string } = {}) {
    return this.privateGet<GetWalletBalanceResponse>('/v5/account/wallet-balance', { accountType: 'UNIFIED', ...params });
  }

  /** UTA summary row (totalEquity, totalAvailableBalance, coin[] …). */
  async getUnifiedAccount(): Promise<WalletAccount> {
    const res = await this.getWalletBalance();
    const account = res.list?.[0];
    if (!account) throw new Error('Bybit UNIFIED account not found');
    return account;
  }

  /** GET /v5/account/withdrawal — transferable amount out of UTA (1-20 coins). */
  async getTransferableAmount(params: { coinName: string | string[] }) {
    const coins = Array.isArray(params.coinName) ? params.coinName : params.coinName.split(',');
    if (!coins.length || coins.length > 20) throw new Error('getTransferableAmount requires 1-20 coins');
    return this.privateGet<TransferableAmountResponse>('/v5/account/withdrawal', { coinName: coins.join(',').toUpperCase() });
  }

  /** POST /v5/account/upgrade-to-uta — upgrade to Unified Account Pro. */
  async upgradeToUnifiedAccount() {
    return this.privatePost<Record<string, unknown>>('/v5/account/upgrade-to-uta');
  }

  /** GET /v5/account/borrow-history */
  async getBorrowHistory(params: { currency?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/account/borrow-history', { ...params });
  }

  /** POST /v5/account/quick-repayment — repay liabilities (one coin or all). */
  async repayLiability(params: { coin?: string } = {}) {
    return this.privatePost<{ list: Record<string, unknown>[] }>('/v5/account/quick-repayment', { ...params });
  }

  /** POST /v5/account/borrow — manual borrow. */
  async manualBorrow(params: { coin: string; amount: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/borrow', { ...params });
  }

  /** POST /v5/account/repay — manual repay (with asset conversion). */
  async manualRepay(params: { coin?: string; amount?: string; repaymentType?: 'ALL' | 'FIXED' | 'FLEXIBLE' } = {}) {
    return this.privatePost<Record<string, unknown>>('/v5/account/repay', { ...params });
  }

  /** POST /v5/account/no-convert-repay — manual repay without asset conversion. */
  async manualRepayWithoutConversion(params: { coin: string; amount?: string; repaymentType?: 'ALL' | 'FIXED' | 'FLEXIBLE' }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/no-convert-repay', { ...params });
  }

  /** GET /v5/account/pay-info — liabilities repayment info. */
  async getPayInfo(params: { coin?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/account/pay-info', { ...params });
  }

  /** POST /v5/account/set-collateral-switch (USDT/USDC cannot be switched). */
  async setCollateralCoin(params: { coin: string; collateralSwitch: 'ON' | 'OFF' }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/set-collateral-switch', { ...params });
  }

  /** POST /v5/account/set-collateral-switch-batch */
  async batchSetCollateralCoin(params: { request: { coin: string; collateralSwitch: 'ON' | 'OFF' }[] }) {
    if (!params.request?.length) throw new Error('batchSetCollateralCoin requires at least one coin');
    return this.privatePost<{ list: Record<string, unknown>[] }>('/v5/account/set-collateral-switch-batch', { ...params });
  }

  /** GET /v5/account/collateral-info */
  async getCollateralInfo(params: { currency?: string } = {}) {
    return this.privateGet<{ list: Record<string, unknown>[] }>('/v5/account/collateral-info', { ...params });
  }

  /** GET /v5/account/fee-rate — fractions (0.00055 = 0.055%). linear and inverse return the same set. */
  async getFeeRate(params: { category?: BybitCategory; symbol?: string; baseCoin?: string } = {}) {
    return this.privateGet<BybitPage<FeeRate>>('/v5/account/fee-rate', { ...params });
  }

  /** GET /v5/account/info — margin mode, UTA status, spot hedging. */
  async getAccountInfo() {
    return this.privateGet<AccountInfo>('/v5/account/info');
  }

  /** GET /v5/account/instruments-info — instruments visible to this account (incl. private listings). */
  async getAccountInstrumentsInfo(params: { category: BybitCategory; symbol?: string; limit?: number; cursor?: string }) {
    return this.privateGet<GetInstrumentsInfoResponse>('/v5/account/instruments-info', { ...params });
  }

  /** GET /v5/account/query-dcp-info — empty list when DCP is not enabled. */
  async getDcpInfo(): Promise<DcpInfo[]> {
    const res = await this.privateGet<{ dcpInfos?: DcpInfo[] }>('/v5/account/query-dcp-info');
    return res.dcpInfos ?? [];
  }

  /**
   * GET /v5/account/transaction-log — every balance change (trades, funding, transfers …).
   * `funding` sign: + received / − paid (opposite to execFee). Default window 24 h, max 7 days.
   */
  async getTransactionLog(params: GetTransactionLogRequest = {}) {
    return this.privateGet<BybitPage<TransactionLog>>('/v5/account/transaction-log', { accountType: 'UNIFIED', ...params });
  }

  /** GET /v5/account/smp-group — self-match-prevention group id. */
  async getSmpGroup() {
    return this.privateGet<{ smpGroup: number }>('/v5/account/smp-group');
  }

  /**
   * POST /v5/account/set-margin-mode — account-wide (UTA): REGULAR_MARGIN (cross), ISOLATED_MARGIN,
   * PORTFOLIO_MARGIN. On failure the reasons are in BybitApiError.result.reasons.
   */
  async setMarginMode(params: { setMarginMode: AccountMarginMode }) {
    return this.privatePost<SetMarginModeResponse>('/v5/account/set-margin-mode', { ...params });
  }

  /** POST /v5/account/set-hedging-mode — spot hedging ON/OFF (portfolio margin). */
  async setSpotHedging(params: { setHedgingMode: 'ON' | 'OFF' }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/set-hedging-mode', { ...params });
  }

  /** POST /v5/account/set-limit-px-action — let the system adjust limit prices outside the price limit (true) or reject (false). */
  async setLimitPriceAction(params: { category: BybitCategory; modifyEnable: boolean }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/set-limit-px-action', { ...params });
  }

  /** GET /v5/account/user-setting-config — trade behaviour config (price-limit action, delta neutral …). */
  async getUserSettingConfig() {
    return this.privateGet<Record<string, unknown>>('/v5/account/user-setting-config');
  }

  /** POST /v5/account/set-delta-mode — delta neutral mode ("1" enable / "0" disable). */
  async setDeltaNeutralMode(params: { deltaEnable: '0' | '1' }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/set-delta-mode', { ...params });
  }

  /** POST /v5/account/mmp-modify — market maker protection (options). */
  async setMmp(params: SetMmpRequest) {
    return this.privatePost<Record<string, unknown>>('/v5/account/mmp-modify', { ...params });
  }

  /** POST /v5/account/mmp-reset */
  async resetMmp(params: { baseCoin: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/account/mmp-reset', { ...params });
  }

  /** GET /v5/account/mmp-state */
  async getMmpState(params: { baseCoin: string }) {
    return this.privateGet<{ result: Record<string, unknown>[] }>('/v5/account/mmp-state', { ...params });
  }

  /** GET /v5/account/option-asset-info — option P&L / delta per coin (options positions only). */
  async getOptionAssetInfo() {
    return this.privateGet<{ result: Record<string, unknown>[] } & Record<string, unknown>>('/v5/account/option-asset-info');
  }

  /** GET /v5/asset/coin-greeks — options greeks per base coin (all base coins when omitted). */
  async getCoinGreeks(params: { baseCoin?: string } = {}) {
    return this.privateGet<{ list: Record<string, unknown>[] }>('/v5/asset/coin-greeks', { ...params });
  }

  /** GET /v5/account/trade-info-for-analysis */
  async getTradeInfoForAnalysis(params: { symbol: string; startTime?: number; endTime?: number }) {
    return this.privateGet<Record<string, unknown>>('/v5/account/trade-info-for-analysis', { ...params });
  }

  /** POST /v5/account/demo-apply-money — demo env only (adjustType 0 add / 1 reduce). 1 req/min. */
  async requestDemoFunds(params: { adjustType?: 0 | 1; utaDemoApplyMoney?: { coin: string; amountStr: string }[] } = {}) {
    return this.privatePost<Record<string, unknown>>('/v5/account/demo-apply-money', { ...params });
  }

  // ─── Asset ────────────────────────────────────────────────────────

  /** GET /v5/asset/coin/query-info — chains, deposit/withdraw status, fees. */
  async getCoinInfo(params: { coin?: string } = {}) {
    return this.privateGet<{ rows: Record<string, unknown>[] }>('/v5/asset/coin/query-info', { ...params });
  }

  /** GET /v5/asset/delivery-record — futures / option delivery records (default 30 days). */
  async getDeliveryRecord(params: { category: BybitPositionCategory; symbol?: string; startTime?: number; endTime?: number; expDate?: string; limit?: number; cursor?: string }) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/asset/delivery-record', { ...params });
  }

  /** GET /v5/asset/settlement-record — USDC perpetual session settlement. */
  async getSettlementRecord(params: { category?: 'linear'; symbol?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/asset/settlement-record', { category: 'linear', ...params });
  }

  /** GET /v5/asset/exchange/order-record — coin exchange (convert) records. */
  async getCoinExchangeRecords(params: { fromCoin?: string; toCoin?: string; limit?: number; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/exchange/order-record', { ...params });
  }

  /** GET /v5/asset/fundinghistory — funding account transactions (times in **seconds**, ≤ 7 days). */
  async getFundingAccountHistory(params: { createTimeFrom?: string | number; createTimeTo?: string | number; limit?: number | string; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/fundinghistory', { ...params });
  }

  /** GET /v5/asset/portfolio-margin — portfolio margin balance & P&L ranges. */
  async getPortfolioMarginInfo(params: { baseCoin?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/portfolio-margin', { ...params });
  }

  /** GET /v5/asset/total-members-assets — master + sub accounts total, quoted in `coin` (default BTC). */
  async getTotalMembersAssets(params: { coin?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/total-members-assets', { ...params });
  }

  /** GET /v5/asset/transfer/query-sub-member-list — sub UIDs usable for universal transfer. */
  async getSubUidList() {
    return this.privateGet<{ subMemberIds: string[]; transferableSubMemberIds: string[] }>('/v5/asset/transfer/query-sub-member-list');
  }

  /** GET /v5/asset/transfer/query-account-coins-balance — UNIFIED requires coin (≤ 10). */
  async getAllCoinsBalance(params: { accountType: BybitAccountType | string; coin?: string | string[]; memberId?: string; withBonus?: 0 | 1 }) {
    const coins = params.coin === undefined ? undefined : Array.isArray(params.coin) ? params.coin : params.coin.split(',');
    if (params.accountType === 'UNIFIED' && (!coins?.length || coins.length > 10)) {
      throw new Error('UNIFIED coin balance requires 1-10 coins');
    }
    return this.privateGet<{ accountType: string; memberId?: string; balance: { coin: string; walletBalance: string; transferBalance: string; bonus: string }[] }>(
      '/v5/asset/transfer/query-account-coins-balance',
      { ...params, coin: coins?.join(',').toUpperCase() },
    );
  }

  /** GET /v5/asset/transfer/query-account-coin-balance — one coin, incl. transferable/safe amounts. */
  async getSingleCoinBalance(params: {
    accountType: string;
    coin: string;
    memberId?: string;
    toMemberId?: string;
    toAccountType?: string;
    withBonus?: 0 | 1;
    withTransferSafeAmount?: 0 | 1;
    withLtvTransferSafeAmount?: 0 | 1;
  }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/transfer/query-account-coin-balance', { ...params });
  }

  /** GET /v5/asset/asset-overview — valuation across account types. */
  async getAssetOverview(params: { memberId?: string; valuationCurrency?: string; accountType?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/asset-overview', { ...params });
  }

  /** GET /v5/asset/withdraw/withdrawable-amount */
  async getWithdrawableAmount(params: { coin: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/withdraw/withdrawable-amount', { ...params });
  }

  /** GET /v5/asset/transfer/query-transfer-coin-list */
  async getTransferableCoins(params: { fromAccountType: string; toAccountType: string }) {
    return this.privateGet<{ list: string[] }>('/v5/asset/transfer/query-transfer-coin-list', { ...params });
  }

  /**
   * POST /v5/asset/transfer/inter-transfer — between account types of the same UID (UNIFIED ↔ FUND).
   * transferId is generated when omitted. PENDING/STATUS_UNKNOWN → confirm with
   * getInternalTransferRecords({ transferId }) before retrying (idempotency is not documented).
   */
  async createInternalTransfer(params: InternalTransferRequest) {
    if (!new Decimal(params.amount).gt(0)) throw new Error(`Invalid transfer amount: ${params.amount}`);
    if (params.fromAccountType === params.toAccountType) throw new Error('fromAccountType and toAccountType must differ');
    return this.privatePost<TransferResponse>('/v5/asset/transfer/inter-transfer', {
      ...params,
      transferId: params.transferId ?? randomUUID(),
      coin: params.coin.toUpperCase(),
    });
  }

  /** GET /v5/asset/transfer/query-inter-transfer-list */
  async getInternalTransferRecords(params: { transferId?: string; coin?: string; status?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/asset/transfer/query-inter-transfer-list', { ...params });
  }

  /** POST /v5/asset/transfer/universal-transfer — between UIDs (master ↔ sub, sub ↔ sub). */
  async createUniversalTransfer(params: UniversalTransferRequest) {
    if (!new Decimal(params.amount).gt(0)) throw new Error(`Invalid transfer amount: ${params.amount}`);
    return this.privatePost<TransferResponse>('/v5/asset/transfer/universal-transfer', {
      ...params,
      transferId: params.transferId ?? randomUUID(),
      coin: params.coin.toUpperCase(),
    });
  }

  /** GET /v5/asset/transfer/query-universal-transfer-list */
  async getUniversalTransferRecords(params: { transferId?: string; coin?: string; status?: string; startTime?: number; endTime?: number; fromMemberId?: string; toMemberId?: string; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/asset/transfer/query-universal-transfer-list', { ...params });
  }

  /** GET /v5/asset/deposit/query-record — on-chain deposits. */
  async getDepositRecords(params: { id?: string; txID?: string; coin?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/deposit/query-record', { ...params });
  }

  /** GET /v5/asset/deposit/query-sub-member-record — sub account on-chain deposits (master key). */
  async getSubDepositRecords(params: { subMemberId: string; id?: string; txID?: string; coin?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/deposit/query-sub-member-record', { ...params });
  }

  /** GET /v5/asset/deposit/query-internal-record — off-chain (internal) deposits. */
  async getInternalDepositRecords(params: { txID?: string; coin?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/deposit/query-internal-record', { ...params });
  }

  /** GET /v5/asset/deposit/query-address */
  async getMasterDepositAddress(params: { coin: string; chainType?: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/deposit/query-address', { ...params });
  }

  /** GET /v5/asset/deposit/query-sub-member-address */
  async getSubDepositAddress(params: { coin: string; chainType: string; subMemberId: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/deposit/query-sub-member-address', { ...params });
  }

  /** POST /v5/asset/deposit/deposit-to-account — default account for incoming deposits. */
  async setDepositAccount(params: { accountType: 'UNIFIED' | 'FUND' | 'EARN' | string }) {
    return this.privatePost<{ status: number }>('/v5/asset/deposit/deposit-to-account', { ...params });
  }

  /** POST /v5/asset/travel-rule/deposit/submit — travel-rule originator info for a deposit. */
  async submitDepositOriginatorInfo(params: { depositId: number; questionnaire: string; subAccountId?: number }) {
    return this.privatePost<Record<string, unknown>>('/v5/asset/travel-rule/deposit/submit', { ...params });
  }

  /**
   * POST /v5/asset/withdraw/create — address must be in the address book. `timestamp` (replay guard)
   * is filled with the current time when omitted; requestId gives idempotency.
   */
  async withdraw(params: WithdrawRequest) {
    if (!new Decimal(params.amount).gt(0)) throw new Error(`Invalid withdraw amount: ${params.amount}`);
    return this.privatePost<{ id: string }>('/v5/asset/withdraw/create', {
      ...params,
      coin: params.coin.toUpperCase(),
      timestamp: params.timestamp ?? Date.now() + this.timeOffsetMs,
    });
  }

  /** POST /v5/asset/withdraw/cancel */
  async cancelWithdrawal(params: { id: string }) {
    return this.privatePost<{ status: number }>('/v5/asset/withdraw/cancel', { ...params });
  }

  /** GET /v5/asset/withdraw/query-record */
  async getWithdrawalRecords(params: { withdrawID?: string; txID?: string; coin?: string; withdrawType?: 0 | 1 | 2; startTime?: number; endTime?: number; limit?: number; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/withdraw/query-record', { ...params });
  }

  /** GET /v5/asset/withdraw/query-address — address book. */
  async getWithdrawalAddresses(params: { coin?: string; chain?: string; addressType?: 0 | 1 | 2; limit?: number; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/withdraw/query-address', { ...params });
  }

  /** GET /v5/asset/withdraw/vasp/list — exchanges (VASPs) for travel-rule beneficiary info. */
  async getVaspList() {
    return this.privateGet<Record<string, unknown>>('/v5/asset/withdraw/vasp/list');
  }

  /** GET /v5/asset/exchange/query-coin-list — convert coin list (side 0 from / 1 to). */
  async getConvertCoinList(params: { accountType: string; coin?: string; side?: 0 | 1 }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/exchange/query-coin-list', { ...params });
  }

  /** POST /v5/asset/exchange/quote-apply — request a convert quote (does not execute). */
  async requestConvertQuote(params: {
    accountType: string;
    fromCoin: string;
    toCoin: string;
    requestCoin: string;
    requestAmount: string;
    fromCoinType?: string;
    toCoinType?: string;
    paramType?: string;
    paramValue?: string;
    requestId?: string;
  }) {
    return this.privatePost<Record<string, unknown>>('/v5/asset/exchange/quote-apply', { ...params });
  }

  /** POST /v5/asset/exchange/convert-execute — execute a quote. */
  async confirmConvertQuote(params: { quoteTxId: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/asset/exchange/convert-execute', { ...params });
  }

  /** GET /v5/asset/exchange/convert-result-query */
  async getConvertStatus(params: { quoteTxId: string; accountType: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/exchange/convert-result-query', { ...params });
  }

  /** GET /v5/asset/exchange/query-convert-history */
  async getConvertHistory(params: { accountType?: string; index?: number; limit?: number } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/exchange/query-convert-history', { ...params });
  }

  /** GET /v5/asset/covert/small-balance-list (Bybit's path spelling: "covert"). */
  async getSmallBalanceCoins(params: { accountType?: 'eb_convert_uta'; fromCoin?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/covert/small-balance-list', { accountType: 'eb_convert_uta', ...params });
  }

  /** POST /v5/asset/covert/get-quote — small-balance convert quote (≤ 20 coins → MNT/USDT/USDC). */
  async requestSmallBalanceQuote(params: { accountType?: 'eb_convert_uta'; fromCoinList: string[]; toCoin: string }) {
    if (!params.fromCoinList?.length || params.fromCoinList.length > 20) throw new Error('fromCoinList requires 1-20 coins');
    return this.privatePost<Record<string, unknown>>('/v5/asset/covert/get-quote', { accountType: 'eb_convert_uta', ...params });
  }

  /** POST /v5/asset/covert/small-balance-execute */
  async confirmSmallBalanceQuote(params: { quoteId: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/asset/covert/small-balance-execute', { ...params });
  }

  /** GET /v5/asset/covert/small-balance-history */
  async getSmallBalanceHistory(params: { accountType?: string; quoteId?: string; startTime?: number | string; endTime?: number | string; cursor?: string; size?: number | string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/asset/covert/small-balance-history', { ...params });
  }

  // ─── User / sub-accounts / API keys ───────────────────────────────

  /** GET /v5/user/query-api — this key's permissions, read-only flag, UTA status, IPs, expiry. */
  async getApiKeyInfo() {
    return this.privateGet<ApiKeyInfo>('/v5/user/query-api');
  }

  /**
   * Boot guard: throws when the key cannot trade `category` (read-only, not UTA, missing
   * ContractTrade:Order/Position, Spot:SpotTrade or Options:OptionsTrade). Returns the key info (check deadlineDay).
   */
  async assertApiKeyTradable(category: BybitCategory): Promise<ApiKeyInfo> {
    const info = await this.getApiKeyInfo();
    const problems: string[] = [];
    if (info.readOnly !== 0) problems.push('key is read-only');
    if (info.uta !== 1) problems.push('account is not a Unified Trading Account');
    const perms = info.permissions ?? {};
    if (category === 'spot') {
      if (!perms.Spot?.includes('SpotTrade')) problems.push('missing Spot:SpotTrade permission');
    } else if (category === 'option') {
      if (!perms.Options?.includes('OptionsTrade')) problems.push('missing Options:OptionsTrade permission');
    } else if (!perms.ContractTrade?.includes('Order') || !perms.ContractTrade?.includes('Position')) {
      problems.push('missing ContractTrade:Order/Position permission');
    }
    if (problems.length) throw new Error(`Bybit API key not tradable — ${problems.join(', ')}`);
    return info;
  }

  /** GET /v5/user/query-sub-members — up to 10k sub UIDs. */
  async getSubUidListLimited() {
    return this.privateGet<{ subMembers: Record<string, unknown>[] }>('/v5/user/query-sub-members');
  }

  /** GET /v5/user/submembers — paginated sub UID list. */
  async getSubUidListUnlimited(params: { pageSize?: string | number; nextCursor?: string } = {}) {
    return this.privateGet<{ subMembers: Record<string, unknown>[]; nextCursor: string }>('/v5/user/submembers', { ...params });
  }

  /** GET /v5/user/escrow_sub_members — fund custodial sub accounts. */
  async getFundCustodialSubAccounts(params: { pageSize?: string | number; nextCursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/user/escrow_sub_members', { ...params });
  }

  /** GET /v5/user/sub-apikeys */
  async getSubApiKeys(params: { subMemberId: string; limit?: number; cursor?: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/user/sub-apikeys', { ...params });
  }

  /** GET /v5/user/get-member-type — wallet types of this UID or listed sub UIDs. */
  async getUidWalletType(params: { memberIds?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/user/get-member-type', { ...params });
  }

  /** POST /v5/user/create-sub-member (memberType 1 normal, 6 custodial). */
  async createSubUid(params: { username: string; memberType: 1 | 6; password?: string; switch?: 0 | 1; note?: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/create-sub-member', { ...params });
  }

  /** POST /v5/user/create-sub-api */
  async createSubApiKey(params: { subuid: number; readOnly: 0 | 1; permissions: ApiKeyPermissions; note?: string; ips?: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/create-sub-api', { ...params });
  }

  /** POST /v5/user/frozen-sub-member (frozen 1 freeze / 0 unfreeze). */
  async freezeSubUid(params: { subuid: number; frozen: 0 | 1 }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/frozen-sub-member', { ...params });
  }

  /** POST /v5/user/del-submember */
  async deleteSubUid(params: { subMemberId: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/del-submember', { ...params });
  }

  /**
   * POST /v5/user/update-api — modify the calling master key (readOnly / permissions). The docs removed
   * the `ips` field: IP binding can no longer be changed through the API.
   */
  async modifyMasterApiKey(params: { readOnly?: 0 | 1; permissions?: ApiKeyPermissions }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/update-api', { ...params });
  }

  /** POST /v5/user/update-sub-api */
  async modifySubApiKey(params: { apikey?: string; readOnly?: 0 | 1; ips?: string; permissions?: ApiKeyPermissions }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/update-sub-api', { ...params });
  }

  /** POST /v5/user/delete-api — deletes the calling master key (irreversible). */
  async deleteMasterApiKey() {
    return this.privatePost<Record<string, unknown>>('/v5/user/delete-api');
  }

  /** POST /v5/user/delete-sub-api */
  async deleteSubApiKey(params: { apikey?: string } = {}) {
    return this.privatePost<Record<string, unknown>>('/v5/user/delete-sub-api', { ...params });
  }

  /** POST /v5/user/agreement — sign the metals/oil commodity contract agreement (TradFi perps). */
  async signAgreement(params: { category?: number; categoryV2?: number; agree: true }) {
    return this.privatePost<Record<string, unknown>>('/v5/user/agreement', { ...params });
  }

  /** POST /v5/user/create-demo-member — create (or return) the demo account; call on mainnet. */
  async createDemoAccount() {
    return this.privatePost<{ subMemberId: string }>('/v5/user/create-demo-member');
  }

  // ─── Spot margin trade (UTA) ──────────────────────────────────────

  /** POST /v5/spot-margin-trade/switch-mode ("1" on / "0" off) */
  async switchSpotMarginMode(params: { spotMarginMode: '0' | '1' }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/switch-mode', { ...params });
  }

  /** POST /v5/spot-margin-trade/set-leverage (2-10, optionally per currency) */
  async setSpotMarginLeverage(params: { leverage: string; currency?: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/set-leverage', { ...params });
  }

  /** GET /v5/spot-margin-trade/state */
  async getSpotMarginState() {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/state');
  }

  /** GET /v5/spot-margin-trade/data — VIP margin data (public). */
  async getSpotMarginVipData(params: { vipLevel?: string; currency?: string } = {}) {
    return this.publicGet<Record<string, unknown>>('/v5/spot-margin-trade/data', { ...params });
  }

  /** GET /v5/spot-margin-trade/collateral — tiered collateral ratio (public). */
  async getSpotMarginTieredCollateralRatio(params: { currency?: string } = {}) {
    return this.publicGet<Record<string, unknown>>('/v5/spot-margin-trade/collateral', { ...params });
  }

  /** GET /v5/spot-margin-trade/interest-rate-history */
  async getSpotMarginInterestRateHistory(params: { currency: string; vipLevel?: string; startTime?: number; endTime?: number }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/interest-rate-history', { ...params });
  }

  /** GET /v5/spot-margin-trade/coinstate */
  async getSpotMarginCoinState(params: { currency?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/coinstate', { ...params });
  }

  /** GET /v5/spot-margin-trade/currency-data */
  async getSpotMarginCurrencyData(params: { currency?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/currency-data', { ...params });
  }

  /** GET /v5/spot-margin-trade/max-borrowable */
  async getSpotMarginMaxBorrowable(params: { currency: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/max-borrowable', { ...params });
  }

  /** GET /v5/spot-margin-trade/position-tiers */
  async getSpotMarginPositionTiers(params: { currency?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/position-tiers', { ...params });
  }

  /** GET /v5/spot-margin-trade/repayment-available-amount */
  async getSpotMarginRepaymentAvailableAmount(params: { currency: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/repayment-available-amount', { ...params });
  }

  /** GET /v5/spot-margin-trade/liability */
  async getSpotMarginLiability(params: { currency: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/liability', { ...params });
  }

  /** GET /v5/spot-margin-trade/get-auto-repay-mode */
  async getSpotMarginAutoRepayMode(params: { currency?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/get-auto-repay-mode', { ...params });
  }

  /** POST /v5/spot-margin-trade/set-auto-repay-mode */
  async setSpotMarginAutoRepayMode(params: { autoRepayMode: '0' | '1'; currency?: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/set-auto-repay-mode', { ...params });
  }

  /** GET /v5/spot-margin-trade/get-trade-auto-repay */
  async getSpotMarginTradeAutoRepay() {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/get-trade-auto-repay');
  }

  /** POST /v5/spot-margin-trade/set-trade-auto-repay */
  async setSpotMarginTradeAutoRepay(params: { autoRepay: '0' | '1' }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/set-trade-auto-repay', { ...params });
  }

  /** GET /v5/spot-margin-trade/flexible-available-inventory */
  async getSpotMarginFlexibleInventory(params: { currency: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/flexible-available-inventory', { ...params });
  }

  /** GET /v5/spot-margin-trade/fixed-available-inventory */
  async getSpotMarginFixedInventory(params: { currency: string; term: string; annualRate: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/fixed-available-inventory', { ...params });
  }

  /** GET /v5/spot-margin-trade/fixedborrow-order-quote */
  async getFixedBorrowOrderQuote(params: { orderCurrency: string; term?: string; orderBy?: string; sort?: 0 | 1; limit?: number }) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-order-quote', { ...params });
  }

  /** POST /v5/spot-margin-trade/fixedborrow */
  async fixedBorrow(params: { orderCurrency: string; orderAmount: string; annualRate: string; term: string; repayType?: string; strategyType?: 'PARTIAL' | 'FULL' }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow', { ...params });
  }

  /** POST /v5/spot-margin-trade/fixedborrow-order-cancel */
  async cancelFixedBorrowOrder(params: { orderId: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-order-cancel', { ...params });
  }

  /** POST /v5/spot-margin-trade/fixedborrow-renew */
  async renewFixedBorrow(params: { loanId: string; qty?: string }) {
    return this.privatePost<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-renew', { ...params });
  }

  /** GET /v5/spot-margin-trade/fixedborrow-order-info */
  async getFixedBorrowOrderInfo(params: { orderId?: string; orderCurrency?: string; state?: string; term?: string; limit?: number | string; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-order-info', { ...params });
  }

  /** GET /v5/spot-margin-trade/fixedborrow-contract-info */
  async getFixedBorrowContractInfo(params: { orderId?: string; orderCurrency?: string; term?: string; limit?: number | string; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-contract-info', { ...params });
  }

  /** GET /v5/spot-margin-trade/fixedborrow-interest-accrued — penalty interest. */
  async getFixedBorrowInterestAccrued(params: { orderId?: string; orderCurrency?: string; limit?: number | string; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/spot-margin-trade/fixedborrow-interest-accrued', { ...params });
  }

  // ─── Pre-upgrade (classic account history before the UTA upgrade) ─

  /** GET /v5/pre-upgrade/order/history — orders placed before the UTA upgrade. */
  async getPreUpgradeOrderHistory(params: GetPreUpgradeOrderHistoryRequest) {
    if ((params.startTime === undefined) !== (params.endTime === undefined)) throw new Error('getPreUpgradeOrderHistory: startTime and endTime go together');
    return this.privateGet<GetOrdersResponse>('/v5/pre-upgrade/order/history', { ...params });
  }

  /** GET /v5/pre-upgrade/execution/list — fills before the UTA upgrade. */
  async getPreUpgradeExecutions(params: GetPreUpgradeExecutionsRequest) {
    return this.privateGet<GetExecutionsResponse>('/v5/pre-upgrade/execution/list', { ...params });
  }

  /** GET /v5/pre-upgrade/position/closed-pnl — symbol is required. */
  async getPreUpgradeClosedPnl(params: { category: BybitDerivCategory; symbol: string; startTime?: number; endTime?: number; limit?: number; cursor?: string }) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/pre-upgrade/position/closed-pnl', { ...params });
  }

  /** GET /v5/pre-upgrade/account/transaction-log — USDC derivatives (linear / option) transaction log. */
  async getPreUpgradeTransactionLog(params: { category: 'linear' | 'option'; baseCoin?: string; type?: string; startTime?: number; endTime?: number; limit?: number; cursor?: string }) {
    return this.privateGet<BybitPage<TransactionLog>>('/v5/pre-upgrade/account/transaction-log', { ...params });
  }

  /** GET /v5/pre-upgrade/asset/delivery-record — option delivery records. */
  async getPreUpgradeDeliveryRecord(params: { category?: 'option'; symbol?: string; expDate?: string; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/pre-upgrade/asset/delivery-record', { category: 'option', ...params });
  }

  /** GET /v5/pre-upgrade/asset/settlement-record — USDC perpetual settlement records. */
  async getPreUpgradeSettlementRecord(params: { category?: 'linear'; symbol?: string; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/pre-upgrade/asset/settlement-record', { category: 'linear', ...params });
  }

  // ─── API rate limit management (institutional "Pro" accounts) ───────

  /** POST /v5/apilimit/set — set per-second API rate limits for UIDs (bizType SPOT | DERIVATIVES | OPTIONS). */
  async setApiRateLimit(params: { list: ApiRateLimitSetItem[] }) {
    if (!params.list?.length) throw new Error('setApiRateLimit requires at least one item');
    for (const item of params.list) {
      if (!item.uids || !item.bizType || !Number.isInteger(item.rate) || item.rate < 1) throw new Error('each item needs uids, bizType and an integer rate ≥ 1');
    }
    return this.privatePost<{ result: Record<string, unknown>[] } & Record<string, unknown>>('/v5/apilimit/set', { ...params });
  }

  /** GET /v5/apilimit/query — rate limits of the given UIDs (comma separated). */
  async getApiRateLimit(params: { uids: string }) {
    return this.privateGet<Record<string, unknown>>('/v5/apilimit/query', { ...params });
  }

  /** GET /v5/apilimit/query-all — rate limits of every master / sub account (paginated, ≤1000 per page). */
  async getAllApiRateLimits(params: { uids?: string; limit?: number | string; cursor?: string } = {}) {
    return this.privateGet<Record<string, unknown>>('/v5/apilimit/query-all', { ...params });
  }

  /** GET /v5/apilimit/query-cap — the institution's total rate-limit quota per bizType. */
  async getApiRateLimitCap() {
    return this.privateGet<Record<string, unknown>>('/v5/apilimit/query-cap');
  }

  // ─── Institution connection (dedicated hosts) ──────────────────────

  /** GET /v5/ins/connection-limit — JSON / SBE connection limits and usage per dedicated endpoint. */
  async getInsConnectionLimit() {
    return this.privateGet<Record<string, unknown>>('/v5/ins/connection-limit');
  }

  /** GET /v5/ins/whitelist/ip — IPs of the dedicated connection (for allow-listing). */
  async getInsWhitelistIp() {
    return this.privateGet<Record<string, unknown>>('/v5/ins/whitelist/ip');
  }

  /** GET /v5/ins/ip/changelog — change log of the dedicated connection IPs. */
  async getInsIpChangelog(params: { startTime?: number | string; endTime?: number | string; limit?: number; cursor?: string } = {}) {
    return this.privateGet<BybitPage<Record<string, unknown>>>('/v5/ins/ip/changelog', { ...params });
  }
}

export type { Execution };
