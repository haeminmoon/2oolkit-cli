import Decimal from 'decimal.js';
import { HttpError, requestRaw, type HttpMethod } from '../../core/http';
import { ActionableError, ExchangeError } from '../../core/errors';
import {
  DEFAULT_EXPIRES_OFFSET_SEC,
  FLIPSTER_BASE_PATH,
  FLIPSTER_BASE_URL,
  FLIPSTER_ID,
  FLIPSTER_WS_PATH,
  FLIPSTER_WS_URL,
  KLINE_LIMIT_MAX,
  KLINE_LIMIT_MIN,
  LEVERAGE_MAX,
  LEVERAGE_MIN,
} from './constants';
import { buildSortedQuery, flipsterAuthHeaders, type FlipsterAuthHeaders } from './signing';
import { FlipsterStream, type FlipsterStreamOptions } from './ws';
import { hideFromInspection } from '../../core/inspect';
import type {
  AccountInfo,
  AdjustMarginRequest,
  AdjustPositionMarginRequest,
  AffiliateUserInfo,
  AssetBalance,
  CancelOrderRequest,
  ClosePositionRequest,
  ClosePositionResponse,
  ContractInfo,
  Execution,
  ExecutionHistoryQuery,
  FeeRateLevel,
  FlipsterClientOptions,
  FlipsterCredentials,
  FlipsterErrorBody,
  FlipsterRateLimit,
  FundingInfo,
  GetKlineRequest,
  GetMarginInfoResponse,
  GetOrderbookRequest,
  GetPendingOrdersRequest,
  GetPendingOrdersResponse,
  HistoryQuery,
  KlineInterval,
  KlineRow,
  OpenPositionRequest,
  OpenPositionResponse,
  OrderHistory,
  OrderResponse,
  Orderbook,
  Paginated,
  PlaceOrderRequest,
  Position,
  PositionResponse,
  RefereeHistoryPageQuery,
  RefereeHistoryQuery,
  RefereeHistoryResponse,
  RefereeInfoQuery,
  RefereeInfoResponse,
  ServerTime,
  SetLeverageRequest,
  SetPositionLeverageRequest,
  SetTpSlRequest,
  SetTradeModeResponse,
  SymbolQuery,
  Ticker,
  TradableSymbolsResponse,
  TradeMode,
  UpdatePositionSizeRequest,
  UpdatePositionSizeResponse,
} from './types';
import {
  computeAccountEquity,
  marginRows,
  convertMinutesToInterval,
  getAmountDigitFromUnitOrderQty,
  getPriceDigitFromTickSize,
  type AccountEquity,
} from './utils';

/**
 * Error returned by the Flipster API (non-2xx with an `error` body or an `x-prex-error-type` header).
 * `type` is the machine-readable error type (e.g. `NotEnoughBalance`, `InvalidAccountTradeMode`,
 * `RemainingPositionsExist`, `UserNotKol`, `api.unauthorized`); `status` is the HTTP status.
 * `retryAfter` (seconds) is set from the `Retry-After` header on 429 responses.
 */
export class FlipsterApiError extends ExchangeError {
  constructor(
    public readonly status: number,
    public readonly type: string | undefined,
    public readonly errorCode: number | undefined,
    message: string,
    body: unknown,
    public readonly retryAfter?: number,
    public readonly headers?: Headers,
  ) {
    super(FLIPSTER_ID, type ?? errorCode ?? status, message, body, status);
    this.name = 'FlipsterApiError';
  }
}

/** Parse a Flipster error body into { type, message, code }. Exported for tests. */
export function parseFlipsterError(body: unknown): { type?: string; message?: string; code?: number } | null {
  if (!body || typeof body !== 'object' || !('error' in body)) return null;
  const e = (body as FlipsterErrorBody).error;
  if (typeof e === 'string') return { type: e, message: e };
  if (e && typeof e === 'object') return { type: e.type, message: e.message ?? e.type, code: e.code };
  return null;
}

/** `x-ratelimit-*` response headers (observed live; not in the docs). `reset` is Unix seconds. */
export function parseRateLimit(headers: Headers | undefined): FlipsterRateLimit | null {
  if (!headers) return null;
  const num = (name: string) => {
    const v = headers.get(name);
    return v === null || v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v);
  };
  const limit = num('x-ratelimit-limit');
  const remaining = num('x-ratelimit-remaining');
  const reset = num('x-ratelimit-reset');
  if (limit === undefined && remaining === undefined && reset === undefined) return null;
  return { limit, remaining, reset };
}

function retryAfterSeconds(headers: Headers | undefined): number | undefined {
  const v = headers?.get('retry-after');
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

interface CallOptions {
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  auth?: boolean;
  /** Override the Accept header (CSV download). */
  accept?: string;
  /** Return the raw response text instead of parsing JSON (CSV download). */
  text?: boolean;
}

/** A fully built request (method, signed path, raw body, headers) — exposed for dry runs and tests. */
export interface PreparedRequest {
  method: HttpMethod;
  url: string;
  pathWithQuery: string;
  body: string;
  headers: Record<string, string>;
}

/**
 * Flipster Trading API client (perpetual swaps + spot).
 * Docs: https://api-docs.flipster.io
 *
 * Every route except `/public/*` requires HMAC auth — including market data (tickers, klines,
 * orderbook, contracts) and the WebSocket handshake. See `signing.ts` for the canonical string.
 *
 * No automatic retries: Update Position Size adds quantity and a retried 5xx would double the fill
 * (design choice). Callers that want retries must make them idempotency-aware.
 */
export class FlipsterClient {
  readonly baseUrl: string;
  readonly wsUrl: string;
  private readonly expiresOffsetSec: number;
  private readonly timeoutMs?: number;
  private readonly now: () => number;
  /** Server − local clock offset in ms, set by syncTime(). Applied to `api-expires`. */
  private timeOffsetMs = 0;
  /** `x-ratelimit-*` headers of the last response that carried them. */
  private lastRateLimit: FlipsterRateLimit | null = null;

  constructor(
    private readonly creds: FlipsterCredentials = {},
    opts: FlipsterClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    this.baseUrl = (opts.baseUrl ?? FLIPSTER_BASE_URL).replace(/\/+$/, '');
    this.wsUrl = opts.wsUrl ?? FLIPSTER_WS_URL;
    this.expiresOffsetSec = opts.expiresOffsetSec ?? DEFAULT_EXPIRES_OFFSET_SEC;
    this.timeoutMs = opts.timeoutMs;
    this.now = opts.now ?? Date.now;
  }

  // ─── infra ────────────────────────────────────────────────────────

  getHttpURL(): string {
    return this.baseUrl;
  }

  getWebsocketURL(): string {
    return this.wsUrl;
  }

  getApiKey(): string {
    return this.creds.apiKey ?? '';
  }

  hasCredentials(): boolean {
    return !!(this.creds.apiKey && this.creds.secretKey);
  }

  /**
   * Rate-limit counters from the last response (`x-ratelimit-limit` / `-remaining` / `-reset`, reset in Unix
   * seconds). Observed live on every route (limit 100); not in the docs. Null until a response carried them.
   */
  getRateLimit(): FlipsterRateLimit | null {
    return this.lastRateLimit;
  }

  /** A WebSocket client sharing this client's credentials, URL and expiry settings (not yet connected). */
  createStream(opts: Omit<FlipsterStreamOptions, 'url' | 'expiresOffsetSec'> = {}): FlipsterStream {
    return new FlipsterStream(this.creds, { ...opts, url: this.wsUrl, expiresOffsetSec: this.expiresOffsetSec });
  }

  /** Auth headers for the WebSocket handshake: signs `GET /api/v1/stream` + expires. */
  wsAuthHeaders(): FlipsterAuthHeaders {
    return this.authHeaders('GET', FLIPSTER_WS_PATH, '');
  }

  // ─── Public ───────────────────────────────────────────────────────

  /** GET /public/ping — `{}` when the service is up. */
  ping(): Promise<Record<string, never>> {
    return this.call('GET', '/public/ping');
  }

  /** Ping that resolves to a boolean instead of throwing. */
  async isAlive(): Promise<boolean> {
    try {
      await this.ping();
      return true;
    } catch {
      return false;
    }
  }

  /** GET /public/time — `{ serverTime }` in nanoseconds. */
  getServerTime(): Promise<ServerTime> {
    return this.call('GET', '/public/time');
  }

  /** Measure the server clock and use it for `api-expires`. Returns the offset in ms (server − local). */
  async syncTime(): Promise<number> {
    const before = this.now();
    const { serverTime } = await this.getServerTime();
    const after = this.now();
    const serverMs = Number(BigInt(serverTime) / 1_000_000n);
    this.timeOffsetMs = serverMs - Math.round((before + after) / 2);
    return this.timeOffsetMs;
  }

  // ─── Trade ────────────────────────────────────────────────────────

  /** POST /trade/order — MARKET, LIMIT, STOP_MARKET (price = trigger) and STOP_LIMIT (+ limitPrice). */
  placeOrder(params: PlaceOrderRequest): Promise<OrderResponse> {
    validatePlaceOrder(params);
    return this.call('POST', '/trade/order', { body: { ...params }, auth: true });
  }

  /** PUT /trade/order — attach/replace TP/SL on an order or position. Omitted fields stay unchanged. */
  setTpSl(params: SetTpSlRequest): Promise<OrderResponse> {
    validateTpSl(params);
    return this.call('PUT', '/trade/order', { body: { ...params }, auth: true });
  }

  /** GET /trade/order — pending (resting/untriggered) orders. */
  getPendingOrders(params: GetPendingOrdersRequest = {}): Promise<GetPendingOrdersResponse> {
    return this.call('GET', '/trade/order', { query: { ...params }, auth: true });
  }

  /** DELETE /trade/order (JSON body) — cancel one pending order. */
  cancelOrder(params: CancelOrderRequest): Promise<Record<string, unknown>> {
    return this.call('DELETE', '/trade/order', { body: { symbol: params.symbol, orderId: params.orderId }, auth: true });
  }

  /**
   * Composite (no native endpoint): list pending orders, then cancel each one sequentially.
   * Never throws for a single failed cancel — failures are reported per order.
   */
  async cancelAllOrders(params: { symbol?: string } = {}): Promise<{
    cancelled: string[];
    failed: Array<{ orderId: string; symbol: string; error: string }>;
  }> {
    const { orders } = await this.getPendingOrders(params);
    const cancelled: string[] = [];
    const failed: Array<{ orderId: string; symbol: string; error: string }> = [];
    for (const o of orders ?? []) {
      try {
        await this.cancelOrder({ symbol: o.symbol, orderId: o.orderId });
        cancelled.push(o.orderId);
      } catch (err) {
        failed.push({ orderId: o.orderId, symbol: o.symbol, error: (err as Error).message });
      }
    }
    return { cancelled, failed };
  }

  /** POST /trade/leverage — leverage (1–100) and margin mode for a symbol. */
  setLeverage(params: SetLeverageRequest): Promise<PositionResponse> {
    assertLeverage(params.leverage);
    return this.call('POST', '/trade/leverage', {
      body: { symbol: params.symbol, leverage: params.leverage, marginType: params.marginType },
      auth: true,
    });
  }

  /** POST /trade/margin — add (type 1) or reduce (type 2) isolated margin on a symbol's position. */
  adjustMargin(params: AdjustMarginRequest): Promise<PositionResponse> {
    if (params.type !== 1 && params.type !== 2) throw new ActionableError('type must be 1 (add) or 2 (reduce)');
    return this.call('POST', '/trade/margin', {
      body: { symbol: params.symbol, amount: params.amount, type: params.type },
      auth: true,
    });
  }

  /** GET /trade/symbol — symbols tradable through the API (differs from the app's listing). */
  getTradableSymbols(): Promise<TradableSymbolsResponse> {
    return this.call('GET', '/trade/symbol', { auth: true });
  }

  /**
   * Throws ActionableError if any perpetual symbol (e.g. BTCUSDT.PERP) is not API-tradable.
   * Production observation: symbols visible in the app/contract list can be missing from the API list.
   */
  async assertPerpetualSymbolsTradable(symbols: string[]): Promise<void> {
    const res = await this.getTradableSymbols();
    const tradable = new Set(res?.perpetualSwap ?? []);
    const missing = [...new Set(symbols)].filter((s) => !tradable.has(s));
    if (missing.length > 0) {
      throw new ActionableError(
        `Perpetual symbols not tradable on Flipster API: ${missing.join(', ')}`,
        '2oolkit flipster market symbols',
      );
    }
  }

  /** Like assertPerpetualSymbolsTradable but checks `*.PERP` against perpetualSwap and others against spot. */
  async assertSymbolsTradable(symbols: string[]): Promise<void> {
    const res = await this.getTradableSymbols();
    const perp = new Set(res?.perpetualSwap ?? []);
    const spot = new Set(res?.spot ?? []);
    const missing = [...new Set(symbols)].filter((s) => !(s.endsWith('.PERP') ? perp : spot).has(s));
    if (missing.length > 0) {
      throw new ActionableError(`Symbols not tradable on Flipster API: ${missing.join(', ')}`, '2oolkit flipster market symbols');
    }
  }

  /** GET /trade/order/history — finished orders, cursor pagination (before/after = orderId). */
  getOrderHistory(params: HistoryQuery = {}): Promise<Paginated<OrderHistory>> {
    return this.call('GET', '/trade/order/history', { query: { ...params }, auth: true });
  }

  /** GET /trade/execution/history — fills; execType FUNDING returns funding settlements. */
  getExecutionHistory(params: ExecutionHistoryQuery = {}): Promise<Paginated<Execution>> {
    return this.call('GET', '/trade/execution/history', { query: { ...params }, auth: true });
  }

  /** Funding settlements = execution history filtered to execType FUNDING. */
  getFundingHistory(params: HistoryQuery = {}): Promise<Paginated<Execution>> {
    return this.getExecutionHistory({ ...params, execType: 'FUNDING' });
  }

  // ─── Position (Multiple-Position Mode) ────────────────────────────
  // Calling these in One-Way Mode returns InvalidAccountTradeMode.
  // Slot assignment (production observation, 2026-08-28): Open Position takes the lowest free slot, slot 0 included —
  // contrary to the docs ("never allocates slot 0"). Place Order always nets into slot 0. Decide position
  // ownership by symbol, not by slot number.

  /** POST /trade/positions/{symbol} — open a new position in the next free slot. */
  openPosition(params: OpenPositionRequest): Promise<OpenPositionResponse> {
    const { symbol, ...body } = params;
    assertSize(body);
    assertLeverage(body.leverage);
    if (body.type === 'LIMIT' && body.price === undefined && body.priceMatchStrategy === undefined) {
      throw new ActionableError('LIMIT positions need price (or priceMatchStrategy)');
    }
    return this.call('POST', `/trade/positions/${encodeURIComponent(symbol)}`, { body, auth: true });
  }

  /** DELETE /trade/positions/{symbol}/{slot} — close the whole slot. `side` must oppose the position. */
  closePosition(params: ClosePositionRequest): Promise<ClosePositionResponse> {
    const { symbol, slot, ...body } = params;
    assertSlot(slot);
    if (body.type === 'LIMIT' && body.price === undefined) throw new ActionableError('LIMIT close needs price');
    return this.call('DELETE', `/trade/positions/${encodeURIComponent(symbol)}/${slot}`, { body, auth: true });
  }

  /**
   * PUT /trade/positions/{symbol}/{slot}/size — same side increases, opposite side reduces.
   * Non-idempotent: never retry blindly (a duplicated request doubles the fill).
   */
  updatePositionSize(params: UpdatePositionSizeRequest): Promise<UpdatePositionSizeResponse> {
    const { symbol, slot, ...body } = params;
    assertSlot(slot);
    assertSize(body);
    return this.call('PUT', `/trade/positions/${encodeURIComponent(symbol)}/${slot}/size`, { body, auth: true });
  }

  /**
   * PUT /trade/positions/{symbol}/{slot}/margin — add (positive amount) or remove (negative) isolated margin.
   * The docs' OpenAPI block for this page is a copy of Set Position Leverage; the route was confirmed to
   * exist (PUT only) and the body follows the page prose (`amount`, signed).
   */
  adjustPositionMargin(params: AdjustPositionMarginRequest): Promise<PositionResponse> {
    const { symbol, slot, amount } = params;
    assertSlot(slot);
    return this.call('PUT', `/trade/positions/${encodeURIComponent(symbol)}/${slot}/margin`, { body: { amount }, auth: true });
  }

  /** PUT /trade/positions/{symbol}/{slot}/leverage */
  setPositionLeverage(params: SetPositionLeverageRequest): Promise<PositionResponse> {
    const { symbol, slot, leverage } = params;
    assertSlot(slot);
    assertLeverage(leverage);
    return this.call('PUT', `/trade/positions/${encodeURIComponent(symbol)}/${slot}/leverage`, { body: { leverage }, auth: true });
  }

  // ─── Market (authenticated on Flipster) ───────────────────────────

  /** GET /market/contract — one object when `symbol` is given, else an array. */
  getContractInfo(params: SymbolQuery = {}): Promise<ContractInfo | ContractInfo[]> {
    return this.call('GET', '/market/contract', { query: { ...params }, auth: true });
  }

  /** Contract spec for one symbol, normalising object/array responses. */
  async getContractBySymbol(symbol: string): Promise<ContractInfo> {
    const res = await this.getContractInfo({ symbol });
    const found = Array.isArray(res) ? res.find((c) => c.symbol === symbol) : res;
    if (!found) throw new ActionableError(`Contract not found: ${symbol}`, '2oolkit flipster market contracts');
    return found;
  }

  /** GET /market/ticker — one object when `symbol` is given, else an array. */
  getTicker(params: SymbolQuery = {}): Promise<Ticker | Ticker[]> {
    return this.call('GET', '/market/ticker', { query: { ...params }, auth: true });
  }

  /** GET /market/funding-info — one object when `symbol` is given, else an array. */
  getFundingInfo(params: SymbolQuery = {}): Promise<FundingInfo | FundingInfo[]> {
    return this.call('GET', '/market/funding-info', { query: { ...params }, auth: true });
  }

  /** GET /market/kline — startTime/endTime are nanosecond strings; limit 100–1000. */
  getKline(params: GetKlineRequest): Promise<KlineRow[]> {
    if (params.limit !== undefined && (params.limit < KLINE_LIMIT_MIN || params.limit > KLINE_LIMIT_MAX)) {
      throw new ActionableError(`kline limit must be between ${KLINE_LIMIT_MIN} and ${KLINE_LIMIT_MAX}`);
    }
    return this.call('GET', '/market/kline', {
      query: {
        symbol: params.symbol,
        interval: params.interval,
        startTime: params.startTime,
        endTime: params.endTime,
        limit: params.limit,
      },
      auth: true,
    });
  }

  /** GET /market/orderbook */
  getOrderbook(params: GetOrderbookRequest): Promise<Orderbook> {
    return this.call('GET', '/market/orderbook', { query: { symbol: params.symbol, limit: params.limit }, auth: true });
  }

  /** GET /market/fee-rate — fee tiers (level, required 30d volume / asset balance, feeRate). */
  getFeeRate(): Promise<FeeRateLevel[]> {
    return this.call('GET', '/market/fee-rate', { auth: true });
  }

  // ─── Account ──────────────────────────────────────────────────────

  /** GET /account — summary. ⚠ totalMarginBalance / availableBalance are unreliable; see getAccountEquity(). */
  getAccountInfo(): Promise<AccountInfo> {
    return this.call('GET', '/account', { auth: true });
  }

  /** GET /account/margin — per-currency margin rows (production returns a bare array, docs say `{ margins }`). */
  getMarginInfo(params: { currency?: string } = {}): Promise<GetMarginInfoResponse> {
    return this.call('GET', '/account/margin', { query: { ...params }, auth: true });
  }

  /** GET /account/balance — per-asset balance / available / max withdrawable. */
  getBalance(params: { asset?: string } = {}): Promise<AssetBalance[]> {
    return this.call('GET', '/account/balance', { query: { ...params }, auth: true });
  }

  /** GET /account/position — open positions (every slot). */
  getPositions(params: SymbolQuery = {}): Promise<Position[]> {
    return this.call('GET', '/account/position', { query: { ...params }, auth: true });
  }

  /** PUT /account/trade-mode — ONE_WAY | MULTIPLE_POSITIONS (rejected with RemainingPositionsExist while positions are open). */
  setTradeMode(params: { tradeMode: TradeMode }): Promise<SetTradeModeResponse> {
    return this.call('PUT', '/account/trade-mode', { body: { tradeMode: params.tradeMode }, auth: true });
  }

  /**
   * Composite: total account value with the two-formula max (see computeAccountEquity).
   * Reads /account and /account/margin in parallel, plus /account/position when isolated margin is reserved.
   */
  async getAccountEquity(): Promise<AccountEquity & { raw: { account: AccountInfo | null; margins: GetMarginInfoResponse | null } }> {
    const [acc, mg] = await Promise.allSettled([this.getAccountInfo(), this.getMarginInfo()]);
    const account = acc.status === 'fulfilled' ? acc.value : null;
    const margins = mg.status === 'fulfilled' ? mg.value : null;
    let positions: Position[] | null = [];
    // Isolated uPnL is only needed (and only fetched) when isolated margin is reserved.
    if (marginRows(margins).some((r) => isPositive(r.reservedForIsolatedMargin))) {
      try {
        positions = await this.getPositions();
      } catch {
        positions = null;
      }
    }
    const equity = computeAccountEquity(account, margins, positions);
    if (!equity) {
      const reasons = [acc, mg].filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => (r.reason as Error).message);
      throw new ExchangeError(
        FLIPSTER_ID,
        undefined,
        `neither /account nor /account/margin produced a usable total${reasons.length ? `: ${reasons.join('; ')}` : ''}`,
      );
    }
    return { ...equity, raw: { account, margins } };
  }

  // ─── Affiliate (registered affiliates only; others get UserNotKol) ─

  /** GET /affiliate/user-info — uid, own referral code, sign-up code. Works for any user. */
  getAffiliateUserInfo(): Promise<AffiliateUserInfo> {
    return this.call('GET', '/affiliate/user-info', { auth: true });
  }

  /** GET /affiliate/referee-info — offset pagination (count 1–100, page 1-indexed). */
  getRefereeInfo(params: RefereeInfoQuery): Promise<RefereeInfoResponse> {
    if (!Number.isInteger(params.count) || params.count < 1 || params.count > 100) {
      throw new ActionableError('count must be an integer between 1 and 100');
    }
    if (params.page !== undefined && (!Number.isInteger(params.page) || params.page < 1)) {
      throw new ActionableError('page must be an integer ≥ 1 (1-indexed)');
    }
    return this.call('GET', '/affiliate/referee-info', { query: { ...params }, auth: true });
  }

  /** GET /affiliate/overview-referral-history — JSON, ≤ 25 days per page, cursor `lastDate`. */
  getRefereeHistory(params: RefereeHistoryPageQuery = {}): Promise<RefereeHistoryResponse> {
    return this.call('GET', '/affiliate/overview-referral-history', { query: { ...params }, auth: true });
  }

  /** GET /affiliate/overview-referral-history-csv — raw CSV text. */
  downloadRefereeHistory(params: RefereeHistoryQuery = {}): Promise<string> {
    return this.call<string>('GET', '/affiliate/overview-referral-history-csv', {
      query: { ...params },
      auth: true,
      accept: 'text/csv',
      text: true,
    });
  }

  // ─── Helpers (also exported as functions from utils.ts) ───────────

  convertMinutesToInterval(minutes: number): KlineInterval {
    return convertMinutesToInterval(minutes);
  }

  getPriceDigitFromTickSize(tickSize: string): number {
    return getPriceDigitFromTickSize(tickSize);
  }

  getAmountDigitFromUnitOrderQty(unitOrderQty: string): number {
    return getAmountDigitFromUnitOrderQty(unitOrderQty);
  }

  // ─── Escape hatch ─────────────────────────────────────────────────

  /**
   * Call any endpoint. `path` may include or omit the `/api/v1` prefix. GET params go to the query
   * string; other methods send them as the JSON body (Flipster's DELETE takes a body too).
   */
  rawRequest<T = unknown>(method: HttpMethod, path: string, params: Record<string, unknown> = {}, auth = false): Promise<T> {
    const p = normalizePath(path);
    if (method === 'GET') return this.call<T>(method, p, { query: params, auth });
    return this.call<T>(method, p, { body: Object.keys(params).length ? params : undefined, auth });
  }

  // ─── Transport ────────────────────────────────────────────────────

  /** Build the exact request (signed path, body bytes, headers). Exposed for tests and previews. */
  prepare(method: HttpMethod, path: string, opts: CallOptions = {}): PreparedRequest {
    const qs = buildSortedQuery(opts.query);
    const pathWithQuery = `${FLIPSTER_BASE_PATH}${path}${qs ? `?${qs}` : ''}`;
    const body = opts.body !== undefined ? JSON.stringify(stripUndefined(opts.body)) : '';
    const headers: Record<string, string> = { Accept: opts.accept ?? 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (opts.auth) Object.assign(headers, this.authHeaders(method, pathWithQuery, body));
    return { method, url: `${this.baseUrl}${pathWithQuery}`, pathWithQuery, body, headers };
  }

  private authHeaders(method: string, pathWithQuery: string, body: string): FlipsterAuthHeaders {
    const { apiKey, secretKey } = this.creds;
    if (!apiKey || !secretKey) {
      throw new ActionableError(
        'flipster: apiKey and secretKey are required (Flipster authenticates market data and streams too)',
        '2oolkit config set flipster apiKey  /  2oolkit config set flipster secretKey',
      );
    }
    return flipsterAuthHeaders(apiKey, secretKey, method, pathWithQuery, body, {
      nowMs: this.now() + this.timeOffsetMs,
      expiresOffsetSec: this.expiresOffsetSec,
    });
  }

  private async call<T>(method: HttpMethod, path: string, opts: CallOptions = {}): Promise<T> {
    const req = this.prepare(method, path, opts);
    try {
      const res = await requestRaw<T>(req.url, {
        method,
        headers: req.headers,
        body: req.body || undefined,
        timeoutMs: this.timeoutMs,
        responseType: opts.text ? 'text' : 'json',
      });
      this.lastRateLimit = parseRateLimit(res.headers) ?? this.lastRateLimit;
      return res.data;
    } catch (err) {
      if (err instanceof HttpError) {
        this.lastRateLimit = parseRateLimit(err.headers) ?? this.lastRateLimit;
        const where = `${method} ${FLIPSTER_BASE_PATH}${path}`;
        const e = parseFlipsterError(typeof err.body === 'string' ? tryJson(err.body) : err.body) ?? headerError(err.headers);
        if (e) {
          const retryAfter = retryAfterSeconds(err.headers);
          const detail = e.message && e.message !== e.type ? `${e.message} ` : '';
          const retry = retryAfter !== undefined ? `, retry after ${retryAfter}s` : '';
          throw new FlipsterApiError(err.status, e.type, e.code, `${detail}(HTTP ${err.status} ${where}${retry})`, err.body, retryAfter, err.headers);
        }
        // The gateway answers 403 text/plain "Invalid Origin" for a method+path it does not route (live probe).
        if (err.status === 403 && typeof err.body === 'string' && err.body.trim() === 'Invalid Origin') {
          throw new ActionableError(
            `Flipster does not serve ${where} (HTTP 403 "Invalid Origin" — the gateway's answer for an unknown method or path)`,
            'check the method and path against https://api-docs.flipster.io',
          );
        }
      }
      throw err;
    }
  }
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Error type from the `x-prex-error-type` header when the body has none (observed on 401s alongside the body). */
function headerError(headers: Headers | undefined): { type: string; message: string; code?: number } | null {
  const t = headers?.get('x-prex-error-type');
  return t ? { type: t, message: t } : null;
}

// ─── Validation (client-side guards) ──────────────────────────────

function assertLeverage(leverage: number): void {
  if (!Number.isInteger(leverage) || leverage < LEVERAGE_MIN || leverage > LEVERAGE_MAX) {
    throw new ActionableError(`leverage must be an integer between ${LEVERAGE_MIN} and ${LEVERAGE_MAX}`);
  }
}

function assertSlot(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0) throw new ActionableError('slot must be a non-negative integer');
}

function assertSize(p: { quantity?: string; amount?: string }): void {
  if (p.quantity === undefined && p.amount === undefined) throw new ActionableError('Either quantity or amount is required');
  if (p.quantity !== undefined && p.amount !== undefined) throw new ActionableError('quantity and amount are mutually exclusive');
}

/** Place Order guards. Exported for tests. */
export function validatePlaceOrder(p: PlaceOrderRequest): void {
  assertSize(p);
  // Market orders are IOC internally; sending any timeInForce returns 400 (docs).
  if (p.type === 'MARKET' && p.timeInForce !== undefined) throw new ActionableError('timeInForce cannot be set on a MARKET order');
  // Spec: timeInForce is "Only applicable when orderType is LIMIT" (STOP_LIMIT rests as a limit, so it is let through).
  if (p.type === 'STOP_MARKET' && p.timeInForce !== undefined) throw new ActionableError('timeInForce only applies to LIMIT orders, not STOP_MARKET');
  if ((p.type === 'STOP_MARKET' || p.type === 'STOP_LIMIT') && p.price === undefined) {
    throw new ActionableError(`${p.type} needs price (the trigger price)`);
  }
  if (p.type === 'LIMIT' && p.price === undefined && p.priceMatchStrategy === undefined) {
    throw new ActionableError('LIMIT orders need price (or priceMatchStrategy)');
  }
  if (p.limitPrice !== undefined && p.type !== 'STOP_LIMIT') throw new ActionableError('limitPrice is only valid for STOP_LIMIT');
  if (p.type === 'STOP_LIMIT') {
    if (p.limitPrice === undefined && p.priceMatchStrategy === undefined) {
      throw new ActionableError('STOP_LIMIT needs limitPrice (or priceMatchStrategy)');
    }
    if (p.limitPrice !== undefined && p.priceMatchStrategy !== undefined) {
      throw new ActionableError('limitPrice and priceMatchStrategy are mutually exclusive');
    }
  }
}

/** Set TP/SL guards. Exported for tests. */
export function validateTpSl(p: SetTpSlRequest): void {
  for (const leg of ['TakeProfit', 'StopLoss'] as const) {
    const type = p[`new${leg}OrderType`];
    const limit = p[`new${leg}LimitPrice`];
    const pms = p[`new${leg}PriceMatchStrategy`];
    if (limit !== undefined && pms !== undefined) throw new ActionableError(`new${leg}LimitPrice and new${leg}PriceMatchStrategy are mutually exclusive`);
    if (type === 'LIMIT' && limit === undefined && pms === undefined) {
      throw new ActionableError(`new${leg}OrderType LIMIT needs new${leg}LimitPrice or new${leg}PriceMatchStrategy`);
    }
    if (type === 'MARKET' && (limit !== undefined || pms !== undefined)) {
      throw new ActionableError(`new${leg}LimitPrice / PriceMatchStrategy require new${leg}OrderType LIMIT`);
    }
  }
}

function isPositive(v: unknown): boolean {
  try {
    return new Decimal(v as Decimal.Value).gt(0);
  } catch {
    return false;
  }
}

/** '/api/v1/trade/order' | 'api/v1/trade/order' | '/trade/order' → '/trade/order'. */
export function normalizePath(path: string): string {
  let p = path.startsWith('/') ? path : `/${path}`;
  if (p.startsWith(FLIPSTER_BASE_PATH + '/')) p = p.slice(FLIPSTER_BASE_PATH.length);
  return p;
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}

