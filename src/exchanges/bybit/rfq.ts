import type { BybitClient } from './client';
import type { OrderSide } from './types';

/**
 * RFQ (block trading) — docs /v5/rfq/basic-workflow, /v5/rfq/trade/*, /v5/rfq/websocket/*.
 * Reached through `client.rfq`. Every method returns `result` of the V5 envelope (retCode ≠ 0 → BybitApiError).
 *
 * Every RFQ endpoint is signed, including `public-trades` and `config` (unsigned calls are answered
 * with 10001 "apiKey is missing" — live probe 2026-12-05). UTA 2.0 only, not available to demo users.
 * List endpoints page with `cursor` (request) / `result.cursor` (response), not `nextPageCursor`.
 */

export type RfqLegCategory = 'spot' | 'linear' | 'option';
export type RfqTraderType = 'quote' | 'request';
export type RfqStatus = 'Active' | 'PendingFill' | 'Canceled' | 'Filled' | 'Expired' | 'Failed';

/** One leg of an RFQ (`list[]`). */
export interface RfqLeg {
  category: RfqLegCategory;
  symbol: string;
  side: OrderSide;
  qty: string;
}

/** Delta hedge leg (`hedge`): linear perpetual / linear futures only, optional reference price. */
export interface RfqHedgeLeg {
  category: 'linear';
  symbol: string;
  side: OrderSide;
  qty: string;
  price?: string;
}

/** POST /v5/rfq/create-rfq */
export interface CreateRfqRequest {
  /** deskCodes of the quoting parties (see getRfqConfig → counterparties[].deskCode). */
  counterparties: string[];
  /** 1-32 letters/digits. */
  rfqLinkId?: string;
  anonymous?: boolean;
  /** `custom` (default) or a system combination name (getRfqConfig → strategyTypes). */
  strategyType?: string;
  /** Up to `maxLegs` legs; same base and settle coin; unique symbol per category. */
  list: RfqLeg[];
  /**
   * Delta hedge leg. The parameter table calls it "single object, not an array" while its type column
   * and the request example send a one-element array; passed through exactly as given.
   */
  hedge?: RfqHedgeLeg[] | RfqHedgeLeg;
}

/** One priced leg of a quote. */
export interface RfqQuoteLeg {
  category: RfqLegCategory;
  symbol: string;
  price: string;
}

/** POST /v5/rfq/create-quote */
export interface CreateRfqQuoteRequest {
  rfqId: string;
  /** 1-32 letters/digits. */
  quoteLinkId?: string;
  anonymous?: boolean;
  /** Quote lifetime in seconds, 10-120 (default 60). */
  expireIn?: number;
  /** Maker executes in the legs' direction (taker the opposite). At least one of the two lists. */
  quoteBuyList?: RfqQuoteLeg[];
  /** Maker executes opposite to the legs' direction. */
  quoteSellList?: RfqQuoteLeg[];
}

/** POST /v5/rfq/execute-quote — asynchronous: confirm with getRfqTradeList or the rfq.open.trades topic. */
export interface ExecuteRfqQuoteRequest {
  rfqId: string;
  quoteId: string;
  quoteSide: OrderSide;
  /** Also execute the RFQ's hedge leg (direction follows quoteSide). Default false. */
  isHedge?: boolean;
}

/** POST /v5/rfq/cancel-rfq — rfqId or rfqLinkId (rfqId wins). */
export interface CancelRfqRequest {
  rfqId?: string;
  rfqLinkId?: string;
}

/** POST /v5/rfq/cancel-quote — one of quoteId > quoteLinkId > rfqId. */
export interface CancelRfqQuoteRequest {
  quoteId?: string;
  rfqId?: string;
  quoteLinkId?: string;
}

/** GET /v5/rfq/rfq-realtime */
export interface GetRfqRealtimeRequest {
  rfqId?: string;
  /** Ignored when traderType is `quote`. */
  rfqLinkId?: string;
  /** Default `quote`. */
  traderType?: RfqTraderType;
}

/** GET /v5/rfq/rfq-list (historical, not real-time) */
export interface GetRfqListRequest extends GetRfqRealtimeRequest {
  status?: Exclude<RfqStatus, 'PendingFill'>;
  /** 1-100, default 50. */
  limit?: number;
  cursor?: string;
}

/** GET /v5/rfq/rfq-detail-list */
export interface GetRfqDetailListRequest {
  rfqId?: string;
  rfqLinkId?: string;
  status?: RfqStatus;
  /** Default `request` here (inquiring party). */
  traderType?: RfqTraderType;
  startTime?: number;
  endTime?: number;
  limit?: number;
  cursor?: string;
}

/** GET /v5/rfq/quote-realtime */
export interface GetRfqQuoteRealtimeRequest {
  rfqId?: string;
  quoteId?: string;
  /** Ignored when traderType is `request`. */
  quoteLinkId?: string;
  traderType?: RfqTraderType;
}

/** GET /v5/rfq/quote-list (historical) */
export interface GetRfqQuoteListRequest extends GetRfqQuoteRealtimeRequest {
  status?: RfqStatus;
  limit?: number;
  cursor?: string;
}

/** GET /v5/rfq/trade-list */
export interface GetRfqTradeListRequest {
  rfqId?: string;
  rfqLinkId?: string;
  quoteId?: string;
  quoteLinkId?: string;
  traderType?: RfqTraderType;
  status?: 'Filled' | 'Failed';
  limit?: number;
  cursor?: string;
}

/** GET /v5/rfq/public-trades (signed) — startTime/endTime span ≤ 30 days. */
export interface GetRfqPublicTradesRequest {
  startTime?: number;
  endTime?: number;
  limit?: number;
  cursor?: string;
}

/** RFQ list pages carry `cursor`, not `nextPageCursor`. */
export interface RfqPage<T = Record<string, unknown>> {
  cursor?: string;
  list: T[];
}

const LINK_ID = /^[A-Za-z0-9]{1,32}$/;
const LEG_CATEGORIES: readonly string[] = ['spot', 'linear', 'option'];

function assertLinkId(name: string, id: string | undefined): void {
  if (id !== undefined && !LINK_ID.test(id)) throw new Error(`${name} must be 1-32 letters/digits: ${id}`);
}

function assertLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) throw new Error('limit must be an integer 1-100');
}

function assertSide(side: unknown, where: string): void {
  if (side !== 'Buy' && side !== 'Sell') throw new Error(`${where}: side must be Buy or Sell`);
}

/** Client-side checks from the create-rfq page (throws). */
export function validateCreateRfq(p: CreateRfqRequest): void {
  if (!Array.isArray(p.counterparties) || p.counterparties.length === 0) throw new Error('createRfq requires at least one counterparty deskCode');
  if (!Array.isArray(p.list) || p.list.length === 0) throw new Error('createRfq requires at least one leg in list');
  assertLinkId('rfqLinkId', p.rfqLinkId);
  const seen = new Set<string>();
  p.list.forEach((leg, i) => {
    if (!LEG_CATEGORIES.includes(leg?.category)) throw new Error(`list[${i}].category must be spot, linear or option`);
    if (!leg.symbol || !leg.qty) throw new Error(`list[${i}] requires symbol and qty`);
    assertSide(leg.side, `list[${i}]`);
    const key = `${leg.category}:${leg.symbol}`;
    if (seen.has(key)) throw new Error(`list: symbols must be unique per category (${key})`);
    seen.add(key);
  });
  for (const [i, h] of (p.hedge === undefined ? [] : Array.isArray(p.hedge) ? p.hedge : [p.hedge]).entries()) {
    if (h?.category !== 'linear') throw new Error(`hedge[${i}].category must be linear`);
    if (!h.symbol || !h.qty) throw new Error(`hedge[${i}] requires symbol and qty`);
    assertSide(h.side, `hedge[${i}]`);
  }
}

/** Client-side checks from the create-quote page (throws). */
export function validateCreateRfqQuote(p: CreateRfqQuoteRequest): void {
  if (!p.rfqId) throw new Error('createQuote requires rfqId');
  assertLinkId('quoteLinkId', p.quoteLinkId);
  if (p.expireIn !== undefined && (!Number.isInteger(p.expireIn) || p.expireIn < 10 || p.expireIn > 120)) {
    throw new Error('expireIn must be an integer 10-120 (seconds)');
  }
  if (!p.quoteBuyList?.length && !p.quoteSellList?.length) throw new Error('createQuote requires quoteBuyList and/or quoteSellList');
  for (const [name, list] of [
    ['quoteBuyList', p.quoteBuyList],
    ['quoteSellList', p.quoteSellList],
  ] as const) {
    (list ?? []).forEach((leg, i) => {
      if (!LEG_CATEGORIES.includes(leg?.category)) throw new Error(`${name}[${i}].category must be spot, linear or option`);
      if (!leg.symbol || !leg.price) throw new Error(`${name}[${i}] requires symbol and price`);
    });
  }
}

export class BybitRfqApi {
  constructor(private readonly c: BybitClient) {}

  private get<T>(path: string, params: object = {}): Promise<T> {
    return this.c.request<T>('GET', path, { ...params }, { auth: true });
  }

  private post<T>(path: string, params: object = {}): Promise<T> {
    return this.c.request<T>('POST', path, { ...params }, { auth: true });
  }

  /** POST /v5/rfq/create-rfq — send an inquiry to the chosen quoters. Returns rfqId, status, expiresAt … */
  async createRfq(params: CreateRfqRequest) {
    validateCreateRfq(params);
    return this.post<{ rfqId: string; rfqLinkId: string; status: string; expiresAt: string; deskCode: string }>('/v5/rfq/create-rfq', params);
  }

  /** GET /v5/rfq/config — own deskCode, leg/LP limits, strategy types and available quoters. */
  async getRfqConfig() {
    return this.get<Record<string, unknown>>('/v5/rfq/config');
  }

  /** POST /v5/rfq/cancel-rfq — rfqId or rfqLinkId (rfqId wins when both are sent). */
  async cancelRfq(params: CancelRfqRequest) {
    if (!params.rfqId && !params.rfqLinkId) throw new Error('cancelRfq requires rfqId or rfqLinkId');
    return this.post<{ rfqId: string; rfqLinkId: string }>('/v5/rfq/cancel-rfq', params);
  }

  /** POST /v5/rfq/cancel-all-rfq — every active RFQ (inquirer: also voids their quotes). Per-item code 0 = success. */
  async cancelAllRfqs() {
    return this.post<{ rfqId: string; rfqLinkId: string; code: number | string; msg: string }[]>('/v5/rfq/cancel-all-rfq');
  }

  /** POST /v5/rfq/create-quote — quote an RFQ you were asked for (both directions in one request). */
  async createQuote(params: CreateRfqQuoteRequest) {
    validateCreateRfqQuote(params);
    return this.post<{ rfqId: string; quoteId: string; quoteLinkId: string; expiresAt: string; deskCode: string; status: string }>('/v5/rfq/create-quote', params);
  }

  /** POST /v5/rfq/execute-quote — RFQ creator only; asynchronous (status PendingFill). */
  async executeQuote(params: ExecuteRfqQuoteRequest) {
    if (!params.rfqId || !params.quoteId) throw new Error('executeQuote requires rfqId and quoteId');
    assertSide(params.quoteSide, 'executeQuote');
    return this.post<{ rfqId: string; rfqLinkId: string; quoteId: string; status: string }>('/v5/rfq/execute-quote', params);
  }

  /** POST /v5/rfq/cancel-quote — one of quoteId, quoteLinkId, rfqId. */
  async cancelQuote(params: CancelRfqQuoteRequest) {
    if (!params.quoteId && !params.quoteLinkId && !params.rfqId) throw new Error('cancelQuote requires quoteId, quoteLinkId or rfqId');
    return this.post<{ rfqId: string; quoteId: string; quoteLinkId: string }>('/v5/rfq/cancel-quote', params);
  }

  /** POST /v5/rfq/cancel-all-quotes — every active quote of this account. Per-item code 0 = success. */
  async cancelAllQuotes() {
    return this.post<{ rfqId: string; quoteId: string; quoteLinkId: string; code: number | string; msg: string }[]>('/v5/rfq/cancel-all-quotes');
  }

  /** POST /v5/rfq/accept-other-quote — let an RFQ accept non-LP (OTC) quotes. */
  async acceptOtherQuote(params: { rfqId: string }) {
    if (!params.rfqId) throw new Error('acceptOtherQuote requires rfqId');
    return this.post<{ rfqId: string }>('/v5/rfq/accept-other-quote', params);
  }

  /** GET /v5/rfq/rfq-realtime — live RFQs (newest first). */
  async getRfqRealtime(params: GetRfqRealtimeRequest = {}) {
    return this.get<{ list: Record<string, unknown>[] }>('/v5/rfq/rfq-realtime', params);
  }

  /** GET /v5/rfq/rfq-list — historical RFQs (not real-time). */
  async getRfqList(params: GetRfqListRequest = {}) {
    assertLimit(params.limit);
    return this.get<RfqPage>('/v5/rfq/rfq-list', params);
  }

  /** GET /v5/rfq/rfq-detail-list — historical RFQs with quotes and own trade legs. */
  async getRfqDetailList(params: GetRfqDetailListRequest = {}) {
    assertLimit(params.limit);
    return this.get<RfqPage>('/v5/rfq/rfq-detail-list', params);
  }

  /** GET /v5/rfq/quote-realtime — all non-final quotes sent or received. */
  async getQuoteRealtime(params: GetRfqQuoteRealtimeRequest = {}) {
    return this.get<{ list: Record<string, unknown>[] }>('/v5/rfq/quote-realtime', params);
  }

  /** GET /v5/rfq/quote-list — historical quotes. */
  async getQuoteList(params: GetRfqQuoteListRequest = {}) {
    assertLimit(params.limit);
    return this.get<RfqPage>('/v5/rfq/quote-list', params);
  }

  /** GET /v5/rfq/trade-list — own block trades (legs, fees, reject party). */
  async getTradeList(params: GetRfqTradeListRequest = {}) {
    assertLimit(params.limit);
    return this.get<RfqPage>('/v5/rfq/trade-list', params);
  }

  /** GET /v5/rfq/public-trades — recent block trades of all users (signed; ≤ 30-day window). */
  async getPublicTrades(params: GetRfqPublicTradesRequest = {}) {
    assertLimit(params.limit);
    return this.get<RfqPage>('/v5/rfq/public-trades', params);
  }
}

/** WebSocket topics. `rfq.open.public.trades` → public channel `rfq`; the others → `private` (auth). */
export const RFQ_PUBLIC_TRADES_TOPIC = 'rfq.open.public.trades';
export const RFQ_PRIVATE_TOPICS = ['rfq.open.rfqs', 'rfq.open.quotes', 'rfq.open.trades'] as const;
