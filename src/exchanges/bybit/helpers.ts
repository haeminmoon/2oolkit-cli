import Decimal from 'decimal.js';
import type {
  BybitLocalOrderbook,
  BybitWsOrderbookPush,
  BybitWsTickerPush,
  InstrumentInfo,
  KlineInterval,
  OrderSide,
  PositionIdx,
  RawTicker,
} from './types';

/**
 * Pure helpers (precision, hedge-mode index, local orderbook).
 * All arithmetic uses decimal.js; prices/quantities stay decimal strings.
 */

/** Round a price to the instrument tick (`round` = half-up, `floor`, `ceil`). */
export function roundPriceToTick(
  instrument: Pick<InstrumentInfo, 'priceFilter' | 'symbol'>,
  price: string | number,
  mode: 'round' | 'floor' | 'ceil' = 'round',
): string {
  const p = new Decimal(price);
  if (!p.isFinite() || p.lte(0)) throw new Error(`Invalid price to round: ${price}`);
  const tick = instrument.priceFilter.tickSize;
  const rounding = mode === 'floor' ? Decimal.ROUND_DOWN : mode === 'ceil' ? Decimal.ROUND_UP : Decimal.ROUND_HALF_UP;
  return p.div(tick).toDecimalPlaces(0, rounding).times(tick).toFixed();
}

/** Qty step: derivatives `qtyStep`, spot `basePrecision`. */
export function getQtyStep(instrument: Pick<InstrumentInfo, 'lotSizeFilter' | 'symbol'>): string {
  const step = instrument.lotSizeFilter.qtyStep ?? instrument.lotSizeFilter.basePrecision;
  if (!step || !new Decimal(step).gt(0)) throw new Error(`No qty step for ${instrument.symbol}`);
  return step;
}

/** Floor a quantity to a multiple of the qty step. */
export function floorQtyToStep(instrument: Pick<InstrumentInfo, 'lotSizeFilter' | 'symbol'>, qty: string | number): string {
  const q = new Decimal(qty);
  if (!q.isFinite() || q.lt(0)) throw new Error(`Invalid qty to floor: ${qty}`);
  const step = getQtyStep(instrument);
  return q.div(step).toDecimalPlaces(0, Decimal.ROUND_DOWN).times(step).toFixed();
}

/** Decimal places of a step ignoring trailing zeros: "0.10" → 1, "0.0001" → 4, "1" → 0. */
export function countDecimals(value: string): number {
  if (!value) return 0;
  const [, frac] = value.split('.');
  if (!frac) return 0;
  return frac.replace(/0+$/, '').length;
}

export const getPriceDigitFromTickSize = countDecimals;
export const getAmountDigitFromQtyStep = countDecimals;

const MINUTES_TO_INTERVAL: Record<number, KlineInterval> = {
  1: '1',
  3: '3',
  5: '5',
  15: '15',
  30: '30',
  60: '60',
  120: '120',
  240: '240',
  360: '360',
  720: '720',
  1440: 'D',
  10080: 'W',
};

/** 1 → '1', 60 → '60', 1440 → 'D', 10080 → 'W'. */
export function convertMinutesToInterval(minutes: number): KlineInterval {
  const interval = MINUTES_TO_INTERVAL[minutes];
  if (!interval) throw new Error(`Unsupported minute interval: ${minutes}`);
  return interval;
}

/**
 * Hedge-mode positionIdx: entries use the order side, closes use the opposite side
 * (closing a long is a Sell order on positionIdx 1).
 */
export function hedgePositionIdx(side: OrderSide, reduceOnly = false): PositionIdx {
  const isLongSide = reduceOnly ? side === 'Sell' : side === 'Buy';
  return isLongSide ? 1 : 2;
}

/**
 * Apply an `orderbook.{depth}.{symbol}` push to a local book. **Use the return value as the new state.**
 * - snapshot, or u === 1 (service restart) → replace the book
 * - delta: mutate in place (size "0" deletes the level, otherwise insert/update)
 * - deltas received before any snapshot are ignored (returns undefined)
 */
export function applyOrderbookPush(
  book: BybitLocalOrderbook | undefined,
  push: BybitWsOrderbookPush,
): BybitLocalOrderbook | undefined {
  const d = push.data;
  const reset = push.type === 'snapshot' || d.u === 1;
  if (!reset && !book) return undefined;
  const target: BybitLocalOrderbook = reset || !book ? { bids: new Map(), asks: new Map(), u: 0, seq: 0, ts: 0 } : book;
  applyDelta(target, push);
  return target;
}

/** Sorted levels (bids descending, asks ascending) as [price, size] strings, cut to `depth`. */
export function getOrderbookLevels(
  book: BybitLocalOrderbook,
  depth = 50,
): { bids: [string, string][]; asks: [string, string][] } {
  const sorted = (m: Map<string, string>, desc: boolean) =>
    Array.from(m.entries())
      .sort((x, y) => {
        const c = new Decimal(x[0]).cmp(y[0]);
        return desc ? -c : c;
      })
      .slice(0, depth) as [string, string][];
  return { bids: sorted(book.bids, true), asks: sorted(book.asks, false) };
}

/**
 * Merge a `tickers.{symbol}` push: linear/inverse deltas carry only changed fields, so overlay them
 * on the previous state; a snapshot replaces it (spot is always snapshot).
 */
export function mergeTickerPush(prev: Partial<RawTicker> | undefined, push: BybitWsTickerPush): Partial<RawTicker> {
  if (push.type === 'snapshot' || !prev) return { ...push.data };
  return { ...prev, ...push.data };
}

// ─── WebSocket topic names ────────────────────────────────────────────

/** orderbook depth: spot/linear/inverse 1, 50, 200, 1000. Level 1 is snapshot-only. */
export function orderbookTopic(symbol: string, depth: 1 | 50 | 200 | 1000 | number = 50): string {
  return `orderbook.${depth}.${symbol.toUpperCase()}`;
}
export const orderbookRpiTopic = (symbol: string) => `orderbook.rpi.${symbol.toUpperCase()}`;
/** Delta-only stream: seed the book from REST full_orderbook first. */
export const orderbookFullTopic = (symbol: string) => `orderbook.full.${symbol.toUpperCase()}`;
export const tickerTopic = (symbol: string) => `tickers.${symbol.toUpperCase()}`;
export const klineTopic = (symbol: string, interval: KlineInterval) => `kline.${interval}.${symbol.toUpperCase()}`;
export const publicTradeTopic = (symbol: string) => `publicTrade.${symbol.toUpperCase()}`;
export const allLiquidationTopic = (symbol: string) => `allLiquidation.${symbol.toUpperCase()}`;
export const priceLimitTopic = (symbol: string) => `priceLimit.${symbol.toUpperCase()}`;
/** coin: USDT | USDC | inverse */
export const adlAlertTopic = (coin: string) => `adlAlert.${coin === 'inverse' ? coin : coin.toUpperCase()}`;
/** coin: USDT | USDC | inverse */
export const insuranceTopic = (coin: string) => `insurance.${coin === 'inverse' ? coin : coin.toUpperCase()}`;

export type BybitPrivateStream = 'order' | 'execution' | 'execution.fast' | 'position' | 'wallet' | 'greeks' | 'dcp' | 'strategy';

/**
 * Private topic names. All-in-one (no category) and categorised topics cannot be mixed in one
 * subscribe request. `wallet` has no category and no snapshot on subscribe. DCP: dcp.future / dcp.spot / dcp.option.
 */
export function privateTopic(stream: BybitPrivateStream, category?: 'spot' | 'linear' | 'inverse' | 'option'): string {
  if (stream === 'dcp') {
    if (!category) throw new Error('dcp topic requires a category');
    return category === 'spot' ? 'dcp.spot' : category === 'option' ? 'dcp.option' : 'dcp.future';
  }
  if (stream === 'wallet' || stream === 'greeks' || stream === 'strategy' || !category) return stream;
  if (stream === 'position' && category === 'spot') throw new Error('position stream has no spot category');
  return `${stream}.${category}`;
}

/**
 * Local book for the delta-only `orderbook.full.{symbol}` stream, following the documented sync
 * procedure: buffer deltas → fetch the REST full_orderbook snapshot → drop deltas already in it →
 * apply the rest; `u` must be consecutive (gap or u = 1 → resync from a new snapshot).
 */
export class FullOrderbookSync {
  book?: BybitLocalOrderbook;
  private buffer: BybitWsOrderbookPush[] = [];

  get synced(): boolean {
    return this.book !== undefined;
  }

  /** Feed a WS delta. 'resync' / 'buffered' mean a (new) REST snapshot is needed. */
  onDelta(push: BybitWsOrderbookPush): 'applied' | 'buffered' | 'ignored' | 'resync' {
    const { u, seq } = push.data;
    if (!this.book) {
      const last = this.buffer[this.buffer.length - 1];
      if (last && seq < last.data.seq) return 'ignored';
      if (u === 1 || (last && u !== last.data.u + 1)) this.buffer = [];
      this.buffer.push(push);
      return 'buffered';
    }
    if (u === 1 || u > this.book.u + 1) {
      this.book = undefined;
      this.buffer = [push];
      return 'resync';
    }
    if (u <= this.book.u) return 'ignored';
    applyDelta(this.book, push);
    return 'applied';
  }

  /** Apply a REST snapshot. false = snapshot older than the buffered deltas (fetch again). */
  onSnapshot(snap: { b: [string, string][]; a: [string, string][]; u: number; seq: number; ts?: number }): boolean {
    const pending = this.buffer.filter((d) => d.data.u > snap.u);
    if (pending.length && pending[0].data.u !== snap.u + 1) return false;
    const book: BybitLocalOrderbook = { bids: new Map(), asks: new Map(), u: snap.u, seq: snap.seq, ts: snap.ts ?? Date.now() };
    for (const [p, s] of snap.b) if (!new Decimal(s).isZero()) book.bids.set(p, s);
    for (const [p, s] of snap.a) if (!new Decimal(s).isZero()) book.asks.set(p, s);
    for (const d of pending) applyDelta(book, d);
    this.book = book;
    this.buffer = [];
    return true;
  }
}

function applyDelta(book: BybitLocalOrderbook, push: BybitWsOrderbookPush): void {
  for (const [price, size] of push.data.b ?? []) {
    if (new Decimal(size).isZero()) book.bids.delete(price);
    else book.bids.set(price, size);
  }
  for (const [price, size] of push.data.a ?? []) {
    if (new Decimal(size).isZero()) book.asks.delete(price);
    else book.asks.set(price, size);
  }
  book.u = push.data.u;
  book.seq = push.data.seq;
  book.ts = push.ts ?? Date.now();
}
