import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import { BinanceApiError, type BinanceCredentials, type BinanceSecurity } from './base';
import { binanceHosts, type BinanceEnv } from './constants';
import type { CmAlgoOrderParams, CmModifyOrderParams, CmNewOrderParams } from './coinm';
import type { UmAlgoOrderParams, UmModifyOrderParams, UmNewOrderParams } from './futures';
import { BinanceSigner, canonicalFilter, signWsParams, type BinanceParams } from './signing';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';
import { quoteUnsafeIntegers } from './lossless-json';
import { hideFromInspection } from '../../core/inspect';
import type {
  SpotCancelReplaceParams, SpotLegacyOcoParams, SpotNewOrderParams, SpotOcoListParams, SpotOpoListParams, SpotOpocoListParams,
  SpotOtoListParams, SpotOtocoListParams, SpotSorOrderParams, SpotSymbolStatus,
} from './spot';

/**
 * Binance WebSocket API (request/response over one socket) for Spot, USDⓈ-M and COIN-M.
 *
 *   spot     wss://ws-api.binance.com:443/ws-api/v3   (testnet ws-api.testnet.binance.vision, demo demo-ws-api.binance.com)
 *   USDⓈ-M   wss://ws-fapi.binance.com/ws-fapi/v1     (testnet testnet.binancefuture.com/ws-fapi/v1)
 *   COIN-M   wss://ws-dapi.binance.com/ws-dapi/v1     (testnet testnet.binancefuture.com/ws-dapi/v1)
 *
 * Request `{id, method, params}`; response `{id, status, result | error, rateLimits?}`.
 * SIGNED methods: `apiKey` + `timestamp` (+ `recvWindow`) + `signature`, where the signature covers every param
 * except `signature`, sorted by name, as unencoded `k=v` joined with `&` (HMAC hex, RSA/Ed25519 base64).
 * After a successful `session.logon` (Ed25519 keys only) `apiKey`/`signature` are omitted; `timestamp` stays.
 * USER_STREAM methods of the futures APIs (`userDataStream.start|ping|stop`) send `apiKey` only.
 */

export type WsApiProduct = 'spot' | 'futures' | 'coinm';

export interface WsApiMethod {
  security: BinanceSecurity;
  /** Changes state (orders, cancels, listenKeys) → the CLI asks for --yes. */
  write?: boolean;
}

const S: WsApiMethod = { security: 'SIGNED' };
const W: WsApiMethod = { security: 'SIGNED', write: true };
const N: WsApiMethod = { security: 'NONE' };
const K: WsApiMethod = { security: 'KEY' };
const KW: WsApiMethod = { security: 'KEY', write: true };

/** Spot WebSocket API methods (web-socket-api.md), with their security type. */
export const SPOT_WS_METHODS: Readonly<Record<string, WsApiMethod>> = {
  ping: N, time: N, exchangeInfo: N, executionRules: N,
  depth: N, 'trades.recent': N, 'trades.historical': N, 'trades.aggregate': N, 'blockTrades.historical': N, klines: N, uiKlines: N,
  avgPrice: N, 'ticker.24hr': N, 'ticker.tradingDay': N, ticker: N, 'ticker.price': N, 'ticker.book': N, referencePrice: N, 'referencePrice.calculation': N,
  'session.logon': S, 'session.status': N, 'session.logout': N, 'session.subscriptions': N,
  'order.place': W, 'order.test': W, 'order.status': S, 'order.cancel': W, 'order.cancelReplace': W, 'order.amend.keepPriority': W,
  'openOrders.status': S, 'openOrders.cancelAll': W,
  'orderList.place': W, 'orderList.place.oco': W, 'orderList.place.oto': W, 'orderList.place.otoco': W, 'orderList.place.opo': W, 'orderList.place.opoco': W,
  'orderList.status': S, 'orderList.cancel': W, 'openOrderLists.status': S, 'sor.order.place': W, 'sor.order.test': W,
  'account.status': S, 'account.commission': S, 'account.rateLimits.orders': S, allOrders: S, allOrderLists: S, myTrades: S,
  myPreventedMatches: S, myAllocations: S, myFilters: S, 'order.amendments': S,
  'userDataStream.subscribe': K, 'userDataStream.subscribe.signature': S, 'userDataStream.unsubscribe': N,
};

const FUTURES_COMMON: Record<string, WsApiMethod> = {
  'session.logon': S, 'session.status': N, 'session.logout': N,
  'account.status': S, 'account.balance': S, 'account.position': S,
  'order.place': W, 'order.modify': W, 'order.cancel': W, 'order.status': S, 'algoOrder.place': W, 'algoOrder.cancel': W,
  'userDataStream.start': KW, 'userDataStream.ping': KW, 'userDataStream.stop': KW,
};

/** USDⓈ-M WebSocket API methods. */
export const UM_WS_METHODS: Readonly<Record<string, WsApiMethod>> = {
  ...FUTURES_COMMON,
  depth: N, 'ticker.price': N, 'ticker.book': N,
  'v2/account.status': S, 'v2/account.balance': S, 'v2/account.position': S,
};

/** COIN-M WebSocket API methods. */
export const CM_WS_METHODS: Readonly<Record<string, WsApiMethod>> = { ...FUTURES_COMMON };

export const WS_API_METHODS: Readonly<Record<WsApiProduct, Readonly<Record<string, WsApiMethod>>>> = { spot: SPOT_WS_METHODS, futures: UM_WS_METHODS, coinm: CM_WS_METHODS };

export function wsApiUrl(product: WsApiProduct, env: BinanceEnv = 'prod'): string {
  const h = binanceHosts(env);
  return product === 'spot' ? h.spotWsApi : product === 'futures' ? h.umWsApi : h.cmWsApi;
}

/** Minimal socket surface (the `ws` package's WebSocket satisfies it; tests inject a fake). */
export interface WsApiSocket {
  readyState: number;
  send(data: string): void;
  close(): void;
  on(event: 'open', fn: () => void): unknown;
  on(event: 'message', fn: (data: WebSocket.RawData) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  on(event: 'close', fn: (code: number, reason: Buffer) => void): unknown;
}

export interface BinanceWsApiOptions {
  env?: BinanceEnv;
  /** Override the WebSocket API URL. */
  url?: string;
  /** `recvWindow` added to SIGNED requests that don't pass one. */
  recvWindow?: number;
  /** Offset (ms) added to the local clock for `timestamp`. */
  timeOffsetMs?: number;
  now?: () => number;
  /** false → connect with `?returnRateLimits=false`. */
  returnRateLimits?: boolean;
  /** Per-request timeout, default 30 s. */
  timeoutMs?: number;
  /** Pushed messages that are not responses (spot user data `{subscriptionId, event}`, `serverShutdown`, …). */
  onEvent?: (msg: unknown) => void;
  /** Socket errors and id-less error frames (e.g. a revoked session, status 401). */
  onError?: (err: Error) => void;
  onClose?: (code: number, reason: string) => void;
  /** Socket factory (tests). */
  socketFactory?: (url: string) => WsApiSocket;
}

export interface WsApiRequest {
  id: string;
  method: string;
  params: BinanceParams;
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** Shared WebSocket API transport. Use the product classes below for typed methods. */
export class BinanceWsApi {
  readonly url: string;
  readonly env: BinanceEnv;
  readonly methods: Readonly<Record<string, WsApiMethod>>;
  timeOffsetMs: number;
  /** true after a successful `session.logon` (cleared by `session.logout`). */
  sessionAuthenticated = false;
  /** `rateLimits` of the last response that carried them. */
  lastRateLimits?: unknown;
  protected readonly signer?: BinanceSigner;
  private socket?: WsApiSocket;
  private opening?: Promise<void>;
  private readonly pending = new Map<string, Pending>();

  constructor(
    readonly product: WsApiProduct,
    protected readonly creds: BinanceCredentials = {},
    protected readonly opts: BinanceWsApiOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'signer'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'prod';
    this.methods = WS_API_METHODS[product];
    const base = opts.url ?? wsApiUrl(product, this.env);
    this.url = opts.returnRateLimits === false ? `${base}${base.includes('?') ? '&' : '?'}returnRateLimits=false` : base;
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
    if (creds.signer) this.signer = creds.signer;
    else if (creds.privateKey || creds.secretKey) {
      this.signer = new BinanceSigner({ secretKey: creds.secretKey, privateKey: creds.privateKey, privateKeyPassphrase: creds.privateKeyPassphrase });
    }
  }

  timestamp(): number {
    return (this.opts.now ? this.opts.now() : Date.now()) + this.timeOffsetMs;
  }

  /** Security type of a method (unknown methods → NONE; use `request()` to choose one explicitly). */
  securityOf(method: string): BinanceSecurity {
    return this.methods[method]?.security ?? 'NONE';
  }

  /**
   * Build the exact request frame (pure apart from the clock and a random id). Exposed for tests and dry runs.
   */
  buildRequest(method: string, params: BinanceParams = {}, security: BinanceSecurity = this.securityOf(method), id: string = randomUUID()): WsApiRequest {
    const p: BinanceParams = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p[k] = v;
    if (p.filter && typeof p.filter === 'object' && !Array.isArray(p.filter)) p.filter = canonicalFilter(p.filter as Record<string, string[]>);
    const logon = method === 'session.logon';
    if (security === 'KEY') {
      if (!this.sessionAuthenticated) p.apiKey = this.requireApiKey();
    } else if (security === 'SIGNED') {
      if (p.recvWindow === undefined && this.opts.recvWindow !== undefined) p.recvWindow = this.opts.recvWindow;
      p.timestamp = this.timestamp();
      if (logon || !this.sessionAuthenticated) {
        if (!this.signer) throw new BinanceApiError(undefined, 'secretKey (HMAC) or privateKey (RSA/Ed25519) is required for signed WebSocket API methods', undefined);
        if (logon && this.signer.keyType !== 'ed25519') throw new BinanceApiError(undefined, 'session.logon supports Ed25519 API keys only', undefined);
        p.apiKey = this.requireApiKey();
        return { id, method, params: signWsParams(this.signer, p) };
      }
    }
    return { id, method, params: p };
  }

  /** Open the socket (idempotent). */
  connect(): Promise<void> {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.opening) return this.opening;
    this.opening = new Promise<void>((resolve, reject) => {
      const socket = this.opts.socketFactory ? this.opts.socketFactory(this.url) : (new WebSocket(this.url) as unknown as WsApiSocket);
      this.socket = socket;
      let opened = false;
      socket.on('open', () => {
        opened = true;
        resolve();
      });
      socket.on('message', guarded((data) => this.onMessage(data), () => undefined));
      socket.on('error', (err) => {
        if (!opened) reject(err);
        this.opts.onError?.(err);
      });
      socket.on('close', (code, reason) => {
        this.opening = undefined;
        this.sessionAuthenticated = false;
        const err = new BinanceApiError(undefined, `WebSocket API connection closed (${code}${reason?.length ? ` ${reason.toString()}` : ''})`, undefined);
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(err);
          this.pending.delete(id);
        }
        if (!opened) reject(err);
        this.opts.onClose?.(code, reason?.toString() ?? '');
      });
    });
    return this.opening;
  }

  /** Send one request and resolve its `result` (rejects with BinanceApiError on an error response). */
  async request<T = unknown>(method: string, params: BinanceParams = {}, security: BinanceSecurity = this.securityOf(method)): Promise<T> {
    const frame = this.buildRequest(method, params, security);
    await this.connect();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(frame.id);
        reject(new BinanceApiError(undefined, `WebSocket API request timed out: ${method} — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`, undefined));
      }, this.opts.timeoutMs ?? 30_000);
      this.pending.set(frame.id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket!.send(JSON.stringify(frame));
    });
  }

  /** Call a documented method by name (security from the method table). */
  call<T = unknown>(method: string, params: BinanceParams = {}): Promise<T> {
    return this.request<T>(method, params);
  }

  close(): void {
    const s = this.socket;
    dropFurtherFrames(s);
    if (s && (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING)) s.close();
  }

  // ─── Session (all three APIs) ──────────────────────────────────────────

  /** session.logon — authenticate the connection (Ed25519 keys only). Weight 2. */
  async sessionLogon(params: { recvWindow?: number } = {}) {
    const res = await this.request('session.logon', params);
    this.sessionAuthenticated = true;
    return res;
  }

  /** session.status — weight 2 */
  sessionStatus() {
    return this.request('session.status');
  }

  /** session.logout — weight 2 */
  async sessionLogout() {
    const res = await this.request('session.logout');
    this.sessionAuthenticated = false;
    return res;
  }

  private requireApiKey(): string {
    if (!this.creds.apiKey) throw new BinanceApiError(undefined, 'apiKey is required for this WebSocket API method', undefined);
    return this.creds.apiKey;
  }

  private onMessage(data: WebSocket.RawData): void {
    const text = Array.isArray(data) ? Buffer.concat(data).toString('utf-8') : Buffer.from(data as ArrayBuffer).toString('utf-8');
    let msg: { id?: unknown; status?: number; result?: unknown; error?: { code?: number; msg?: string; data?: unknown }; rateLimits?: unknown };
    try {
      msg = JSON.parse(quoteUnsafeIntegers(text)); // ids beyond 2^53 stay exact (as strings)
    } catch {
      this.opts.onEvent?.(text);
      return;
    }
    const id = msg && msg.id !== undefined && msg.id !== null ? String(msg.id) : undefined;
    const p = id !== undefined ? this.pending.get(id) : undefined;
    if (!p) {
      if (msg && msg.error && msg.status !== undefined) {
        this.opts.onError?.(new BinanceApiError(msg.error.code, `${msg.error.msg ?? 'error'} (ws-api, status ${msg.status})`, msg.status, msg));
      } else {
        this.opts.onEvent?.(msg);
      }
      return;
    }
    clearTimeout(p.timer);
    this.pending.delete(id!);
    if (msg.rateLimits !== undefined) this.lastRateLimits = msg.rateLimits;
    if (msg.status === 200 && !msg.error) p.resolve(msg.result);
    else p.reject(new BinanceApiError(msg.error?.code, `${msg.error?.msg ?? `status ${msg.status}`} (ws-api ${p.method})`, msg.status, msg.error ?? msg));
  }
}

type Recv = { recvWindow?: number };
type NoRecv<T> = Omit<T, 'recvWindow'> & Recv;
type Symbols = { symbol?: string; symbols?: string[]; symbolStatus?: SpotSymbolStatus };
type Kline = { symbol: string; interval: string; startTime?: number; endTime?: number; timeZone?: string; limit?: number };
type OrderRef = { symbol: string; orderId?: number; origClientOrderId?: string } & Recv;
type UdsFilter = { filter?: Record<string, string[]> };

/** Spot WebSocket API (`web-socket-api.md`). Method names follow the WS method (`order.place` → `orderPlace`). */
export class BinanceSpotWsApi extends BinanceWsApi {
  constructor(creds: BinanceCredentials = {}, opts: BinanceWsApiOptions = {}) {
    super('spot', creds, opts);
  }

  // General
  /** ping — weight 1 */
  ping() { return this.request('ping'); }
  /** time — weight 1 */
  time() { return this.request<{ serverTime: number }>('time'); }
  /** exchangeInfo — weight 20 */
  exchangeInfo(p: { symbol?: string; symbols?: string[]; permissions?: string | string[]; showPermissionSets?: boolean; symbolStatus?: SpotSymbolStatus } = {}) { return this.request('exchangeInfo', p); }
  /** executionRules — weight 2 per symbol / 40 */
  executionRules(p: Symbols = {}) { return this.request('executionRules', p); }

  // Market data
  /** depth — weight 5…500 by limit */
  depth(p: { symbol: string; limit?: number; symbolStatus?: SpotSymbolStatus }) { return this.request('depth', p); }
  /** trades.recent — weight 25 */
  tradesRecent(p: { symbol: string; limit?: number }) { return this.request('trades.recent', p); }
  /** trades.historical — weight 25 */
  tradesHistorical(p: { symbol: string; fromId?: number; limit?: number }) { return this.request('trades.historical', p); }
  /** trades.aggregate — weight 4 */
  tradesAggregate(p: { symbol: string; fromId?: number; startTime?: number; endTime?: number; limit?: number }) { return this.request('trades.aggregate', p); }
  /** blockTrades.historical — weight 25 */
  blockTradesHistorical(p: { symbol: string; fromId: number; limit?: number }) { return this.request('blockTrades.historical', p); }
  /** klines — weight 2 */
  klines(p: Kline) { return this.request('klines', p); }
  /** uiKlines — weight 2 */
  uiKlines(p: Kline) { return this.request('uiKlines', p); }
  /** avgPrice — weight 2 */
  avgPrice(p: { symbol: string }) { return this.request('avgPrice', p); }
  /** ticker.24hr — weight 2…80 */
  ticker24hr(p: Symbols & { type?: 'FULL' | 'MINI' } = {}) { return this.request('ticker.24hr', p); }
  /** ticker.tradingDay — weight 4 per symbol */
  tickerTradingDay(p: Symbols & { timeZone?: string; type?: 'FULL' | 'MINI' }) { return this.request('ticker.tradingDay', p); }
  /** ticker — rolling window; weight 4 per symbol */
  ticker(p: Symbols & { windowSize?: string; type?: 'FULL' | 'MINI' }) { return this.request('ticker', p); }
  /** ticker.price — weight 2 / 4 */
  tickerPrice(p: Symbols = {}) { return this.request('ticker.price', p); }
  /** ticker.book — weight 2 / 4 */
  tickerBook(p: Symbols = {}) { return this.request('ticker.book', p); }
  /** referencePrice — weight 2 */
  referencePrice(p: { symbol: string }) { return this.request('referencePrice', p); }
  /** referencePrice.calculation — weight 2 */
  referencePriceCalculation(p: { symbol: string; symbolStatus?: SpotSymbolStatus }) { return this.request('referencePrice.calculation', p); }

  // Session
  /** session.subscriptions — active user-data subscriptions of this session. Weight 2. */
  sessionSubscriptions() { return this.request('session.subscriptions'); }

  // Trading
  /** order.place — weight 1 */
  orderPlace(p: SpotNewOrderParams) { return this.request('order.place', p as unknown as BinanceParams); }
  /** order.test — weight 1 / 20 with computeCommissionRates */
  orderTest(p: SpotNewOrderParams & { computeCommissionRates?: boolean }) { return this.request('order.test', p as unknown as BinanceParams); }
  /** order.status — weight 4 */
  orderStatus(p: OrderRef) { return this.request('order.status', p); }
  /** order.cancel — weight 1 */
  orderCancel(p: OrderRef & { newClientOrderId?: string; cancelRestrictions?: 'ONLY_NEW' | 'ONLY_PARTIALLY_FILLED' }) { return this.request('order.cancel', p); }
  /** order.cancelReplace — weight 1 */
  orderCancelReplace(p: SpotCancelReplaceParams) { return this.request('order.cancelReplace', p as unknown as BinanceParams); }
  /** order.amend.keepPriority — weight 4 */
  orderAmendKeepPriority(p: OrderRef & { newClientOrderId?: string; newQty: string }) { return this.request('order.amend.keepPriority', p); }
  /** openOrders.status — weight 6 / 80 */
  openOrdersStatus(p: { symbol?: string } & Recv = {}) { return this.request('openOrders.status', p); }
  /** openOrders.cancelAll — weight 1 */
  openOrdersCancelAll(p: { symbol: string } & Recv) { return this.request('openOrders.cancelAll', p); }
  /** orderList.place — legacy OCO (deprecated). Weight 1. */
  orderListPlace(p: SpotLegacyOcoParams) { return this.request('orderList.place', p as unknown as BinanceParams); }
  /** orderList.place.oco — weight 1 */
  orderListPlaceOco(p: SpotOcoListParams) { return this.request('orderList.place.oco', p as unknown as BinanceParams); }
  /** orderList.place.oto — weight 1 */
  orderListPlaceOto(p: SpotOtoListParams) { return this.request('orderList.place.oto', p as unknown as BinanceParams); }
  /** orderList.place.otoco — weight 1 */
  orderListPlaceOtoco(p: SpotOtocoListParams) { return this.request('orderList.place.otoco', p as unknown as BinanceParams); }
  /** orderList.place.opo — weight 1 */
  orderListPlaceOpo(p: SpotOpoListParams) { return this.request('orderList.place.opo', p as unknown as BinanceParams); }
  /** orderList.place.opoco — weight 1 */
  orderListPlaceOpoco(p: SpotOpocoListParams) { return this.request('orderList.place.opoco', p as unknown as BinanceParams); }
  /** orderList.status — weight 4 */
  orderListStatus(p: { orderListId?: number; origClientOrderId?: string } & Recv) { return this.request('orderList.status', p); }
  /** orderList.cancel — weight 1 */
  orderListCancel(p: { symbol: string; orderListId?: number; listClientOrderId?: string; newClientOrderId?: string } & Recv) { return this.request('orderList.cancel', p); }
  /** openOrderLists.status — weight 6 */
  openOrderListsStatus(p: Recv = {}) { return this.request('openOrderLists.status', p); }
  /** sor.order.place — weight 1 */
  sorOrderPlace(p: SpotSorOrderParams) { return this.request('sor.order.place', p as unknown as BinanceParams); }
  /** sor.order.test — weight 1 / 20 */
  sorOrderTest(p: SpotSorOrderParams & { computeCommissionRates?: boolean }) { return this.request('sor.order.test', p as unknown as BinanceParams); }

  // Account
  /** account.status — weight 20 */
  accountStatus(p: { omitZeroBalances?: boolean } & Recv = {}) { return this.request('account.status', p); }
  /** account.commission — weight 20 */
  accountCommission(p: { symbol: string }) { return this.request('account.commission', p); }
  /** account.rateLimits.orders — weight 40 */
  accountRateLimitsOrders(p: Recv = {}) { return this.request('account.rateLimits.orders', p); }
  /** allOrders — weight 20 */
  allOrders(p: { symbol: string; orderId?: number; startTime?: number; endTime?: number; limit?: number } & Recv) { return this.request('allOrders', p); }
  /** allOrderLists — weight 20 */
  allOrderLists(p: { fromId?: number; startTime?: number; endTime?: number; limit?: number } & Recv = {}) { return this.request('allOrderLists', p); }
  /** myTrades — weight 20 / 5 with orderId */
  myTrades(p: { symbol: string; orderId?: number; startTime?: number; endTime?: number; fromId?: number; limit?: number } & Recv) { return this.request('myTrades', p); }
  /** myPreventedMatches — weight 2…20 */
  myPreventedMatches(p: { symbol: string; preventedMatchId?: number; orderId?: number; fromPreventedMatchId?: number; limit?: number } & Recv) { return this.request('myPreventedMatches', p); }
  /** myAllocations — weight 20 */
  myAllocations(p: { symbol: string; startTime?: number; endTime?: number; fromAllocationId?: number; limit?: number; orderId?: number } & Recv) { return this.request('myAllocations', p); }
  /** myFilters — weight 40 */
  myFilters(p: { symbol: string } & Recv) { return this.request('myFilters', p); }
  /** order.amendments — weight 4 */
  orderAmendments(p: { symbol: string; orderId: number; fromExecutionId?: number; limit?: number } & Recv) { return this.request('order.amendments', p); }

  // User data stream
  /** userDataStream.subscribe — needs an Ed25519 `session.logon` first. Weight 2. */
  userDataStreamSubscribe(p: UdsFilter = {}) { return this.request<{ subscriptionId: number }>('userDataStream.subscribe', p as BinanceParams); }
  /** userDataStream.subscribe.signature — signed subscription (any key type); `filter` is signed with sorted keys. Weight 2. */
  userDataStreamSubscribeSignature(p: UdsFilter & Recv = {}) { return this.request<{ subscriptionId: number }>('userDataStream.subscribe.signature', p as BinanceParams); }
  /** userDataStream.unsubscribe — all subscriptions, or one `subscriptionId`. Weight 2. */
  userDataStreamUnsubscribe(p: { subscriptionId?: number } = {}) { return this.request('userDataStream.unsubscribe', p); }
}

type FutOrderRef = { symbol: string; orderId?: number; origClientOrderId?: string } & Recv;
type AlgoRef = { algoId?: number; clientAlgoId?: string } & Recv;

/** USDⓈ-M WebSocket API. */
export class BinanceFuturesWsApi extends BinanceWsApi {
  constructor(creds: BinanceCredentials = {}, opts: BinanceWsApiOptions = {}) {
    super('futures', creds, opts);
  }

  /** depth — weight 2…20 by limit */
  depth(p: { symbol: string; limit?: number }) { return this.request('depth', p); }
  /** ticker.price — weight 1 / 2 */
  tickerPrice(p: { symbol?: string } = {}) { return this.request('ticker.price', p); }
  /** ticker.book — weight 2 / 5 */
  tickerBook(p: { symbol?: string } = {}) { return this.request('ticker.book', p); }
  /** order.place — LIMIT/MARKET (stop types → algoOrder.place) */
  orderPlace(p: NoRecv<UmNewOrderParams>) { return this.request('order.place', p as unknown as BinanceParams); }
  /** order.modify — LIMIT orders */
  orderModify(p: NoRecv<UmModifyOrderParams>) { return this.request('order.modify', p as unknown as BinanceParams); }
  /** order.cancel — weight 1 */
  orderCancel(p: FutOrderRef) { return this.request('order.cancel', p); }
  /** order.status — weight 1 */
  orderStatus(p: FutOrderRef) { return this.request('order.status', p); }
  /** algoOrder.place — conditional (TP/SL/trailing) orders */
  algoOrderPlace(p: NoRecv<UmAlgoOrderParams>) { return this.request('algoOrder.place', p as unknown as BinanceParams); }
  /** algoOrder.cancel — weight 1 */
  algoOrderCancel(p: AlgoRef) { return this.request('algoOrder.cancel', p); }
  /** account.status — weight 5 */
  accountStatus(p: Recv = {}) { return this.request('account.status', p); }
  /** v2/account.status — weight 5 */
  accountStatusV2(p: Recv = {}) { return this.request('v2/account.status', p); }
  /** account.balance — weight 5 */
  accountBalance(p: Recv = {}) { return this.request('account.balance', p); }
  /** v2/account.balance — weight 5 */
  accountBalanceV2(p: Recv = {}) { return this.request('v2/account.balance', p); }
  /** account.position — weight 5 */
  accountPosition(p: { symbol?: string } & Recv = {}) { return this.request('account.position', p); }
  /** v2/account.position — weight 5 */
  accountPositionV2(p: { symbol?: string } & Recv = {}) { return this.request('v2/account.position', p); }
  /** userDataStream.start — create / return the listenKey (USER_STREAM). */
  userDataStreamStart() { return this.request<{ listenKey: string }>('userDataStream.start'); }
  /** userDataStream.ping — extend the listenKey 60 min. */
  userDataStreamPing() { return this.request('userDataStream.ping'); }
  /** userDataStream.stop — close the listenKey. */
  userDataStreamStop() { return this.request('userDataStream.stop'); }
}

/** COIN-M WebSocket API. */
export class BinanceCoinmWsApi extends BinanceWsApi {
  constructor(creds: BinanceCredentials = {}, opts: BinanceWsApiOptions = {}) {
    super('coinm', creds, opts);
  }

  /** order.place — weight 1 */
  orderPlace(p: NoRecv<CmNewOrderParams>) { return this.request('order.place', p as unknown as BinanceParams); }
  /** order.modify — price and quantity both required after the CM migration */
  orderModify(p: NoRecv<CmModifyOrderParams> & { price: string }) { return this.request('order.modify', p as unknown as BinanceParams); }
  /** order.cancel — weight 1 */
  orderCancel(p: FutOrderRef) { return this.request('order.cancel', p); }
  /** order.status — weight 1 */
  orderStatus(p: FutOrderRef) { return this.request('order.status', p); }
  /** algoOrder.place — conditional orders */
  algoOrderPlace(p: NoRecv<CmAlgoOrderParams>) { return this.request('algoOrder.place', p as unknown as BinanceParams); }
  /** algoOrder.cancel — weight 1 */
  algoOrderCancel(p: AlgoRef) { return this.request('algoOrder.cancel', p); }
  /** account.status — weight 5 */
  accountStatus(p: Recv = {}) { return this.request('account.status', p); }
  /** account.balance — weight 5 */
  accountBalance(p: Recv = {}) { return this.request('account.balance', p); }
  /** account.position — weight 5 */
  accountPosition(p: { marginAsset?: string; pair?: string } & Recv = {}) { return this.request('account.position', p); }
  /** userDataStream.start */
  userDataStreamStart() { return this.request<{ listenKey: string }>('userDataStream.start'); }
  /** userDataStream.ping */
  userDataStreamPing() { return this.request('userDataStream.ping'); }
  /** userDataStream.stop */
  userDataStreamStop() { return this.request('userDataStream.stop'); }
}

/** Typed client for a product. */
export function createWsApi(product: WsApiProduct, creds: BinanceCredentials = {}, opts: BinanceWsApiOptions = {}): BinanceWsApi {
  return product === 'spot' ? new BinanceSpotWsApi(creds, opts) : product === 'futures' ? new BinanceFuturesWsApi(creds, opts) : new BinanceCoinmWsApi(creds, opts);
}

