import { HttpError, requestRaw, type RawResponse } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { KiwoomApiMethods, type KiwoomApiId, type KiwoomRequestMap } from './api.generated';
import {
  buildCancelOrder,
  buildCandleRequest,
  buildFractionalBuy,
  buildFractionalCancel,
  buildFractionalSell,
  buildGoldCancel,
  buildGoldModify,
  buildGoldOrder,
  buildModifyOrder,
  buildReserveCancel,
  buildReserveModifyEnd,
  buildReserveModifyPrice,
  buildReserveOrder,
  buildSectorCandleRequest,
  buildStockOrder,
  buildUsCancel,
  buildUsCandleRequest,
  buildUsModify,
  buildUsOrder,
  buildUsReserveCancel,
  buildUsReserveOrder,
  normalizeUsExchange,
  usSymbol,
  type CancelOrderInput,
  type CandleRequest,
  type ModifyOrderInput,
  type ReserveOrderInput,
  type ReserveRef,
  type StockOrderInput,
  type Tif,
  type UsExchange,
  type UsOrderInput,
  type UsReserveOrderInput,
} from './builders';
import {
  AUTH_RETRY_CODES,
  KIWOOM_REST_URLS,
  KIWOOM_REVOKE_PATH,
  KIWOOM_TOKEN_PATH,
  KIWOOM_WS_PATH,
  KIWOOM_WS_URLS,
  RATE_LIMIT_CODES,
  SOFT_EMPTY_CODES,
} from './constants';
import { findEndpoint, type KiwoomEndpoint } from './endpoints';
import { KiwoomRealtime, type KiwoomRealtimeOptions } from './realtime';
import { credentialFingerprint, isTokenStale, MemoryTokenStore, parseKiwoomExpiry, type KiwoomToken, type KiwoomTokenStore } from './token';
import type { KiwoomCallOptions, KiwoomEnv, KiwoomPage, KiwoomPagedResult, KiwoomPayload } from './types';
import { hideFromInspection } from '../../core/inspect';

/**
 * Kiwoom Securities REST client (국내주식 + 미국주식, 실전/모의).
 * Docs: https://openapi.kiwoom.com (API guide) — machine-readable copy in github.com/Kiwoom-Securities/Kiwoom-REST-API.
 *
 * Every TR is `POST <host><category path>` with headers `api-id`, `authorization: Bearer <token>`,
 * `Content-Type: application/json;charset=UTF-8` and, for continuation, `cont-yn: Y` + `next-key`.
 * The response body always has `return_code` (0 = OK) and `return_msg`; continuation comes back in the
 * `cont-yn` / `next-key` response headers.
 *
 * Auth: OAuth client-credentials (au10001) with app key + secret key. Tokens are cached in an injectable
 * store keyed by env + credential fingerprint and re-issued shortly before `expires_dt`; an invalid-token
 * reply (8005/8031/8103 or HTTP 401) clears the cache and retries once.
 */
export interface KiwoomCredentials {
  appKey?: string;
  secretKey?: string;
}

export interface KiwoomClientOptions {
  /** `real` (api.kiwoom.com, default) or `mock` (mockapi.kiwoom.com — 모의투자, KRX only, its own app key). */
  env?: KiwoomEnv;
  /** Override the REST host. */
  baseUrl?: string;
  /** Override the WebSocket host (without path). */
  wsUrl?: string;
  /**
   * WebSocket path (default `/api/websocket`, the documented one for domestic and US). The legacy
   * `/api/dostk/websocket` / `/api/us/websocket` still answer (KIWOOM_LEGACY_WS_PATHS).
   */
  wsPath?: string;
  /** Token cache (default: in-memory). The CLI passes a FileTokenStore. */
  tokenStore?: KiwoomTokenStore;
  /** Use this access token as-is (no issuance, caching or auth retry). */
  accessToken?: string;
  timeoutMs?: number;
  /** Pause between continuation pages (default 250 ms) — bursts trip the 1700 request-rate limit. */
  pageDelayMs?: number;
  /** Re-issue the token this long before it expires (default 5 min). */
  tokenRefreshMarginMs?: number;
  /** Retries for query TRs rejected by the rate limit (1700/1701/1702, HTTP 429). Orders never retry. Default 2. */
  rateLimitRetries?: number;
  rateLimitBackoffMs?: number;
  /** WebSocket factory override (tests). */
  createSocket?: KiwoomRealtimeOptions['createSocket'];
}

/** Paging controls shared by the candle helpers. */
export interface CandleQuery {
  interval: string;
  /** Rows wanted; pages until reached (default: a single page, untrimmed). */
  count?: number;
  /** Resume from a previous result's `nextKey`. */
  nextKey?: string;
  maxPages?: number;
}

export interface KiwoomCandleResult {
  apiId: string;
  params: Record<string, string>;
  /** Response list key holding the bars. */
  listKey: string;
  /** Row field holding the bar time. */
  timeKey: 'cntr_tm' | 'dt';
  /** Merged payload (list trimmed to `count`). */
  data: KiwoomPayload;
  /** The bars (= data[listKey]), newest first. */
  rows: Array<Record<string, unknown>>;
  contYn: boolean;
  nextKey: string;
  pages: number;
}

const DEFAULTS = {
  timeoutMs: 30_000,
  pageDelayMs: 250,
  tokenRefreshMarginMs: 5 * 60_000,
  rateLimitRetries: 2,
  rateLimitBackoffMs: 1_000,
};

export class KiwoomClient extends KiwoomApiMethods {
  readonly env: KiwoomEnv;
  readonly baseUrl: string;
  readonly wsUrl: string;
  private readonly store: KiwoomTokenStore;
  private readonly opts: typeof DEFAULTS & KiwoomClientOptions;
  private memo?: KiwoomToken;
  private inflight?: Promise<KiwoomToken>;
  private readonly usExchangeCache = new Map<string, UsExchange>();

  constructor(
    private readonly creds: KiwoomCredentials = {},
    options: KiwoomClientOptions = {},
  ) {
    super();
    hideFromInspection(this, 'creds', 'memo'); // not listed by console.log / JSON.stringify
    this.opts = { ...DEFAULTS, ...stripUndefined(options) };
    this.env = options.env ?? 'real';
    if (!KIWOOM_REST_URLS[this.env]) throw new Error(`Invalid Kiwoom env "${String(this.env)}" (real | mock)`);
    this.baseUrl = (options.baseUrl ?? KIWOOM_REST_URLS[this.env]).replace(/\/$/, '');
    this.wsUrl = (options.wsUrl ?? KIWOOM_WS_URLS[this.env]).replace(/\/$/, '');
    this.store = options.tokenStore ?? new MemoryTokenStore();
  }

  // ─── OAuth (au10001 / au10002) ─────────────────────────────────────────

  /** au10001: issue a fresh access token and cache it. Concurrent callers share one request. */
  issueToken(): Promise<KiwoomToken> {
    this.inflight ??= this.fetchToken().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  /** A valid access token: fixed token → memory → store → newly issued. */
  async getAccessToken(): Promise<string> {
    if (this.opts.accessToken) return this.opts.accessToken;
    const cached = await this.getCachedToken();
    if (cached && !isTokenStale(cached, this.opts.tokenRefreshMarginMs)) return cached.token;
    return (await this.issueToken()).token;
  }

  /** The cached token for these credentials and env, if any (may be stale). */
  async getCachedToken(): Promise<KiwoomToken | undefined> {
    if (this.memo) return this.memo;
    const key = this.storeKey();
    const stored = key ? await this.store.load(key) : undefined;
    if (stored && stored.env === this.env) this.memo = stored;
    return this.memo;
  }

  /** Drop the cached token (memory and store). */
  async clearToken(): Promise<void> {
    this.memo = undefined;
    const key = this.storeKey();
    if (key) await this.store.clear(key);
  }

  /** au10002: revoke a token (default: the cached one) and clear the cache. */
  async revokeToken(token?: string): Promise<KiwoomPayload> {
    const { appKey, secretKey } = this.requireKeys();
    const target = token ?? this.opts.accessToken ?? (await this.getCachedToken())?.token;
    if (!target) throw new ExchangeError('kiwoom', undefined, 'no cached access token to revoke');
    const data = await this.postAuth(KIWOOM_REVOKE_PATH, { appkey: appKey, secretkey: secretKey, token: target });
    if (!token || token === this.memo?.token) await this.clearToken();
    return data;
  }

  // ─── generic TR transport ──────────────────────────────────────────────

  /**
   * One page of a TR. `params` is the native request body. Continuation: pass the previous page's
   * `nextKey` with `contYn: 'Y'`. Condition-search TRs (ka10171-ka10174, usa20280-usa20291) run over
   * the WebSocket transparently.
   */
  async request(apiId: string, params: object = {}, page: Pick<KiwoomCallOptions, 'contYn' | 'nextKey'> = {}): Promise<KiwoomPage> {
    const ep = findEndpoint(apiId);
    if (!ep) throw new ExchangeError('kiwoom', undefined, `unknown api-id "${apiId}" — use requestPath() for undocumented TRs`);
    if (ep.market === 'auth') throw new ExchangeError('kiwoom', undefined, `${ep.id} is the OAuth endpoint — use issueToken() / revokeToken()`);
    if (ep.transport === 'ws') return this.wsPage(ep, params as Record<string, unknown>, page);
    return this.requestPath(ep.path, ep.id, params, page, { write: ep.write });
  }

  /** Low-level POST to any path with an api-id (escape hatch for TRs missing from the table). */
  async requestPath(
    path: string,
    apiId: string,
    params: object = {},
    page: Pick<KiwoomCallOptions, 'contYn' | 'nextKey'> = {},
    opts: { write?: boolean } = {},
  ): Promise<KiwoomPage> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    let authRetried = false;
    let rateRetries = 0;
    for (;;) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json;charset=UTF-8',
        authorization: `Bearer ${await this.getAccessToken()}`,
        'api-id': apiId,
      };
      if (page.contYn) headers['cont-yn'] = page.contYn;
      if (page.nextKey) headers['next-key'] = page.nextKey;

      let res: RawResponse<unknown> | undefined;
      let httpErr: HttpError | undefined;
      try {
        res = await requestRaw(url, { method: 'POST', headers, body: params, timeoutMs: this.opts.timeoutMs });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        httpErr = err;
      }
      const status = res?.status ?? httpErr!.status;
      const data = (res?.data ?? httpErr?.body ?? {}) as KiwoomPayload;
      const code = returnCode(data);
      const msg = typeof data === 'object' && data ? String(data.return_msg ?? '') : String(data);

      if (!authRetried && !this.opts.accessToken && (status === 401 || isAuthRetry(code, msg))) {
        authRetried = true;
        await this.clearToken();
        continue;
      }
      if (!opts.write && rateRetries < this.opts.rateLimitRetries && (status === 429 || isRateLimited(code, msg))) {
        rateRetries += 1;
        await sleep(this.opts.rateLimitBackoffMs * rateRetries);
        continue;
      }
      if (httpErr) {
        if (code !== undefined && code !== 0) throw new ExchangeError('kiwoom', code, msg || `HTTP ${status}`, data);
        throw httpErr;
      }
      if (typeof data !== 'object' || data === null) throw new ExchangeError('kiwoom', undefined, `unexpected ${apiId} response: ${String(data).slice(0, 200)}`);
      if (code !== undefined && code !== 0 && !(SOFT_EMPTY_CODES.has(code) && !opts.write)) {
        throw new ExchangeError('kiwoom', code, msg || `${apiId} failed`, data);
      }
      return { apiId, data, contYn: res!.headers.get('cont-yn') === 'Y', nextKey: res!.headers.get('next-key') ?? '' };
    }
  }

  /** Execute a TR and return its payload; `opts.all` follows continuation and concatenates list fields. */
  async call(apiId: string, params: object = {}, opts: KiwoomCallOptions = {}): Promise<KiwoomPayload> {
    if (opts.all) return (await this.callAll(apiId, params, opts)).data;
    return (await this.request(apiId, params, opts)).data;
  }

  /** Typed variant of call(): `tr('ka10001', { stk_cd: '005930' })`. */
  tr<K extends KiwoomApiId>(apiId: K, params: KiwoomRequestMap[K], opts?: KiwoomCallOptions): Promise<KiwoomPayload> {
    return this.call(apiId, params, opts);
  }

  /** Yield pages while the server reports `cont-yn: Y` (up to `maxPages`, default 100), pausing `pageDelayMs` between pages. */
  async *paginate(apiId: string, params: object = {}, opts: KiwoomCallOptions = {}): AsyncGenerator<KiwoomPage> {
    const maxPages = opts.maxPages ?? 100;
    let page = await this.request(apiId, params, { contYn: opts.contYn, nextKey: opts.nextKey });
    yield page;
    for (let n = 1; n < maxPages && page.contYn && page.nextKey; n++) {
      if (this.opts.pageDelayMs > 0) await sleep(this.opts.pageDelayMs);
      page = await this.request(apiId, params, { contYn: 'Y', nextKey: page.nextKey });
      yield page;
    }
  }

  /**
   * Follow continuation and merge pages: list fields (documented `lists`, or any array) are concatenated,
   * scalar fields come from the last page. Stops at `maxPages`, at `maxRows` rows of the primary list, or
   * when the server has no more data. The returned `contYn`/`nextKey` let a caller resume later.
   */
  async callAll(apiId: string, params: object = {}, opts: KiwoomCallOptions = {}): Promise<KiwoomPagedResult> {
    const ep = findEndpoint(apiId);
    const acc = new Map<string, unknown[]>();
    let last: KiwoomPage | undefined;
    let pages = 0;
    for await (const page of this.paginate(apiId, params, opts)) {
      pages += 1;
      last = page;
      const keys = new Set([...(ep?.lists ?? []), ...Object.keys(page.data).filter((k) => Array.isArray(page.data[k]))]);
      for (const k of keys) {
        const rows = page.data[k];
        if (!Array.isArray(rows)) continue;
        if (!acc.has(k)) acc.set(k, []);
        acc.get(k)!.push(...rows);
      }
      const primary = ep?.lists[0] ?? [...acc.keys()][0];
      if (opts.maxRows !== undefined && primary && (acc.get(primary)?.length ?? 0) >= opts.maxRows) break;
    }
    const data: KiwoomPayload = { ...last!.data };
    for (const [k, rows] of acc) data[k] = rows;
    return { ...last!, data, pages };
  }

  // ─── charts (paged) ────────────────────────────────────────────────────

  /**
   * Stock candles (ka10079 tick, ka10080 minute, ka10081 day, ka10082 week, ka10083 month, ka10094 year; with
   * `regular` the 정규장-only ka11079-ka11094), newest first as Kiwoom returns them. Pages until `count` rows
   * (default: one page) and trims to `count`; pass the returned `nextKey` back to continue further into the past.
   */
  getCandles(o: CandleQuery & { symbol: string; baseDate?: string; adjusted?: boolean; exchange?: string; regular?: boolean }): Promise<KiwoomCandleResult> {
    return this.fetchCandles(buildCandleRequest(o), o);
  }

  /** Sector index candles (ka20004-ka20008, ka20019). Index values are ×100 integers. */
  getSectorCandles(o: CandleQuery & { sector: string; baseDate?: string }): Promise<KiwoomCandleResult> {
    return this.fetchCandles(buildSectorCandleRequest(o), o);
  }

  /** US candles (usa06010-usa06016). The exchange is looked up via usa10098 when omitted. */
  async getUsCandles(o: CandleQuery & { symbol: string; exchange?: string; startDate?: string; adjusted?: boolean; krw?: boolean }): Promise<KiwoomCandleResult> {
    const exchange = o.exchange ?? (await this.resolveUsExchange(o.symbol));
    return this.fetchCandles(buildUsCandleRequest({ ...o, exchange }), o);
  }

  private async fetchCandles(req: CandleRequest, q: CandleQuery): Promise<KiwoomCandleResult> {
    const start = q.nextKey ? { contYn: 'Y' as const, nextKey: q.nextKey } : {};
    const res = q.count
      ? await this.callAll(req.apiId, req.params, { ...start, maxRows: q.count, maxPages: q.maxPages ?? 1000 })
      : { ...(await this.request(req.apiId, req.params, start)), pages: 1 };
    const data: KiwoomPayload = { ...res.data };
    let rows = Array.isArray(data[req.listKey]) ? (data[req.listKey] as Array<Record<string, unknown>>) : [];
    if (q.count) data[req.listKey] = rows = rows.slice(0, q.count);
    return { apiId: req.apiId, params: req.params, listKey: req.listKey, timeKey: req.timeKey, data, rows, contYn: res.contYn, nextKey: res.nextKey, pages: res.pages };
  }

  // ─── orders (validated builders → native TRs) ──────────────────────────

  /** kt10000/kt10001 (cash) or kt10006/kt10007 (credit). Returns `{ ord_no, dmst_stex_tp, … }`. */
  placeOrder(o: StockOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildStockOrder(o);
    return this.call(apiId, params);
  }

  buy(o: Omit<StockOrderInput, 'side'>): Promise<KiwoomPayload> {
    return this.placeOrder({ ...o, side: 'buy' });
  }

  sell(o: Omit<StockOrderInput, 'side'>): Promise<KiwoomPayload> {
    return this.placeOrder({ ...o, side: 'sell' });
  }

  /** kt10002 / kt10008 (credit). `qty: '0'` modifies the whole remaining quantity. */
  modifyOrder(o: ModifyOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildModifyOrder(o);
    return this.call(apiId, params);
  }

  /** kt10003 / kt10009 (credit). Default qty '0' cancels everything remaining. */
  cancelOrder(o: CancelOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildCancelOrder(o);
    return this.call(apiId, params);
  }

  /** 금현물 kt50000/kt50001. */
  placeGoldOrder(o: { side: 'buy' | 'sell'; symbol: string; qty: string; price: string; tif?: Tif }): Promise<KiwoomPayload> {
    const { apiId, params } = buildGoldOrder(o);
    return this.call(apiId, params);
  }

  modifyGoldOrder(o: { symbol: string; orderId: string; qty: string; price: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildGoldModify(o);
    return this.call(apiId, params);
  }

  cancelGoldOrder(o: { symbol: string; orderId: string; qty?: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildGoldCancel(o);
    return this.call(apiId, params);
  }

  /** 미국주식 ust20000/ust20001. */
  placeUsOrder(o: UsOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildUsOrder(o);
    return this.call(apiId, params);
  }

  modifyUsOrder(o: { symbol: string; exchange: string; orderId: string; price?: string; stopPrice?: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildUsModify(o);
    return this.call(apiId, params);
  }

  cancelUsOrder(o: { symbol: string; exchange: string; orderId: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildUsCancel(o);
    return this.call(apiId, params);
  }

  /** 예약주문 kt03311/kt03312 (cash) or kt03315/kt03316 (신용/대출). Returns the registration (rgst_dt/rgst_seq…). */
  placeReserveOrder(o: ReserveOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildReserveOrder(o);
    return this.call(apiId, params);
  }

  /** kt03313 예약주문 취소. */
  cancelReserveOrder(o: ReserveRef & { orderDate: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildReserveCancel(o);
    return this.call(apiId, params);
  }

  /** kt03320 예약주문 단가 정정. */
  modifyReservePrice(o: ReserveRef & { symbol: string; price: string; type?: string; exchange?: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildReserveModifyPrice(o);
    return this.call(apiId, params);
  }

  /** kt03321 기간예약주문 종료일자 정정. */
  modifyReserveEndDate(o: ReserveRef & { symbol: string; start: string; end: string; exchange?: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildReserveModifyEnd(o);
    return this.call(apiId, params);
  }

  /** 소수점 kt14401: buy by KRW amount (1,000-won steps). */
  buyFractional(o: { symbol: string; amount: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildFractionalBuy(o);
    return this.call(apiId, params);
  }

  /** 소수점 kt14402: sell by quantity (0.001-share steps). */
  sellFractional(o: { symbol: string; qty: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildFractionalSell(o);
    return this.call(apiId, params);
  }

  /** 소수점 kt14403: cancel a pending fractional order. */
  cancelFractional(o: { symbol: string; requestNo: string; executionDate: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildFractionalCancel(o);
    return this.call(apiId, params);
  }

  /** 미국주식 예약주문 ust21200 / ust21201. */
  placeUsReserveOrder(o: UsReserveOrderInput): Promise<KiwoomPayload> {
    const { apiId, params } = buildUsReserveOrder(o);
    return this.call(apiId, params);
  }

  /** 미국주식 예약주문 취소 ust21203. */
  cancelUsReserveOrder(o: { symbol: string; exchange: string; reservationNo: string; date: string }): Promise<KiwoomPayload> {
    const { apiId, params } = buildUsReserveCancel(o);
    return this.call(apiId, params);
  }

  /** US exchange code (ND/NY/NA) for a ticker via usa10098, cached per client. */
  async resolveUsExchange(symbol: string): Promise<UsExchange> {
    const stk = usSymbol(symbol);
    const hit = this.usExchangeCache.get(stk);
    if (hit) return hit;
    const data = await this.call('usa10098', { stk_cd: stk });
    const rows = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    const row = rows.find((r) => String(r.stk_cd ?? '').toUpperCase() === stk) ?? rows[0];
    if (!row?.stex_tp) throw new ExchangeError('kiwoom', undefined, `no US exchange found for ${stk}`, data);
    const ex = normalizeUsExchange(String(row.stex_tp));
    this.usExchangeCache.set(stk, ex);
    return ex;
  }

  // ─── WebSocket ─────────────────────────────────────────────────────────

  /** A realtime/condition-search connection sharing this client's token cache. Call `connect()` on it. */
  realtime(opts: Partial<Omit<KiwoomRealtimeOptions, 'getToken' | 'url'>> = {}): KiwoomRealtime {
    const market = opts.market ?? 'domestic';
    return new KiwoomRealtime({
      createSocket: this.opts.createSocket,
      ...opts,
      market,
      url: `${this.wsUrl}${this.opts.wsPath ?? KIWOOM_WS_PATH}`,
      getToken: () => this.getAccessToken(),
      onAuthFailure: this.opts.accessToken ? undefined : () => this.clearToken(),
    });
  }

  private async wsPage(ep: KiwoomEndpoint, params: Record<string, unknown>, page: Pick<KiwoomCallOptions, 'contYn' | 'nextKey'>): Promise<KiwoomPage> {
    const rt = this.realtime({ market: ep.market === 'us' ? 'us' : 'domestic', reconnect: false, heartbeatMs: 0, staleMs: 0 });
    const body: Record<string, unknown> = { ...params, trnm: ep.trnm };
    if (page.contYn) body.cont_yn = page.contYn;
    if (page.nextKey) body.next_key = page.nextKey;
    try {
      await rt.connect();
      // CNSRREQ needs a CNSRLST first on the same connection (guide, ka10172/ka10173)
      if (/CNSRREQ$/.test(ep.trnm ?? '')) await rt.ensureConditionList();
      const data = await rt.request(body as { trnm: string });
      return { apiId: ep.id, data, contYn: data.cont_yn === 'Y', nextKey: String(data.next_key ?? '') };
    } finally {
      rt.close();
    }
  }

  // ─── internals ─────────────────────────────────────────────────────────

  private storeKey(): string | undefined {
    const { appKey, secretKey } = this.creds;
    return appKey && secretKey ? `${this.env}:${credentialFingerprint(appKey, secretKey)}` : undefined;
  }

  private requireKeys(): { appKey: string; secretKey: string } {
    const { appKey, secretKey } = this.creds;
    if (!appKey || !secretKey) throw new ExchangeError('kiwoom', undefined, 'appKey and secretKey are required');
    return { appKey, secretKey };
  }

  private async fetchToken(): Promise<KiwoomToken> {
    const { appKey, secretKey } = this.requireKeys();
    const data = await this.postAuth(KIWOOM_TOKEN_PATH, { grant_type: 'client_credentials', appkey: appKey, secretkey: secretKey });
    if (typeof data.token !== 'string' || !data.token) throw new ExchangeError('kiwoom', returnCode(data), 'token response has no token', redactToken(data));
    const expiresDt = String(data.expires_dt ?? '');
    const parsed = parseKiwoomExpiry(expiresDt);
    const token: KiwoomToken = {
      token: data.token,
      tokenType: String(data.token_type ?? 'bearer'),
      expiresDt,
      // Unparseable expiry → assume 12 h; the auth retry covers a wrong guess.
      expiresAt: Number.isFinite(parsed) ? parsed : Date.now() + 12 * 3_600_000,
      env: this.env,
      issuedAt: Date.now(),
    };
    this.memo = token;
    await this.store.save(this.storeKey()!, token);
    return token;
  }

  private async postAuth(path: string, body: Record<string, string>): Promise<KiwoomPayload> {
    let data: KiwoomPayload;
    try {
      data = (await requestRaw<KiwoomPayload>(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json;charset=UTF-8' },
        body,
        timeoutMs: this.opts.timeoutMs,
      })).data;
    } catch (err) {
      if (err instanceof HttpError && err.body && typeof err.body === 'object') {
        const b = err.body as KiwoomPayload;
        throw new ExchangeError('kiwoom', returnCode(b) ?? err.status, String(b.return_msg ?? `HTTP ${err.status}`), redactToken(b));
      }
      throw err;
    }
    const code = returnCode(data);
    if (code !== undefined && code !== 0) throw new ExchangeError('kiwoom', code, String(data.return_msg ?? 'auth request failed'), redactToken(data));
    return data ?? {};
  }
}

function returnCode(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const v = (data as KiwoomPayload).return_code;
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Kiwoom sometimes sends a generic code with the specific one embedded: `[8005:Token이 유효하지 않습니다]`. */
function embeddedCode(msg: string): number | undefined {
  const m = /\[(\d{3,5}):|CODE=(\d{3,5})/.exec(msg);
  return m ? Number(m[1] ?? m[2]) : undefined;
}

function isAuthRetry(code: number | undefined, msg: string): boolean {
  if (code !== undefined && AUTH_RETRY_CODES.has(code)) return true;
  const e = embeddedCode(msg);
  return e !== undefined && AUTH_RETRY_CODES.has(e);
}

function isRateLimited(code: number | undefined, msg: string): boolean {
  if (code !== undefined && RATE_LIMIT_CODES.has(code)) return true;
  const e = embeddedCode(msg);
  return e !== undefined && RATE_LIMIT_CODES.has(e);
}

function redactToken(data: KiwoomPayload): KiwoomPayload {
  return data && typeof data === 'object' && 'token' in data ? { ...data, token: '***' } : data;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
