import { buildQuery, HttpError, requestRaw, type HttpMethod, type QueryParams } from '../../core/http';
import { OKX_ERROR, OKX_REST_URL, OKX_WS_URLS, type OkxEnv } from './constants';
import { OkxApiError, toOkxApiError } from './errors';
import { okxAuthHeaders, okxTimestamp, okxWsLoginArgs } from './signing';
import type {
  OkxAccountConfig,
  OkxAlgoListParams,
  OkxAmendAlgoRequest,
  OkxAmendOrderRequest,
  OkxBalance,
  OkxBar,
  OkxBillsParams,
  OkxCancelAlgoRequest,
  OkxCancelOrderRequest,
  OkxCandle,
  OkxCandleParams,
  OkxClosePositionRequest,
  OkxCreateQuoteRequest,
  OkxCreateRfqRequest,
  OkxDcaOrderRequest,
  OkxFill,
  OkxFillsParams,
  OkxFundingRate,
  OkxGridOrderRequest,
  OkxInstType,
  OkxInstrument,
  OkxLeverageInfo,
  OkxMaxSize,
  OkxMgnMode,
  OkxMovePositionsRequest,
  OkxOrder,
  OkxOrderAck,
  OkxOrderBook,
  OkxOrderListParams,
  OkxParams,
  OkxPlaceAlgoOrderRequest,
  OkxPlaceOrderRequest,
  OkxPosMode,
  OkxPosSide,
  OkxPosition,
  OkxPositionTier,
  OkxRecurringBuyRequest,
  OkxSetLeverageRequest,
  OkxSide,
  OkxSignalBotRequest,
  OkxSpreadAmendRequest,
  OkxSpreadOrderRequest,
  OkxSubAccountTransferRequest,
  OkxTdMode,
  OkxTicker,
  OkxTradeFee,
  OkxTransferRequest,
  OkxWithdrawalRequest,
  OkxWsArg,
  OkxWsMessage,
} from './types';
import * as units from './units';
import { hideFromInspection } from '../../core/inspect';

/**
 * OKX V5 REST client — spot, margin, perpetual/expiry futures, funding, sub-accounts.
 * Docs: https://www.okx.com/docs-v5/en/
 *
 * - Every endpoint method returns the envelope's `data` (usually an array) untouched.
 * - Envelope code ≠ "0" → OkxApiError (order endpoints lift data[].sCode/subCode). Batch endpoints that partially
 *   succeed (code "2") return their rows instead of throwing — inspect each row's sCode.
 * - Auth: OK-ACCESS-KEY/SIGN/TIMESTAMP/PASSPHRASE (see signing.ts). Demo trading adds `x-simulated-trading: 1`.
 * - A signed request rejected with 50102/50112 (clock skew) re-syncs with /public/time and retries once; such
 *   requests were refused before processing, so the retry cannot double-execute.
 * - No commander / console / process.env here — bots import this directly.
 */

export interface OkxCredentials {
  apiKey?: string;
  secretKey?: string;
  passphrase?: string;
}

export interface OkxClientOptions {
  /** live (default) or demo trading. */
  env?: OkxEnv;
  /** REST host override (e.g. https://www.okx.com, regional https://us.okx.com / https://eea.okx.com). */
  baseUrl?: string;
  /** WebSocket base override, e.g. wss://wseea.okx.com — `/ws/v5/{public|private|business}` is appended. */
  wsBaseUrl?: string;
  timeoutMs?: number;
  /** Server clock − local clock (ms), added to signature timestamps. syncServerTime() measures it. */
  timeOffsetMs?: number;
  /** Re-sync the clock and retry once on 50102/50112. Default true. */
  autoTimeSync?: boolean;
}

export interface OkxRequestOptions {
  /** Query params (GET) — undefined/null/'' are dropped. */
  params?: OkxParams | Record<string, unknown>;
  /** JSON body (POST) — object or array. undefined/null fields are dropped. */
  body?: unknown;
  /** Sign the request. */
  auth?: boolean;
  /** Extra headers, e.g. { expTime } for order placement/amendment. */
  headers?: Record<string, string>;
}

export interface OkxBuiltRequest {
  method: HttpMethod;
  url: string;
  /** Path + query exactly as signed. */
  requestPath: string;
  /** Body string exactly as signed ('' for GET). */
  body: string;
  headers: Record<string, string>;
}

/** Optional request-expiry header (ms epoch) for place/amend endpoints. */
export interface OkxExpTimeOption {
  expTime?: string | number;
}

const INSTRUMENT_CACHE_TTL_MS = 10 * 60_000;
const CLORDID_RE = /^[A-Za-z0-9]{1,32}$/;
const TAG_RE = /^[A-Za-z0-9]{1,16}$/;
const PX_REQUIRED = new Set(['limit', 'post_only', 'fok', 'ioc', 'mmp', 'mmp_and_post_only']);

/** GET query: insertion order, drop undefined/null/'' (signed and sent byte-identically). */
export function okxQueryString(params?: Record<string, unknown>): string {
  if (!params) return '';
  const clean: QueryParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    clean[k] = Array.isArray(v) ? (v as Array<string | number | boolean>) : (v as string | number | boolean);
  }
  return buildQuery(clean);
}

/** POST body: drop undefined/null keys (top level and inside array elements); '' is kept (meaningful for some endpoints). */
export function okxBodyString(body: unknown): string {
  if (body === undefined || body === null) return '{}';
  const strip = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(strip);
    if (o && typeof o === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (v === undefined || v === null) continue;
        out[k] = Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? strip(v) : v;
      }
      return out;
    }
    return o;
  };
  return JSON.stringify(strip(body));
}

export class OkxClient {
  readonly env: OkxEnv;
  readonly baseUrl: string;
  /** Server − local clock offset (ms) applied to signatures. */
  timeOffsetMs: number;
  private readonly wsBaseUrl?: string;
  private readonly timeoutMs?: number;
  private readonly autoTimeSync: boolean;
  private readonly instrumentCache = new Map<string, { info: OkxInstrument; at: number }>();

  constructor(
    private readonly creds: OkxCredentials = {},
    opts: OkxClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'live';
    this.baseUrl = (opts.baseUrl ?? OKX_REST_URL).replace(/\/+$/, '');
    this.wsBaseUrl = opts.wsBaseUrl?.replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs;
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
    this.autoTimeSync = opts.autoTimeSync ?? true;
  }

  get hasCredentials(): boolean {
    return !!(this.creds.apiKey && this.creds.secretKey && this.creds.passphrase);
  }

  getApiKey(): string {
    return this.creds.apiKey ?? '';
  }

  /** WebSocket URL for an endpoint kind (demo → wspap host). */
  wsUrl(kind: 'public' | 'private' | 'business'): string {
    if (this.wsBaseUrl) return `${this.wsBaseUrl}/ws/v5/${kind}`;
    return OKX_WS_URLS[this.env][kind];
  }

  // ═══ Transport ═══════════════════════════════════════════════════════

  /** Build (and sign) a request without sending it. Exposed for tests and dry-run previews. */
  buildRequest(method: HttpMethod, path: string, opts: OkxRequestOptions = {}, timestamp?: string): OkxBuiltRequest {
    const qs = okxQueryString(opts.params as Record<string, unknown> | undefined);
    const requestPath = `${path}${qs ? `?${qs}` : ''}`;
    const body = method === 'GET' || method === 'DELETE' ? '' : okxBodyString(opts.body);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...opts.headers };
    if (this.env === 'demo') headers['x-simulated-trading'] = '1';
    if (opts.auth) {
      const { apiKey, secretKey, passphrase } = this.creds;
      if (!apiKey) throw new Error('OKX API key not set');
      if (!secretKey) throw new Error('OKX secret key not set');
      if (!passphrase) throw new Error('OKX passphrase not set');
      Object.assign(
        headers,
        okxAuthHeaders({ apiKey, secretKey, passphrase }, method, requestPath, body, timestamp ?? okxTimestamp(this.timeOffsetMs)),
      );
    }
    return { method, url: `${this.baseUrl}${requestPath}`, requestPath, body, headers };
  }

  /**
   * Send one request and return the envelope's `data`. Generic escape hatch (used by `raw`): any documented
   * endpoint can be reached with the right method/path/params.
   */
  async request<T = unknown>(method: HttpMethod, path: string, opts: OkxRequestOptions = {}): Promise<T> {
    try {
      return await this.send<T>(method, path, opts);
    } catch (err) {
      if (opts.auth && this.autoTimeSync && err instanceof OkxApiError && err.isTimestampError()) {
        await this.syncServerTime();
        return this.send<T>(method, path, opts);
      }
      throw err;
    }
  }

  private async send<T>(method: HttpMethod, path: string, opts: OkxRequestOptions): Promise<T> {
    const req = this.buildRequest(method, path, opts);
    let data: unknown;
    try {
      const res = await requestRaw(req.url, {
        method,
        headers: req.headers,
        body: method === 'GET' || method === 'DELETE' ? undefined : req.body,
        timeoutMs: this.timeoutMs,
      });
      data = res.data;
    } catch (err) {
      // 4xx/5xx with an OKX body (401 auth, 400 params, 429 rate limit …) → OkxApiError carrying the HTTP status
      if (err instanceof HttpError && err.body && typeof err.body === 'object' && 'code' in (err.body as object)) {
        throw toOkxApiError(err.body as { code?: unknown; msg?: unknown; data?: unknown }, path, err.status);
      }
      throw err;
    }
    const env = data as { code?: unknown; msg?: unknown; data?: unknown } | null;
    if (!env || typeof env !== 'object' || !('code' in env)) return data as T; // non-envelope payload
    const code = String(env.code);
    if (code === '0') return env.data as T;
    // batch endpoints: partial success → return every row (each carries its own sCode)
    if (code === String(OKX_ERROR.PARTIAL_SUCCESS) && Array.isArray(env.data)) return env.data as T;
    throw toOkxApiError(env, path, 200);
  }

  private pub<T>(path: string, params?: object): Promise<T> {
    return this.request<T>('GET', path, { params: params as OkxParams });
  }

  private get<T>(path: string, params?: object): Promise<T> {
    return this.request<T>('GET', path, { params: params as OkxParams, auth: true });
  }

  private post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>('POST', path, { body: body ?? {}, auth: true, headers });
  }

  private expHeaders(opts?: OkxExpTimeOption): Record<string, string> | undefined {
    return opts?.expTime !== undefined ? { expTime: String(opts.expTime) } : undefined;
  }

  /** Measure server − local clock and apply it to signatures. Returns the offset (ms). */
  async syncServerTime(): Promise<number> {
    const before = Date.now();
    const serverMs = await this.getServerTime();
    const after = Date.now();
    this.timeOffsetMs = serverMs - Math.round((before + after) / 2);
    return this.timeOffsetMs;
  }

  // ═══ Market data (public) ════════════════════════════════════════════

  /** GET /api/v5/market/tickers */
  getTickers(params: { instType: OkxInstType; instFamily?: string }) {
    return this.pub<OkxTicker[]>('/api/v5/market/tickers', params);
  }

  /** GET /api/v5/market/ticker */
  getTicker(params: { instId: string }) {
    return this.pub<OkxTicker[]>('/api/v5/market/ticker', params);
  }

  /** GET /api/v5/market/books — sz = depth per side (max 400, default 1). */
  getOrderBook(params: { instId: string; sz?: number }) {
    return this.pub<OkxOrderBook[]>('/api/v5/market/books', params);
  }

  /** GET /api/v5/market/books-rpi — organic + RPI depth; level = [px, totalQty, nonRpiQty, count]. */
  getRpiOrderBook(params: { instId: string; sz?: number }) {
    return this.pub<OkxOrderBook[]>('/api/v5/market/books-rpi', params);
  }

  /** GET /api/v5/market/books-full — up to 5000 levels per side. */
  getFullOrderBook(params: { instId: string; sz?: number }) {
    return this.pub<OkxOrderBook[]>('/api/v5/market/books-full', params);
  }

  /** GET /api/v5/market/candles — recent bars (max 300 per request), newest first. */
  async getCandles(params: OkxCandleParams) {
    if (params.limit !== undefined && (params.limit < 1 || params.limit > 300)) throw new Error('candles limit must be between 1 and 300');
    return this.pub<OkxCandle[]>('/api/v5/market/candles', params);
  }

  /** GET /api/v5/market/history-candles — years of history (max 300 per request), newest first. */
  async getHistoryCandles(params: OkxCandleParams) {
    if (params.limit !== undefined && (params.limit < 1 || params.limit > 300)) throw new Error('history-candles limit must be between 1 and 300');
    return this.pub<OkxCandle[]>('/api/v5/market/history-candles', params);
  }

  /**
   * The latest `count` candles (newest first, the forming bar included) — pages backwards with `after`,
   * switching to history-candles once /market/candles (recent ~1,440 bars) runs dry. Returns fewer when the
   * instrument has less history.
   */
  async getRecentCandles(instId: string, bar: OkxBar, count: number): Promise<OkxCandle[]> {
    if (!Number.isInteger(count) || count < 1) throw new Error(`Invalid candle count: ${count}`);
    const out: OkxCandle[] = [];
    let after: string | undefined;
    let useHistory = false;
    for (let page = 0; page < 1000 && out.length < count; page++) {
      const limit = Math.min(300, count - out.length);
      const rows = useHistory
        ? await this.getHistoryCandles({ instId, bar, after, limit })
        : await this.getCandles({ instId, bar, after, limit });
      const oldest = out.length > 0 ? Number(out[out.length - 1][0]) : Infinity;
      const fresh = (rows ?? []).filter((r) => Number(r[0]) < oldest);
      out.push(...fresh);
      if (fresh.length === 0) {
        if (useHistory || out.length === 0) break;
        useHistory = true;
      }
      if (out.length > 0) after = out[out.length - 1][0];
    }
    return out.slice(0, count);
  }

  /** GET /api/v5/market/trades — latest trades (max 500). */
  getTrades(params: { instId: string; limit?: number }) {
    return this.pub<Record<string, string>[]>('/api/v5/market/trades', params);
  }

  /** GET /api/v5/market/history-trades — last 3 months; type 1 = paginate by tradeId (default), 2 = by ts. */
  getHistoryTrades(params: { instId: string; type?: '1' | '2'; after?: string; before?: string; limit?: number }) {
    return this.pub<Record<string, string>[]>('/api/v5/market/history-trades', params);
  }

  /** GET /api/v5/market/option/instrument-family-trades */
  getOptionFamilyTrades(params: { instFamily: string }) {
    return this.pub<unknown[]>('/api/v5/market/option/instrument-family-trades', params);
  }

  /** GET /api/v5/public/option-trades */
  getOptionTrades(params: { instId?: string; instFamily?: string; optType?: 'C' | 'P' }) {
    return this.pub<unknown[]>('/api/v5/public/option-trades', params);
  }

  /** GET /api/v5/market/platform-24-volume */
  getPlatform24Volume() {
    return this.pub<unknown[]>('/api/v5/market/platform-24-volume');
  }

  /** GET /api/v5/market/call-auction-details */
  getCallAuctionDetails(params: { instId: string }) {
    return this.pub<unknown[]>('/api/v5/market/call-auction-details', params);
  }

  /** GET /api/v5/market/index-tickers — quoteCcy or instId (index, e.g. BTC-USD) required. */
  getIndexTickers(params: { quoteCcy?: string; instId?: string }) {
    return this.pub<unknown[]>('/api/v5/market/index-tickers', params);
  }

  /** GET /api/v5/market/index-candles (max 100). */
  getIndexCandles(params: OkxCandleParams) {
    return this.pub<OkxCandle[]>('/api/v5/market/index-candles', params);
  }

  /** GET /api/v5/market/history-index-candles (max 100). */
  getHistoryIndexCandles(params: OkxCandleParams) {
    return this.pub<OkxCandle[]>('/api/v5/market/history-index-candles', params);
  }

  /** GET /api/v5/market/mark-price-candles (max 100). */
  getMarkPriceCandles(params: OkxCandleParams) {
    return this.pub<OkxCandle[]>('/api/v5/market/mark-price-candles', params);
  }

  /** GET /api/v5/market/history-mark-price-candles (max 100). */
  getHistoryMarkPriceCandles(params: OkxCandleParams) {
    return this.pub<OkxCandle[]>('/api/v5/market/history-mark-price-candles', params);
  }

  /** GET /api/v5/market/exchange-rate — USD/CNY average over 2 weeks. */
  getExchangeRate() {
    return this.pub<unknown[]>('/api/v5/market/exchange-rate');
  }

  /** GET /api/v5/market/index-components */
  getIndexComponents(params: { index: string }) {
    return this.pub<unknown>('/api/v5/market/index-components', params);
  }

  // ═══ Public data ════════════════════════════════════════════════════

  /** GET /api/v5/public/instruments — instFamily required for OPTION. Unknown instId → 51001. */
  getInstruments(params: { instType: OkxInstType; instFamily?: string; instId?: string; seriesId?: string }) {
    return this.pub<OkxInstrument[]>('/api/v5/public/instruments', params);
  }

  /** One instrument, or null when not listed (OKX answers 51001 rather than an empty list). */
  async findInstrument(instType: OkxInstType, instId: string): Promise<OkxInstrument | null> {
    const id = instId.toUpperCase();
    try {
      const rows = await this.getInstruments({ instType, instId: id });
      return rows?.find((r) => r.instId === id) ?? null;
    } catch (e) {
      if (e instanceof OkxApiError && e.code === OKX_ERROR.INSTRUMENT_NOT_EXIST) return null;
      throw e;
    }
  }

  /** One instrument; throws when not listed. */
  async getInstrument(instType: OkxInstType, instId: string): Promise<OkxInstrument> {
    const info = await this.findInstrument(instType, instId);
    if (!info) throw new Error(`Unknown OKX ${instType} instrument: ${instId}`);
    return info;
  }

  /** Instrument metadata cached for 10 minutes (tickSz/lotSz/ctVal lookups for order sizing). */
  async getInstrumentCached(instType: OkxInstType, instId: string): Promise<OkxInstrument> {
    const key = `${instType}:${instId.toUpperCase()}`;
    const hit = this.instrumentCache.get(key);
    if (hit && Date.now() - hit.at < INSTRUMENT_CACHE_TTL_MS) return hit.info;
    const info = await this.getInstrument(instType, instId);
    this.instrumentCache.set(key, { info, at: Date.now() });
    return info;
  }

  /** Throws (listing every problem) unless each instrument is listed and `live`. */
  async assertInstrumentsTradable(instType: OkxInstType, instIds: string[]): Promise<void> {
    const problems: string[] = [];
    for (const id of Array.from(new Set(instIds.map((s) => s.toUpperCase())))) {
      const info = await this.findInstrument(instType, id);
      if (!info) problems.push(`${id}: not listed`);
      else if (info.state !== 'live') problems.push(`${id}: state ${info.state}`);
    }
    if (problems.length > 0) throw new Error(`Untradable OKX ${instType} instruments — ${problems.join(', ')}`);
  }

  /** GET /api/v5/public/estimated-price (FUTURES/OPTION, within 1h of delivery). */
  getEstimatedPrice(params: { instId: string }) {
    return this.pub<unknown[]>('/api/v5/public/estimated-price', params);
  }

  /** GET /api/v5/public/delivery-exercise-history */
  getDeliveryExerciseHistory(params: { instType: 'FUTURES' | 'OPTION'; instFamily: string; after?: string; before?: string; limit?: number }) {
    return this.pub<unknown[]>('/api/v5/public/delivery-exercise-history', params);
  }

  /** GET /api/v5/public/estimated-settlement-info (FUTURES). */
  getEstimatedSettlementInfo(params: { instId: string }) {
    return this.pub<unknown[]>('/api/v5/public/estimated-settlement-info', params);
  }

  /** GET /api/v5/public/settlement-history */
  getSettlementHistory(params: { instFamily: string; after?: string; before?: string; limit?: number }) {
    return this.pub<unknown[]>('/api/v5/public/settlement-history', params);
  }

  /** GET /api/v5/public/funding-rate — instId or `ANY` (every perpetual). */
  getFundingRate(params: { instId: string }) {
    return this.pub<OkxFundingRate[]>('/api/v5/public/funding-rate', params);
  }

  /** GET /api/v5/public/funding-rate-history (max 400). */
  getFundingRateHistory(params: { instId: string; before?: string; after?: string; limit?: number }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/funding-rate-history', params);
  }

  /** GET /api/v5/public/open-interest */
  getOpenInterest(params: { instType: OkxInstType; instFamily?: string; instId?: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/open-interest', params);
  }

  /** GET /api/v5/public/price-limit — highest buy / lowest sell price. */
  getPriceLimit(params: { instId: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/price-limit', params);
  }

  /** GET /api/v5/public/opt-summary */
  getOptionSummary(params: { instFamily: string; expTime?: string }) {
    return this.pub<unknown[]>('/api/v5/public/opt-summary', params);
  }

  /** GET /api/v5/public/discount-rate-interest-free-quota */
  getDiscountRateInterestFreeQuota(params: { ccy?: string } = {}) {
    return this.pub<unknown[]>('/api/v5/public/discount-rate-interest-free-quota', params);
  }

  /** GET /api/v5/public/time */
  getSystemTime() {
    return this.pub<{ ts: string }[]>('/api/v5/public/time');
  }

  /** Server time in ms. */
  async getServerTime(): Promise<number> {
    const rows = await this.getSystemTime();
    const ms = Number(rows?.[0]?.ts);
    if (!Number.isFinite(ms) || ms <= 0) throw new Error(`Invalid OKX server time: ${rows?.[0]?.ts}`);
    return ms;
  }

  /** GET /api/v5/public/mark-price */
  getMarkPrice(params: { instType: OkxInstType; instFamily?: string; instId?: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/mark-price', params);
  }

  /** GET /api/v5/public/position-tiers — instFamily required for SWAP/FUTURES/OPTION. */
  getPositionTiers(params: { instType: OkxInstType; tdMode: OkxMgnMode; instFamily?: string; instId?: string; ccy?: string; tier?: string }) {
    return this.pub<OkxPositionTier[]>('/api/v5/public/position-tiers', params);
  }

  /** GET /api/v5/public/interest-rate-loan-quota */
  getInterestRateLoanQuota() {
    return this.pub<unknown[]>('/api/v5/public/interest-rate-loan-quota');
  }

  /** GET /api/v5/public/underlying */
  getUnderlying(params: { instType: 'SWAP' | 'FUTURES' | 'OPTION' }) {
    return this.pub<unknown[]>('/api/v5/public/underlying', params);
  }

  /** GET /api/v5/public/insurance-fund */
  getInsuranceFund(params: { instType: OkxInstType; type?: string; instFamily?: string; ccy?: string; before?: string; after?: string; limit?: number }) {
    return this.pub<unknown[]>('/api/v5/public/insurance-fund', params);
  }

  /** GET /api/v5/public/convert-contract-coin — type 1 coin→contracts (default), 2 contracts→coin. */
  convertContractCoin(params: { instId: string; sz: string; type?: '1' | '2'; px?: string; unit?: 'coin' | 'usds'; opType?: 'open' | 'close' }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/convert-contract-coin', params);
  }

  /** GET /api/v5/public/instrument-tick-bands (OPTION). */
  getInstrumentTickBands(params: { instType: 'OPTION' | 'EVENTS'; instFamily?: string }) {
    return this.pub<unknown[]>('/api/v5/public/instrument-tick-bands', params);
  }

  /** GET /api/v5/public/premium-history (SWAP, last 6 months). */
  getPremiumHistory(params: { instId: string; after?: string; before?: string; limit?: number }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/premium-history', params);
  }

  /** GET /api/v5/public/economic-calendar — requires authentication. */
  getEconomicCalendar(params: { region?: string; importance?: '1' | '2' | '3'; before?: string; after?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/public/economic-calendar', params);
  }

  /** GET /api/v5/public/market-data-history — download links for historical data files. */
  getMarketDataHistory(params: {
    module: string;
    instType: OkxInstType;
    dateAggrType: 'daily' | 'monthly';
    begin: string | number;
    end: string | number;
    instIdList?: string;
    instFamilyList?: string;
  }) {
    return this.pub<unknown[]>('/api/v5/public/market-data-history', params);
  }

  /** GET /api/v5/public/delta-hedge-currencies */
  getDeltaHedgeCurrencies(params: { ccy?: string } = {}) {
    return this.pub<unknown[]>('/api/v5/public/delta-hedge-currencies', params);
  }

  /** GET /api/v5/public/corporate-actions (equity perpetuals). */
  getCorporateActions(params: { ticker?: string; instId?: string; limit?: number; after?: string; before?: string } = {}) {
    return this.pub<unknown[]>('/api/v5/public/corporate-actions', params);
  }

  /** GET /api/v5/public/event-contract/series — event contract series (all when seriesId is omitted). */
  getEventContractSeries(params: { seriesId?: string } = {}) {
    return this.pub<unknown[]>('/api/v5/public/event-contract/series', params);
  }

  /** GET /api/v5/public/event-contract/events — events of a series; state preopen | live | settling | expired. */
  getEventContractEvents(params: { seriesId: string; eventId?: string; state?: string; limit?: number; before?: string; after?: string }) {
    return this.pub<unknown[]>('/api/v5/public/event-contract/events', params);
  }

  /** GET /api/v5/public/event-contract/markets — tradable markets (instIds) of a series/event. */
  getEventContractMarkets(params: { seriesId: string; eventId?: string; instId?: string; state?: string; limit?: number; before?: string; after?: string }) {
    return this.pub<unknown[]>('/api/v5/public/event-contract/markets', params);
  }

  // ═══ Trading statistics (public, /rubik) ════════════════════════════

  /** GET /api/v5/rubik/stat/trading-data/support-coin */
  getSupportCoin() {
    return this.pub<unknown>('/api/v5/rubik/stat/trading-data/support-coin');
  }

  /** GET /api/v5/rubik/stat/contracts/open-interest-history */
  getContractOpenInterestHistory(params: RubikInstParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/open-interest-history', params);
  }

  /** GET /api/v5/rubik/stat/taker-volume */
  getTakerVolume(params: { ccy: string; instType: 'SPOT' | 'CONTRACTS'; begin?: string | number; end?: string | number; period?: string }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/taker-volume', params);
  }

  /** GET /api/v5/rubik/stat/taker-volume-contract — unit 0 coin, 1 contracts (default), 2 USD. */
  getContractTakerVolume(params: RubikInstParams & { unit?: '0' | '1' | '2' }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/taker-volume-contract', params);
  }

  /** GET /api/v5/rubik/stat/margin/loan-ratio */
  getMarginLoanRatio(params: RubikCcyParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/margin/loan-ratio', params);
  }

  /** GET /api/v5/rubik/stat/contracts/long-short-account-ratio-contract-top-trader */
  getTopTraderLongShortAccountRatio(params: RubikInstParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/long-short-account-ratio-contract-top-trader', params);
  }

  /** GET /api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader */
  getTopTraderLongShortPositionRatio(params: RubikInstParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader', params);
  }

  /** GET /api/v5/rubik/stat/contracts/long-short-account-ratio-contract */
  getContractLongShortAccountRatio(params: RubikInstParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/long-short-account-ratio-contract', params);
  }

  /** GET /api/v5/rubik/stat/contracts/long-short-account-ratio */
  getLongShortAccountRatio(params: RubikCcyParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/long-short-account-ratio', params);
  }

  /** GET /api/v5/rubik/stat/contracts/open-interest-volume */
  getContractsOpenInterestVolume(params: RubikCcyParams) {
    return this.pub<string[][]>('/api/v5/rubik/stat/contracts/open-interest-volume', params);
  }

  /** GET /api/v5/rubik/stat/option/open-interest-volume */
  getOptionOpenInterestVolume(params: { ccy: string; period?: string }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/option/open-interest-volume', params);
  }

  /** GET /api/v5/rubik/stat/option/open-interest-volume-ratio */
  getOptionPutCallRatio(params: { ccy: string; period?: string }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/option/open-interest-volume-ratio', params);
  }

  /** GET /api/v5/rubik/stat/option/open-interest-volume-expiry */
  getOptionOpenInterestVolumeExpiry(params: { ccy: string; period?: string }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/option/open-interest-volume-expiry', params);
  }

  /** GET /api/v5/rubik/stat/option/open-interest-volume-strike — expTime YYYYMMdd. */
  getOptionOpenInterestVolumeStrike(params: { ccy: string; expTime: string; period?: string }) {
    return this.pub<string[][]>('/api/v5/rubik/stat/option/open-interest-volume-strike', params);
  }

  /** GET /api/v5/rubik/stat/option/taker-block-volume */
  getOptionTakerBlockVolume(params: { ccy: string; period?: string }) {
    return this.pub<string[]>('/api/v5/rubik/stat/option/taker-block-volume', params);
  }

  // ═══ System / announcements (public) ════════════════════════════════

  /** GET /api/v5/system/status — default: scheduled, ongoing, pre_open. */
  getSystemStatus(params: { state?: string } = {}) {
    return this.pub<unknown[]>('/api/v5/system/status', params);
  }

  /** GET /api/v5/support/announcements — sent unauthenticated (IP-based); 20 per page. */
  getAnnouncements(params: { annType?: string; page?: number } = {}, locale?: string) {
    return this.request<unknown[]>('GET', '/api/v5/support/announcements', {
      params,
      headers: locale ? { 'Accept-Language': locale } : undefined,
    });
  }

  /** GET /api/v5/support/announcement-types */
  getAnnouncementTypes() {
    return this.pub<unknown[]>('/api/v5/support/announcement-types');
  }

  // ═══ Trading account (private) ══════════════════════════════════════

  /** GET /api/v5/account/instruments — instruments this account can trade. */
  getAccountInstruments(params: { instType: OkxInstType; instFamily?: string; instId?: string; seriesId?: string }) {
    return this.get<OkxInstrument[]>('/api/v5/account/instruments', params);
  }

  /** GET /api/v5/account/balance — ccy: up to 20, comma separated. */
  getBalance(params: { ccy?: string } = {}) {
    return this.get<OkxBalance[]>('/api/v5/account/balance', params);
  }

  /** GET /api/v5/account/positions. A just-closed side can linger as pos "0" — filter by pos. */
  getPositions(params: { instType?: OkxInstType; instId?: string; posId?: string } = {}) {
    return this.get<OkxPosition[]>('/api/v5/account/positions', params);
  }

  /** GET /api/v5/account/positions-history (3 months). */
  getPositionsHistory(
    params: { instType?: OkxInstType; instId?: string; mgnMode?: OkxMgnMode; type?: string; posId?: string; after?: string; before?: string; limit?: number } = {},
  ) {
    return this.get<Record<string, string>[]>('/api/v5/account/positions-history', params);
  }

  /** GET /api/v5/account/account-position-risk */
  getAccountPositionRisk(params: { instType?: OkxInstType } = {}) {
    return this.get<unknown[]>('/api/v5/account/account-position-risk', params);
  }

  /** GET /api/v5/account/bills — last 7 days. */
  getBills(params: OkxBillsParams = {}) {
    return this.get<Record<string, string>[]>('/api/v5/account/bills', params);
  }

  /** GET /api/v5/account/bills-archive — last 3 months. */
  getBillsArchive(params: OkxBillsParams = {}) {
    return this.get<Record<string, string>[]>('/api/v5/account/bills-archive', params);
  }

  /** POST /api/v5/account/bills-history-archive — request a quarterly bill file (since 2021). */
  applyBillsHistoryArchive(params: { year: string; quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4'; type?: string }) {
    return this.post<unknown[]>('/api/v5/account/bills-history-archive', params);
  }

  /** GET /api/v5/account/bills-history-archive — download link of a requested bill file. */
  getBillsHistoryArchive(params: { year: string; quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4'; type?: string }) {
    return this.get<unknown[]>('/api/v5/account/bills-history-archive', params);
  }

  /** GET /api/v5/account/subtypes — bill type/subtype catalogue. */
  getBillTypes(params: { type?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/subtypes', params);
  }

  /** GET /api/v5/account/config — account mode, position mode, key permissions and bound IPs. */
  getAccountConfig() {
    return this.get<OkxAccountConfig[]>('/api/v5/account/config');
  }

  /** POST /api/v5/account/set-position-mode — account-wide; refused (59000) while any position/order is open. */
  setPositionMode(params: { posMode: OkxPosMode }) {
    return this.post<{ posMode: string }[]>('/api/v5/account/set-position-mode', params);
  }

  /** POST /api/v5/account/set-leverage — posSide only for isolated in long_short_mode. */
  setLeverage(params: OkxSetLeverageRequest) {
    return this.post<OkxLeverageInfo[]>('/api/v5/account/set-leverage', params);
  }

  /** GET /api/v5/account/max-size — max buy/sell in the instrument's sz unit (contracts for derivatives). */
  getMaxSize(params: { instId: string; tdMode: OkxTdMode; ccy?: string; px?: string; leverage?: string; tradeQuoteCcy?: string; outcome?: string }) {
    return this.get<OkxMaxSize[]>('/api/v5/account/max-size', params);
  }

  /** GET /api/v5/account/max-avail-size */
  getMaxAvailSize(params: { instId: string; tdMode: OkxTdMode; ccy?: string; reduceOnly?: boolean; px?: string; tradeQuoteCcy?: string }) {
    return this.get<Record<string, string>[]>('/api/v5/account/max-avail-size', params);
  }

  /** POST /api/v5/account/position/margin-balance — add/reduce isolated margin. */
  adjustPositionMargin(params: { instId: string; posSide: OkxPosSide; type: 'add' | 'reduce'; amt: string; ccy?: string }) {
    return this.post<Record<string, string>[]>('/api/v5/account/position/margin-balance', params);
  }

  /** GET /api/v5/account/leverage-info — cross long_short returns long and short rows with the same value. */
  getLeverage(params: { mgnMode: OkxMgnMode; instId?: string; ccy?: string }) {
    return this.get<OkxLeverageInfo[]>('/api/v5/account/leverage-info', params);
  }

  /** GET /api/v5/account/adjust-leverage-info — margin/liq-price estimate for a new leverage. */
  getAdjustLeverageInfo(params: { instType: OkxInstType; mgnMode: OkxMgnMode; lever: string; instId?: string; ccy?: string; posSide?: OkxPosSide }) {
    return this.get<unknown[]>('/api/v5/account/adjust-leverage-info', params);
  }

  /** GET /api/v5/account/max-loan */
  getMaxLoan(params: { mgnMode: OkxMgnMode; instId?: string; ccy?: string; mgnCcy?: string; tradeQuoteCcy?: string }) {
    return this.get<unknown[]>('/api/v5/account/max-loan', params);
  }

  /** GET /api/v5/account/trade-fee — fee fractions, NEGATIVE = fee charged. Match instrument groupId in feeGroup. */
  getTradeFee(params: { instType: OkxInstType; instId?: string; instFamily?: string; groupId?: string }) {
    return this.get<OkxTradeFee[]>('/api/v5/account/trade-fee', params);
  }

  /** GET /api/v5/account/interest-accrued */
  getInterestAccrued(params: { type?: string; ccy?: string; instId?: string; mgnMode?: OkxMgnMode; after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/account/interest-accrued', params);
  }

  /** GET /api/v5/account/interest-rate */
  getInterestRate(params: { ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/interest-rate', params);
  }

  /** POST /api/v5/account/set-fee-type — 0 fee in received currency, 1 always quote (spot). */
  setFeeType(params: { feeType: '0' | '1' }) {
    return this.post<unknown[]>('/api/v5/account/set-fee-type', params);
  }

  /** POST /api/v5/account/set-greeks — PA (coin) | BS (USD). */
  setGreeks(params: { greeksType: 'PA' | 'BS' }) {
    return this.post<unknown[]>('/api/v5/account/set-greeks', params);
  }

  /** POST /api/v5/account/set-isolated-mode — isoMode auto_transfers_ccy | automatic, type MARGIN | CONTRACTS. */
  setIsolatedMode(params: { isoMode: string; type: 'MARGIN' | 'CONTRACTS' }) {
    return this.post<unknown[]>('/api/v5/account/set-isolated-mode', params);
  }

  /** GET /api/v5/account/max-withdrawal — max transferable from trading account. */
  getMaxWithdrawal(params: { ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/max-withdrawal', params);
  }

  /** GET /api/v5/account/risk-state (portfolio margin). */
  getRiskState() {
    return this.get<unknown[]>('/api/v5/account/risk-state');
  }

  /** GET /api/v5/account/interest-limits */
  getInterestLimits(params: { type?: string; ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/interest-limits', params);
  }

  /** POST /api/v5/account/spot-manual-borrow-repay (Spot mode with borrowing enabled). */
  spotManualBorrowRepay(params: { ccy: string; side: 'borrow' | 'repay'; amt: string }) {
    return this.post<unknown[]>('/api/v5/account/spot-manual-borrow-repay', params);
  }

  /** POST /api/v5/account/set-auto-repay */
  setAutoRepay(params: { autoRepay: boolean }) {
    return this.post<unknown[]>('/api/v5/account/set-auto-repay', params);
  }

  /** GET /api/v5/account/spot-borrow-repay-history */
  getSpotBorrowRepayHistory(params: { ccy?: string; type?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/account/spot-borrow-repay-history', params);
  }

  /** POST /api/v5/account/position-builder — margin simulation (does not change state). */
  positionBuilder(body: Record<string, unknown>) {
    return this.post<unknown[]>('/api/v5/account/position-builder', body);
  }

  /** POST /api/v5/account/position-builder-graph — MMR trend simulation (does not change state). */
  positionBuilderGraph(body: Record<string, unknown>) {
    return this.post<unknown[]>('/api/v5/account/position-builder-graph', body);
  }

  /** POST /api/v5/account/set-riskOffset-amt (portfolio margin). */
  setRiskOffsetAmount(params: { ccy: string; clSpotInUseAmt: string }) {
    return this.post<unknown[]>('/api/v5/account/set-riskOffset-amt', params);
  }

  /** GET /api/v5/account/greeks */
  getGreeks(params: { ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/greeks', params);
  }

  /** GET /api/v5/account/position-tiers — portfolio-margin position limitation. */
  getPmPositionLimitation(params: { instType: 'SWAP' | 'FUTURES' | 'OPTION'; instFamily: string }) {
    return this.get<unknown[]>('/api/v5/account/position-tiers', params);
  }

  /** POST /api/v5/account/activate-feature — feature 1 = USDC order book (only after error 54109). */
  activateFeature(params: { feature: string }) {
    return this.post<unknown[]>('/api/v5/account/activate-feature', params);
  }

  /** POST /api/v5/account/set-auto-loan */
  setAutoLoan(params: { autoLoan?: boolean }) {
    return this.post<unknown[]>('/api/v5/account/set-auto-loan', params);
  }

  /** POST /api/v5/account/account-level-switch-preset */
  presetAccountLevelSwitch(params: { acctLv: '2' | '3' | '4'; lever?: string; riskOffsetType?: string }) {
    return this.post<unknown[]>('/api/v5/account/account-level-switch-preset', params);
  }

  /** GET /api/v5/account/set-account-switch-precheck */
  precheckAccountLevelSwitch(params: { acctLv: '1' | '2' | '3' | '4' }) {
    return this.get<unknown[]>('/api/v5/account/set-account-switch-precheck', params);
  }

  /** POST /api/v5/account/set-account-level — 1 Spot, 2 Futures, 3 Multi-currency margin, 4 Portfolio margin. */
  setAccountLevel(params: { acctLv: '1' | '2' | '3' | '4' }) {
    return this.post<unknown[]>('/api/v5/account/set-account-level', params);
  }

  /** POST /api/v5/account/set-collateral-assets — type all | custom (ccyList required). */
  setCollateralAssets(params: { type: 'all' | 'custom'; collateralEnabled: boolean; ccyList?: string[] }) {
    return this.post<unknown[]>('/api/v5/account/set-collateral-assets', params);
  }

  /** GET /api/v5/account/collateral-assets */
  getCollateralAssets(params: { ccy?: string; collateralEnabled?: boolean } = {}) {
    return this.get<unknown[]>('/api/v5/account/collateral-assets', params);
  }

  /** POST /api/v5/account/set-settle-currency — USD-margined contract settle currency. */
  setSettleCurrency(params: { settleCcy: string }) {
    return this.post<unknown[]>('/api/v5/account/set-settle-currency', params);
  }

  /** POST /api/v5/account/set-trading-config — type stgyType; stgyType 0 general, 1 delta neutral. */
  setTradingConfig(params: { type: 'stgyType'; stgyType?: '0' | '1' }) {
    return this.post<unknown[]>('/api/v5/account/set-trading-config', params);
  }

  /** GET /api/v5/account/precheck-set-delta-neutral */
  precheckSetDeltaNeutral(params: { stgyType: '0' | '1' }) {
    return this.get<unknown[]>('/api/v5/account/precheck-set-delta-neutral', params);
  }

  /** GET /api/v5/account/liquidity-booster-budget */
  getLiquidityBoosterBudget() {
    return this.get<unknown[]>('/api/v5/account/liquidity-booster-budget');
  }

  /** POST /api/v5/account/demo-adjust-balance — demo trading only. */
  demoAdjustBalance(params: { type: 'increase' | 'reduce'; adjustments: { ccy: string; amt: string }[] }) {
    return this.post<unknown[]>('/api/v5/account/demo-adjust-balance', params);
  }

  /** POST /api/v5/account/activate-option — enable option trading for the account. */
  activateOption() {
    return this.post<unknown[]>('/api/v5/account/activate-option', {});
  }

  /** POST /api/v5/account/mmp-reset — unfreeze option MMP for an instrument family. */
  resetMmp(params: { instFamily: string; instType?: 'OPTION' }) {
    return this.post<unknown[]>('/api/v5/account/mmp-reset', params);
  }

  /** POST /api/v5/account/mmp-config — option Market Maker Protection; timeInterval "0" disables. */
  setMmpConfig(params: { instFamily: string; timeInterval: string; frozenInterval: string; qtyLimit: string }) {
    return this.post<unknown[]>('/api/v5/account/mmp-config', params);
  }

  /** GET /api/v5/account/mmp-config */
  getMmpConfig(params: { instFamily?: string } = {}) {
    return this.get<unknown[]>('/api/v5/account/mmp-config', params);
  }

  /** POST /api/v5/account/move-positions — move positions between master ("0") and sub-accounts. */
  movePositions(params: OkxMovePositionsRequest) {
    return this.post<unknown[]>('/api/v5/account/move-positions', params);
  }

  /** GET /api/v5/account/move-positions-history */
  getMovePositionsHistory(
    params: { blockTdId?: string; clientId?: string; beginTs?: string | number; endTs?: string | number; limit?: number; state?: 'filled' | 'pending' } = {},
  ) {
    return this.get<unknown[]>('/api/v5/account/move-positions-history', params);
  }

  /** POST /api/v5/account/set-auto-earn — action turn_on | turn_off (| amend, deprecated); earnType 0 lend/staking, 1 USDG. */
  setAutoEarn(params: { ccy: string; action: 'turn_on' | 'turn_off' | 'amend'; earnType?: '0' | '1'; apr?: string }) {
    return this.post<unknown[]>('/api/v5/account/set-auto-earn', params);
  }

  /** GET /api/v5/account/auto-earn-info */
  getAutoEarnInfo(params: { ccy?: string; earnType?: '0' | '1' } = {}) {
    return this.get<unknown[]>('/api/v5/account/auto-earn-info', params);
  }

  /** Throws unless the key has trade permission and the account mode allows derivatives (acctLv 2 or 3). */
  async assertApiKeyTradable(): Promise<OkxAccountConfig> {
    const config = (await this.getAccountConfig())?.[0];
    if (!config) throw new Error('OKX account config not found');
    const problems: string[] = [];
    const perms = String(config.perm ?? '')
      .split(',')
      .map((p) => p.trim());
    if (!perms.includes('trade')) problems.push('key has no trade permission (read-only)');
    if (config.acctLv === '1') problems.push('account is in Spot mode (switch to Futures mode or Multi-currency margin mode)');
    else if (config.acctLv === '4') problems.push('account is in Portfolio margin mode (long/short position mode is not supported there)');
    if (problems.length > 0) throw new Error(`OKX API key not tradable — ${problems.join(', ')}`);
    return config;
  }

  /** Set the position mode only when it differs. Returns true when it was changed. */
  async ensurePositionMode(posMode: OkxPosMode): Promise<boolean> {
    const config = (await this.getAccountConfig())?.[0];
    if (config?.posMode === posMode) return false;
    await this.setPositionMode({ posMode });
    return true;
  }

  /**
   * Set leverage only when any matching row differs (changing it with pending cross orders fails with 59107,
   * so skipping no-op updates makes restarts safe). Returns true when it was changed.
   */
  async ensureLeverage(params: OkxSetLeverageRequest): Promise<boolean> {
    const target = Number(params.lever);
    if (!Number.isFinite(target) || target < 1) throw new Error(`Invalid leverage: ${params.lever}`);
    const current = await this.getLeverage({ instId: params.instId, ccy: params.ccy, mgnMode: params.mgnMode });
    const rows = (current ?? []).filter((r) => !params.posSide || r.posSide === params.posSide);
    if (rows.length > 0 && rows.every((r) => Number(r.lever) === target)) return false;
    await this.setLeverage(params);
    return true;
  }

  // ═══ Trade (private) ════════════════════════════════════════════════

  /** Client-side checks OKX would reject anyway (to fail before sending). */
  static validateOrder(p: OkxPlaceOrderRequest): void {
    if (PX_REQUIRED.has(p.ordType) && !p.px && !p.pxUsd && !p.pxVol) throw new Error(`px is required for a ${p.ordType} order`);
    if (!(Number(p.sz) > 0)) throw new Error(`Invalid order sz: ${p.sz}`);
    if (p.clOrdId !== undefined && !CLORDID_RE.test(p.clOrdId)) throw new Error(`clOrdId must be 1-32 alphanumeric chars: ${p.clOrdId}`);
    if (p.tag !== undefined && !TAG_RE.test(p.tag)) throw new Error(`tag must be 1-16 alphanumeric chars: ${p.tag}`);
  }

  /** POST /api/v5/trade/order — returns the ack (ordId), not a fill. */
  async placeOrder(params: OkxPlaceOrderRequest, opts?: OkxExpTimeOption) {
    OkxClient.validateOrder(params);
    return this.post<OkxOrderAck[]>('/api/v5/trade/order', params, this.expHeaders(opts));
  }

  /** POST /api/v5/trade/batch-orders — up to 20 orders. */
  async placeBatchOrders(orders: OkxPlaceOrderRequest[], opts?: OkxExpTimeOption) {
    if (orders.length === 0 || orders.length > 20) throw new Error('batch-orders takes 1-20 orders');
    orders.forEach((o) => OkxClient.validateOrder(o));
    return this.post<OkxOrderAck[]>('/api/v5/trade/batch-orders', orders, this.expHeaders(opts));
  }

  /** POST /api/v5/trade/cancel-order */
  async cancelOrder(params: OkxCancelOrderRequest) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    return this.post<OkxOrderAck[]>('/api/v5/trade/cancel-order', params);
  }

  /** POST /api/v5/trade/cancel-batch-orders — up to 20. */
  async cancelBatchOrders(orders: OkxCancelOrderRequest[]) {
    if (orders.length === 0 || orders.length > 20) throw new Error('cancel-batch-orders takes 1-20 orders');
    return this.post<OkxOrderAck[]>('/api/v5/trade/cancel-batch-orders', orders);
  }

  /** POST /api/v5/trade/amend-order — newSz is the new TOTAL size. */
  async amendOrder(params: OkxAmendOrderRequest, opts?: OkxExpTimeOption) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    return this.post<Record<string, string>[]>('/api/v5/trade/amend-order', params, this.expHeaders(opts));
  }

  /** POST /api/v5/trade/amend-batch-orders — up to 20. */
  async amendBatchOrders(orders: OkxAmendOrderRequest[], opts?: OkxExpTimeOption) {
    if (orders.length === 0 || orders.length > 20) throw new Error('amend-batch-orders takes 1-20 orders');
    return this.post<Record<string, string>[]>('/api/v5/trade/amend-batch-orders', orders, this.expHeaders(opts));
  }

  /** POST /api/v5/trade/close-position — market-close a whole position (posSide required in long_short_mode). */
  closePosition(params: OkxClosePositionRequest) {
    return this.post<Record<string, string>[]>('/api/v5/trade/close-position', params);
  }

  /** GET /api/v5/trade/order — pending or finished (canceled-unfilled orders are kept 2 h). */
  async getOrder(params: { instId: string; ordId?: string; clOrdId?: string }) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    return this.get<OkxOrder[]>('/api/v5/trade/order', params);
  }

  /** Like getOrder but returns the order or null when it does not exist (51603). */
  async findOrder(params: { instId: string; ordId?: string; clOrdId?: string }): Promise<OkxOrder | null> {
    try {
      return (await this.getOrder(params))?.[0] ?? null;
    } catch (e) {
      if (e instanceof OkxApiError && e.code === OKX_ERROR.ORDER_NOT_EXIST) return null;
      throw e;
    }
  }

  /**
   * Poll until the order is terminal (filled / canceled / mmp_canceled) or the timeout passes; returns the last seen
   * state (or null). IOC/market orders legitimately end as `canceled` after a partial fill — use accFillSz.
   */
  async waitOrderFinal(instId: string, ordId: string, timeoutMs = 5000, pollMs = 250): Promise<OkxOrder | null> {
    const deadline = Date.now() + timeoutMs;
    let last: OkxOrder | null = null;
    for (;;) {
      try {
        last = await this.findOrder({ instId, ordId });
      } catch (e) {
        if (Date.now() >= deadline) throw e;
      }
      if (last && units.isOrderFinal(last)) return last;
      if (Date.now() >= deadline) return last;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /** GET /api/v5/trade/orders-pending */
  getOrdersPending(params: OkxOrderListParams = {}) {
    return this.get<OkxOrder[]>('/api/v5/trade/orders-pending', params);
  }

  /** GET /api/v5/trade/orders-history — last 7 days, instType required. */
  async getOrdersHistory(params: OkxOrderListParams & { instType: OkxInstType }) {
    if (!params.instType) throw new Error('orders-history requires instType');
    return this.get<OkxOrder[]>('/api/v5/trade/orders-history', params);
  }

  /** GET /api/v5/trade/orders-history-archive — last 3 months, instType required. */
  async getOrdersHistoryArchive(params: OkxOrderListParams & { instType: OkxInstType }) {
    if (!params.instType) throw new Error('orders-history-archive requires instType');
    return this.get<OkxOrder[]>('/api/v5/trade/orders-history-archive', params);
  }

  /** GET /api/v5/trade/fills — last 3 days. */
  getFills(params: OkxFillsParams = {}) {
    return this.get<OkxFill[]>('/api/v5/trade/fills', params);
  }

  /** GET /api/v5/trade/fills-history — last 3 months, instType required. */
  async getFillsHistory(params: OkxFillsParams & { instType: OkxInstType }) {
    if (!params.instType) throw new Error('fills-history requires instType');
    return this.get<OkxFill[]>('/api/v5/trade/fills-history', params);
  }

  /** GET /api/v5/trade/easy-convert-currency-list — dust → mainstream; source 1 trading (default), 2 funding. */
  getEasyConvertCurrencyList(params: { source?: '1' | '2' } = {}) {
    return this.get<unknown[]>('/api/v5/trade/easy-convert-currency-list', params);
  }

  /** POST /api/v5/trade/easy-convert — up to 5 fromCcy into one toCcy. */
  easyConvert(params: { fromCcy: string[]; toCcy: string; source?: '1' | '2' }) {
    return this.post<unknown[]>('/api/v5/trade/easy-convert', params);
  }

  /** GET /api/v5/trade/easy-convert-history */
  getEasyConvertHistory(params: { after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/trade/easy-convert-history', params);
  }

  /** POST /api/v5/trade/cancel-all-after — dead-man switch; timeOut 0 (off) or 10-120 s. */
  cancelAllAfter(params: { timeOut: string; tag?: string }) {
    return this.post<Record<string, string>[]>('/api/v5/trade/cancel-all-after', params);
  }

  /** GET /api/v5/trade/account-rate-limit — fill ratio and sub-account order rate limit. */
  getAccountRateLimit() {
    return this.get<unknown[]>('/api/v5/trade/account-rate-limit');
  }

  /** POST /api/v5/trade/order-precheck — margin/position impact of an order (does not place it). */
  orderPrecheck(params: OkxPlaceOrderRequest) {
    return this.post<unknown[]>('/api/v5/trade/order-precheck', params);
  }

  /** POST /api/v5/trade/mass-cancel — cancel every MMP order of an option instrument family (lockInterval 0-10000 ms). */
  massCancel(params: { instType: 'OPTION'; instFamily: string; lockInterval?: string }) {
    return this.post<Record<string, unknown>[]>('/api/v5/trade/mass-cancel', params);
  }

  /** GET /api/v5/trade/one-click-repay-currency-list — debtType cross | isolated. */
  getOneClickRepayCurrencyList(params: { debtType?: 'cross' | 'isolated' } = {}) {
    return this.get<unknown[]>('/api/v5/trade/one-click-repay-currency-list', params);
  }

  /** POST /api/v5/trade/one-click-repay — repay up to 5 debt currencies with one currency (Multi-currency margin). */
  oneClickRepay(params: { debtCcy: string[]; repayCcy: string }) {
    return this.post<unknown[]>('/api/v5/trade/one-click-repay', params);
  }

  /** GET /api/v5/trade/one-click-repay-history */
  getOneClickRepayHistory(params: { after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/trade/one-click-repay-history', params);
  }

  /** GET /api/v5/trade/one-click-repay-currency-list-v2 (Spot mode). */
  getOneClickRepayCurrencyListV2() {
    return this.get<unknown[]>('/api/v5/trade/one-click-repay-currency-list-v2');
  }

  /** POST /api/v5/trade/one-click-repay-v2 — repay one debt currency with a priority list of currencies. */
  oneClickRepayV2(params: { debtCcy: string; repayCcyList: string[] }) {
    return this.post<unknown[]>('/api/v5/trade/one-click-repay-v2', params);
  }

  /** GET /api/v5/trade/one-click-repay-history-v2 */
  getOneClickRepayHistoryV2(params: { after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/trade/one-click-repay-history-v2', params);
  }

  /**
   * Market order convenience.
   * - no slippagePercent → ordType market
   * - slippagePercent → IOC limit at refPrice × (1 ± pct%) rounded to tick (buy floor / sell ceil) with
   *   pxAmendType "1"; refPrice = best ask for buys, best bid for sells. OKX has no server-side slippage cap for
   *   derivatives (slippagePct is spot-only), so the unfilled excess is canceled instead of chasing the book.
   * sz is in the instrument's native unit (contracts for derivatives).
   */
  async placeMarketOrder(params: {
    instId: string;
    tdMode: OkxTdMode;
    side: OkxSide;
    sz: string;
    posSide?: OkxPosSide;
    reduceOnly?: boolean;
    clOrdId?: string;
    tag?: string;
    slippagePercent?: number | string;
    refPrice?: number | string;
  }) {
    const order: OkxPlaceOrderRequest = {
      instId: params.instId,
      tdMode: params.tdMode,
      side: params.side,
      ordType: 'market',
      sz: params.sz,
      posSide: params.posSide,
      clOrdId: params.clOrdId,
      tag: params.tag,
    };
    if (params.reduceOnly) order.reduceOnly = true;
    if (params.slippagePercent !== undefined) {
      if (!(Number(params.refPrice) > 0)) throw new Error('refPrice (best ask for buy / best bid for sell) is required with slippagePercent');
      const instrument = await this.getInstrumentCached(units.instTypeOf(params.instId), params.instId);
      order.ordType = 'ioc';
      order.px = units.slippageLimitPrice(instrument, params.side, params.refPrice!, params.slippagePercent);
      order.pxAmendType = '1';
    }
    return this.placeOrder(order);
  }

  // ═══ Algo trading (private) ═════════════════════════════════════════

  /** POST /api/v5/trade/order-algo — conditional, oco, chase, trigger, move_order_stop, twap, smart_iceberg. */
  async placeAlgoOrder(params: OkxPlaceAlgoOrderRequest) {
    if (params.algoClOrdId !== undefined && !CLORDID_RE.test(params.algoClOrdId)) {
      throw new Error(`algoClOrdId must be 1-32 alphanumeric chars: ${params.algoClOrdId}`);
    }
    if (params.tag !== undefined && !TAG_RE.test(params.tag)) throw new Error(`tag must be 1-16 alphanumeric chars: ${params.tag}`);
    return this.post<Record<string, string>[]>('/api/v5/trade/order-algo', params);
  }

  /** POST /api/v5/trade/cancel-algos — up to 10. */
  async cancelAlgoOrders(orders: OkxCancelAlgoRequest[]) {
    if (orders.length === 0 || orders.length > 10) throw new Error('cancel-algos takes 1-10 orders');
    for (const o of orders) if (!o.algoId && !o.algoClOrdId) throw new Error('Either algoId or algoClOrdId is required');
    return this.post<Record<string, string>[]>('/api/v5/trade/cancel-algos', orders);
  }

  /** POST /api/v5/trade/amend-algos — conditional/oco (TP/SL) and trigger orders. */
  async amendAlgoOrder(params: OkxAmendAlgoRequest) {
    if (!params.algoId && !params.algoClOrdId) throw new Error('Either algoId or algoClOrdId is required');
    return this.post<Record<string, string>[]>('/api/v5/trade/amend-algos', params);
  }

  /** GET /api/v5/trade/order-algo */
  async getAlgoOrder(params: { algoId?: string; algoClOrdId?: string }) {
    if (!params.algoId && !params.algoClOrdId) throw new Error('Either algoId or algoClOrdId is required');
    return this.get<Record<string, unknown>[]>('/api/v5/trade/order-algo', params);
  }

  /** GET /api/v5/trade/orders-algo-pending — ordType required (comma list allowed for conditional,oco). */
  getAlgoOrdersPending(params: OkxAlgoListParams) {
    return this.get<Record<string, unknown>[]>('/api/v5/trade/orders-algo-pending', params);
  }

  /** GET /api/v5/trade/orders-algo-history — ordType and (state or algoId) required. */
  async getAlgoOrdersHistory(params: OkxAlgoListParams) {
    if (!params.state && !params.algoId) throw new Error('orders-algo-history requires state or algoId');
    return this.get<Record<string, unknown>[]>('/api/v5/trade/orders-algo-history', params);
  }

  // ═══ Grid trading (/tradingBot/grid) ═══════════════════════════════

  /** POST /api/v5/tradingBot/grid/order-algo — spot grid (quoteSz|baseSz) or contract grid (sz USDT margin, direction, lever). */
  async placeGridOrder(params: OkxGridOrderRequest) {
    if (params.algoClOrdId !== undefined && !CLORDID_RE.test(params.algoClOrdId)) throw new Error(`algoClOrdId must be 1-32 alphanumeric chars: ${params.algoClOrdId}`);
    return this.post<Record<string, string>[]>('/api/v5/tradingBot/grid/order-algo', params);
  }

  /** POST /api/v5/tradingBot/grid/amend-algo-basic-param — new price range / grid count (contract grid may need topupAmount). */
  amendGridBasicParam(params: { algoId: string; minPx: string; maxPx: string; gridNum: string; topupAmount?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/amend-algo-basic-param', params);
  }

  /** POST /api/v5/tradingBot/grid/amend-order-algo — TP/SL ("" cancels), top-up, trigger params. */
  amendGridOrder(params: {
    algoId: string;
    instId: string;
    slTriggerPx?: string;
    tpTriggerPx?: string;
    tpRatio?: string;
    slRatio?: string;
    topUpAmt?: string;
    triggerParams?: Record<string, unknown>[];
  }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/amend-order-algo', params);
  }

  /** POST /api/v5/tradingBot/grid/stop-order-algo — array of up to 10; stopType 1 sell/close all, 2 keep. */
  async stopGridOrders(orders: Array<{ algoId: string; instId: string; algoOrdType: 'grid' | 'contract_grid'; stopType: '1' | '2' }>) {
    if (orders.length === 0 || orders.length > 10) throw new Error('stop-order-algo takes 1-10 grid orders');
    return this.post<unknown[]>('/api/v5/tradingBot/grid/stop-order-algo', orders);
  }

  /** POST /api/v5/tradingBot/grid/close-position — contract grid: market close all, or a limit close of sz contracts at px. */
  async closeGridPosition(params: { algoId: string; mktClose: boolean; sz?: string; px?: string }) {
    if (!params.mktClose && (!params.sz || !params.px)) throw new Error('sz and px are required when mktClose is false');
    return this.post<unknown[]>('/api/v5/tradingBot/grid/close-position', params);
  }

  /** POST /api/v5/tradingBot/grid/cancel-close-order */
  cancelGridCloseOrder(params: { algoId: string; ordId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/cancel-close-order', params);
  }

  /** POST /api/v5/tradingBot/grid/order-instant-trigger — start a grid waiting on its trigger now. */
  triggerGridOrder(params: { algoId: string; topUpAmt?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/order-instant-trigger', params);
  }

  /** GET /api/v5/tradingBot/grid/orders-algo-pending */
  getGridOrdersPending(params: { algoOrdType: 'grid' | 'contract_grid'; algoId?: string; instId?: string; instType?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/grid/orders-algo-pending', params);
  }

  /** GET /api/v5/tradingBot/grid/orders-algo-history */
  getGridOrdersHistory(params: { algoOrdType: 'grid' | 'contract_grid'; algoId?: string; instId?: string; instType?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/grid/orders-algo-history', params);
  }

  /** GET /api/v5/tradingBot/grid/orders-algo-details */
  getGridOrderDetails(params: { algoOrdType: 'grid' | 'contract_grid'; algoId: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/grid/orders-algo-details', params);
  }

  /** GET /api/v5/tradingBot/grid/sub-orders — type live | filled. */
  getGridSubOrders(params: { algoOrdType: 'grid' | 'contract_grid'; algoId: string; type: 'live' | 'filled'; groupId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/grid/sub-orders', params);
  }

  /** GET /api/v5/tradingBot/grid/positions (contract grid). */
  getGridPositions(params: { algoOrdType: 'contract_grid'; algoId: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/grid/positions', params);
  }

  /** POST /api/v5/tradingBot/grid/withdraw-income — spot grid profit to the trading account. */
  withdrawGridIncome(params: { algoId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/withdraw-income', params);
  }

  /** POST /api/v5/tradingBot/grid/compute-margin-balance — estimate only (changes nothing). */
  computeGridMarginBalance(params: { algoId: string; type: 'add' | 'reduce'; amt?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/compute-margin-balance', params);
  }

  /** POST /api/v5/tradingBot/grid/margin-balance — contract grid: add/reduce margin by amt or percent. */
  async adjustGridMarginBalance(params: { algoId: string; type: 'add' | 'reduce'; amt?: string; percent?: string }) {
    if (!params.amt && !params.percent) throw new Error('Either amt or percent is required');
    return this.post<unknown[]>('/api/v5/tradingBot/grid/margin-balance', params);
  }

  /** POST /api/v5/tradingBot/grid/adjust-investment — add investment. */
  addGridInvestment(params: { algoId: string; amt: string; allowReinvestProfit?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/adjust-investment', params);
  }

  /** GET /api/v5/tradingBot/grid/ai-param (public) — backtested parameters. */
  getGridAiParam(params: { algoOrdType: 'grid' | 'contract_grid'; instId: string; direction?: 'long' | 'short' | 'neutral'; duration?: string }) {
    return this.pub<Record<string, unknown>[]>('/api/v5/tradingBot/grid/ai-param', params);
  }

  /** POST /api/v5/tradingBot/grid/min-investment (public, computes only). */
  computeGridMinInvestment(params: {
    instId: string;
    algoOrdType: 'grid' | 'contract_grid';
    maxPx: string;
    minPx: string;
    gridNum: string;
    runType: '1' | '2';
    direction?: 'long' | 'short' | 'neutral';
    lever?: string;
    basePos?: boolean;
    investmentType?: 'quote' | 'base' | 'dual';
    triggerStrategy?: 'instant' | 'price' | 'rsi';
    topUpAmt?: string;
    investmentData?: Array<{ amt: string; ccy: string }>;
  }) {
    return this.request<Record<string, unknown>[]>('POST', '/api/v5/tradingBot/grid/min-investment', { body: params });
  }

  /** GET /api/v5/tradingBot/public/rsi-back-testing (public). */
  getRsiBackTesting(params: { instId: string; timeframe: string; thold: string; timePeriod: string; triggerCond?: string; duration?: string }) {
    return this.pub<Record<string, unknown>[]>('/api/v5/tradingBot/public/rsi-back-testing', params);
  }

  /** GET /api/v5/tradingBot/grid/grid-quantity (public) — max grid count for a range. */
  getGridMaxQuantity(params: { instId: string; runType: '1' | '2'; algoOrdType: 'grid' | 'contract_grid'; maxPx: string; minPx: string; lever?: string }) {
    return this.pub<Record<string, unknown>[]>('/api/v5/tradingBot/grid/grid-quantity', params);
  }

  /** POST /api/v5/tradingBot/grid/copy-order-algo — copy a lead grid. */
  copyGridOrder(params: {
    instId: string;
    algoOrdType: 'grid' | 'contract_grid';
    sourceAlgoId: string;
    quoteSz?: string;
    lever?: string;
    autoReserve?: boolean;
    sz?: string;
    actualMarginSz?: string;
    extraMarginSz?: string;
    algoClOrdId?: string;
    tag?: string;
  }) {
    return this.post<unknown[]>('/api/v5/tradingBot/grid/copy-order-algo', params);
  }

  // ═══ DCA trading (/tradingBot/dca) ═════════════════════════════════

  /** POST /api/v5/tradingBot/dca/create — spot_dca | contract_dca. */
  placeDcaOrder(params: OkxDcaOrderRequest) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/create', params);
  }

  /** POST /api/v5/tradingBot/dca/amend-order-algo — spot DCA basic parameters (all required). */
  amendDcaOrder(params: {
    algoId: string;
    pxSteps: string;
    pxStepsMult: string;
    volMult: string;
    tpPct: string;
    slPct: string;
    initOrdAmt: string;
    safetyOrdAmt: string;
    maxSafetyOrds: string;
    reserveFunds: boolean;
    triggerParams: Record<string, unknown>[];
  }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/amend-order-algo', params);
  }

  /** POST /api/v5/tradingBot/dca/stop — stopType 1 close/sell, 2 keep. */
  stopDcaOrder(params: { algoId: string; algoOrdType: 'spot_dca' | 'contract_dca'; stopType: '1' | '2' }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/stop', params);
  }

  /** GET /api/v5/tradingBot/dca/ongoing-list */
  getDcaOrdersPending(params: { algoOrdType: 'spot_dca' | 'contract_dca'; algoId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/dca/ongoing-list', params);
  }

  /** GET /api/v5/tradingBot/dca/history-list */
  getDcaOrdersHistory(params: { algoOrdType: 'spot_dca' | 'contract_dca'; algoId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/dca/history-list', params);
  }

  /** GET /api/v5/tradingBot/dca/orders — sub orders. */
  getDcaSubOrders(params: { algoId: string; algoOrdType: 'spot_dca' | 'contract_dca'; cycleId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/dca/orders', params);
  }

  /** POST /api/v5/tradingBot/dca/orders/manual-buy — add investment (manual buy). */
  addDcaInvestment(params: { algoId: string; algoOrdType: 'spot_dca' | 'contract_dca'; price: string; amt: string; ordType?: 'limit' | 'market'; tradeQuoteCcy?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/orders/manual-buy', params);
  }

  /** POST /api/v5/tradingBot/dca/settings/reinvestment (contract DCA). */
  setDcaReinvestment(params: { algoId: string; algoOrdType: 'contract_dca'; allowReinvest: boolean }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/settings/reinvestment', params);
  }

  /** POST /api/v5/tradingBot/dca/settings/take-profit (contract DCA). */
  setDcaTakeProfit(params: { algoId: string; algoOrdType: 'contract_dca'; tpPrice: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/settings/take-profit', params);
  }

  /** GET /api/v5/tradingBot/dca/position-details */
  getDcaPositionDetails(params: { algoId: string; algoOrdType: 'spot_dca' | 'contract_dca' }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/dca/position-details', params);
  }

  /** GET /api/v5/tradingBot/dca/cycle-list */
  getDcaCycles(params: { algoId: string; algoOrdType: 'spot_dca' | 'contract_dca'; instId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/dca/cycle-list', params);
  }

  /** POST /api/v5/tradingBot/dca/margin/add */
  addDcaMargin(params: { algoId: string; amt: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/margin/add', params);
  }

  /** POST /api/v5/tradingBot/dca/margin/reduce */
  reduceDcaMargin(params: { algoId: string; amt: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/dca/margin/reduce', params);
  }

  // ═══ Signal bot (/tradingBot/signal) ═══════════════════════════════

  /** POST /api/v5/tradingBot/signal/create-signal */
  createSignal(params: { signalChanName: string; signalChanDesc?: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/create-signal', params);
  }

  /** GET /api/v5/tradingBot/signal/signals — signalSourceType 1 own, 2 subscribed, 3 free. */
  getSignals(params: { signalSourceType: '1' | '2' | '3'; signalChanId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/signals', params);
  }

  /** POST /api/v5/tradingBot/signal/order-algo — create a signal bot. */
  placeSignalBot(params: OkxSignalBotRequest) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/order-algo', params);
  }

  /** POST /api/v5/tradingBot/signal/stop-order-algo — array of up to 10 algoIds. */
  async stopSignalBots(orders: Array<{ algoId: string }>) {
    if (orders.length === 0 || orders.length > 10) throw new Error('signal stop-order-algo takes 1-10 bots');
    return this.post<unknown[]>('/api/v5/tradingBot/signal/stop-order-algo', orders);
  }

  /** POST /api/v5/tradingBot/signal/margin-balance */
  adjustSignalMarginBalance(params: { algoId: string; type: 'add' | 'reduce'; amt: string; allowReinvest?: boolean }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/margin-balance', params);
  }

  /** POST /api/v5/tradingBot/signal/amendTPSL */
  amendSignalTpSl(params: { algoId: string; exitSettingParam: Record<string, unknown> }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/amendTPSL', params);
  }

  /** POST /api/v5/tradingBot/signal/set-instruments */
  setSignalInstruments(params: { algoId: string; instIds: string[]; includeAll: boolean }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/set-instruments', params);
  }

  /** GET /api/v5/tradingBot/signal/orders-algo-details */
  getSignalBotDetails(params: { algoOrdType: 'contract'; algoId: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/orders-algo-details', params);
  }

  /** GET /api/v5/tradingBot/signal/orders-algo-pending */
  getSignalBotsPending(params: { algoOrdType: 'contract'; algoId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/orders-algo-pending', params);
  }

  /** GET /api/v5/tradingBot/signal/orders-algo-history */
  getSignalBotsHistory(params: { algoOrdType: 'contract'; algoId: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/orders-algo-history', params);
  }

  /** GET /api/v5/tradingBot/signal/positions */
  getSignalBotPositions(params: { algoOrdType: 'contract'; algoId: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/positions', params);
  }

  /** GET /api/v5/tradingBot/signal/positions-history */
  getSignalBotPositionsHistory(params: { algoId: string; instId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/positions-history', params);
  }

  /** POST /api/v5/tradingBot/signal/close-position */
  closeSignalBotPosition(params: { algoId: string; instId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/close-position', params);
  }

  /** POST /api/v5/tradingBot/signal/sub-order — manual order inside a signal bot (sz in contracts). */
  async placeSignalSubOrder(params: { instId: string; algoId: string; side: OkxSide; ordType: 'market' | 'limit'; sz: string; px?: string; reduceOnly?: boolean }) {
    if (params.ordType === 'limit' && !params.px) throw new Error('px is required for a limit sub order');
    return this.post<unknown[]>('/api/v5/tradingBot/signal/sub-order', params);
  }

  /** POST /api/v5/tradingBot/signal/cancel-sub-order */
  cancelSignalSubOrder(params: { algoId: string; instId: string; signalOrdId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/signal/cancel-sub-order', params);
  }

  /** GET /api/v5/tradingBot/signal/sub-orders — state or signalOrdId required. */
  getSignalSubOrders(params: {
    algoId: string;
    algoOrdType: 'contract';
    state?: string;
    signalOrdId?: string;
    after?: string;
    before?: string;
    begin?: string | number;
    end?: string | number;
    limit?: number;
    type?: string;
    clOrdId?: string;
  }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/sub-orders', params);
  }

  /** GET /api/v5/tradingBot/signal/event-history */
  getSignalEventHistory(params: { algoId: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/signal/event-history', params);
  }

  // ═══ Recurring buy (/tradingBot/recurring) ═════════════════════════

  /** POST /api/v5/tradingBot/recurring/order-algo */
  placeRecurringBuy(params: OkxRecurringBuyRequest) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/order-algo', params);
  }

  /** POST /api/v5/tradingBot/recurring/amend-order-algo — rename. */
  amendRecurringBuy(params: { algoId: string; stgyName: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/amend-order-algo', params);
  }

  /** POST /api/v5/tradingBot/recurring/stop-order-algo — array of up to 10 algoIds. */
  async stopRecurringBuys(orders: Array<{ algoId: string }>) {
    if (orders.length === 0 || orders.length > 10) throw new Error('recurring stop-order-algo takes 1-10 orders');
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/stop-order-algo', orders);
  }

  /** GET /api/v5/tradingBot/recurring/orders-algo-pending */
  getRecurringBuysPending(params: { algoId?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/recurring/orders-algo-pending', params);
  }

  /** GET /api/v5/tradingBot/recurring/orders-algo-history */
  getRecurringBuysHistory(params: { algoId?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/recurring/orders-algo-history', params);
  }

  /** GET /api/v5/tradingBot/recurring/orders-algo-details */
  getRecurringBuyDetails(params: { algoId: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/recurring/orders-algo-details', params);
  }

  /** GET /api/v5/tradingBot/recurring/sub-orders */
  getRecurringBuySubOrders(params: { algoId: string; ordId?: string; after?: string; before?: string; limit?: number }) {
    return this.get<Record<string, unknown>[]>('/api/v5/tradingBot/recurring/sub-orders', params);
  }

  /** POST /api/v5/tradingBot/recurring/amend-recurring-time */
  amendRecurringBuyTime(params: {
    algoId: string;
    recurringTimeType: '1' | '2';
    timeZone: string;
    period: 'monthly' | 'weekly' | 'daily' | 'hourly';
    recurringHour?: string;
    recurringDay?: string;
    recurringTime?: string;
  }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/amend-recurring-time', params);
  }

  /** POST /api/v5/tradingBot/recurring/amend-recurring-amount */
  amendRecurringBuyAmount(params: { algoId: string; amount: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/amend-recurring-amount', params);
  }

  /** POST /api/v5/tradingBot/recurring/add-investment */
  addRecurringBuyInvestment(params: { algoId: string; amount: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/add-investment', params);
  }

  /** POST /api/v5/tradingBot/recurring/pause */
  pauseRecurringBuy(params: { algoId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/pause', params);
  }

  /** POST /api/v5/tradingBot/recurring/restart */
  restartRecurringBuy(params: { algoId: string }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/restart', params);
  }

  /** POST /api/v5/tradingBot/recurring/amend-price-range — "" = no limit. */
  amendRecurringBuyPriceRange(params: { algoId: string; recurringList: Array<{ ccy: string; minPx: string; maxPx: string }> }) {
    return this.post<unknown[]>('/api/v5/tradingBot/recurring/amend-price-range', params);
  }

  // ═══ Block trading / RFQ (/rfq) ═════════════════════════════════════

  /** GET /api/v5/rfq/counterparties — trader codes that can receive an RFQ. */
  getRfqCounterparties() {
    return this.get<Record<string, unknown>[]>('/api/v5/rfq/counterparties');
  }

  /** POST /api/v5/rfq/create-rfq — up to 15 legs. */
  async createRfq(params: OkxCreateRfqRequest) {
    if (!params.legs?.length || params.legs.length > 15) throw new Error('an RFQ takes 1-15 legs');
    if (!params.counterparties?.length) throw new Error('counterparties is required (see getRfqCounterparties)');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/create-rfq', params);
  }

  /** POST /api/v5/rfq/cancel-rfq */
  async cancelRfq(params: { rfqId?: string; clRfqId?: string }) {
    if (!params.rfqId && !params.clRfqId) throw new Error('Either rfqId or clRfqId is required');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-rfq', params);
  }

  /** POST /api/v5/rfq/cancel-batch-rfqs */
  async cancelBatchRfqs(params: { rfqIds?: string[]; clRfqIds?: string[] }) {
    if (!params.rfqIds?.length && !params.clRfqIds?.length) throw new Error('Either rfqIds or clRfqIds is required');
    if ((params.rfqIds?.length ?? 0) > 100 || (params.clRfqIds?.length ?? 0) > 100) throw new Error('at most 100 RFQs per batch cancel');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-batch-rfqs', params);
  }

  /** POST /api/v5/rfq/cancel-all-rfqs */
  cancelAllRfqs() {
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-all-rfqs', {});
  }

  /** POST /api/v5/rfq/execute-quote — legs (optional) for partial execution in the RFQ's leg ratio. */
  executeQuote(params: { rfqId: string; quoteId: string; legs?: Array<{ instId: string; sz: string }> }) {
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/execute-quote', params);
  }

  /** GET /api/v5/rfq/maker-instrument-settings */
  getQuoteProducts() {
    return this.get<Record<string, unknown>[]>('/api/v5/rfq/maker-instrument-settings');
  }

  /** POST /api/v5/rfq/maker-instrument-settings — array of { instType, includeAll?, data[] }. */
  setQuoteProducts(settings: Array<{ instType: 'FUTURES' | 'OPTION' | 'SWAP' | 'SPOT'; includeAll?: boolean; data: Array<Record<string, unknown>> }>) {
    return this.post<unknown[]>('/api/v5/rfq/maker-instrument-settings', settings);
  }

  /** POST /api/v5/rfq/mmp-reset */
  resetRfqMmp() {
    return this.post<unknown[]>('/api/v5/rfq/mmp-reset', {});
  }

  /** POST /api/v5/rfq/mmp-config — timeInterval "0" disables (max 600000 ms). */
  setRfqMmpConfig(params: { timeInterval: string; frozenInterval: string; countLimit: string }) {
    return this.post<unknown[]>('/api/v5/rfq/mmp-config', params);
  }

  /** GET /api/v5/rfq/mmp-config */
  getRfqMmpConfig() {
    return this.get<unknown[]>('/api/v5/rfq/mmp-config');
  }

  /** POST /api/v5/rfq/create-quote (maker). */
  async createQuote(params: OkxCreateQuoteRequest) {
    if (!params.legs?.length) throw new Error('a quote needs legs');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/create-quote', params);
  }

  /** POST /api/v5/rfq/cancel-quote */
  async cancelQuote(params: { quoteId?: string; clQuoteId?: string; rfqId?: string }) {
    if (!params.quoteId && !params.clQuoteId) throw new Error('Either quoteId or clQuoteId is required');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-quote', params);
  }

  /** POST /api/v5/rfq/cancel-batch-quotes */
  async cancelBatchQuotes(params: { quoteIds?: string[]; clQuoteIds?: string[] }) {
    if (!params.quoteIds?.length && !params.clQuoteIds?.length) throw new Error('Either quoteIds or clQuoteIds is required');
    if ((params.quoteIds?.length ?? 0) > 100 || (params.clQuoteIds?.length ?? 0) > 100) throw new Error('at most 100 quotes per batch cancel');
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-batch-quotes', params);
  }

  /** POST /api/v5/rfq/cancel-all-quotes */
  cancelAllQuotes() {
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-all-quotes', {});
  }

  /** POST /api/v5/rfq/cancel-all-after — quotes dead-man switch: 0 (off) or 10-120 s. */
  rfqCancelAllAfter(params: { timeOut: string }) {
    return this.post<Record<string, unknown>[]>('/api/v5/rfq/cancel-all-after', params);
  }

  /** GET /api/v5/rfq/rfqs */
  getRfqs(params: { rfqId?: string; clRfqId?: string; state?: string; beginId?: string; endId?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/rfq/rfqs', params);
  }

  /** GET /api/v5/rfq/quotes */
  getQuotes(params: { rfqId?: string; clRfqId?: string; quoteId?: string; clQuoteId?: string; state?: string; beginId?: string; endId?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/rfq/quotes', params);
  }

  /** GET /api/v5/rfq/trades */
  getRfqTrades(
    params: {
      rfqId?: string;
      clRfqId?: string;
      quoteId?: string;
      blockTdId?: string;
      clQuoteId?: string;
      beginId?: string;
      endId?: string;
      beginTs?: string | number;
      endTs?: string | number;
      limit?: number;
      isSuccessful?: boolean;
    } = {},
  ) {
    return this.get<Record<string, unknown>[]>('/api/v5/rfq/trades', params);
  }

  /** GET /api/v5/rfq/public-trades — public multi-leg block trades. */
  getRfqPublicTrades(params: { beginId?: string; endId?: string; limit?: number } = {}) {
    return this.pub<Record<string, unknown>[]>('/api/v5/rfq/public-trades', params);
  }

  /** GET /api/v5/market/block-tickers — 24h block volume. */
  getBlockTickers(params: { instType: 'SPOT' | 'SWAP' | 'FUTURES' | 'OPTION'; instFamily?: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/market/block-tickers', params);
  }

  /** GET /api/v5/market/block-ticker */
  getBlockTicker(params: { instId: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/market/block-ticker', params);
  }

  /** GET /api/v5/public/block-trades — public single-leg block trades. */
  getPublicBlockTrades(params: { instId: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/public/block-trades', params);
  }

  // ═══ Spread trading (/sprd) ═════════════════════════════════════════

  /** POST /api/v5/sprd/order — sz in USD (inverse spreads) or base currency (linear/hybrid). */
  async placeSpreadOrder(params: OkxSpreadOrderRequest) {
    if (params.ordType !== 'market' && !params.px) throw new Error(`px is required for a ${params.ordType} spread order`);
    if (!(Number(params.sz) > 0)) throw new Error(`Invalid spread order sz: ${params.sz}`);
    if (params.clOrdId !== undefined && !CLORDID_RE.test(params.clOrdId)) throw new Error(`clOrdId must be 1-32 alphanumeric chars: ${params.clOrdId}`);
    return this.post<OkxOrderAck[]>('/api/v5/sprd/order', params);
  }

  /** POST /api/v5/sprd/cancel-order */
  async cancelSpreadOrder(params: { ordId?: string; clOrdId?: string }) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    return this.post<OkxOrderAck[]>('/api/v5/sprd/cancel-order', params);
  }

  /** POST /api/v5/sprd/mass-cancel — every pending spread order (optionally one sprdId). */
  massCancelSpreadOrders(params: { sprdId?: string } = {}) {
    return this.post<Record<string, unknown>[]>('/api/v5/sprd/mass-cancel', params);
  }

  /** POST /api/v5/sprd/amend-order — newSz is the new total (filled amount included). */
  async amendSpreadOrder(params: OkxSpreadAmendRequest) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    if (params.newSz === undefined && params.newPx === undefined) throw new Error('Either newSz or newPx is required');
    return this.post<Record<string, string>[]>('/api/v5/sprd/amend-order', params);
  }

  /** GET /api/v5/sprd/order */
  async getSpreadOrder(params: { ordId?: string; clOrdId?: string }) {
    if (!params.ordId && !params.clOrdId) throw new Error('Either ordId or clOrdId is required');
    return this.get<Record<string, unknown>[]>('/api/v5/sprd/order', params);
  }

  /** GET /api/v5/sprd/orders-pending */
  getSpreadOrdersPending(params: { sprdId?: string; ordType?: string; state?: string; beginId?: string; endId?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/sprd/orders-pending', params);
  }

  /** GET /api/v5/sprd/orders-history — last 21 days. */
  getSpreadOrdersHistory(
    params: { sprdId?: string; ordType?: string; state?: string; beginId?: string; endId?: string; begin?: string | number; end?: string | number; limit?: number } = {},
  ) {
    return this.get<Record<string, unknown>[]>('/api/v5/sprd/orders-history', params);
  }

  /** GET /api/v5/sprd/orders-history-archive — last 3 months. */
  getSpreadOrdersHistoryArchive(
    params: {
      sprdId?: string;
      ordType?: string;
      state?: string;
      instType?: 'SPOT' | 'FUTURES' | 'SWAP';
      instFamily?: string;
      beginId?: string;
      endId?: string;
      begin?: string | number;
      end?: string | number;
      limit?: number;
    } = {},
  ) {
    return this.get<Record<string, unknown>[]>('/api/v5/sprd/orders-history-archive', params);
  }

  /** GET /api/v5/sprd/trades — last 7 days. */
  getSpreadTrades(
    params: { sprdId?: string; tradeId?: string; ordId?: string; beginId?: string; endId?: string; begin?: string | number; end?: string | number; limit?: number } = {},
  ) {
    return this.get<Record<string, unknown>[]>('/api/v5/sprd/trades', params);
  }

  /** GET /api/v5/sprd/spreads (public) — state live | suspend | expired. */
  getSpreads(params: { baseCcy?: string; instId?: string; sprdId?: string; state?: string } = {}) {
    return this.pub<Record<string, unknown>[]>('/api/v5/sprd/spreads', params);
  }

  /** GET /api/v5/sprd/books (public) — sz depth per side (max 400, default 5). */
  getSpreadOrderBook(params: { sprdId: string; sz?: number }) {
    return this.pub<OkxOrderBook[]>('/api/v5/sprd/books', params);
  }

  /** GET /api/v5/market/sprd-ticker (public). */
  getSpreadTicker(params: { sprdId: string }) {
    return this.pub<Record<string, string>[]>('/api/v5/market/sprd-ticker', params);
  }

  /** GET /api/v5/sprd/public-trades (public). */
  getSpreadPublicTrades(params: { sprdId?: string } = {}) {
    return this.pub<Record<string, string>[]>('/api/v5/sprd/public-trades', params);
  }

  /** GET /api/v5/market/sprd-candles (public, max 300). */
  getSpreadCandles(params: { sprdId: string; bar?: OkxBar; after?: string | number; before?: string | number; limit?: number }) {
    return this.pub<OkxCandle[]>('/api/v5/market/sprd-candles', params);
  }

  /** GET /api/v5/market/sprd-history-candles (public, max 100). */
  getSpreadHistoryCandles(params: { sprdId: string; bar?: OkxBar; after?: string | number; before?: string | number; limit?: number }) {
    return this.pub<OkxCandle[]>('/api/v5/market/sprd-history-candles', params);
  }

  /** POST /api/v5/sprd/cancel-all-after — spread dead-man switch: 0 (off) or 10-120 s. */
  spreadCancelAllAfter(params: { timeOut: string }) {
    return this.post<Record<string, string>[]>('/api/v5/sprd/cancel-all-after', params);
  }

  // ═══ Funding account (private) ══════════════════════════════════════

  /** GET /api/v5/asset/currencies — chains, fees, deposit/withdraw flags. */
  getCurrencies(params: { ccy?: string } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/asset/currencies', params);
  }

  /** GET /api/v5/asset/balances — funding account balances. */
  getAssetBalances(params: { ccy?: string } = {}) {
    return this.get<Record<string, string>[]>('/api/v5/asset/balances', params);
  }

  /** GET /api/v5/asset/non-tradable-assets */
  getNonTradableAssets(params: { ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/asset/non-tradable-assets', params);
  }

  /** GET /api/v5/asset/asset-valuation — ccy = valuation unit (default BTC). */
  getAssetValuation(params: { ccy?: string } = {}) {
    return this.get<unknown[]>('/api/v5/asset/asset-valuation', params);
  }

  /** POST /api/v5/asset/transfer — between funding (6) and trading (18), or master↔sub. */
  transfer(params: OkxTransferRequest) {
    return this.post<Record<string, string>[]>('/api/v5/asset/transfer', params);
  }

  /** GET /api/v5/asset/transfer-state */
  async getTransferState(params: { transId?: string; clientId?: string; type?: string }) {
    if (!params.transId && !params.clientId) throw new Error('Either transId or clientId is required');
    return this.get<Record<string, string>[]>('/api/v5/asset/transfer-state', params);
  }

  /** GET /api/v5/asset/bills — funding account bills (last month). */
  getAssetBills(params: { ccy?: string; type?: string; thirdPartyType?: '1' | '2' | '5'; clientId?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<Record<string, string>[]>('/api/v5/asset/bills', params);
  }

  /** GET /api/v5/asset/bills-history — funding account bills (since 2021). pagingType 1 ts (default), 2 billId. */
  getAssetBillsHistory(
    params: { ccy?: string; type?: string; thirdPartyType?: '1' | '2' | '5'; clientId?: string; after?: string; before?: string; limit?: number; pagingType?: '1' | '2' } = {},
  ) {
    return this.get<Record<string, string>[]>('/api/v5/asset/bills-history', params);
  }

  /** GET /api/v5/asset/deposit-address */
  getDepositAddress(params: { ccy: string }) {
    return this.get<Record<string, unknown>[]>('/api/v5/asset/deposit-address', params);
  }

  /** GET /api/v5/asset/deposit-history */
  getDepositHistory(
    params: { ccy?: string; depId?: string; fromWdId?: string; txId?: string; type?: '3' | '4'; state?: string; after?: string; before?: string; limit?: number } = {},
  ) {
    return this.get<Record<string, string>[]>('/api/v5/asset/deposit-history', params);
  }

  /** GET /api/v5/asset/travel-rule/get-locked — deposits held for Travel Rule information. */
  getLockedTravelRuleDeposits() {
    return this.get<unknown[]>('/api/v5/asset/travel-rule/get-locked');
  }

  /** POST /api/v5/asset/travel-rule/unlock — submit originator info for a locked deposit. */
  unlockTravelRuleDeposit(params: { depId: string; questionnaire: Record<string, unknown> }) {
    return this.post<unknown[]>('/api/v5/asset/travel-rule/unlock', params);
  }

  /** POST /api/v5/asset/withdrawal — dest 4 on-chain, 3 internal. Fee is NOT included in amt. */
  withdraw(params: OkxWithdrawalRequest) {
    return this.post<Record<string, string>[]>('/api/v5/asset/withdrawal', params);
  }

  /** POST /api/v5/asset/cancel-withdrawal */
  cancelWithdrawal(params: { wdId: string }) {
    return this.post<Record<string, string>[]>('/api/v5/asset/cancel-withdrawal', params);
  }

  /** GET /api/v5/asset/withdrawal-history */
  getWithdrawalHistory(
    params: { ccy?: string; wdId?: string; clientId?: string; txId?: string; type?: '3' | '4'; state?: string; after?: string; before?: string; limit?: number } = {},
  ) {
    return this.get<Record<string, string>[]>('/api/v5/asset/withdrawal-history', params);
  }

  /** GET /api/v5/asset/deposit-withdraw-status — exactly one of wdId / txId (txId also needs ccy, to, chain). */
  getDepositWithdrawStatus(params: { wdId?: string; txId?: string; ccy?: string; to?: string; chain?: string }) {
    return this.get<unknown[]>('/api/v5/asset/deposit-withdraw-status', params);
  }

  /** GET /api/v5/asset/exchange-list — public; exchId values for Travel Rule recipient info. */
  getExchangeList() {
    return this.pub<{ exchId: string; exchName: string }[]>('/api/v5/asset/exchange-list');
  }

  /** POST /api/v5/asset/monthly-statement */
  applyMonthlyStatement(params: { month?: string } = {}) {
    return this.post<unknown[]>('/api/v5/asset/monthly-statement', params);
  }

  /** GET /api/v5/asset/monthly-statement */
  getMonthlyStatement(params: { month: string }) {
    return this.get<unknown[]>('/api/v5/asset/monthly-statement', params);
  }

  // ─── convert ───

  /** GET /api/v5/asset/convert/currencies */
  getConvertCurrencies() {
    return this.get<unknown[]>('/api/v5/asset/convert/currencies');
  }

  /** GET /api/v5/asset/convert/currency-pair */
  getConvertCurrencyPair(params: { fromCcy: string; toCcy: string; convertMode?: '0' | '1' }) {
    return this.get<unknown[]>('/api/v5/asset/convert/currency-pair', params);
  }

  /** POST /api/v5/asset/convert/estimate-quote — get a quote (quoteId) valid for a few seconds. Moves no funds. */
  estimateConvertQuote(params: {
    baseCcy: string;
    quoteCcy: string;
    side: OkxSide;
    rfqSz: string;
    rfqSzCcy: string;
    clQReqId?: string;
    tag?: string;
    convertMode?: '0' | '1';
  }) {
    return this.post<Record<string, string>[]>('/api/v5/asset/convert/estimate-quote', params);
  }

  /** POST /api/v5/asset/convert/trade — execute a quote. */
  convertTrade(params: {
    quoteId: string;
    baseCcy: string;
    quoteCcy: string;
    side: OkxSide;
    sz: string;
    szCcy: string;
    clTReqId?: string;
    tag?: string;
    convertMode?: '0' | '1';
  }) {
    return this.post<Record<string, string>[]>('/api/v5/asset/convert/trade', params);
  }

  /** GET /api/v5/asset/convert/history */
  getConvertHistory(params: { clTReqId?: string; after?: string; before?: string; limit?: number; tag?: string } = {}) {
    return this.get<unknown[]>('/api/v5/asset/convert/history', params);
  }

  // ═══ Sub-accounts (private, master key unless noted) ════════════════

  /** GET /api/v5/users/subaccount/list */
  getSubAccountList(params: { enable?: boolean; subAcct?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<Record<string, unknown>[]>('/api/v5/users/subaccount/list', params);
  }

  /** POST /api/v5/users/subaccount/create-subaccount — type 1 standard. */
  createSubAccount(params: { subAcct: string; type: string; label?: string; pwd?: string }) {
    return this.post<unknown[]>('/api/v5/users/subaccount/create-subaccount', params);
  }

  /** POST /api/v5/users/subaccount/apikey — perm read_only | trade (comma separated), ip up to 20. */
  createSubAccountApiKey(params: { subAcct: string; label: string; passphrase: string; perm?: string; ip?: string }) {
    return this.post<unknown[]>('/api/v5/users/subaccount/apikey', params);
  }

  /** GET /api/v5/users/subaccount/apikey */
  getSubAccountApiKey(params: { subAcct: string; apiKey?: string }) {
    return this.get<unknown[]>('/api/v5/users/subaccount/apikey', params);
  }

  /** POST /api/v5/users/subaccount/modify-apikey — ip "" unbinds every IP. */
  modifySubAccountApiKey(params: { subAcct: string; apiKey: string; label?: string; perm?: string; ip?: string }) {
    return this.post<unknown[]>('/api/v5/users/subaccount/modify-apikey', params);
  }

  /** POST /api/v5/users/subaccount/delete-apikey */
  deleteSubAccountApiKey(params: { subAcct: string; apiKey: string }) {
    return this.post<unknown[]>('/api/v5/users/subaccount/delete-apikey', params);
  }

  /** GET /api/v5/account/subaccount/balances — sub-account trading balance. */
  getSubAccountTradingBalance(params: { subAcct: string }) {
    return this.get<OkxBalance[]>('/api/v5/account/subaccount/balances', params);
  }

  /** GET /api/v5/asset/subaccount/balances — sub-account funding balance. */
  getSubAccountFundingBalance(params: { subAcct: string; ccy?: string }) {
    return this.get<Record<string, string>[]>('/api/v5/asset/subaccount/balances', params);
  }

  /** GET /api/v5/account/subaccount/max-withdrawal */
  getSubAccountMaxWithdrawal(params: { subAcct: string; ccy?: string }) {
    return this.get<unknown[]>('/api/v5/account/subaccount/max-withdrawal', params);
  }

  /** GET /api/v5/asset/subaccount/bills — master↔sub transfer history. type 0 master→sub, 1 sub→master. */
  getSubAccountBills(params: { ccy?: string; type?: '0' | '1'; subAcct?: string; after?: string; before?: string; limit?: number } = {}) {
    return this.get<unknown[]>('/api/v5/asset/subaccount/bills', params);
  }

  /** GET /api/v5/asset/subaccount/managed-subaccount-bills */
  getManagedSubAccountBills(
    params: { ccy?: string; type?: '0' | '1'; subAcct?: string; subUid?: string; after?: string; before?: string; limit?: number } = {},
  ) {
    return this.get<unknown[]>('/api/v5/asset/subaccount/managed-subaccount-bills', params);
  }

  /** POST /api/v5/asset/subaccount/transfer — master key moves funds between two sub-accounts. */
  subAccountTransfer(params: OkxSubAccountTransferRequest) {
    return this.post<Record<string, string>[]>('/api/v5/asset/subaccount/transfer', params);
  }

  /** POST /api/v5/users/subaccount/set-transfer-out — subAcct up to 20, comma separated. */
  setSubAccountTransferOut(params: { subAcct: string; canTransOut?: boolean }) {
    return this.post<unknown[]>('/api/v5/users/subaccount/set-transfer-out', params);
  }

  /** GET /api/v5/users/entrust-subaccount-list — custody trading sub-accounts. */
  getCustodySubAccountList(params: { subAcct?: string } = {}) {
    return this.get<unknown[]>('/api/v5/users/entrust-subaccount-list', params);
  }

  // ═══ WebSocket frames (the socket itself lives in ws.ts) ════════════

  /** Login frame: sign(timestamp_sec + 'GET' + '/users/self/verify'). */
  buildWsLoginMessage(): OkxWsMessage {
    const { apiKey, secretKey, passphrase } = this.creds;
    if (!apiKey) throw new Error('OKX API key not set');
    if (!secretKey) throw new Error('OKX secret key not set');
    if (!passphrase) throw new Error('OKX passphrase not set');
    const ts = ((Date.now() + this.timeOffsetMs) / 1000).toFixed(3);
    return { op: 'login', args: [okxWsLoginArgs({ apiKey, secretKey, passphrase }, ts)] };
  }

  buildSubscribeMessage(args: OkxWsArg[], id?: string): OkxWsMessage {
    return id ? { id, op: 'subscribe', args } : { op: 'subscribe', args };
  }

  buildUnsubscribeMessage(args: OkxWsArg[], id?: string): OkxWsMessage {
    return id ? { id, op: 'unsubscribe', args } : { op: 'unsubscribe', args };
  }

  // ═══ Unit helpers (pure) ════════════════════════════════════════════

  instTypeOf = units.instTypeOf;
  swapInstId = units.swapInstId;
  hedgePosSide = units.hedgePosSide;
  isOrderFinal = units.isOrderFinal;
  roundPriceToTick = units.roundPriceToTick;
  getContractValue = units.getContractValue;
  contractsToCoin = units.contractsToCoin;
  coinToContracts = units.coinToContracts;
  floorSzToLot = units.floorSzToLot;
  getQtyStepCoin = units.getQtyStepCoin;
  getMinQtyCoin = units.getMinQtyCoin;
  getMaxMarketQtyCoin = units.getMaxMarketQtyCoin;
  getMaxLimitQtyCoin = units.getMaxLimitQtyCoin;
  takerFeeRateOf = units.takerFeeRateOf;
  convertMinutesToBar = units.convertMinutesToBar;
  getPriceDigitFromTickSize = units.countDecimals;
  getAmountDigitFromQtyStep = units.countDecimals;
}

/** Rubik per-instrument stats params. */
export interface RubikInstParams {
  instId: string;
  period?: string;
  begin?: string | number;
  end?: string | number;
  limit?: number;
}

/** Rubik per-currency stats params. */
export interface RubikCcyParams {
  ccy: string;
  begin?: string | number;
  end?: string | number;
  period?: string;
}
