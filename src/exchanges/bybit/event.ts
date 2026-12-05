import Decimal from 'decimal.js';
import type { BybitClient } from './client';

/**
 * Event Contract trading — docs /v5/event/introduction, /v5/event/market/*, /v5/event/trade/*,
 * /v5/event/websocket/*. Reached through `client.event`.
 *
 * Only Event Contract **market makers** may call the trade endpoints; the two market endpoints are
 * public. Prices are payout ratios (e.g. "2.4282"), sizes are order values in the settle coin.
 * Symbols look like `ETHUSDT-28AUG26-2450-2570-OUT` (Range), `BTCUSDT-11DEC26-46000-BELOW` (Target).
 * Pagination: instruments / order-realtime / positions return `nextPageCursor`; order-list / trades /
 * settlements return `cursor` (both sent back as the `cursor` request parameter).
 */

export type EventInstrumentStatus = 'PreLaunch' | 'Trading' | 'Delivering' | 'Closed';

/** GET /v5/event/instruments-info (public) */
export interface GetEventInstrumentsRequest {
  symbol?: string;
  status?: EventInstrumentStatus;
  /** 1-100, default 50. */
  limit?: number;
  cursor?: string;
}

/** GET /v5/event/orderbook (public, 25 levels of [payoutRatio, orderValue]) */
export interface EventOrderbook {
  s: string;
  r: [string, string][];
  ts: number;
  u: number;
  seq: number;
  cts: number;
}

/** POST /v5/event/quotes — submit a payout-ratio quote (makers only). */
export interface SubmitEventQuoteRequest {
  symbol: string;
  /** User-defined order (quote) id — required. */
  orderLinkId: string;
  /** Gross payout ratio quoted by the institution. */
  grossPayoutRatio: string;
  /** Quote amount in the settle coin. */
  amount: string;
  /** Auto-cancel after n ms; 0 = the instrument's quoteMaxValidMs; non-zero must not exceed it. */
  cancelAfterMs?: number;
}

/** POST /v5/event/cancel — orderId or orderLinkId. */
export interface CancelEventQuoteRequest {
  orderLinkId?: string;
  orderId?: string;
}

/** GET /v5/event/order-realtime */
export interface GetEventOpenOrdersRequest {
  symbol?: string;
  /** Wins over orderLinkId when both are sent. */
  orderId?: string;
  orderLinkId?: string;
  /** 1-50, default 20. */
  limit?: number;
  cursor?: string;
}

/** GET /v5/event/order-list — past 2 years, default window 7 days. */
export interface GetEventOrderHistoryRequest {
  symbol?: string;
  orderId?: string;
  orderLinkId?: string;
  startTime?: number;
  endTime?: number;
  /** 1-100, default 50. */
  limit?: number;
  cursor?: string;
}

/** GET /v5/event/trades — symbol required; past 2 years, default window 7 days. */
export interface GetEventExecutionsRequest {
  symbol: string;
  orderId?: string;
  orderLinkId?: string;
  startTime?: number;
  endTime?: number;
  limit?: number;
  cursor?: string;
}

/** GET /v5/event/positions */
export interface GetEventPositionsRequest {
  /** All Event Contract positions when omitted. */
  symbol?: string;
  baseCoin?: string;
  settleCoin?: string;
  /** 1-50, default 20. */
  limit?: number;
  cursor?: string;
}

/** GET /v5/event/settlements — symbol required; past 2 years, default window 7 days. */
export interface GetEventSettlementsRequest {
  symbol: string;
  orderId?: string;
  startTime?: number;
  endTime?: number;
  limit?: number;
  cursor?: string;
}

/** Event list pages: `nextPageCursor` on some endpoints, `cursor` on others. */
export interface EventPage<T = Record<string, unknown>> {
  list: T[];
  nextPageCursor?: string;
  cursor?: string;
}

function assertLimit(limit: number | undefined, max: number): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > max)) throw new Error(`limit must be an integer 1-${max}`);
}

/** Client-side checks from the submit-quote page (throws). */
export function validateSubmitEventQuote(p: SubmitEventQuoteRequest): void {
  if (!p.symbol || !p.orderLinkId) throw new Error('submitQuote requires symbol and orderLinkId');
  for (const [k, v] of [
    ['grossPayoutRatio', p.grossPayoutRatio],
    ['amount', p.amount],
  ] as const) {
    let d: Decimal;
    try {
      d = new Decimal(v);
    } catch {
      throw new Error(`${k} must be a decimal number: ${v}`);
    }
    if (!d.isFinite() || d.lte(0)) throw new Error(`${k} must be > 0: ${v}`);
  }
  if (p.cancelAfterMs !== undefined && (!Number.isInteger(p.cancelAfterMs) || p.cancelAfterMs < 0)) {
    throw new Error('cancelAfterMs must be a non-negative integer (0 = quoteMaxValidMs)');
  }
}

export class BybitEventApi {
  constructor(private readonly c: BybitClient) {}

  // ─── Market (public) ──────────────────────────────────────────────

  /** GET /v5/event/instruments-info — contract specs, fee rules, quote limits. */
  async getInstrumentsInfo(params: GetEventInstrumentsRequest = {}) {
    assertLimit(params.limit, 100);
    return this.c.request<EventPage>('GET', '/v5/event/instruments-info', { ...params });
  }

  /** GET /v5/event/orderbook — 25 payout-ratio levels. */
  async getOrderbook(params: { symbol: string }) {
    if (!params.symbol) throw new Error('getOrderbook requires symbol');
    return this.c.request<EventOrderbook>('GET', '/v5/event/orderbook', { ...params });
  }

  // ─── Trade (market makers only, signed) ───────────────────────────

  /** POST /v5/event/quotes — submit a payout-ratio quote. */
  async submitQuote(params: SubmitEventQuoteRequest) {
    validateSubmitEventQuote(params);
    return this.c.request<{ orderLinkId: string; orderId: string }>('POST', '/v5/event/quotes', { ...params }, { auth: true });
  }

  /** POST /v5/event/cancel — cancel one quote by orderId or orderLinkId. */
  async cancelQuote(params: CancelEventQuoteRequest) {
    if (!params.orderId && !params.orderLinkId) throw new Error('cancelQuote requires orderId or orderLinkId');
    return this.c.request<{ orderLinkId: string; orderId: string }>('POST', '/v5/event/cancel', { ...params }, { auth: true });
  }

  /** POST /v5/event/cancel-all — every active quote of a symbol. `success` "1" / "0". */
  async cancelAllQuotes(params: { symbol: string }) {
    if (!params.symbol) throw new Error('cancelAllQuotes requires symbol');
    return this.c.request<{ list: { orderId: string; orderLinkId: string }[]; success: string }>('POST', '/v5/event/cancel-all', { ...params }, { auth: true });
  }

  /** GET /v5/event/order-realtime — unfilled / partially filled orders. */
  async getOpenOrders(params: GetEventOpenOrdersRequest = {}) {
    assertLimit(params.limit, 50);
    return this.c.request<EventPage>('GET', '/v5/event/order-realtime', { ...params }, { auth: true });
  }

  /** GET /v5/event/order-list — order history (2 years, default 7-day window). */
  async getOrderHistory(params: GetEventOrderHistoryRequest = {}) {
    assertLimit(params.limit, 100);
    return this.c.request<EventPage>('GET', '/v5/event/order-list', { ...params }, { auth: true });
  }

  /** GET /v5/event/trades — executions of a symbol. */
  async getExecutions(params: GetEventExecutionsRequest) {
    if (!params.symbol) throw new Error('getExecutions requires symbol');
    assertLimit(params.limit, 100);
    return this.c.request<EventPage>('GET', '/v5/event/trades', { ...params }, { auth: true });
  }

  /** GET /v5/event/positions — real-time positions (UpDown, Target, Range). */
  async getPositions(params: GetEventPositionsRequest = {}) {
    assertLimit(params.limit, 50);
    return this.c.request<EventPage>('GET', '/v5/event/positions', { ...params }, { auth: true });
  }

  /** GET /v5/event/settlements — settlement records of a symbol. */
  async getSettlements(params: GetEventSettlementsRequest) {
    if (!params.symbol) throw new Error('getSettlements requires symbol');
    assertLimit(params.limit, 100);
    return this.c.request<EventPage>('GET', '/v5/event/settlements', { ...params }, { auth: true });
  }
}

// ─── WebSocket (public channel `event`; private topics over `private`) ────

export const eventOrderbookTopic = (symbol: string) => `orderbook.25.${symbol.toUpperCase()}`;
export const eventPublicTradeTopic = (symbol: string) => `publicTrade.${symbol.toUpperCase()}`;
/** Event-only private topics (the all-in-one `order` / `execution` topics also carry event data). */
export const EVENT_PRIVATE_TOPICS = ['order.event', 'execution.event', 'position.event'] as const;

/** Local one-sided payout-ratio book fed by `orderbook.25.{symbol}` pushes. */
export interface EventLocalOrderbook {
  levels: Map<string, string>;
  u: number;
  seq: number;
  ts: number;
}

export interface EventOrderbookPush {
  topic: string;
  type: 'snapshot' | 'delta';
  ts?: number;
  data: { s: string; r: [string, string][]; u: number; seq: number };
}

/**
 * Apply an Event orderbook push (docs: snapshot or u = 1 → replace; size "0" deletes; otherwise
 * insert/update). Deltas before any snapshot are ignored (returns undefined). Use the return value.
 */
export function applyEventOrderbookPush(book: EventLocalOrderbook | undefined, push: EventOrderbookPush): EventLocalOrderbook | undefined {
  const reset = push.type === 'snapshot' || push.data.u === 1;
  if (!reset && !book) return undefined;
  const target: EventLocalOrderbook = reset || !book ? { levels: new Map(), u: 0, seq: 0, ts: 0 } : book;
  for (const [ratio, value] of push.data.r ?? []) {
    if (new Decimal(value).isZero()) target.levels.delete(ratio);
    else target.levels.set(ratio, value);
  }
  target.u = push.data.u;
  target.seq = push.data.seq;
  target.ts = push.ts ?? Date.now();
  return target;
}

/** Levels as [payoutRatio, orderValue] strings, highest payout ratio first (the REST/WS order), cut to `depth`. */
export function getEventOrderbookLevels(book: EventLocalOrderbook, depth = 25): [string, string][] {
  return Array.from(book.levels.entries())
    .sort((a, b) => new Decimal(b[0]).cmp(a[0]))
    .slice(0, depth) as [string, string][];
}
