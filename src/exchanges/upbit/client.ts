import { HttpError, requestRaw, type HttpMethod } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { UPBIT_REST_HOSTS, UPBIT_WS_HOSTS, UPBIT_WS_PATHS, type UpbitRegion, type UpbitWsEndpoint } from './constants';
import {
  compactParams,
  createUpbitToken,
  encodeUpbitQuery,
  type UpbitJwtAlg,
  type UpbitParams,
} from './signing';
import type {
  UpbitAccount,
  UpbitAdjustCollateralParams,
  UpbitBatchCancelParams,
  UpbitBorrowMoreParams,
  UpbitCancelAndNewParams,
  UpbitCancelByIdsParams,
  UpbitCandle,
  UpbitCandleUnit,
  UpbitClosedLendingsParams,
  UpbitClosedOrdersParams,
  UpbitKrwTransferParams,
  UpbitLendingParams,
  UpbitLendingRequestLookup,
  UpbitLendingTransactionsParams,
  UpbitMarket,
  UpbitOngoingLendingsParams,
  UpbitOpenOrdersParams,
  UpbitOrder,
  UpbitOrderbook,
  UpbitOrderLookup,
  UpbitOrderParams,
  UpbitOrdersByIdsParams,
  UpbitRateLimitInfo,
  UpbitRepayLendingParams,
  UpbitRepayWithCollateralParams,
  UpbitSubPocketTransferListParams,
  UpbitSubPocketTransferParams,
  UpbitTicker,
  UpbitTrade,
  UpbitTransferListParams,
  UpbitTravelRuleByTxidParams,
  UpbitTravelRuleByUuidParams,
  UpbitUniversalTransferListParams,
  UpbitUniversalTransferParams,
  UpbitWithdrawCoinParams,
} from './types';
import { parseJsonLossless } from './json';
import { openUpbitStream, type UpbitStream, type UpbitStreamHandlers } from './ws';
import { hideFromInspection } from '../../core/inspect';

export type { UpbitCandleUnit, UpbitOrderParams } from './types';

/**
 * Upbit REST client (KRW / BTC / USDT spot).
 * Docs: https://docs.upbit.com/kr/reference
 *
 * Auth: every private request carries `Authorization: Bearer <JWT>` with payload
 *   { access_key, nonce, query_hash?, query_hash_alg: 'SHA512' }
 * where query_hash = SHA512 of the *unencoded* query string (arrays as `key[]=v`) for GET/DELETE, or of the
 * POST JSON body rendered as `k=v&…` (array/object values as compact JSON). See ./signing.ts.
 *
 * Every response body is parsed with `parseJsonLossless`, so integers above 2^53 (trade `sequential_id`)
 * come back as exact strings instead of rounded numbers.
 */
export const UPBIT_BASE_URL = 'https://api.upbit.com/v1';

export interface UpbitCredentials {
  accessKey?: string;
  secretKey?: string;
}

export interface UpbitClientOptions {
  /** kr (default) · sg · id · th — selects REST and WebSocket hosts. */
  region?: UpbitRegion;
  /** REST base including `/v1`. Overrides `region`. */
  baseUrl?: string;
  /** WebSocket host (e.g. `wss://api.upbit.com`). Overrides `region`. */
  wsBaseUrl?: string;
  /** JWT algorithm; Upbit accepts HS256 and HS512 (docs recommend HS512). Default HS256. */
  jwtAlg?: UpbitJwtAlg;
  timeoutMs?: number;
}

export interface UpbitRequestOptions {
  /** Sign the request (Exchange API). */
  auth?: boolean;
}

export class UpbitClient {
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  private readonly jwtAlg: UpbitJwtAlg;
  private readonly timeoutMs?: number;
  /** `Remaining-Req` header of the most recent response (rate-limit budget for that group). */
  lastRateLimit?: UpbitRateLimitInfo;

  /**
   * @param creds   access/secret key (only needed for Exchange API calls)
   * @param options REST base URL string (legacy form) or an options object
   */
  constructor(
    private readonly creds: UpbitCredentials = {},
    options: string | UpbitClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    const opts: UpbitClientOptions = typeof options === 'string' ? { baseUrl: options } : options;
    const region = opts.region ?? 'kr';
    if (!UPBIT_REST_HOSTS[region]) throw new ExchangeError('upbit', undefined, `unknown region "${region}" (kr, sg, id, th)`);
    this.baseUrl = trimSlash(opts.baseUrl ?? `${UPBIT_REST_HOSTS[region]}/v1`);
    this.wsBaseUrl = trimSlash(opts.wsBaseUrl ?? UPBIT_WS_HOSTS[region]);
    this.jwtAlg = opts.jwtAlg ?? 'HS256';
    this.timeoutMs = opts.timeoutMs;
  }

  // ─── Quotation: pairs ─────────────────────────────────────────────────

  /** GET /market/all — every listed pair (with warning/caution flags when isDetails). */
  getMarkets(isDetails = true) {
    return this.publicGet<UpbitMarket[]>('/market/all', { is_details: isDetails });
  }

  // ─── Quotation: candles ───────────────────────────────────────────────

  /**
   * GET /candles/{unit}[/{minutes}] — `minutes` is required for unit 'minutes' (1,3,5,10,15,30,60,240).
   * `to` is the exclusive end time (ISO 8601); results are newest first, max 200.
   * `convertingPriceUnit` (days only) adds `converted_trade_price` in that currency (e.g. KRW).
   */
  getCandles(
    unit: UpbitCandleUnit,
    params: { market: string; minutes?: number; to?: string; count?: number; convertingPriceUnit?: string },
  ) {
    const path = unit === 'minutes' ? `/candles/minutes/${params.minutes ?? 1}` : `/candles/${unit}`;
    return this.publicGet<UpbitCandle[]>(path, {
      market: params.market,
      to: params.to,
      count: params.count,
      converting_price_unit: unit === 'days' ? params.convertingPriceUnit : undefined,
    });
  }

  // ─── Quotation: trades ────────────────────────────────────────────────

  /**
   * GET /trades/ticks — recent fills (max 500, up to 7 days back via daysAgo).
   * `sequential_id` exceeds 2^53, so it is returned as a string when it would lose precision;
   * pass it back unchanged as `cursor`.
   */
  getTrades(params: { market: string; to?: string; count?: number; cursor?: string | number; daysAgo?: number }) {
    return this.publicGet<UpbitTrade[]>('/trades/ticks', {
      market: params.market,
      to: params.to,
      count: params.count,
      cursor: params.cursor,
      days_ago: params.daysAgo,
    });
  }

  // ─── Quotation: tickers ───────────────────────────────────────────────

  /** GET /ticker — snapshot for specific pairs (e.g. ['KRW-BTC','KRW-ETH']). */
  getTicker(markets: string[]) {
    return this.publicGet<UpbitTicker[]>('/ticker', { markets: markets.join(',') });
  }

  /** GET /ticker/all — snapshot for every pair quoted in the given currencies (e.g. ['KRW','BTC']). */
  getTickerAll(quoteCurrencies: string[]) {
    return this.publicGet<UpbitTicker[]>('/ticker/all', { quote_currencies: quoteCurrencies.join(',') });
  }

  // ─── Quotation: orderbook ─────────────────────────────────────────────

  /** GET /orderbook — `level` groups prices (KRW pairs only), `count` = number of price levels (default 30). */
  getOrderbook(markets: string[], level?: string, count?: number) {
    return this.publicGet<UpbitOrderbook[]>('/orderbook', { markets: markets.join(','), level, count });
  }

  /** GET /orderbook/instruments — tick_size and supported_levels per pair (authoritative tick size). */
  getOrderbookInstruments(markets: string[]) {
    return this.publicGet('/orderbook/instruments', { markets: markets.join(',') });
  }

  /** GET /orderbook/supported_levels — DEPRECATED by Upbit in favour of getOrderbookInstruments. */
  getOrderbookSupportedLevels(markets: string[]) {
    return this.publicGet('/orderbook/supported_levels', { markets: markets.join(',') });
  }

  // ─── Exchange: pockets (sub-accounts) ─────────────────────────────────

  /** GET /pockets — main pocket and sub-pockets (uuid, name). */
  listPockets() {
    return this.privateRequest('GET', '/pockets');
  }

  /** GET /pockets/api_keys — API keys per pocket (main-pocket key). */
  listPocketApiKeys(params: { uuids?: string[]; includeExpired?: boolean } = {}) {
    return this.privateRequest('GET', '/pockets/api_keys', { uuids: params.uuids, include_expired: params.includeExpired });
  }

  /** GET /pockets/assets — balances of one sub-pocket (main-pocket key). */
  getSubPocketBalance(uuid: string) {
    return this.privateRequest('GET', '/pockets/assets', { uuid });
  }

  /** POST /pockets/universal_transfers — move assets between any pockets (main-pocket key). */
  universalTransfer(params: UpbitUniversalTransferParams) {
    return this.privateRequest('POST', '/pockets/universal_transfers', { ...params });
  }

  /** GET /pockets/universal_transfers — history of main-pocket transfers (max range 7 days). */
  listUniversalTransfers(params: UpbitUniversalTransferListParams = {}) {
    return this.privateRequest('GET', '/pockets/universal_transfers', {
      from: params.from,
      to: params.to,
      states: params.states,
      uuids: params.uuids,
      identifiers: params.identifiers,
      start_time: params.startTime,
      end_time: params.endTime,
      currency: params.currency,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  /** POST /pockets/transfers — move assets out of the calling sub-pocket (sub-pocket key). */
  subPocketTransfer(params: UpbitSubPocketTransferParams) {
    return this.privateRequest('POST', '/pockets/transfers', { ...params });
  }

  /** GET /pockets/transfers — transfers of the calling sub-pocket. */
  listSubPocketTransfers(params: UpbitSubPocketTransferListParams = {}) {
    return this.privateRequest('GET', '/pockets/transfers', {
      direction: params.direction,
      states: params.states,
      uuids: params.uuids,
      identifiers: params.identifiers,
      start_time: params.startTime,
      end_time: params.endTime,
      currency: params.currency,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  // ─── Exchange: assets ─────────────────────────────────────────────────

  /** GET /accounts — balances of the calling pocket. */
  getAccounts() {
    return this.privateRequest<UpbitAccount[]>('GET', '/accounts');
  }

  // ─── Exchange: orders ─────────────────────────────────────────────────

  /** GET /orders/chance — fees, min order size and available balance for a pair. */
  getOrderChance(market: string) {
    return this.privateRequest('GET', '/orders/chance', { market });
  }

  /** POST /orders — raw Upbit order params (side bid/ask, ord_type limit|price|market|best). */
  createOrder(params: UpbitOrderParams) {
    return this.privateRequest<UpbitOrder>('POST', '/orders', { ...params });
  }

  /** POST /orders/test — validates an order without placing it (same body as createOrder). */
  testOrder(params: UpbitOrderParams) {
    return this.privateRequest<UpbitOrder>('POST', '/orders/test', { ...params });
  }

  /** GET /order — by uuid or identifier (includes trades). */
  getOrder(params: UpbitOrderLookup) {
    return this.privateRequest<UpbitOrder>('GET', '/order', { uuid: params.uuid, identifier: params.identifier });
  }

  /** GET /orders/uuids — up to 100 orders by uuids or identifiers. */
  getOrdersByIds(params: UpbitOrdersByIdsParams) {
    return this.privateRequest<UpbitOrder[]>('GET', '/orders/uuids', {
      market: params.market,
      uuids: params.uuids,
      identifiers: params.identifiers,
      order_by: params.orderBy,
    });
  }

  /** GET /orders/open — waiting (`wait`) or reserved (`watch`) orders. */
  getOpenOrders(params: UpbitOpenOrdersParams = {}) {
    return this.privateRequest<UpbitOrder[]>('GET', '/orders/open', {
      market: params.market,
      state: params.state,
      states: params.states,
      page: params.page,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  /** GET /orders/closed — done/cancelled orders within a ≤7-day window (limit max 1000). */
  getClosedOrders(params: UpbitClosedOrdersParams = {}) {
    return this.privateRequest<UpbitOrder[]>('GET', '/orders/closed', {
      market: params.market,
      state: params.state,
      states: params.states,
      start_time: params.startTime,
      end_time: params.endTime,
      limit: params.limit,
      order_by: params.orderBy,
    });
  }

  /** DELETE /order — cancel by uuid or identifier. */
  cancelOrder(params: UpbitOrderLookup) {
    return this.privateRequest<UpbitOrder>('DELETE', '/order', { uuid: params.uuid, identifier: params.identifier });
  }

  /** DELETE /orders/uuids — cancel up to 20 orders by uuids or identifiers. */
  cancelOrdersByIds(params: UpbitCancelByIdsParams) {
    return this.privateRequest('DELETE', '/orders/uuids', { uuids: params.uuids, identifiers: params.identifiers });
  }

  /** DELETE /orders/open — batch-cancel up to 300 open orders matching the filters (1 call / 2 s). */
  batchCancelOrders(params: UpbitBatchCancelParams = {}) {
    return this.privateRequest('DELETE', '/orders/open', batchCancelQuery(params));
  }

  /** POST /orders/cancel_and_new — cancel an order and place a replacement (same pair and side). */
  cancelAndNewOrder(params: UpbitCancelAndNewParams) {
    return this.privateRequest('POST', '/orders/cancel_and_new', { ...params });
  }

  // ─── Exchange: lending (코인빌리기, KR main pocket, `lending` key permission) ───

  /** GET /lendings/chance — lendable assets, collateral policy, LTV range and account limits. */
  getLendingChance() {
    return this.privateRequest('GET', '/lendings/chance');
  }

  /** POST /lendings/test — validates a lending application and returns `estimated_ltv`; nothing is created. */
  testLending(params: UpbitLendingParams) {
    return this.privateRequest('POST', '/lendings/test', { ...params });
  }

  /** POST /lendings — apply for a lending (async: 202 + request_uuid; poll getLendingRequest). */
  createLending(params: UpbitLendingParams) {
    return this.privateRequest('POST', '/lendings', { ...params });
  }

  /** GET /lendings/request — processing state of a lending request, by request uuid or identifier (exactly one). */
  getLendingRequest(params: UpbitLendingRequestLookup) {
    return this.privateRequest('GET', '/lendings/request', { request_uuid: params.requestUuid, identifier: params.identifier });
  }

  /** GET /lending — one position (current_ltv only while `active`). */
  getLending(uuid: string) {
    return this.privateRequest('GET', '/lending', { uuid });
  }

  /** POST /lendings/borrow_more — borrow more of the same asset on an active position (async). */
  borrowMore(params: UpbitBorrowMoreParams) {
    return this.privateRequest('POST', '/lendings/borrow_more', { ...params });
  }

  /** POST /lendings/adjust_collateral — add collateral to a position (`type: 'add'`, async). */
  adjustCollateral(params: UpbitAdjustCollateralParams) {
    return this.privateRequest('POST', '/lendings/adjust_collateral', { ...params });
  }

  /** POST /lendings/repay — repay part (`repayment_amount`) or all (`repayment_mode: 'full'`) of a position (async). */
  repayLending(params: UpbitRepayLendingParams) {
    return this.privateRequest('POST', '/lendings/repay', { ...params });
  }

  /** POST /lendings/repay_with_collateral — repay the whole position from its collateral (async). */
  repayLendingWithCollateral(params: UpbitRepayWithCollateralParams) {
    return this.privateRequest('POST', '/lendings/repay_with_collateral', { ...params });
  }

  /** GET /lendings/ongoing — positions not yet closed (active, suspended, liquidating); cursor paginated. */
  listOngoingLendings(params: UpbitOngoingLendingsParams = {}) {
    return this.privateRequest('GET', '/lendings/ongoing', {
      borrowed_currency: params.borrowedCurrency,
      limit: params.limit,
      cursor: params.cursor,
    });
  }

  /** GET /lendings/closed — closed positions within a ≤30-day window; cursor paginated. */
  listClosedLendings(params: UpbitClosedLendingsParams = {}) {
    return this.privateRequest('GET', '/lendings/closed', {
      borrowed_currency: params.borrowedCurrency,
      start_time: params.startTime,
      end_time: params.endTime,
      limit: params.limit,
      cursor: params.cursor,
    });
  }

  /** GET /lendings/transactions — transactions of one position (borrow, add collateral, repay, …). */
  listLendingTransactions(params: UpbitLendingTransactionsParams) {
    return this.privateRequest('GET', '/lendings/transactions', {
      lending_uuid: params.lendingUuid,
      include_entries: params.includeEntries,
      limit: params.limit,
      cursor: params.cursor,
      order_by: params.orderBy,
    });
  }

  // ─── Exchange: withdrawals ────────────────────────────────────────────

   /** GET /withdraws/chance — withdrawal limits, fees and balance. `netType` is required for digital assets, omitted for KRW. */
  getWithdrawChance(currency: string, netType?: string) {
    return this.privateRequest('GET', '/withdraws/chance', { currency, net_type: netType });
  }

  /** GET /withdraws/coin_addresses — registered (allow-listed) withdrawal addresses. */
  listWithdrawalAddresses() {
    return this.privateRequest('GET', '/withdraws/coin_addresses');
  }

  /** POST /withdraws/coin — withdraw a digital asset to an allow-listed address. */
  withdrawCoin(params: UpbitWithdrawCoinParams) {
    return this.privateRequest('POST', '/withdraws/coin', { ...params });
  }

  /** POST /withdraws/krw — withdraw KRW to the linked bank account (2FA confirmation on phone). */
  withdrawKrw(params: UpbitKrwTransferParams) {
    return this.privateRequest('POST', '/withdraws/krw', { ...params });
  }

  /** GET /withdraw — one withdrawal by uuid or txid (latest when neither is given). */
  getWithdrawal(params: { uuid?: string; txid?: string; currency?: string } = {}) {
    return this.privateRequest('GET', '/withdraw', { uuid: params.uuid, txid: params.txid, currency: params.currency });
  }

  /** GET /withdraws — withdrawal history. */
  listWithdrawals(params: UpbitTransferListParams = {}) {
    return this.privateRequest('GET', '/withdraws', transferListQuery(params));
  }

  /** DELETE /withdraws/coin — cancel a pending digital-asset withdrawal. */
  cancelWithdrawal(uuid: string) {
    return this.privateRequest('DELETE', '/withdraws/coin', { uuid });
  }

  // ─── Exchange: deposits ───────────────────────────────────────────────

  /** GET /deposits/chance/coin — deposit availability for a currency/network. */
  getDepositChance(currency: string, netType: string) {
    return this.privateRequest('GET', '/deposits/chance/coin', { currency, net_type: netType });
  }

  /** POST /deposits/generate_coin_address — request a deposit address (async; poll getDepositAddress). */
  createDepositAddress(currency: string, netType: string) {
    return this.privateRequest('POST', '/deposits/generate_coin_address', { currency, net_type: netType });
  }

  /** GET /deposits/coin_address — deposit address for one currency/network. */
  getDepositAddress(currency: string, netType: string) {
    return this.privateRequest('GET', '/deposits/coin_address', { currency, net_type: netType });
  }

  /** GET /deposits/coin_addresses — every generated deposit address. */
  listDepositAddresses() {
    return this.privateRequest('GET', '/deposits/coin_addresses');
  }

  /** POST /deposits/krw — pull KRW from the linked bank account (2FA confirmation on phone). */
  depositKrw(params: UpbitKrwTransferParams) {
    return this.privateRequest('POST', '/deposits/krw', { ...params });
  }

  /** GET /deposit — one deposit by uuid or txid (latest when neither is given). */
  getDeposit(params: { uuid?: string; txid?: string; currency?: string } = {}) {
    return this.privateRequest('GET', '/deposit', { currency: params.currency, uuid: params.uuid, txid: params.txid });
  }

  /** GET /deposits — deposit history. */
  listDeposits(params: UpbitTransferListParams = {}) {
    return this.privateRequest('GET', '/deposits', transferListQuery(params));
  }

  // ─── Exchange: travel rule ────────────────────────────────────────────

  /** GET /travel_rule/vasps — exchanges that support account-owner verification. */
  listTravelRuleVasps() {
    return this.privateRequest('GET', '/travel_rule/vasps');
  }

  /** POST /travel_rule/deposit/uuid — verify the sender of a deposit by deposit uuid (1 per deposit / 10 min). */
  verifyTravelRuleByUuid(params: UpbitTravelRuleByUuidParams) {
    return this.privateRequest('POST', '/travel_rule/deposit/uuid', { ...params });
  }

  /** POST /travel_rule/deposit/txid — verify the sender of a deposit by txid (1 per deposit / 10 min). */
  verifyTravelRuleByTxid(params: UpbitTravelRuleByTxidParams) {
    return this.privateRequest('POST', '/travel_rule/deposit/txid', { ...params });
  }

  // ─── Exchange: service ────────────────────────────────────────────────

  /** GET /status/wallet — deposit/withdrawal status and block state per currency/network. */
  getWalletStatus() {
    return this.privateRequest('GET', '/status/wallet');
  }

  /** GET /api_keys — API keys of the account with expiry dates. */
  listApiKeys() {
    return this.privateRequest('GET', '/api_keys');
  }

  // ─── WebSocket ────────────────────────────────────────────────────────

  /**
   * Open a WebSocket and send one subscription request (see ./ws.ts `buildUpbitSubscription`).
   * `private` and `info` endpoints are authenticated with a JWT without query hash.
   */
  stream(endpoint: UpbitWsEndpoint, request: unknown[], handlers: UpbitStreamHandlers): UpbitStream {
    const headers = endpoint === 'public' ? undefined : { Authorization: this.authHeader() };
    return openUpbitStream({ url: `${this.wsBaseUrl}${UPBIT_WS_PATHS[endpoint]}`, request, headers, ...handlers });
  }

  // ─── Generic ──────────────────────────────────────────────────────────

  /**
   * Call any documented endpoint (escape hatch used by `raw`). `path` is relative to the `/v1`
   * base (`/ticker`); a leading `/v1` is accepted and stripped.
   */
  request<T = unknown>(method: HttpMethod, path: string, params: UpbitParams = {}, opts: UpbitRequestOptions = {}): Promise<T> {
    const normalized = normalizePath(path);
    if (opts.auth) return this.privateRequest<T>(method, normalized, params);
    return this.send<T>(method, normalized, compactParams(params));
  }

  // ─── Transport ────────────────────────────────────────────────────────

  /**
   * Builds `Bearer <JWT>` for a request: `params` are a GET/DELETE query, or a POST body when `kind` is 'body'.
   * Exposed for tests and WebSocket auth (no params → no query_hash).
   */
  authHeader(params: UpbitParams = {}, nonce?: string, kind: 'query' | 'body' = 'query'): string {
    const { accessKey, secretKey } = this.creds;
    if (!accessKey || !secretKey) throw new ExchangeError('upbit', undefined, 'accessKey and secretKey are required');
    const clean = compactParams(params);
    const input = kind === 'body' ? { body: clean } : { params: clean };
    return `Bearer ${createUpbitToken({ accessKey, secretKey, ...input, alg: this.jwtAlg, nonce })}`;
  }

  private publicGet<T = unknown>(path: string, query: UpbitParams = {}): Promise<T> {
    return this.send<T>('GET', path, compactParams(query));
  }

  private privateRequest<T = unknown>(method: HttpMethod, path: string, params: UpbitParams = {}): Promise<T> {
    const clean = compactParams(params);
    return this.send<T>(method, path, clean, this.authHeader(clean, undefined, hasBody(method) ? 'body' : 'query'));
  }

  private async send<T>(method: HttpMethod, path: string, params: UpbitParams, authorization?: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = authorization ? { Authorization: authorization } : {};
    const body = hasBody(method);
    if (body) headers['Content-Type'] = 'application/json; charset=utf-8';
    try {
      // The body/query bytes are built here so they match the string that was hashed into the JWT.
      const res = await requestRaw<string>(url, {
        method,
        headers,
        timeoutMs: this.timeoutMs,
        responseType: 'text',
        ...(body ? { body: JSON.stringify(params) } : { query: encodeUpbitQuery(params) }),
      });
      this.trackRateLimit(res.headers);
      return checkEnvelope(parseBody(res.data) as T);
    } catch (err) {
      throw toUpbitError(err);
    }
  }

  private trackRateLimit(headers: Headers): void {
    const raw = headers.get('remaining-req');
    if (raw) this.lastRateLimit = parseRemainingReq(raw);
  }
}

/** UpbitBatchCancelParams → native DELETE /orders/open query (also used for dry-run previews). */
export function batchCancelQuery(params: UpbitBatchCancelParams): UpbitParams {
  return compactParams({
    quote_currencies: params.quoteCurrencies,
    cancel_side: params.cancelSide,
    count: params.count,
    order_by: params.orderBy,
    pairs: params.pairs,
    excluded_pairs: params.excludedPairs,
  });
}

function transferListQuery(params: UpbitTransferListParams): UpbitParams {
  return {
    currency: params.currency,
    state: params.state,
    uuids: params.uuids,
    txids: params.txids,
    limit: params.limit,
    page: params.page,
    order_by: params.orderBy,
    from: params.from,
    to: params.to,
  };
}

/** POST/PUT/PATCH carry a JSON body; GET/DELETE carry the params in the query string. */
function hasBody(method: HttpMethod): boolean {
  return method !== 'GET' && method !== 'DELETE';
}

/** Lossless JSON parse of a response body; non-JSON text (e.g. a gateway error page) is returned as-is. */
function parseBody(text: string): unknown {
  if (text === '') return null;
  try {
    return parseJsonLossless(text);
  } catch {
    return text;
  }
}

/** Defensive: an `{ error: {...} }` body is an error even if it arrives with a 2xx status. */
function checkEnvelope<T>(data: T): T {
  const e = (data as { error?: { name?: string | number; message?: string } } | null)?.error;
  if (e && typeof e === 'object' && !Array.isArray(data)) throw new ExchangeError('upbit', e.name, e.message ?? 'request failed', data);
  return data;
}

/** Upbit reports failures as non-2xx with `{ error: { name, message } }` → ExchangeError (branch on `code`). */
export function toUpbitError(err: unknown): unknown {
  if (err instanceof HttpError) {
    const body = typeof err.body === 'string' ? parseBody(err.body) : err.body;
    const e = (body as { error?: { name?: string | number; message?: string } } | null)?.error;
    if (e && typeof e === 'object') return new ExchangeError('upbit', e.name, e.message ?? `HTTP ${err.status}`, body, err.status);
    if (body !== err.body) return new HttpError(err.status, err.method, err.url, body, err.headers);
  }
  return err;
}

/** `group=default; min=1800; sec=29` → { group, sec }. `min` is deprecated by Upbit and ignored. */
export function parseRemainingReq(raw: string): UpbitRateLimitInfo {
  const fields: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (k) fields[k] = v ?? '';
  }
  return { group: fields.group ?? '', sec: Number(fields.sec ?? NaN), raw };
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** `/v1/ticker`, `v1/ticker`, `//ticker/` → `/ticker` (Upbit rejects duplicate or trailing slashes). */
export function normalizePath(path: string): string {
  let p = '/' + path.trim().split('/').filter(Boolean).join('/');
  if (p === '/v1') p = '/';
  else if (p.startsWith('/v1/')) p = p.slice(3);
  return p;
}
