import { HttpError, requestRaw, type HttpMethod } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { BITHUMB_BASE_URL, BITHUMB_FEED_BASE_URL, BITHUMB_WS_BASE_URL, BITHUMB_WS_PATHS, type BithumbWsEndpoint } from './constants';
import { parseJsonLossless } from './json';
import {
  bithumbLegacyBody,
  bithumbLegacyHeaders,
  compactBithumbParams,
  createBithumbToken,
  encodeBithumbQuery,
  type BithumbParams,
  type BithumbScalar,
} from './signing';
import type {
  BithumbAccount,
  BithumbCancelLookup,
  BithumbCancelOrdersParams,
  BithumbCandle,
  BithumbCandleUnit,
  BithumbKrwTransferParams,
  BithumbLegacyCancelParams,
  BithumbLegacyCandleInterval,
  BithumbLegacyMarketOrderParams,
  BithumbListOrdersParams,
  BithumbMarket,
  BithumbOrderAck,
  BithumbOrderbook,
  BithumbOrderHistoryParams,
  BithumbOrderLookup,
  BithumbOrderParams,
  BithumbOrderV1Params,
  BithumbPage,
  BithumbPendingOrdersParams,
  BithumbRateLimitInfo,
  BithumbSearchOrdersParams,
  BithumbStopLimitParams,
  BithumbTicker,
  BithumbTrade,
  BithumbTransferListParams,
  BithumbTwapListParams,
  BithumbTwapParams,
  BithumbUserTransactionsParams,
  BithumbWithdrawCoinParams,
} from './types';
import { openBithumbStream, type BithumbStream, type BithumbStreamHandlers } from './ws';
import { hideFromInspection } from '../../core/inspect';

/**
 * Bithumb REST client — Open API v2.1.5 (JWT) plus the legacy API 1.0 (HMAC) endpoints that have
 * no JWT equivalent (stop-limit orders, fill history with fees).
 * Docs: https://apidocs.bithumb.com · legacy: https://apidocs.bithumb.com/v1.2.0
 *
 * Auth: `Authorization: Bearer <HS256 JWT>` with { access_key, nonce, timestamp, query_hash?, query_hash_alg }.
 * See ./signing.ts for the hash rules (arrays as `key[]=`, batch objects as `key[i][field]=`).
 */
export interface BithumbCredentials {
  accessKey?: string;
  secretKey?: string;
}

export interface BithumbClientOptions {
  /** REST host without version, default https://api.bithumb.com */
  baseUrl?: string;
  /** WebSocket host, default wss://ws-api.bithumb.com */
  wsBaseUrl?: string;
  timeoutMs?: number;
}

export interface BithumbRequestOptions {
  auth?: boolean;
}

export class BithumbClient {
  readonly baseUrl: string;
  /** Where notices are served (see BITHUMB_FEED_BASE_URL). */
  private readonly feedBaseUrl: string;
  readonly wsBaseUrl: string;
  /**
   * `x-ratelimit-*` headers of the last response (not in the docs; observed live 2026-12-05:
   * burst 150 / replenish 150 for public, 140 / 140 for private and legacy endpoints).
   */
  lastRateLimit?: BithumbRateLimitInfo;
  private readonly timeoutMs?: number;

  constructor(
    private readonly creds: BithumbCredentials = {},
    options: string | BithumbClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    const opts: BithumbClientOptions = typeof options === 'string' ? { baseUrl: options } : options;
    this.baseUrl = (opts.baseUrl ?? BITHUMB_BASE_URL).replace(/\/+$/, '');
    this.feedBaseUrl = opts.baseUrl ? this.baseUrl : BITHUMB_FEED_BASE_URL;
    this.wsBaseUrl = (opts.wsBaseUrl ?? BITHUMB_WS_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs;
  }

  // ─── Public: market info ──────────────────────────────────────────────

  /** GET /v1/market/all — every pair; `isDetails=true` adds market_warning (NONE | CAUTION). API default false. */
  getMarkets(isDetails?: boolean) {
    return this.publicGet<BithumbMarket[]>('/v1/market/all', { isDetails });
  }

  /** GET /v1/market/virtual_asset_warning — pairs under investor-alert, with type and step. */
  getWarnings() {
    return this.publicGet('/v1/market/virtual_asset_warning');
  }

  /**
   * GET /v1/notices — latest exchange notices (count 1-20, default 5). Served by the feed host; with a `baseUrl` of
   * the caller's own the request goes there like every other one.
   */
  getNotices(count?: number) {
    return this.send('GET', '/v1/notices', compactBithumbParams({ count }), undefined, this.feedBaseUrl);
  }

  /** GET /v2/fee/inout/{currency} — deposit/withdrawal fees per network (`ALL` for every asset). */
  getFees(currency = 'ALL') {
    return this.publicGet(`/v2/fee/inout/${encodeURIComponent(currency)}`);
  }

  // ─── Public: candles / trades / ticker / orderbook ────────────────────

  /**
   * GET /v1/candles/{unit}[/{minutes}] — newest first, max 200. `to` is KST (`yyyy-MM-dd HH:mm:ss`
   * or ISO), exclusive. `convertingPriceUnit` (days only, KRW) adds converted_trade_price.
   */
  getCandles(unit: BithumbCandleUnit, params: { market: string; minutes?: number; to?: string; count?: number; convertingPriceUnit?: string }) {
    const path = unit === 'minutes' ? `/v1/candles/minutes/${params.minutes ?? 1}` : `/v1/candles/${unit}`;
    return this.publicGet<BithumbCandle[]>(path, {
      market: params.market,
      to: params.to,
      count: params.count,
      convertingPriceUnit: unit === 'days' ? params.convertingPriceUnit : undefined,
    });
  }

  /** GET /v1/trades/ticks — recent fills (1-500). `to` is KST HHmmss; `daysAgo` 1-7. sequential_id kept exact. */
  getTrades(params: { market: string; to?: string; count?: number; cursor?: string | number; daysAgo?: number }) {
    return this.publicGetLossless<BithumbTrade[]>('/v1/trades/ticks', {
      market: params.market,
      to: params.to,
      count: params.count,
      cursor: params.cursor,
      daysAgo: params.daysAgo,
    });
  }

  /** GET /v1/ticker — snapshot for up to 200 pairs. */
  getTicker(markets: string[]) {
    return this.publicGet<BithumbTicker[]>('/v1/ticker', { markets: markets.join(',') });
  }

  /** GET /v1/orderbook — order book for one or more pairs. */
  getOrderbook(markets: string[]) {
    return this.publicGet<BithumbOrderbook[]>('/v1/orderbook', { markets: markets.join(',') });
  }

  // ─── Private: assets ──────────────────────────────────────────────────

  /** GET /v1/accounts — balances. */
  getAccounts() {
    return this.privateRequest<BithumbAccount[]>('GET', '/v1/accounts');
  }

  // ─── Private: orders ──────────────────────────────────────────────────

  /** GET /v1/orders/chance — fees (taker/maker), limits and balances for a pair. */
  getOrderChance(market: string) {
    return this.privateRequest('GET', '/v1/orders/chance', { market });
  }

  /** POST /v2/orders — place an order (order_type limit | price | market | best). */
  createOrder(params: BithumbOrderParams) {
    return this.privateRequest<BithumbOrderAck>('POST', '/v2/orders', { ...params });
  }

  /** POST /v2/orders/batch — up to 30 orders; HTTP 200 even when some fail (check each item for order_id). */
  createOrders(orders: BithumbOrderParams[]) {
    return this.privateRequest('POST', '/v2/orders/batch', { batch_orders: orders.map((o) => ({ ...o })) });
  }

  /** GET /v1/order — one order (with trades) by uuid/order_id or client_order_id. */
  getOrder(params: BithumbOrderLookup) {
    return this.privateRequest('GET', '/v1/order', { uuid: params.uuid, client_order_id: params.clientOrderId });
  }

  /** GET /v1/orders — page-based order list (by state(s), ids or market). */
  listOrders(params: BithumbListOrdersParams = {}) {
    return this.privateRequest('GET', '/v1/orders', {
      market: params.market,
      state: params.state,
      states: params.states,
      uuids: params.uuids,
      client_order_ids: params.clientOrderIds,
      page: params.page,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  /** POST /v2/orders/search — up to 100 orders by order_ids or client_order_ids. */
  searchOrders(params: BithumbSearchOrdersParams) {
    return this.privateRequest('POST', '/v2/orders/search', {
      market: params.market,
      order_ids: params.orderIds,
      client_order_ids: params.clientOrderIds,
      order_by: params.orderBy,
    });
  }

  /** GET /v2/orders/pending — wait/watch orders, cursor-paginated by next_key (max 100). */
  getPendingOrders(params: BithumbPendingOrdersParams = {}) {
    return this.privateRequest<BithumbPage>('GET', '/v2/orders/pending', {
      market: params.market,
      state: params.state,
      limit: params.limit,
      order_by: params.orderBy,
      next_key: params.nextKey,
    });
  }

  /** GET /v2/orders/history — done/cancel orders in a ≤7-day window, cursor-paginated (max 1000). */
  getOrderHistory(params: BithumbOrderHistoryParams = {}) {
    return this.privateRequest<BithumbPage>('GET', '/v2/orders/history', {
      market: params.market,
      state: params.state,
      states: params.states,
      start_time: params.startTime,
      end_time: params.endTime,
      limit: params.limit,
      order_by: params.orderBy,
      next_key: params.nextKey,
    });
  }

  /** DELETE /v2/order — cancel by order_id or client_order_id. */
  cancelOrder(params: BithumbCancelLookup) {
    return this.privateRequest('DELETE', '/v2/order', { order_id: params.orderId, client_order_id: params.clientOrderId });
  }

  /** POST /v2/orders/cancel — cancel up to 30 orders (order_ids win when both are given). */
  cancelOrders(params: BithumbCancelOrdersParams) {
    return this.privateRequest('POST', '/v2/orders/cancel', { order_ids: params.orderIds, client_order_ids: params.clientOrderIds });
  }

  /** POST /v1/orders — API v2.1.0 order endpoint (`ord_type`). Prefer createOrder. */
  createOrderV1(params: BithumbOrderV1Params) {
    return this.privateRequest('POST', '/v1/orders', { ...params });
  }

  /** DELETE /v1/order — API v2.1.0 cancel by uuid. Prefer cancelOrder. */
  cancelOrderV1(uuid: string) {
    return this.privateRequest('DELETE', '/v1/order', { uuid });
  }

  // ─── Private: TWAP ────────────────────────────────────────────────────

  /** POST /v1/twap — time-weighted order (buy: price = total amount, sell: volume). */
  createTwapOrder(params: BithumbTwapParams) {
    return this.privateRequest('POST', '/v1/twap', { ...params });
  }

  /** GET /v1/twap — TWAP orders (state progress | done | cancel), cursor-paginated. */
  listTwapOrders(params: BithumbTwapListParams = {}) {
    return this.privateRequest('GET', '/v1/twap', {
      market: params.market,
      uuids: params.uuids,
      state: params.state,
      next_key: params.nextKey,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  /** DELETE /v1/twap — cancel a TWAP order. */
  cancelTwapOrder(algoOrderId: string) {
    return this.privateRequest('DELETE', '/v1/twap', { algo_order_id: algoOrderId });
  }

  // ─── Private: withdrawals ─────────────────────────────────────────────

  /** GET /v1/withdraws — digital-asset withdrawal history. */
  listWithdrawals(params: BithumbTransferListParams = {}) {
    return this.privateRequest('GET', '/v1/withdraws', transferQuery(params));
  }

  /** GET /v1/withdraws/krw — KRW withdrawal history. */
  listKrwWithdrawals(params: Omit<BithumbTransferListParams, 'currency'> = {}) {
    return this.privateRequest('GET', '/v1/withdraws/krw', transferQuery(params));
  }

  /** GET /v1/withdraw — one withdrawal (currency required) by uuid or txid. */
  getWithdrawal(params: { currency: string; uuid?: string; txid?: string }) {
    return this.privateRequest('GET', '/v1/withdraw', { currency: params.currency, uuid: params.uuid, txid: params.txid });
  }

  /** GET /v1/withdraws/chance — withdrawal limits, fee and balance for a currency/network. */
  getWithdrawChance(currency: string, netType: string) {
    return this.privateRequest('GET', '/v1/withdraws/chance', { currency, net_type: netType });
  }

  /** POST /v1/withdraws/coin — withdraw a digital asset (travel-rule receiver fields depend on destination). */
  withdrawCoin(params: BithumbWithdrawCoinParams) {
    return this.privateRequest('POST', '/v1/withdraws/coin', { ...params });
  }

  /** DELETE /v1/withdraws/coin — cancel a pending digital-asset withdrawal. */
  cancelWithdrawal(withdrawalId: string) {
    return this.privateRequest('DELETE', '/v1/withdraws/coin', { withdrawal_id: withdrawalId });
  }

  /** POST /v1/withdraws/krw — withdraw KRW to the registered account (2FA via kakao). */
  withdrawKrw(params: BithumbKrwTransferParams) {
    return this.privateRequest('POST', '/v1/withdraws/krw', { ...params });
  }

  /** GET /v1/withdraws/coin_addresses — allow-listed withdrawal addresses. */
  listWithdrawalAddresses() {
    return this.privateRequest('GET', '/v1/withdraws/coin_addresses');
  }

  // ─── Private: deposits ────────────────────────────────────────────────

  /** GET /v1/deposits — digital-asset deposit history. */
  listDeposits(params: BithumbTransferListParams = {}) {
    return this.privateRequest('GET', '/v1/deposits', transferQuery(params));
  }

  /** GET /v1/deposits/krw — KRW deposit history. */
  listKrwDeposits(params: Omit<BithumbTransferListParams, 'currency'> = {}) {
    return this.privateRequest('GET', '/v1/deposits/krw', transferQuery(params));
  }

  /** GET /v1/deposit — one deposit (currency required) by uuid or txid. */
  getDeposit(params: { currency: string; uuid?: string; txid?: string }) {
    return this.privateRequest('GET', '/v1/deposit', { currency: params.currency, uuid: params.uuid, txid: params.txid });
  }

  /** POST /v1/deposits/generate_coin_address — request a deposit address (async). */
  createDepositAddress(currency: string, netType: string) {
    return this.privateRequest('POST', '/v1/deposits/generate_coin_address', { currency, net_type: netType });
  }

  /** GET /v1/deposits/coin_addresses — every deposit address. */
  listDepositAddresses() {
    return this.privateRequest('GET', '/v1/deposits/coin_addresses');
  }

  /** GET /v1/deposits/coin_address — deposit address for a currency/network. */
  getDepositAddress(currency: string, netType: string) {
    return this.privateRequest('GET', '/v1/deposits/coin_address', { currency, net_type: netType });
  }

  /** POST /v1/deposits/krw — pull KRW from the registered account (2FA via kakao). */
  depositKrw(params: BithumbKrwTransferParams) {
    return this.privateRequest('POST', '/v1/deposits/krw', { ...params });
  }

  // ─── Private: service ─────────────────────────────────────────────────

  /** GET /v1/status/wallet — deposit/withdrawal status and block state per currency/network. */
  getWalletStatus() {
    return this.privateRequest('GET', '/v1/status/wallet');
  }

  /** GET /v1/api_keys — API keys and expiry dates. */
  listApiKeys() {
    return this.privateRequest('GET', '/v1/api_keys');
  }

  // ─── Legacy API 1.0 (HMAC) — only what has no JWT equivalent ─────────

  /** POST /trade/stop_limit — stop-limit ("자동 주문"): places `price` once the market reaches `watch_price`. */
  placeStopLimitOrder(params: BithumbStopLimitParams) {
    return this.legacyRequest('/trade/stop_limit', { ...params });
  }

  /** POST /trade/cancel — legacy cancel by order_id (works for stop-limit orders). */
  legacyCancelOrder(params: BithumbLegacyCancelParams) {
    return this.legacyRequest('/trade/cancel', { ...params });
  }

  /** POST /info/user_transactions — fill/deposit/withdrawal history with per-fill fees (count ≤ 50). */
  getUserTransactions(params: BithumbUserTransactionsParams) {
    return this.legacyRequest('/info/user_transactions', {
      offset: params.offset,
      count: params.count,
      searchGb: params.searchGb,
      order_currency: params.order_currency,
      payment_currency: params.payment_currency,
    });
  }

  /** POST /info/account — member info and trading fee for a currency. */
  getLegacyAccount(orderCurrency: string, paymentCurrency?: string) {
    return this.legacyRequest('/info/account', { order_currency: orderCurrency, payment_currency: paymentCurrency });
  }

  /** POST /info/ticker — the member's own 24 h trade statistics for a pair (plus 1-day / 7-day volume). */
  getLegacyMemberTicker(orderCurrency: string, paymentCurrency?: string) {
    return this.legacyRequest('/info/ticker', { order_currency: orderCurrency, payment_currency: paymentCurrency });
  }

  /**
   * POST /trade/market_buy — market buy of a coin *quantity* (`units`). The JWT API only offers market buys by
   * total quote amount (order_type `price`). Max 1,000,000,000 KRW per order (docs).
   */
  legacyMarketBuy(params: BithumbLegacyMarketOrderParams) {
    return this.legacyRequest('/trade/market_buy', { units: params.units, order_currency: params.order_currency, payment_currency: params.payment_currency });
  }

  /** POST /trade/market_sell — market sell of `units` (same as JWT order_type `market`; kept next to legacyMarketBuy). */
  legacyMarketSell(params: BithumbLegacyMarketOrderParams) {
    return this.legacyRequest('/trade/market_sell', { units: params.units, order_currency: params.order_currency, payment_currency: params.payment_currency });
  }

  /**
   * GET /public/candlestick/{BASE}_{QUOTE}/{interval} (public, legacy) — for the intervals the JWT API lacks
   * (1h/4h equal JWT 60m/240m; 6h, 12h only here). Rows are `[time ms, open, close, high, low, volume]`, oldest first.
   */
  async getLegacyCandlestick(orderCurrency: string, paymentCurrency: string, interval: BithumbLegacyCandleInterval, count?: number) {
    const path = `/public/candlestick/${encodeURIComponent(orderCurrency)}_${encodeURIComponent(paymentCurrency)}/${interval}`;
    return unwrapLegacy<Array<[number, string, string, string, string, string]>>(await this.publicGet(path, { count }));
  }

  /**
   * Any legacy private endpoint. Envelope `{status:'0000', data?}` is unwrapped (data, or the other
   * fields when there is no data); any other status throws ExchangeError(status, message).
   */
  async legacyRequest<T = unknown>(endpoint: string, params: Record<string, BithumbScalar | undefined | null> = {}): Promise<T> {
    const { accessKey, secretKey } = this.requireKeys();
    const path = '/' + endpoint.split('/').filter(Boolean).join('/');
    const body = bithumbLegacyBody(path, params);
    const headers = {
      ...bithumbLegacyHeaders({ accessKey, secretKey, endpoint: path, body }),
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    let data: unknown;
    try {
      const res = await requestRaw(`${this.baseUrl}${path}`, { method: 'POST', headers, body, timeoutMs: this.timeoutMs });
      this.trackRateLimit(res.headers);
      data = res.data;
    } catch (err) {
      throw this.fail(err);
    }
    return unwrapLegacy<T>(data);
  }

  // ─── WebSocket ────────────────────────────────────────────────────────

  /** Open a WebSocket and send one subscription (see ./ws.ts). `private` is authenticated with a JWT. */
  stream(endpoint: BithumbWsEndpoint, request: unknown[], handlers: BithumbStreamHandlers): BithumbStream {
    const headers = endpoint === 'private' ? { Authorization: this.authHeader() } : undefined;
    return openBithumbStream({ url: `${this.wsBaseUrl}${BITHUMB_WS_PATHS[endpoint]}`, request, headers, ...handlers });
  }

  // ─── Generic ──────────────────────────────────────────────────────────

  /**
   * Call any documented JWT-API endpoint; `path` includes the version (`/v1/ticker`). Also reaches the legacy
   * public GETs (`/public/ticker/ALL_KRW`), returned with their `{status, data}` envelope.
   */
  request<T = unknown>(method: HttpMethod, path: string, params: BithumbParams = {}, opts: BithumbRequestOptions = {}): Promise<T> {
    const p = '/' + path.split('/').filter(Boolean).join('/');
    if (opts.auth) return this.privateRequest<T>(method, p, params);
    return this.send<T>(method, p, compactBithumbParams(params));
  }

  /** `Bearer <JWT>` for the given params. Exposed for tests and WebSocket auth. */
  authHeader(params: BithumbParams = {}, fixed: { nonce?: string; timestamp?: number } = {}): string {
    const { accessKey, secretKey } = this.requireKeys();
    return `Bearer ${createBithumbToken({ accessKey, secretKey, params: compactBithumbParams(params), ...fixed })}`;
  }

  // ─── Transport ────────────────────────────────────────────────────────

  private requireKeys(): { accessKey: string; secretKey: string } {
    const { accessKey, secretKey } = this.creds;
    if (!accessKey || !secretKey) throw new ExchangeError('bithumb', undefined, 'accessKey and secretKey are required');
    return { accessKey, secretKey };
  }

  private publicGet<T = unknown>(path: string, query: BithumbParams = {}): Promise<T> {
    return this.send<T>('GET', path, compactBithumbParams(query));
  }

  /** GET whose body may hold integers above 2^53 (trade sequential_id): parsed with parseJsonLossless. */
  private async publicGetLossless<T = unknown>(path: string, query: BithumbParams = {}): Promise<T> {
    try {
      const res = await requestRaw<string>(`${this.baseUrl}${path}`, {
        query: encodeBithumbQuery(compactBithumbParams(query)),
        timeoutMs: this.timeoutMs,
        responseType: 'text',
      });
      this.trackRateLimit(res.headers);
      let data: unknown = res.data;
      try {
        data = res.data === '' ? null : parseJsonLossless(res.data);
      } catch {
        /* not JSON: keep the text */
      }
      return checkEnvelope(data as T);
    } catch (err) {
      throw this.fail(err);
    }
  }

  private privateRequest<T = unknown>(method: HttpMethod, path: string, params: BithumbParams = {}): Promise<T> {
    const clean = compactBithumbParams(params);
    return this.send<T>(method, path, clean, this.authHeader(clean));
  }

  private async send<T>(method: HttpMethod, path: string, params: BithumbParams, authorization?: string, base: string = this.baseUrl): Promise<T> {
    const headers: Record<string, string> = authorization ? { Authorization: authorization } : {};
    const hasBody = method !== 'GET' && method !== 'DELETE';
    if (hasBody) headers['Content-Type'] = 'application/json; charset=utf-8';
    try {
      // Query/body bytes are built here so they match what was hashed into the JWT.
      const res = await requestRaw<T>(`${base}${path}`, {
        method,
        headers,
        timeoutMs: this.timeoutMs,
        ...(hasBody ? { body: JSON.stringify(params) } : { query: encodeBithumbQuery(params) }),
      });
      this.trackRateLimit(res.headers);
      return checkEnvelope(res.data);
    } catch (err) {
      throw this.fail(err);
    }
  }

  private fail(err: unknown): unknown {
    if (err instanceof HttpError && err.headers) this.trackRateLimit(err.headers);
    return toBithumbError(err);
  }

  private trackRateLimit(headers: Headers): void {
    const info = parseBithumbRateLimit(headers);
    if (info) this.lastRateLimit = info;
  }
}

/** `x-ratelimit-remaining / -burst-capacity / -replenish-rate / -requested-tokens` → numbers (undefined when absent). */
export function parseBithumbRateLimit(headers: Headers): BithumbRateLimitInfo | undefined {
  const num = (name: string) => {
    const v = headers.get(`x-ratelimit-${name}`);
    return v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v);
  };
  const remaining = num('remaining');
  if (remaining === undefined) return undefined;
  return { remaining, burstCapacity: num('burst-capacity'), replenishRate: num('replenish-rate'), requestedTokens: num('requested-tokens') };
}

/** Bithumb also reports some errors with HTTP 200, e.g. `{"error":{"name":404,"message":"Code not found"}}`. */
export function checkEnvelope<T>(data: T): T {
  const e = (data as { error?: { name?: string | number; message?: string } } | null)?.error;
  if (e && typeof e === 'object' && !Array.isArray(data)) throw new ExchangeError('bithumb', e.name, e.message ?? 'request failed', data);
  return data;
}

function transferQuery(params: BithumbTransferListParams): BithumbParams {
  return {
    currency: params.currency,
    state: params.state,
    uuids: params.uuids,
    txids: params.txids,
    page: params.page,
    limit: params.limit,
    order_by: params.orderBy,
  };
}

/**
 * Non-2xx `{ error: { name, message? } }` (JWT API and legacy auth failures) or `{ status, message }` (legacy) →
 * ExchangeError carrying the HTTP status. Text bodies (lossless GETs) are parsed first.
 */
export function toBithumbError(err: unknown): unknown {
  if (err instanceof HttpError) {
    let body = err.body as unknown;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        /* not JSON */
      }
    }
    const b = body as { error?: { name?: string | number; message?: string }; status?: string; message?: string } | null;
    if (b?.error && typeof b.error === 'object') {
      return new ExchangeError('bithumb', b.error.name, b.error.message ?? `HTTP ${err.status}`, body, err.status);
    }
    if (b?.status && b.status !== '0000') return new ExchangeError('bithumb', b.status, b.message ?? `HTTP ${err.status}`, body, err.status);
  }
  return err;
}

/** Legacy envelope: `status === '0000'` → `data` (or the remaining fields), otherwise ExchangeError. */
export function unwrapLegacy<T>(body: unknown): T {
  const b = body as { status?: string; message?: string; data?: unknown } | null;
  if (!b || typeof b !== 'object' || b.status === undefined) return body as T;
  if (b.status !== '0000') throw new ExchangeError('bithumb', b.status, b.message ?? 'request failed', body);
  if ('data' in b) return b.data as T;
  const { status: _status, ...rest } = b;
  return rest as T;
}
