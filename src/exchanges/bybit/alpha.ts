import type { BybitClient } from './client';

/**
 * Web3 (Bybit Alpha): on-chain token trade and prediction markets — docs /v5/alpha/{trade,prediction}/*.
 * Reached through `client.alpha`. Every method returns `result` of the V5 envelope (retCode ≠ 0 → BybitApiError).
 *
 * Every Alpha endpoint is signed (the docs' examples all carry X-BAPI-* headers). Most reads are POST
 * with a JSON body; they change no state and are marked read-only below. Native field names are
 * camelCase already, so params are sent as given (undefined dropped).
 *
 * Trade flow: quote (read; prices only, expires at `expireTime`) → purchase / redeem with the quote's
 * `quoteData`, `gas`, `correctingCode`, `quoteMode` passed verbatim → poll getTradeOrderList.
 * Prediction flow: engine status → event detail (tokenId) → order estimate (read) → buy / sell (FOK) → order list.
 * Liquidity farming (`/v5/alpha/lp/*`) is an earn product and is not wrapped (reachable via `raw`).
 */

/** `1` Purchase (CEX token → DEX token), `2` Redeem (DEX token → CEX token) */
export type AlphaTradeType = 1 | 2;
/** `0` Auto (default), `1` Price priority, `2` Success-rate priority */
export type AlphaQuoteMode = 0 | 1 | 2;
/** predictionSide: `1` YES / BUY, `2` NO / SELL */
export type PredictionSide = 1 | 2;
/** predictionOrderType: `1` FOK (phase 1 only) */
export type PredictionOrderType = 1;
/** predictionOrderStatus: 1 PENDING, 2 FILLED, 3 PARTIALLY_FILLED, 4 CANCELLED, 5 REJECTED */
export type PredictionOrderStatus = 1 | 2 | 3 | 4 | 5;
/** predictionPositionResult: 1 WIN, 2 LOSE, 3 MANUAL_CLOSE */
export type PredictionPositionResult = 1 | 2 | 3;
/** predictionMatchStatus: 1 Live, 2 Upcoming, 3 Ended */
export type PredictionMatchStatus = 1 | 2 | 3;
/** predictionMarketType: 1 YES/NO binary, 2 multi-outcome */
export type PredictionMarketType = 1 | 2;
export type PredictionSortBy = 'volume' | 'liquidity' | 'endDate';
export type PredictionPriceInterval = '1H' | '6H' | '1D' | '1W' | '1M' | 'ALL';
export type PredictionStageCode = 'Groups' | 'R32' | 'R16' | 'QF' | 'SF' | 'Final';
/** predictionEventType: 1 FIFA_2026 */
export type PredictionEventType = 1;

export interface AlphaTokenRef {
  /** e.g. ETH, SOL, BSC */
  chainCode: string;
  tokenAddress: string;
}

/** POST /v5/alpha/trade/order-list */
export interface AlphaTradeOrderListRequest {
  /** 1-100 */
  limit: number;
  /** 1-based */
  pageIndex: number;
  /** `0` all (default), `1` purchase, `2` redeem */
  tradeType?: 0 | AlphaTradeType;
  tokenCode?: string;
  /** `1` processing, `2` success, `3` failed */
  orderStatus?: (1 | 2 | 3)[];
  /** 0-90 (0 = default 90) */
  days?: number;
  direction?: 'prev' | 'next';
}

/** POST /v5/alpha/trade/quote */
export interface AlphaTradeQuoteRequest {
  tradeType: AlphaTradeType;
  /** CEX_<id> (purchase) or DEX_<id> (redeem) */
  fromTokenCode: string;
  fromTokenAmount: string;
  toTokenCode: string;
  quoteMode?: AlphaQuoteMode;
}

/** POST /v5/alpha/trade/purchase and /redeem — every quote field must match the /quote request and response. */
export interface AlphaTradeExecuteRequest {
  fromTokenCode: string;
  fromTokenAmount: string;
  toTokenCode: string;
  /** tolerance as a decimal: "0.01" = 1% */
  slippage: string;
  quoteData: string;
  gas: string;
  quoteMode: AlphaQuoteMode;
  correctingCode: string;
  tenant?: string;
}

/** POST /v5/alpha/prediction/order-estimate */
export interface PredictionOrderEstimateRequest {
  tokenId: string;
  side: PredictionSide;
  eventId: string;
  /** BUY: USDC to invest; SELL: shares */
  amount: string;
  orderType: PredictionOrderType;
  /** required for BUY (phase 1: USDC) */
  payTokenCode?: string;
}

/** POST /v5/alpha/prediction/buy */
export interface PredictionBuyRequest {
  tokenId: string;
  /** USDC amount */
  amount: string;
  /** phase 1: USDC */
  payTokenCode: string;
  orderType: PredictionOrderType;
  /** "0.05" = 5% */
  slippage: string;
  eventId: string;
}

/** POST /v5/alpha/prediction/sell */
export interface PredictionSellRequest {
  tokenId: string;
  /** shares, not USDC */
  size: string;
  orderType: PredictionOrderType;
  slippage: string;
  eventId: string;
  /** phase 1: USDC */
  toTokenCode?: string;
}

export interface PredictionPage {
  limit?: number;
  /** 1-based */
  pageIndex?: number;
}

function need(params: object, keys: string[], what: string): void {
  const p = params as Record<string, unknown>;
  const missing = keys.filter((k) => p[k] === undefined || p[k] === null || p[k] === '');
  if (missing.length) throw new Error(`${what}: missing ${missing.join(', ')}`);
}

function assertMax20(list: unknown[] | undefined, name: string): void {
  if (!Array.isArray(list) || list.length === 0 || list.length > 20) throw new Error(`${name} requires 1-20 items`);
}

type Rec = Record<string, unknown>;

export class BybitAlphaApi {
  constructor(private readonly c: BybitClient) {}

  private post<T = Rec>(path: string, params: object = {}): Promise<T> {
    return this.c.request<T>('POST', path, { ...params }, { auth: true });
  }

  private get<T = Rec>(path: string, params: object = {}): Promise<T> {
    return this.c.request<T>('GET', path, { ...params }, { auth: true });
  }

  // ─── Trade (on-chain tokens) ──────────────────────────────────────

  /** POST /v5/alpha/trade/asset-list — read-only: on-chain holdings (non-zero balances, USD value desc). */
  async getAssetList() {
    return this.post('/v5/alpha/trade/asset-list');
  }

  /** POST /v5/alpha/trade/asset-detail — read-only: one holding (empty `assetList` = not held). */
  async getAssetDetail(params: AlphaTokenRef) {
    need(params, ['chainCode', 'tokenAddress'], 'getAssetDetail');
    return this.post('/v5/alpha/trade/asset-detail', params);
  }

  /** POST /v5/alpha/trade/biz-token-list — read-only: tradable tokens (`DEX_<id>` codes). tokenTag 0 all, 1 new, 2 hot. */
  async getBizTokenList(params: { tokenTag?: 0 | 1 | 2 } = {}) {
    return this.post('/v5/alpha/trade/biz-token-list', params);
  }

  /** POST /v5/alpha/trade/biz-token-details — read-only: token info and risk flags. */
  async getBizTokenDetails(params: AlphaTokenRef) {
    need(params, ['chainCode', 'tokenAddress'], 'getBizTokenDetails');
    return this.post('/v5/alpha/trade/biz-token-details', params);
  }

  /** POST /v5/alpha/trade/biz-token-price-list — read-only: prices / 24h data for ≤ 20 tokens. */
  async getBizTokenPriceList(params: { tokenAddressInfo: AlphaTokenRef[] }) {
    assertMax20(params.tokenAddressInfo, 'tokenAddressInfo');
    for (const t of params.tokenAddressInfo) need(t, ['chainCode', 'tokenAddress'], 'tokenAddressInfo item');
    return this.post('/v5/alpha/trade/biz-token-price-list', params);
  }

  /** POST /v5/alpha/trade/order-list — read-only: trade orders (≤ 90 days, newest first). */
  async getTradeOrderList(params: AlphaTradeOrderListRequest) {
    need(params, ['limit', 'pageIndex'], 'getTradeOrderList');
    if (params.limit < 1 || params.limit > 100) throw new Error('limit must be 1-100');
    return this.post('/v5/alpha/trade/order-list', params);
  }

  /** POST /v5/alpha/trade/pay-token-list — read-only: payment tokens (`CEX_<id>` codes) usable for a token. */
  async getTradePayTokenList(params: AlphaTokenRef) {
    need(params, ['chainCode', 'tokenAddress'], 'getTradePayTokenList');
    return this.post('/v5/alpha/trade/pay-token-list', params);
  }

  /**
   * POST /v5/alpha/trade/quote — read-only: prices a purchase/redeem and returns `quoteData` /
   * `correctingCode` for the execution call. It reserves nothing (the quote just expires), so it is a read.
   */
  async getTradeQuote(params: AlphaTradeQuoteRequest) {
    need(params, ['tradeType', 'fromTokenCode', 'fromTokenAmount', 'toTokenCode'], 'getTradeQuote');
    return this.post('/v5/alpha/trade/quote', params);
  }

  /** POST /v5/alpha/trade/purchase — buys an on-chain token. Acknowledgment only; idempotent per quoteDataId. */
  async purchase(params: AlphaTradeExecuteRequest) {
    need(params, ['fromTokenCode', 'fromTokenAmount', 'toTokenCode', 'slippage', 'quoteData', 'gas', 'quoteMode', 'correctingCode'], 'purchase');
    return this.post<{ orderNo: string }>('/v5/alpha/trade/purchase', params);
  }

  /** POST /v5/alpha/trade/redeem — sells an on-chain token. Acknowledgment only; idempotent per quoteDataId. */
  async redeem(params: AlphaTradeExecuteRequest) {
    need(params, ['fromTokenCode', 'fromTokenAmount', 'toTokenCode', 'slippage', 'quoteData', 'gas', 'quoteMode', 'correctingCode'], 'redeem');
    return this.post<{ orderNo: string }>('/v5/alpha/trade/redeem', params);
  }

  // ─── Prediction markets ───────────────────────────────────────────

  /** GET /v5/alpha/prediction/engine-status — `available=false` → do not trade. */
  async getPredictionEngineStatus() {
    return this.get('/v5/alpha/prediction/engine-status');
  }

  /** GET /v5/alpha/prediction/pay-token-list — phase 1: USDC only. */
  async getPredictionPayTokenList() {
    return this.get('/v5/alpha/prediction/pay-token-list');
  }

  /** POST /v5/alpha/prediction/event-detail — read-only: markets and tokenIds of an event (slug wins over eventId). */
  async getPredictionEventDetail(params: { eventId?: string; slug?: string; hasMoreMarkets?: boolean }) {
    if (!params.eventId && !params.slug) throw new Error('getPredictionEventDetail requires eventId or slug');
    return this.post('/v5/alpha/prediction/event-detail', params);
  }

  /** POST /v5/alpha/prediction/side-market-list — read-only: outcome markets of an event. */
  async getPredictionSideMarketList(params: { eventId: string; sortBy?: PredictionSortBy; marketType?: PredictionMarketType } & PredictionPage) {
    need(params, ['eventId'], 'getPredictionSideMarketList');
    return this.post('/v5/alpha/prediction/side-market-list', params);
  }

  /** POST /v5/alpha/prediction/order-book — read-only: depth for ≤ 20 outcome tokens. */
  async getPredictionOrderBook(params: { tokenIds: string[] }) {
    assertMax20(params.tokenIds, 'tokenIds');
    return this.post('/v5/alpha/prediction/order-book', params);
  }

  /** POST /v5/alpha/prediction/token-price — read-only: best bid/ask (0-1 = implied probability) for ≤ 20 tokens. */
  async getPredictionTokenPrice(params: { tokenIds: string[] }) {
    assertMax20(params.tokenIds, 'tokenIds');
    return this.post('/v5/alpha/prediction/token-price', params);
  }

  /** POST /v5/alpha/prediction/price-history — read-only: OHLC of an outcome token. */
  async getPredictionPriceHistory(params: { tokenId: string; interval: PredictionPriceInterval }) {
    need(params, ['tokenId', 'interval'], 'getPredictionPriceHistory');
    return this.post('/v5/alpha/prediction/price-history', params);
  }

  /** POST /v5/alpha/prediction/order-estimate — read-only: cost / receive / fee preview; places nothing. */
  async getPredictionOrderEstimate(params: PredictionOrderEstimateRequest) {
    need(params, ['tokenId', 'side', 'eventId', 'amount', 'orderType'], 'getPredictionOrderEstimate');
    if (params.side === 1 && !params.payTokenCode) throw new Error('getPredictionOrderEstimate: payTokenCode is required for BUY');
    return this.post('/v5/alpha/prediction/order-estimate', params);
  }

  /** POST /v5/alpha/prediction/buy — FOK buy of outcome shares paying USDC. Acknowledgment only. */
  async predictionBuy(params: PredictionBuyRequest) {
    need(params, ['tokenId', 'amount', 'payTokenCode', 'orderType', 'slippage', 'eventId'], 'predictionBuy');
    return this.post<{ orderNo: string }>('/v5/alpha/prediction/buy', params);
  }

  /** POST /v5/alpha/prediction/sell — FOK sell of `size` shares. Acknowledgment only. */
  async predictionSell(params: PredictionSellRequest) {
    need(params, ['tokenId', 'size', 'orderType', 'slippage', 'eventId'], 'predictionSell');
    return this.post<{ orderNo: string }>('/v5/alpha/prediction/sell', params);
  }

  /** POST /v5/alpha/prediction/order-list — read-only. */
  async getPredictionOrderList(
    params: { status?: PredictionOrderStatus; tokenId?: string; eventId?: string; side?: PredictionSide; days?: number } & PredictionPage = {},
  ) {
    return this.post('/v5/alpha/prediction/order-list', params);
  }

  /** POST /v5/alpha/prediction/position-list — read-only: open positions. */
  async getPredictionPositionList(params: { tokenId?: string; eventId?: string } & PredictionPage = {}) {
    return this.post('/v5/alpha/prediction/position-list', params);
  }

  /** POST /v5/alpha/prediction/position-history — read-only: closed positions (WIN / LOSE / MANUAL_CLOSE). */
  async getPredictionPositionHistory(
    params: { tokenId?: string; eventId?: string; result?: PredictionPositionResult; days?: number } & PredictionPage = {},
  ) {
    return this.post('/v5/alpha/prediction/position-history', params);
  }

  /** POST /v5/alpha/prediction/portfolio-summary — read-only. */
  async getPredictionPortfolioSummary(params: { eventType?: PredictionEventType } = {}) {
    return this.post('/v5/alpha/prediction/portfolio-summary', params);
  }

  /** POST /v5/alpha/prediction/sports/match-list — read-only. */
  async getPredictionSportsMatchList(
    params: { eventType: PredictionEventType; status?: PredictionMatchStatus; startTime?: number; endTime?: number; stageCode?: PredictionStageCode } & PredictionPage,
  ) {
    need(params, ['eventType'], 'getPredictionSportsMatchList');
    return this.post('/v5/alpha/prediction/sports/match-list', params);
  }

  /** POST /v5/alpha/prediction/sports/group-stage-detail — read-only. */
  async getPredictionSportsGroupStageDetail(params: { eventType: PredictionEventType; groupName?: string }) {
    need(params, ['eventType'], 'getPredictionSportsGroupStageDetail');
    return this.post('/v5/alpha/prediction/sports/group-stage-detail', params);
  }

  /** GET /v5/alpha/prediction/sports/timeline-stages */
  async getPredictionSportsTimelineStages(params: { eventType: PredictionEventType }) {
    need(params, ['eventType'], 'getPredictionSportsTimelineStages');
    return this.get('/v5/alpha/prediction/sports/timeline-stages', params);
  }
}
