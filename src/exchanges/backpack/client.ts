import { buildQuery, HttpError, request, type HttpMethod, type QueryParams } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { hideFromInspection } from '../../core/inspect';
import {
  BACKPACK_BASE_URL,
  DEFAULT_WINDOW,
  instructionFor,
  KLINE_INTERVAL_SECONDS,
  KLINES_MAX_BARS,
  MAX_BATCH_ORDERS,
  MAX_WINDOW,
} from './constants';
import {
  bodyPairs,
  buildBatchSigningString,
  buildSigningString,
  publicKeyFromSecret,
  queryPairs,
  queryString,
  secretKeyFromBase64,
  signedHeaders,
} from './signing';
import type {
  BackpackClientOptions,
  BackpackCredentials,
  BackpackDataSource,
  BackpackDepthLimit,
  BackpackMarketType,
  BackpackSide,
  BackpackTickerInterval,
  BorrowLendExecuteParams,
  BorrowLendHistoryParams,
  BorrowLendPositionHistoryParams,
  CancelAllParams,
  DepositsParams,
  DustHistoryParams,
  FillHistoryParams,
  FundingPaymentsParams,
  InterestHistoryParams,
  KlineBar,
  KlinesParams,
  MaxOrderQuantityParams,
  MaxWithdrawalQuantityParams,
  OpenRfqsParams,
  OrderExecutePayload,
  OrderHistoryParams,
  OrderRef,
  PositionHistoryParams,
  QuoteAcceptParams,
  QuoteFillHistoryParams,
  QuoteHistoryParams,
  QuoteSubmitParams,
  RfqCancelParams,
  RfqFillHistoryParams,
  RfqHistoryParams,
  RfqSubmitParams,
  SettlementHistoryParams,
  UpdateAccountParams,
  WithdrawalsParams,
  WithdrawParams,
} from './types';

/**
 * Backpack Exchange REST client (spot, perps, spot margin / borrow-lend, RFQ, tokenized stocks).
 * Docs: https://docs.backpack.exchange
 *
 * - Current-state routes live under `/api/v1`, history and capital movements under `/wapi/v1` (same host).
 * - Signed requests carry X-API-Key / X-Signature / X-Timestamp / X-Window; see signing.ts.
 * - Errors are non-2xx `{ code, message }` → BackpackApiError (an ExchangeError with the HTTP status).
 * - A request accepted by the API is executed even if the window passes before the matching engine sees it, and a
 *   timeout does not mean it failed: look the order up by `clientId` before retrying.
 */
export class BackpackApiError extends ExchangeError {
  constructor(
    public readonly status: number,
    code: string | undefined,
    message: string,
    data?: unknown,
  ) {
    super('backpack', code, `HTTP ${status}: ${message}`, data);
    this.name = 'BackpackApiError';
  }
}

type Params = Record<string, unknown>;

export interface BackpackRequestOptions {
  /** Sign the request. Default: true when the route has a known instruction. */
  signed?: boolean;
  /** Override / supply the signing instruction (required for signed routes missing from INSTRUCTIONS). */
  instruction?: string;
  /** Extra headers (e.g. X-Broker-Id). */
  headers?: Record<string, string>;
}

export class BackpackClient {
  readonly baseUrl: string;
  readonly window: number;
  private readonly brokerId?: string;
  private readonly brokerKey?: string;
  private readonly timeoutMs?: number;
  private readonly now: () => number;
  private cachedSecret?: Uint8Array;

  constructor(
    private readonly creds: BackpackCredentials = {},
    opts: BackpackClientOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'cachedSecret', 'brokerKey'); // not listed by console.log / JSON.stringify
    this.baseUrl = (opts.baseUrl ?? BACKPACK_BASE_URL).replace(/\/+$/, '');
    const window = opts.window ?? DEFAULT_WINDOW;
    if (!Number.isInteger(window) || window <= 0 || window > MAX_WINDOW) {
      throw new ExchangeError('backpack', undefined, `window must be an integer between 1 and ${MAX_WINDOW} ms, got ${window}`);
    }
    this.window = window;
    if (opts.brokerId !== undefined && opts.brokerId !== '' && !/^\d+$/.test(opts.brokerId)) {
      throw new ExchangeError('backpack', undefined, `brokerId must be an integer (X-Broker-Id is a uint16), got "${opts.brokerId}"`);
    }
    if (opts.brokerId && Number(opts.brokerId) > 65_535) {
      throw new ExchangeError('backpack', undefined, `brokerId must be at most 65535 (X-Broker-Id is a uint16), got ${opts.brokerId}`);
    }
    this.brokerId = opts.brokerId || undefined;
    this.brokerKey = opts.brokerKey || undefined;
    this.timeoutMs = opts.timeoutMs;
    this.now = opts.now ?? Date.now;
  }

  get hasCredentials(): boolean {
    return !!(this.creds.apiKey && this.creds.secretKey);
  }

  /** Public key derived from the configured secret (what `apiKey` must equal). No network call. */
  derivedPublicKey(): string {
    return publicKeyFromSecret(this.secret());
  }

  // ═══ System (public) ═════════════════════════════════════════════════

  /** GET /api/v1/status */
  getStatus() {
    return this.publicGet('/api/v1/status');
  }

  /** GET /api/v1/ping → "pong" */
  ping() {
    return this.publicGet('/api/v1/ping');
  }

  /** GET /api/v1/time → server time (epoch ms) */
  getTime() {
    return this.publicGet('/api/v1/time');
  }

  /** GET /api/v1/wallets — the exchange's configured blockchain wallets. */
  getWallets() {
    return this.publicGet('/api/v1/wallets');
  }

  // ═══ Assets / markets (public) ═══════════════════════════════════════

  /** GET /api/v1/assets — assets and per-chain deposit/withdraw parameters. */
  getAssets(params: { country?: string } = {}) {
    return this.publicGet('/api/v1/assets', params);
  }

  /** GET /api/v1/collateral — collateral parameters (haircut / IMF / MMF functions) per asset. */
  getCollateralParameters() {
    return this.publicGet('/api/v1/collateral');
  }

  /** GET /api/v1/markets — default SPOT+PERP; pass several market types to widen. */
  getMarkets(params: { marketType?: BackpackMarketType[] } = {}) {
    return this.publicGet('/api/v1/markets', params);
  }

  /** GET /api/v1/market */
  getMarket(symbol: string) {
    return this.publicGet('/api/v1/market', { symbol });
  }

  /** GET /api/v1/ticker */
  getTicker(params: { symbol: string; interval?: BackpackTickerInterval; source?: BackpackDataSource }) {
    return this.publicGet('/api/v1/ticker', params);
  }

  /** GET /api/v1/tickers */
  getTickers(params: { interval?: BackpackTickerInterval; source?: BackpackDataSource } = {}) {
    return this.publicGet('/api/v1/tickers', params);
  }

  /** GET /api/v1/depth — up to 5000 levels per side unless `limit` is given. */
  getDepth(params: { symbol: string; limit?: BackpackDepthLimit }) {
    return this.publicGet('/api/v1/depth', params);
  }

  /** GET /api/v1/klines — time-range based (seconds), at most 2000 bars per request. */
  getKlines(params: KlinesParams): Promise<KlineBar[]> {
    return this.publicGet('/api/v1/klines', { ...params }) as Promise<KlineBar[]>;
  }

  /**
   * Fetch klines over any range by walking consecutive ≤2000-bar windows (the endpoint has no cursor).
   * Bars are de-duplicated by `start`, sorted ascending and, with `maxBars`, trimmed to the most recent ones.
   */
  async getKlinesRange(params: KlinesParams & { maxBars?: number }): Promise<KlineBar[]> {
    const { maxBars, ...base } = params;
    const secs = KLINE_INTERVAL_SECONDS[base.interval];
    if (!secs) throw new ExchangeError('backpack', undefined, `unknown kline interval "${base.interval}"`);
    const end = base.endTime ?? Math.floor(this.now() / 1000);
    const span = KLINES_MAX_BARS * secs;
    const byStart = new Map<string, KlineBar>();
    const maxIterations = Math.ceil((end - base.startTime) / span) + 2;
    let windowStart = base.startTime;
    for (let i = 0; windowStart < end && i < maxIterations; i++) {
      const windowEnd = Math.min(windowStart + span, end);
      const bars = await this.getKlines({ ...base, startTime: windowStart, endTime: windowEnd });
      for (const bar of Array.isArray(bars) ? bars : []) if (bar && typeof bar.start === 'string') byStart.set(bar.start, bar);
      windowStart = windowEnd;
    }
    const sorted = [...byStart.values()].sort((a, b) => klineStartMs(a.start) - klineStartMs(b.start));
    return maxBars !== undefined && sorted.length > maxBars ? sorted.slice(sorted.length - maxBars) : sorted;
  }

  /** GET /api/v1/markPrices — mark/index price and funding rate (default: perps). */
  getMarkPrices(params: { symbol?: string; marketType?: BackpackMarketType } = {}) {
    return this.publicGet('/api/v1/markPrices', params);
  }

  /** GET /api/v1/openInterest — all markets when symbol is omitted. */
  getOpenInterest(params: { symbol?: string } = {}) {
    return this.publicGet('/api/v1/openInterest', params);
  }

  /** GET /api/v1/fundingRates — funding interval rate history (limit ≤ 10000). */
  getFundingIntervalRates(params: { symbol: string; limit?: number; offset?: number }) {
    return this.publicGet('/api/v1/fundingRates', params);
  }

  /** GET /api/v1/trades — most recent public trades (limit ≤ 1000). */
  getRecentTrades(params: { symbol: string; limit?: number }) {
    return this.publicGet('/api/v1/trades', params);
  }

  /** GET /api/v1/trades/history — offset + limit ≤ 10000. */
  getHistoricalTrades(params: { symbol: string; limit?: number; offset?: number }) {
    return this.publicGet('/api/v1/trades/history', params);
  }

  // ═══ Borrow lend markets (public) ════════════════════════════════════

  /** GET /api/v1/borrowLend/markets */
  getBorrowLendMarkets() {
    return this.publicGet('/api/v1/borrowLend/markets');
  }

  /** GET /api/v1/borrowLend/markets/history */
  getBorrowLendMarketsHistory(params: { interval: string; symbol?: string }) {
    return this.publicGet('/api/v1/borrowLend/markets/history', params);
  }

  /** GET /api/v1/borrowLend/apy — borrow/lend and staking APY. */
  getApyRates(params: { tierId?: number } = {}) {
    return this.publicGet('/api/v1/borrowLend/apy', params);
  }

  // ═══ Stocks (public) ═════════════════════════════════════════════════

  /** GET /api/v1/stockSessions */
  getStockSessions() {
    return this.publicGet('/api/v1/stockSessions');
  }

  /** GET /api/v1/stockHolidays */
  getStockHolidays() {
    return this.publicGet('/api/v1/stockHolidays');
  }

  /** GET /api/v1/securities — tradable securities and their per-session quantity filters. */
  getSecurities() {
    return this.publicGet('/api/v1/securities');
  }

  /** GET /api/v1/stockIndicativeQuote */
  getStockIndicativeQuote(params: { symbol: string; side: BackpackSide; quantity: string }) {
    return this.publicGet('/api/v1/stockIndicativeQuote', params);
  }

  /** GET /api/v1/stocks/corporateActions */
  getStockCorporateActions(params: { symbol?: string } = {}) {
    return this.publicGet('/api/v1/stocks/corporateActions', params);
  }

  // ═══ Account (signed) ════════════════════════════════════════════════

  /** GET /api/v1/account — settings, fee tiers (bps), leverage limit. `accountQuery` */
  getAccount() {
    return this.signed('GET', '/api/v1/account');
  }

  /** PATCH /api/v1/account — auto-borrow/lend/repay flags and the account leverage limit. `accountUpdate` */
  updateAccount(params: UpdateAccountParams) {
    return this.signed('PATCH', '/api/v1/account', { ...params });
  }

  /** POST /api/v1/account/convertDust — convert one (or, without symbol, every) dust balance to USDC. `convertDust` */
  convertDust(params: { symbol?: string } = {}) {
    return this.signed('POST', '/api/v1/account/convertDust', { ...params });
  }

  /** GET /api/v1/account/limits/borrow `maxBorrowQuantity` */
  getMaxBorrowQuantity(params: { symbol: string }) {
    return this.signed('GET', '/api/v1/account/limits/borrow', params);
  }

  /** GET /api/v1/account/limits/order `maxOrderQuantity` */
  getMaxOrderQuantity(params: MaxOrderQuantityParams) {
    return this.signed('GET', '/api/v1/account/limits/order', { ...params });
  }

  /** GET /api/v1/account/limits/withdrawal `maxWithdrawalQuantity` */
  getMaxWithdrawalQuantity(params: MaxWithdrawalQuantityParams) {
    return this.signed('GET', '/api/v1/account/limits/withdrawal', { ...params });
  }

  // ═══ Capital (signed) ════════════════════════════════════════════════

  /** GET /api/v1/capital — `{ [asset]: { available, locked, staked } }`. `balanceQuery` */
  getBalances() {
    return this.signed('GET', '/api/v1/capital');
  }

  /** GET /api/v1/capital/collateral — net equity, margin fractions, per-asset collateral. `collateralQuery` */
  getCollateral() {
    return this.signed('GET', '/api/v1/capital/collateral');
  }

  /** GET /wapi/v1/capital/deposits `depositQueryAll` */
  getDeposits(params: DepositsParams = {}) {
    return this.signed('GET', '/wapi/v1/capital/deposits', { ...params });
  }

  /** GET /wapi/v1/capital/deposit/address `depositAddressQuery` */
  getDepositAddress(params: { blockchain: string }) {
    return this.signed('GET', '/wapi/v1/capital/deposit/address', params);
  }

  /** GET /wapi/v1/capital/withdrawals `withdrawalQueryAll` */
  getWithdrawals(params: WithdrawalsParams = {}) {
    return this.signed('GET', '/wapi/v1/capital/withdrawals', { ...params });
  }

  /**
   * POST /wapi/v1/capital/withdrawals `withdraw`. `twoFactorToken` is needed unless the address is 2FA-exempt in the
   * address book; transfers to the account's own subaccounts need no 2FA.
   */
  requestWithdrawal(params: WithdrawParams) {
    return this.signed('POST', '/wapi/v1/capital/withdrawals', { ...params });
  }

  /** GET /wapi/v1/history/dust `dustHistoryQueryAll` */
  getDustHistory(params: DustHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/dust', { ...params });
  }

  /** GET /wapi/v1/history/settlement `settlementHistoryQueryAll` */
  getSettlementHistory(params: SettlementHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/settlement', { ...params });
  }

  // ═══ Orders (signed) ═════════════════════════════════════════════════

  /**
   * POST /api/v1/order `orderExecute` — limit/market, trigger, TP/SL, spot-margin flags.
   * Sends `X-Broker-Id` / `X-Broker-Key` when configured (both documented on this route).
   */
  executeOrder(order: OrderExecutePayload) {
    return this.signed('POST', '/api/v1/order', { ...order }, { headers: this.brokerHeaders(true) });
  }

  /**
   * POST /api/v1/orders — 1..50 orders. The batch is rejected as a whole on validation failure; otherwise each
   * order executes independently and the response has a per-order `{ operation: 'Ok' | 'Err', … }` result.
   */
  async executeOrders(orders: OrderExecutePayload[]) {
    if (!Array.isArray(orders) || orders.length === 0 || orders.length > MAX_BATCH_ORDERS) {
      throw new ExchangeError('backpack', undefined, `a batch must contain 1..${MAX_BATCH_ORDERS} orders`);
    }
    // The batch route documents X-Broker-Id only (no X-Broker-Key).
    return this.signed('POST', '/api/v1/orders', orders.map((o) => ({ ...o })), { headers: this.brokerHeaders(false) });
  }

  /** GET /api/v1/order — an order resting on the book. `orderQuery` */
  async getOrder(params: OrderRef) {
    return this.signed('GET', '/api/v1/order', orderRefParams(params));
  }

  /** DELETE /api/v1/order `orderCancel` */
  async cancelOrder(params: OrderRef) {
    return this.signed('DELETE', '/api/v1/order', orderRefParams(params));
  }

  /** GET /api/v1/orders `orderQueryAll` */
  getOpenOrders(params: { symbol?: string; marketType?: BackpackMarketType } = {}) {
    return this.signed('GET', '/api/v1/orders', { ...params });
  }

  /** DELETE /api/v1/orders — one market, or every market when symbol is omitted. `orderCancelAll` */
  cancelOpenOrders(params: CancelAllParams = {}) {
    return this.signed('DELETE', '/api/v1/orders', { ...params });
  }

  /** GET /wapi/v1/history/orders `orderHistoryQueryAll` */
  getOrderHistory(params: OrderHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/orders', { ...params });
  }

  /** GET /wapi/v1/history/fills `fillHistoryQueryAll` */
  getFills(params: FillHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/fills', { ...params });
  }

  // ═══ Positions (signed) ══════════════════════════════════════════════

  /** GET /api/v1/position — open futures positions. `positionQuery` */
  getPositions(params: { symbol?: string; marketType?: BackpackMarketType } = {}) {
    return this.signed('GET', '/api/v1/position', { ...params });
  }

  /** GET /wapi/v1/history/position `positionHistoryQueryAll` */
  getPositionHistory(params: PositionHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/position', { ...params });
  }

  /** GET /wapi/v1/history/funding `fundingHistoryQueryAll` */
  getFundingPayments(params: FundingPaymentsParams = {}) {
    return this.signed('GET', '/wapi/v1/history/funding', { ...params });
  }

  // ═══ Borrow lend (signed) ════════════════════════════════════════════

  /** GET /api/v1/borrowLend/positions `borrowLendPositionQuery` */
  getBorrowLendPositions() {
    return this.signed('GET', '/api/v1/borrowLend/positions');
  }

  /**
   * POST /api/v1/borrowLend `borrowLendExecute`. Positions net: Borrow first redeems a lend of the asset,
   * Lend first repays a borrow — so `Lend` is how a spot-margin borrow is repaid manually.
   */
  executeBorrowLend(params: BorrowLendExecuteParams) {
    return this.signed('POST', '/api/v1/borrowLend', { ...params });
  }

  /** GET /wapi/v1/history/borrowLend `borrowHistoryQueryAll` */
  getBorrowLendHistory(params: BorrowLendHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/borrowLend', { ...params });
  }

  /** GET /wapi/v1/history/interest `interestHistoryQueryAll` */
  getInterestHistory(params: InterestHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/interest', { ...params });
  }

  /** GET /wapi/v1/history/borrowLend/positions `borrowPositionHistoryQueryAll` */
  getBorrowLendPositionHistory(params: BorrowLendPositionHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/borrowLend/positions', { ...params });
  }

  // ═══ RFQ (signed) ════════════════════════════════════════════════════

  /** POST /api/v1/rfq `rfqSubmit` (request weight 4). */
  submitRfq(params: RfqSubmitParams) {
    return this.signed('POST', '/api/v1/rfq', { ...params });
  }

  /** POST /api/v1/rfq/quote `quoteSubmit` (makers). */
  submitQuote(params: QuoteSubmitParams) {
    return this.signed('POST', '/api/v1/rfq/quote', { ...params });
  }

  /** POST /api/v1/rfq/accept `quoteAccept` — quoteId must be the current best quote. */
  acceptQuote(params: QuoteAcceptParams) {
    return this.signed('POST', '/api/v1/rfq/accept', { ...params });
  }

  /** POST /api/v1/rfq/cancel `rfqCancel` */
  cancelRfq(params: RfqCancelParams) {
    return this.signed('POST', '/api/v1/rfq/cancel', { ...params });
  }

  /** GET /api/v1/rfqs — open RFQs with their quotes. `rfqQuery` */
  getOpenRfqs(params: OpenRfqsParams = {}) {
    return this.signed('GET', '/api/v1/rfqs', { ...params });
  }

  /** GET /wapi/v1/history/rfq `rfqHistoryQueryAll` */
  getRfqHistory(params: RfqHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/rfq', { ...params });
  }

  /** GET /wapi/v1/history/quote `quoteHistoryQueryAll` */
  getQuoteHistory(params: QuoteHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/quote', { ...params });
  }

  /** GET /wapi/v1/history/rfq/fill `rfqFillHistoryQueryAll` */
  getRfqFillHistory(params: RfqFillHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/rfq/fill', { ...params });
  }

  /** GET /wapi/v1/history/quote/fill `quoteFillHistoryQueryAll` */
  getQuoteFillHistory(params: QuoteFillHistoryParams = {}) {
    return this.signed('GET', '/wapi/v1/history/quote/fill', { ...params });
  }

  // ═══ Transport ═══════════════════════════════════════════════════════

  /**
   * Generic request (used by `raw`). GET params go in the query string (arrays repeated), others in a JSON body
   * (an array body is signed as a batch of orders). Signed when the route has a known instruction, or when
   * `opts.signed` / `opts.instruction` says so.
   */
  async request(method: HttpMethod, path: string, params?: Params | Params[], opts: BackpackRequestOptions = {}) {
    const p = path.startsWith('/') ? path : `/${path}`;
    const instruction = opts.instruction ?? instructionFor(method, p);
    const signed = opts.signed ?? instruction !== undefined;
    if (!signed) return this.unsigned(method, p, params ?? {}, opts.headers);
    return this.signed(method, p, params, { instruction, headers: opts.headers });
  }

  /** Build (without sending) the URL, headers and body of a signed request. Exposed for tests and previews. */
  buildSignedRequest(
    method: HttpMethod,
    path: string,
    params: Params | Params[] = {},
    instruction = instructionFor(method, path),
    timestamp = this.now(),
  ): { url: string; headers: Record<string, string>; body?: string; signingString: string } {
    if (!instruction) {
      throw new ExchangeError('backpack', undefined, `no signing instruction known for ${method} ${path}; pass one explicitly`);
    }
    const { apiKey } = this.requireCreds();
    let url = `${this.baseUrl}${path}`;
    let body: string | undefined;
    let signingString: string;
    if (Array.isArray(params)) {
      if (method === 'GET') throw new ExchangeError('backpack', undefined, 'GET params must be an object');
      const items = params.map((o) => compactObject(o));
      signingString = buildBatchSigningString(items, timestamp, this.window);
      body = JSON.stringify(items);
    } else if (method === 'GET') {
      // The server signs the query bytes as sent, so the URL query is built from the signed pairs themselves.
      const pairs = queryPairs(cleanQuery(params));
      signingString = buildSigningString(instruction, pairs, timestamp, this.window);
      if (pairs.length) url += `?${queryString(pairs)}`;
    } else {
      const obj = compactObject(params);
      signingString = buildSigningString(instruction, bodyPairs(obj), timestamp, this.window);
      body = JSON.stringify(obj);
    }
    const headers: Record<string, string> = { ...signedHeaders(apiKey, this.secret(), signingString, timestamp, this.window) };
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    return { url, headers, body, signingString };
  }

  private publicGet(path: string, params: Params = {}) {
    return this.unsigned('GET', path, params);
  }

  private async unsigned(method: HttpMethod, path: string, params: Params | Params[], headers?: Record<string, string>) {
    let url = `${this.baseUrl}${path}`;
    let body: string | undefined;
    if (method === 'GET') {
      if (Array.isArray(params)) throw new ExchangeError('backpack', undefined, 'GET params must be an object');
      const qs = buildQuery(cleanQuery(params) as QueryParams, { arrayFormat: 'repeat' });
      if (qs) url += `?${qs}`;
    } else {
      body = JSON.stringify(Array.isArray(params) ? params.map(compactObject) : compactObject(params));
    }
    return this.call(() => request(url, { method, body, headers, timeoutMs: this.timeoutMs }));
  }

  private async signed(method: HttpMethod, path: string, params: Params | Params[] = {}, opts: BackpackRequestOptions = {}) {
    const { url, headers, body } = this.buildSignedRequest(method, path, params, opts.instruction ?? instructionFor(method, path));
    return this.call(() => request(url, { method, headers: { ...headers, ...opts.headers }, body, timeoutMs: this.timeoutMs }));
  }

  private brokerHeaders(withKey: boolean): Record<string, string> | undefined {
    const h: Record<string, string> = {};
    if (this.brokerId) h['X-Broker-Id'] = this.brokerId;
    if (withKey && this.brokerKey) h['X-Broker-Key'] = this.brokerKey;
    return Object.keys(h).length ? h : undefined;
  }

  private requireCreds(): { apiKey: string; secretKey: string } {
    const { apiKey, secretKey } = this.creds;
    if (!apiKey || !secretKey) throw new ExchangeError('backpack', undefined, 'apiKey and secretKey are required for signed requests');
    return { apiKey, secretKey };
  }

  private secret(): Uint8Array {
    this.cachedSecret ??= secretKeyFromBase64(this.requireCreds().secretKey);
    return this.cachedSecret;
  }

  /** Non-2xx `{ code, message }` (or plain text) → BackpackApiError. */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HttpError) {
        const body = err.body as { code?: string; message?: string } | string | null;
        if (body && typeof body === 'object' && (body.code || body.message)) {
          throw new BackpackApiError(err.status, body.code, body.message ?? String(body.code), body);
        }
        if (typeof body === 'string' && body) throw new BackpackApiError(err.status, undefined, body, body);
        throw new BackpackApiError(err.status, undefined, `${err.method} request failed`, body);
      }
      throw err;
    }
  }
}

/** `{symbol, orderId}` or `{symbol, clientId}` — the docs say sending both breaks signature verification. */
export function orderRefParams(ref: OrderRef): Params {
  const hasId = ref.orderId !== undefined && ref.orderId !== '';
  const hasClient = ref.clientId !== undefined;
  if (hasId === hasClient) throw new ExchangeError('backpack', undefined, 'pass exactly one of orderId or clientId');
  return hasId ? { symbol: ref.symbol, orderId: ref.orderId } : { symbol: ref.symbol, clientId: ref.clientId };
}

/** Query params without null/undefined/empty-string values (every query parameter must have a value). */
function cleanQuery(obj: Params): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'object' && !Array.isArray(v)) throw new ExchangeError('backpack', undefined, `query parameter ${k} cannot be an object`);
    out[k] = v;
  }
  return out;
}

function compactObject(obj: Params): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

/** Kline `start` ("YYYY-MM-DD HH:MM:SS", UTC) → epoch ms; 0 when unparseable. */
function klineStartMs(start: string): number {
  const ms = Date.parse(start.replace(' ', 'T') + 'Z');
  return Number.isNaN(ms) ? 0 : ms;
}
