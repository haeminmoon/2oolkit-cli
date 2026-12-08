import { ExchangeError } from '../../core/errors';
import { HttpError, requestRaw, type HttpMethod, type QueryParams } from '../../core/http';
import {
  MAX_CANDLES,
  TOSS_ACCOUNT_HEADER,
  TOSS_BASE_URL,
  TOSS_JWKS_PATH,
  TOSS_TOKEN_PATH,
  TOSS_WS_URL,
  type TossRateLimitGroup,
} from './constants';
import { envelopeError, TossApiError, toTossError } from './errors';
import { backoffDelay, retryDelay, TossRateLimiter } from './rate-limit';
import { TossStream, type TossStreamOptions } from './stream';
import { TossTokenManager, type TossTokenStore } from './token';
import type {
  TossAccount,
  TossAccountOption,
  TossBuyingPowerParams,
  TossBuyingPowerResponse,
  TossCandle,
  TossCandlePageResponse,
  TossCandlesPagedParams,
  TossCandlesParams,
  TossCommission,
  TossConditionalOrderCreateRequest,
  TossConditionalOrderCreateResponse,
  TossConditionalOrderDetailResponse,
  TossConditionalOrderModifyRequest,
  TossConditionalOrderResponse,
  TossConditionalOrdersParams,
  TossCreditTradesResponse,
  TossExchangeRateParams,
  TossExchangeRateResponse,
  TossHoldingsOverview,
  TossHoldingsParams,
  TossIndicatorCandlesParams,
  TossIndicatorInvestorTradingParams,
  TossInvestorTradingRankingResponse,
  TossJwks,
  TossInvestorTradingResponse,
  TossKrMarketCalendarResponse,
  TossListedStock,
  TossListStocksParams,
  TossMarketIndicatorCandlePageResponse,
  TossMarketIndicatorPriceResponse,
  TossOrder,
  TossOrderbookResponse,
  TossOrderCreateRequest,
  TossOrderModifyRequest,
  TossOrderOperationResponse,
  TossOrderResponse,
  TossOrdersParams,
  TossPaginatedConditionalOrderResponse,
  TossPaginatedOrderResponse,
  TossPaginatedTransactionResponse,
  TossPriceLimitResponse,
  TossPriceResponse,
  TossProgramTradesResponse,
  TossRankingResponse,
  TossRankingsParams,
  TossSectorDetailResponse,
  TossSectorEtfsResponse,
  TossSectorParams,
  TossSectorRankingResponse,
  TossSectorRankingsParams,
  TossSectorsResponse,
  TossSectorStocksResponse,
  TossSecuritiesLendingResponse,
  TossSellableQuantityParams,
  TossSellableQuantityResponse,
  TossShortSellingResponse,
  TossStockInfo,
  TossStockInvestorTradingResponse,
  TossStockWarning,
  TossTrade,
  TossTradesParams,
  TossTransactionsParams,
  TossTrendParams,
  TossUsMarketCalendarResponse,
} from './types';

/**
 * Toss Securities (토스증권) Open API client — KR (KRX+NXT) and US stocks.
 * Docs: https://developers.tossinvest.com/docs · spec: https://openapi.tossinvest.com/openapi-docs/latest/openapi.json
 *
 * Auth: OAuth2 client credentials → `Authorization: Bearer <token>` on every call (token cached via
 * TossTokenManager; a token 401 triggers one refresh + retry). Account/asset/order/conditional-order calls also send
 * `X-Tossinvest-Account: <accountSeq>` — the client default, a per-call override, or (autoAccount) the first
 * BROKERAGE account from GET /api/v1/accounts.
 *
 * Responses: `{ result: … }` is unwrapped; errors (`{ error: { code, message, requestId, data } }`) throw TossApiError.
 * 429 is retried after `max(Retry-After, exponential backoff 1s → 2s → 4s + jitter)` as overview.md → "429 대응 권장
 * 사항" prescribes; 5xx and network errors are retried for GET only.
 */

export interface TossCredentials {
  clientId?: string;
  clientSecret?: string;
}

/** Anything that hands out bearer tokens; TossTokenManager is the default implementation. */
export interface TossTokenSource {
  getToken(): Promise<string>;
  /** Called after a token 401 with the rejected token; must return a different, valid token. */
  refresh(rejected?: string): Promise<string>;
}

export interface TossClientOptions {
  /** REST base URL (default https://openapi.tossinvest.com). */
  baseUrl?: string;
  /** WebSocket URL (default wss://openapi-ws.tossinvest.com/ws/v1). */
  wsUrl?: string;
  /** Default `X-Tossinvest-Account` for account/order calls. */
  accountSeq?: number | string;
  /** Without accountSeq, use the first BROKERAGE account from GET /api/v1/accounts (default true). */
  autoAccount?: boolean;
  /** Token persistence (default in-memory). The CLI passes a FileTokenStore under `<config dir>/cache/`. */
  tokenStore?: TossTokenStore;
  /** Replace token handling entirely (e.g. one TossTokenManager shared by several clients). */
  tokenSource?: TossTokenSource;
  timeoutMs?: number;
  /** Retries for 429 (any method) and 5xx/network errors (GET only). Default 2. */
  maxRetries?: number;
  /** Base backoff in ms (doubles per attempt, plus jitter, capped at 8s). Default 1000. */
  retryDelayMs?: number;
  /** A 429 whose `Retry-After` asks for a longer wait than this is thrown instead of retried. Default 30s. */
  maxRetryWaitMs?: number;
  /** Client-side per-group throttle at the documented TPS (default true). */
  rateLimit?: boolean;
}

export interface TossRequestOptions {
  query?: QueryParams;
  /** JSON body (POST). */
  body?: unknown;
  /** Send `X-Tossinvest-Account`: true = default account, number/string = that account. */
  account?: boolean | number | string;
  /** Rate-limit group (inferred from the path when omitted). */
  group?: TossRateLimitGroup;
  /** false = no Authorization header (only useful to probe error shapes). */
  auth?: boolean;
}

/** Last `X-RateLimit-*` headers seen. */
export interface TossRateLimitInfo {
  group?: TossRateLimitGroup;
  limit?: number;
  remaining?: number;
  /** Seconds until one more token refills. */
  reset?: number;
  at: number;
}

export class TossClient {
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly tokens: TossTokenSource;
  /** Present when the client manages tokens itself (no custom tokenSource). */
  readonly tokenManager?: TossTokenManager;
  lastRateLimit?: TossRateLimitInfo;

  private readonly defaultAccount?: number;
  private readonly autoAccount: boolean;
  private accountPromise?: Promise<number>;
  private readonly timeoutMs?: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly maxRetryWaitMs: number;
  private readonly limiter: TossRateLimiter;

  constructor(creds: TossCredentials = {}, opts: TossClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? TOSS_BASE_URL).replace(/\/+$/, '');
    this.wsUrl = opts.wsUrl ?? TOSS_WS_URL;
    this.defaultAccount = opts.accountSeq === undefined || opts.accountSeq === '' ? undefined : parseAccountSeq(opts.accountSeq);
    this.autoAccount = opts.autoAccount ?? true;
    this.timeoutMs = opts.timeoutMs;
    this.maxRetries = Math.max(0, opts.maxRetries ?? 2);
    this.retryDelayMs = opts.retryDelayMs ?? 1000;
    this.maxRetryWaitMs = opts.maxRetryWaitMs ?? 30_000;
    this.limiter = new TossRateLimiter(opts.rateLimit ?? true);
    if (opts.tokenSource) {
      this.tokens = opts.tokenSource;
    } else {
      this.tokenManager = new TossTokenManager({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        baseUrl: this.baseUrl,
        store: opts.tokenStore,
        timeoutMs: opts.timeoutMs,
        maxRetries: this.maxRetries,
        retryDelayMs: this.retryDelayMs,
        maxRetryWaitMs: this.maxRetryWaitMs,
      });
      this.tokens = this.tokenManager;
    }
  }

  // ─── Auth ─────────────────────────────────────────────────────────────

  /**
   * GET /oauth2/jwks — the RSA public keys (RS256, `kid`) that sign access tokens. No Authorization header (Auth group).
   * Listed under "Auth: OAuth2 token issuance and JWKS" in llms.txt; the path is not in openapi.json (live probe).
   */
  getJwks(): Promise<TossJwks> {
    return this.request('GET', TOSS_JWKS_PATH, { auth: false, group: 'AUTH' });
  }

  // ─── Market Data ──────────────────────────────────────────────────────

  /** GET /api/v1/orderbook — asks (low → high) and bids (high → low). */
  getOrderbook(symbol: string): Promise<TossOrderbookResponse> {
    return this.request('GET', '/api/v1/orderbook', { query: { symbol }, group: 'MARKET_DATA' });
  }

  /** GET /api/v1/prices — last price for up to 200 symbols (response order is not guaranteed). */
  getPrices(symbols: string[]): Promise<TossPriceResponse[]> {
    return this.request('GET', '/api/v1/prices', { query: { symbols: symbols.join(',') }, group: 'MARKET_DATA' });
  }

  /** GET /api/v1/trades — today's most recent fills (max 50). */
  getTrades(params: TossTradesParams): Promise<TossTrade[]> {
    return this.request('GET', '/api/v1/trades', { query: { symbol: params.symbol, count: params.count }, group: 'MARKET_DATA' });
  }

  /** GET /api/v1/price-limits — today's upper/lower limit (null for US). */
  getPriceLimit(symbol: string): Promise<TossPriceLimitResponse> {
    return this.request('GET', '/api/v1/price-limits', { query: { symbol }, group: 'MARKET_DATA' });
  }

  /** GET /api/v1/candles — up to 200 bars, newest first; `nextBefore` is the (inclusive) cursor for the next page. */
  getCandles(params: TossCandlesParams): Promise<TossCandlePageResponse> {
    return this.request('GET', '/api/v1/candles', {
      query: {
        symbol: params.symbol,
        interval: params.interval,
        count: params.count,
        before: params.before,
        adjusted: params.adjusted,
      },
      group: 'MARKET_DATA_CHART',
    });
  }

  /**
   * Walk GET /api/v1/candles backwards until `total` bars are collected or history ends.
   * The `before` cursor is inclusive, so pages overlap by one bar; results are deduped by timestamp and returned
   * newest first like the API. `nextBefore` continues from the oldest returned bar (null when history is exhausted).
   */
  async getCandlesPaged(params: TossCandlesPagedParams): Promise<TossCandlePageResponse> {
    const { total, delayMs = 100, ...base } = params;
    const byTime = new Map<string, TossCandle>();
    let before = base.before;
    let exhausted = false;
    for (let page = 0; byTime.size < total; page++) {
      if (page > 0 && delayMs > 0) await sleep(delayMs);
      const overlap = page > 0 ? 1 : 0;
      const res = await this.getCandles({ ...base, before, count: Math.min(total - byTime.size + overlap, MAX_CANDLES) });
      const sizeBefore = byTime.size;
      for (const c of res.candles ?? []) if (!byTime.has(c.timestamp)) byTime.set(c.timestamp, c);
      if (!res.nextBefore || byTime.size === sizeBefore || res.nextBefore === before) {
        exhausted = !res.nextBefore;
        break;
      }
      before = res.nextBefore;
    }
    const candles = [...byTime.values()].sort((a, b) => cmpTime(b.timestamp, a.timestamp)).slice(0, total);
    const oldest = candles[candles.length - 1];
    return { candles, nextBefore: exhausted && candles.length === byTime.size ? null : (oldest?.timestamp ?? null) };
  }

  // ─── Stock Info ───────────────────────────────────────────────────────

  /** GET /api/v1/stocks — master data for up to 200 symbols. */
  getStocks(symbols: string[]): Promise<TossStockInfo[]> {
    return this.request('GET', '/api/v1/stocks', { query: { symbols: symbols.join(',') }, group: 'STOCK' });
  }

  /** GET /api/v1/stocks/all — every tradable symbol of one market (symbol ascending, unpaginated; cache daily). */
  listStocks(params: TossListStocksParams): Promise<TossListedStock[]> {
    return this.request('GET', '/api/v1/stocks/all', {
      query: { market: params.market, status: params.status, securityType: params.securityType, commonShare: params.commonShare },
      group: 'STOCK_ALL',
    });
  }

  /** GET /api/v1/stocks/{symbol}/warnings — active buy warnings and VI (empty array when none). */
  getStockWarnings(symbol: string): Promise<TossStockWarning[]> {
    return this.request('GET', `/api/v1/stocks/${seg(symbol)}/warnings`, { group: 'STOCK' });
  }

  /** GET /api/v1/stocks/{symbol}/investor-trading — KR daily volume by investor type (newest first). */
  getStockInvestorTrading(params: TossTrendParams): Promise<TossStockInvestorTradingResponse> {
    return this.trend('investor-trading', params);
  }

  /** GET /api/v1/stocks/{symbol}/program-trades — KR daily program trading (arbitrage / non-arbitrage). */
  getStockProgramTrades(params: TossTrendParams): Promise<TossProgramTradesResponse> {
    return this.trend('program-trades', params);
  }

  /** GET /api/v1/stocks/{symbol}/short-selling — KR daily short-selling volume/amount/ratio. */
  getStockShortSelling(params: TossTrendParams): Promise<TossShortSellingResponse> {
    return this.trend('short-selling', params);
  }

  /** GET /api/v1/stocks/{symbol}/credit-trades — KR daily margin loan / stock loan balances (T+1). */
  getStockCreditTrades(params: TossTrendParams): Promise<TossCreditTradesResponse> {
    return this.trend('credit-trades', params);
  }

  /** GET /api/v1/stocks/{symbol}/securities-lending — KR daily institutional securities lending. */
  getStockSecuritiesLending(params: TossTrendParams): Promise<TossSecuritiesLendingResponse> {
    return this.trend('securities-lending', params);
  }

  // ─── Market Info ──────────────────────────────────────────────────────

  /** GET /api/v1/exchange-rate — KRW↔USD indicative rate (1-minute windows). */
  getExchangeRate(params: TossExchangeRateParams): Promise<TossExchangeRateResponse> {
    return this.request('GET', '/api/v1/exchange-rate', {
      query: { dateTime: params.dateTime, baseCurrency: params.baseCurrency, quoteCurrency: params.quoteCurrency },
      group: 'MARKET_INFO',
    });
  }

  /** GET /api/v1/market-calendar/KR — previous/today/next business day sessions (KRX+NXT, KST). */
  getKrMarketCalendar(date?: string): Promise<TossKrMarketCalendarResponse> {
    return this.request('GET', '/api/v1/market-calendar/KR', { query: { date }, group: 'MARKET_INFO' });
  }

  /** GET /api/v1/market-calendar/US — day/pre/regular/after sessions (`date` is the US local date; times in KST). */
  getUsMarketCalendar(date?: string): Promise<TossUsMarketCalendarResponse> {
    return this.request('GET', '/api/v1/market-calendar/US', { query: { date }, group: 'MARKET_INFO' });
  }

  // ─── Ranking ──────────────────────────────────────────────────────────

  /** GET /api/v1/rankings — top 100 by trading amount/volume or change rate. */
  getRankings(params: TossRankingsParams): Promise<TossRankingResponse> {
    return this.request('GET', '/api/v1/rankings', {
      query: {
        type: params.type,
        marketCountry: params.marketCountry,
        duration: params.duration,
        excludeInvestmentCaution: params.excludeInvestmentCaution,
        count: params.count,
      },
      group: 'RANKING',
    });
  }

  /** GET /api/v1/rankings/investor-trading — KR net buy / net sell leaders per investor type. */
  getInvestorTradingRankings(params: { count?: number } = {}): Promise<TossInvestorTradingRankingResponse> {
    return this.request('GET', '/api/v1/rankings/investor-trading', { query: { count: params.count }, group: 'RANKING' });
  }

  // ─── Market Indicators ────────────────────────────────────────────────

  /** GET /api/v1/market-indicators/prices — KOSPI/KOSDAQ and KR treasury yields (catalog symbols only). */
  getMarketIndicatorPrices(symbols: string[]): Promise<TossMarketIndicatorPriceResponse[]> {
    return this.request('GET', '/api/v1/market-indicators/prices', {
      query: { symbols: symbols.join(',') },
      group: 'MARKET_INDICATOR',
    });
  }

  /** GET /api/v1/market-indicators/{symbol}/candles — `1m` for indices only, bonds `1d` only. */
  getMarketIndicatorCandles(params: TossIndicatorCandlesParams): Promise<TossMarketIndicatorCandlePageResponse> {
    return this.request('GET', `/api/v1/market-indicators/${seg(params.symbol)}/candles`, {
      query: { interval: params.interval, count: params.count, before: params.before },
      group: 'MARKET_INDICATOR_CHART',
    });
  }

  /** GET /api/v1/market-indicators/{symbol}/investor-trading — KOSPI/KOSDAQ trading value by investor type. */
  getMarketIndicatorInvestorTrading(params: TossIndicatorInvestorTradingParams): Promise<TossInvestorTradingResponse> {
    return this.request('GET', `/api/v1/market-indicators/${seg(params.symbol)}/investor-trading`, {
      query: { interval: params.interval, count: params.count, until: params.until },
      group: 'MARKET_INDICATOR',
    });
  }

  // ─── Sector ───────────────────────────────────────────────────────────

  /** GET /api/v1/sectors — the full sector tree (depth 0/1/2 with parentSectorId). */
  listSectors(): Promise<TossSectorsResponse> {
    return this.request('GET', '/api/v1/sectors', { group: 'SECTOR' });
  }

  /** GET /api/v1/sectors/rankings — depth 0/1 sectors by change rate or trading amount. */
  getSectorRankings(params: TossSectorRankingsParams): Promise<TossSectorRankingResponse> {
    return this.request('GET', '/api/v1/sectors/rankings', {
      query: { type: params.type, marketCountry: params.marketCountry, duration: params.duration },
      group: 'SECTOR_RANKING',
    });
  }

  /** GET /api/v1/sectors/{sectorId} — profile plus 1d…1y change rates for one market. */
  getSector(params: TossSectorParams): Promise<TossSectorDetailResponse> {
    return this.request('GET', `/api/v1/sectors/${seg(params.sectorId)}`, {
      query: { marketCountry: params.marketCountry },
      group: 'SECTOR',
    });
  }

  /** GET /api/v1/sectors/{sectorId}/stocks — common stocks (incl. sub-sectors) by market cap. */
  getSectorStocks(params: TossSectorParams): Promise<TossSectorStocksResponse> {
    return this.request('GET', `/api/v1/sectors/${seg(params.sectorId)}/stocks`, {
      query: { marketCountry: params.marketCountry },
      group: 'SECTOR',
    });
  }

  /** GET /api/v1/sectors/{sectorId}/etfs — ETFs classified in this sector. */
  getSectorEtfs(params: TossSectorParams): Promise<TossSectorEtfsResponse> {
    return this.request('GET', `/api/v1/sectors/${seg(params.sectorId)}/etfs`, {
      query: { marketCountry: params.marketCountry },
      group: 'SECTOR',
    });
  }

  // ─── Account · Asset · Transaction ───────────────────────────────────

  /** GET /api/v1/accounts — usable accounts (currently BROKERAGE only); `accountSeq` feeds X-Tossinvest-Account. */
  getAccounts(): Promise<TossAccount[]> {
    return this.request('GET', '/api/v1/accounts', { group: 'ACCOUNT' });
  }

  /** GET /api/v1/holdings — KR/US stock holdings with per-currency totals. */
  getHoldings(params: TossHoldingsParams = {}): Promise<TossHoldingsOverview> {
    return this.request('GET', '/api/v1/holdings', { query: { symbol: params.symbol }, account: acct(params), group: 'ASSET' });
  }

  /** GET /api/v1/transactions — trades, cash, FX, dividends, interest, fees, transfers (unsettled first). */
  getTransactions(params: TossTransactionsParams = {}): Promise<TossPaginatedTransactionResponse> {
    return this.request('GET', '/api/v1/transactions', {
      query: {
        transactionTypes: params.transactionTypes,
        from: params.from,
        to: params.to,
        cursor: params.cursor,
        limit: params.limit,
      },
      account: acct(params),
      group: 'TRANSACTION',
    });
  }

  // ─── Order Info ───────────────────────────────────────────────────────

  /** GET /api/v1/buying-power — cash buying power (no margin) in KRW or USD. */
  getBuyingPower(params: TossBuyingPowerParams): Promise<TossBuyingPowerResponse> {
    return this.request('GET', '/api/v1/buying-power', { query: { currency: params.currency }, account: acct(params), group: 'ORDER_INFO' });
  }

  /** GET /api/v1/sellable-quantity */
  getSellableQuantity(params: TossSellableQuantityParams): Promise<TossSellableQuantityResponse> {
    return this.request('GET', '/api/v1/sellable-quantity', { query: { symbol: params.symbol }, account: acct(params), group: 'ORDER_INFO' });
  }

  /** GET /api/v1/commissions — commission rate per market (decimal ratio, 0.00015 = 0.015%). */
  getCommissions(params: TossAccountOption = {}): Promise<TossCommission[]> {
    return this.request('GET', '/api/v1/commissions', { account: acct(params), group: 'ORDER_INFO' });
  }

  // ─── Orders ───────────────────────────────────────────────────────────

  /** GET /api/v1/orders — OPEN (all working orders) or CLOSED (cursor-paginated). */
  getOrders(params: TossOrdersParams): Promise<TossPaginatedOrderResponse> {
    return this.request('GET', '/api/v1/orders', {
      query: {
        status: params.status,
        symbol: params.symbol,
        from: params.from,
        to: params.to,
        cursor: params.cursor,
        limit: params.limit,
      },
      account: acct(params),
      group: 'ORDER_HISTORY',
    });
  }

  /** GET /api/v1/orders/{orderId} — any status, with aggregated execution. */
  getOrder(orderId: string, opts: TossAccountOption = {}): Promise<TossOrder> {
    return this.request('GET', `/api/v1/orders/${seg(orderId)}`, { account: acct(opts), group: 'ORDER_HISTORY' });
  }

  /** POST /api/v1/orders — quantity-based (KR/US) or amount-based (US MARKET) order. */
  createOrder(body: TossOrderCreateRequest, opts: TossAccountOption = {}): Promise<TossOrderResponse> {
    return this.request('POST', '/api/v1/orders', { body, account: acct(opts), group: 'ORDER' });
  }

  /** POST /api/v1/orders/{orderId}/modify — returns the new orderId. KR: quantity required; US: price only. */
  modifyOrder(orderId: string, body: TossOrderModifyRequest, opts: TossAccountOption = {}): Promise<TossOrderOperationResponse> {
    return this.request('POST', `/api/v1/orders/${seg(orderId)}/modify`, { body, account: acct(opts), group: 'ORDER' });
  }

  /** POST /api/v1/orders/{orderId}/cancel — returns the cancel order's id. */
  cancelOrder(orderId: string, opts: TossAccountOption = {}): Promise<TossOrderOperationResponse> {
    return this.request('POST', `/api/v1/orders/${seg(orderId)}/cancel`, { body: {}, account: acct(opts), group: 'ORDER' });
  }

  // ─── Conditional Orders ───────────────────────────────────────────────

  /** POST /api/v1/conditional-orders — SINGLE / OCO (two SELL legs) / OTO (BUY then SELL). */
  createConditionalOrder(
    body: TossConditionalOrderCreateRequest,
    opts: TossAccountOption = {},
  ): Promise<TossConditionalOrderCreateResponse> {
    return this.request('POST', '/api/v1/conditional-orders', { body, account: acct(opts), group: 'CONDITIONAL_ORDER' });
  }

  /** GET /api/v1/conditional-orders — OPEN (watching/paused/ordering/ordered) or CLOSED, any channel. */
  getConditionalOrders(params: TossConditionalOrdersParams): Promise<TossPaginatedConditionalOrderResponse> {
    return this.request('GET', '/api/v1/conditional-orders', {
      query: { status: params.status, symbol: params.symbol, cursor: params.cursor, limit: params.limit },
      account: acct(params),
      group: 'CONDITIONAL_ORDER_HISTORY',
    });
  }

  /** GET /api/v1/conditional-orders/{conditionalOrderId} */
  getConditionalOrder(conditionalOrderId: string, opts: TossAccountOption = {}): Promise<TossConditionalOrderDetailResponse> {
    return this.request('GET', `/api/v1/conditional-orders/${seg(conditionalOrderId)}`, {
      account: acct(opts),
      group: 'CONDITIONAL_ORDER_HISTORY',
    });
  }

  /** POST /api/v1/conditional-orders/{id}/modify — full replacement; returns a new conditionalOrderId. */
  modifyConditionalOrder(
    conditionalOrderId: string,
    body: TossConditionalOrderModifyRequest,
    opts: TossAccountOption = {},
  ): Promise<TossConditionalOrderResponse> {
    return this.request('POST', `/api/v1/conditional-orders/${seg(conditionalOrderId)}/modify`, {
      body,
      account: acct(opts),
      group: 'CONDITIONAL_ORDER',
    });
  }

  /** DELETE /api/v1/conditional-orders/{id} — 204 No Content. Orders it already placed stay alive. */
  async cancelConditionalOrder(conditionalOrderId: string, opts: TossAccountOption = {}): Promise<void> {
    await this.request('DELETE', `/api/v1/conditional-orders/${seg(conditionalOrderId)}`, {
      account: acct(opts),
      group: 'CONDITIONAL_ORDER',
    });
  }

  // ─── Realtime ─────────────────────────────────────────────────────────

  /** A WebSocket stream sharing this client's token source. Call `connect()` then `subscribe([...])`. */
  createStream(opts: Partial<Omit<TossStreamOptions, 'tokens'>> = {}): TossStream {
    return new TossStream({ url: this.wsUrl, ...opts, tokens: this.tokens });
  }

  // ─── Accounts ─────────────────────────────────────────────────────────

  /** The accountSeq used for `X-Tossinvest-Account`: override → client default → first BROKERAGE account. */
  async resolveAccountSeq(override?: number | string): Promise<number> {
    if (override !== undefined && override !== '') return parseAccountSeq(override);
    if (this.defaultAccount !== undefined) return this.defaultAccount;
    if (!this.autoAccount) {
      throw new ExchangeError('toss', 'account-header-required', 'no accountSeq configured (see GET /api/v1/accounts)');
    }
    this.accountPromise ??= this.getAccounts().then(
      (accounts) => {
        const pick = accounts.find((a) => a.accountType === 'BROKERAGE') ?? accounts[0];
        if (!pick) throw new ExchangeError('toss', 'account-not-found', 'GET /api/v1/accounts returned no account');
        return pick.accountSeq;
      },
      (err) => {
        this.accountPromise = undefined;
        throw err;
      },
    );
    return this.accountPromise;
  }

  // ─── Transport ────────────────────────────────────────────────────────

  /** Call any documented endpoint (`path` relative to the base URL); the `{ result }` envelope is unwrapped. */
  async request<T = unknown>(method: HttpMethod, path: string, opts: TossRequestOptions = {}): Promise<T> {
    const group = opts.group ?? rateLimitGroupFor(method, path);
    const headers: Record<string, string> = {};
    if (opts.account !== undefined && opts.account !== false) {
      headers[TOSS_ACCOUNT_HEADER] = String(await this.resolveAccountSeq(opts.account === true ? undefined : opts.account));
    }
    const auth = opts.auth !== false;
    let token = auth ? await this.tokens.getToken() : undefined;
    let authRetried = false;
    let attempt = 0;
    for (;;) {
      await this.limiter.acquire(group);
      try {
        const res = await requestRaw(`${this.baseUrl}${path}`, {
          method,
          query: opts.query,
          body: opts.body,
          headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
          timeoutMs: this.timeoutMs,
        });
        this.recordRateLimit(group, res.headers);
        const bad = envelopeError(res.status, res.data, res.headers);
        if (bad) throw bad;
        return unwrap(res.data) as T;
      } catch (err) {
        if (err instanceof TossApiError) throw err;
        if (err instanceof HttpError) {
          if (err.headers) this.recordRateLimit(group, err.headers);
          const e = toTossError(err);
          if (auth && e.isTokenError && !authRetried) {
            authRetried = true;
            token = await this.tokens.refresh(token);
            continue;
          }
          if (attempt < this.maxRetries) {
            if (e.status === 429) {
              const wait = retryDelay(attempt++, this.retryDelayMs, e.retryAfter);
              if (wait > this.maxRetryWaitMs) throw e;
              await sleep(wait);
              continue;
            }
            if (e.status >= 500 && method === 'GET') {
              await sleep(this.backoff(attempt++));
              continue;
            }
          }
          throw e;
        }
        if (method === 'GET' && attempt < this.maxRetries) {
          await sleep(this.backoff(attempt++));
          continue;
        }
        throw err;
      }
    }
  }

  private trend<T>(kind: string, p: TossTrendParams): Promise<T> {
    return this.request('GET', `/api/v1/stocks/${seg(p.symbol)}/${kind}`, {
      query: { count: p.count, until: p.until },
      group: 'STOCK_TRADING_TREND',
    });
  }

  private backoff(attempt: number): number {
    return backoffDelay(attempt, this.retryDelayMs);
  }

  private recordRateLimit(group: TossRateLimitGroup | undefined, headers: Headers): void {
    const num = (name: string) => {
      const v = headers.get(name);
      return v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v);
    };
    const limit = num('x-ratelimit-limit');
    const remaining = num('x-ratelimit-remaining');
    const reset = num('x-ratelimit-reset');
    if (limit !== undefined || remaining !== undefined) this.lastRateLimit = { group, limit, remaining, reset, at: Date.now() };
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Path → rate-limit group (used by `request()` / `raw` when no group is given). */
export function rateLimitGroupFor(method: HttpMethod, path: string): TossRateLimitGroup | undefined {
  const p = path.split('?')[0].replace(/\/+$/, '');
  if (p === TOSS_TOKEN_PATH || p === TOSS_JWKS_PATH) return 'AUTH';
  if (/^\/api\/v1\/(orderbook|prices|trades|price-limits)$/.test(p)) return 'MARKET_DATA';
  if (p === '/api/v1/candles') return 'MARKET_DATA_CHART';
  if (p === '/api/v1/stocks/all') return 'STOCK_ALL';
  if (/^\/api\/v1\/stocks\/[^/]+\/(investor-trading|program-trades|short-selling|credit-trades|securities-lending)$/.test(p)) {
    return 'STOCK_TRADING_TREND';
  }
  if (/^\/api\/v1\/stocks(\/[^/]+\/warnings)?$/.test(p)) return 'STOCK';
  if (/^\/api\/v1\/(exchange-rate|market-calendar\/(KR|US))$/.test(p)) return 'MARKET_INFO';
  if (/^\/api\/v1\/rankings(\/investor-trading)?$/.test(p)) return 'RANKING';
  if (/^\/api\/v1\/market-indicators\/[^/]+\/candles$/.test(p)) return 'MARKET_INDICATOR_CHART';
  if (p.startsWith('/api/v1/market-indicators/')) return 'MARKET_INDICATOR';
  if (p === '/api/v1/sectors/rankings') return 'SECTOR_RANKING';
  if (p.startsWith('/api/v1/sectors')) return 'SECTOR';
  if (p === '/api/v1/accounts') return 'ACCOUNT';
  if (p === '/api/v1/holdings') return 'ASSET';
  if (p === '/api/v1/transactions') return 'TRANSACTION';
  if (/^\/api\/v1\/(buying-power|sellable-quantity|commissions)$/.test(p)) return 'ORDER_INFO';
  if (p.startsWith('/api/v1/conditional-orders')) return method === 'GET' ? 'CONDITIONAL_ORDER_HISTORY' : 'CONDITIONAL_ORDER';
  if (p.startsWith('/api/v1/orders')) return method === 'GET' ? 'ORDER_HISTORY' : 'ORDER';
  return undefined;
}

/** Does this path need `X-Tossinvest-Account`? (account, asset, transaction, order, conditional-order groups) */
export function pathNeedsAccount(path: string): boolean {
  return /^\/api\/v1\/(holdings|transactions|orders|conditional-orders|buying-power|sellable-quantity|commissions)(\/|$|\?)/.test(path);
}

export function parseAccountSeq(value: number | string): number {
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new ExchangeError('toss', 'invalid-account', `accountSeq must be a positive integer, got "${value}"`);
  }
  return n;
}

function acct(o: TossAccountOption): number | string | true {
  return o.accountSeq === undefined || o.accountSeq === '' ? true : o.accountSeq;
}

function seg(v: string): string {
  return encodeURIComponent(v);
}

function unwrap(data: unknown): unknown {
  if (data && typeof data === 'object' && !Array.isArray(data) && 'result' in data) return (data as { result: unknown }).result;
  return data ?? undefined;
}

function cmpTime(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return a < b ? -1 : a > b ? 1 : 0;
  return ta - tb;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
