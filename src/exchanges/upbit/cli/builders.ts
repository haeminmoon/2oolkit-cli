import { InvalidArgumentError } from 'commander';
import { ActionableError } from '../../../core/errors';
import { UPBIT_MINUTE_UNITS } from '../constants';
import type {
  UpbitCancelAndNewParams,
  UpbitCandleUnit,
  UpbitCollateral,
  UpbitOrderParams,
  UpbitSmpType,
  UpbitTimeInForce,
} from '../types';

/**
 * Pure CLI-flag → request builders. No network, no console — unit-tested directly.
 */

/** `1s` `1m` `3m` … `240m` `1d` `1w` `1M` `1y` → Upbit candle endpoint. */
export function parseUpbitInterval(value: string): { unit: UpbitCandleUnit; minutes?: number } {
  if (value === '1s') return { unit: 'seconds' };
  const m = /^(\d+)m$/.exec(value);
  if (m) {
    const minutes = Number(m[1]);
    if (!(UPBIT_MINUTE_UNITS as readonly number[]).includes(minutes)) {
      throw new InvalidArgumentError('minute interval must be one of 1m,3m,5m,10m,15m,30m,60m,240m');
    }
    return { unit: 'minutes', minutes };
  }
  const map: Record<string, UpbitCandleUnit> = { '1d': 'days', '1w': 'weeks', '1M': 'months', '1y': 'years' };
  if (map[value]) return { unit: map[value] };
  throw new InvalidArgumentError('interval must be 1s, 1m…240m, 1d, 1w, 1M or 1y');
}

export interface UpbitOrderFlags {
  market: string;
  side: 'buy' | 'sell';
  type: 'limit' | 'market' | 'best';
  qty?: string;
  price?: string;
  amount?: string;
  tif?: UpbitTimeInForce;
  identifier?: string;
  smp?: UpbitSmpType;
}

/**
 * CLI-friendly order flags → Upbit order params.
 *   limit        → ord_type limit  (needs --qty, --price; --tif ioc|fok|post_only optional)
 *   market buy   → ord_type price  (needs --amount: quote currency to spend)
 *   market sell  → ord_type market (needs --qty)
 *   best buy/sell→ ord_type best   (buy: --amount, sell: --qty; --tif ioc|fok required)
 * post_only is limit-only and cannot be combined with smp cancel_maker/cancel_taker/reduce.
 */
export function buildUpbitOrder(o: UpbitOrderFlags): UpbitOrderParams {
  const side = o.side === 'buy' ? 'bid' : 'ask';
  const need = (v: string | undefined, flag: string) => {
    if (!v) throw new ActionableError(`${o.type} ${o.side} order requires ${flag}`);
    return v;
  };
  // Field order follows the docs (market, side, ord_type, volume, price, …); undefined keys are dropped before sending.
  const order = (ord_type: UpbitOrderParams['ord_type'], fields: Pick<UpbitOrderParams, 'volume' | 'price'>): UpbitOrderParams =>
    stripUndefined({
      market: o.market,
      side,
      ord_type,
      ...fields,
      time_in_force: o.tif,
      smp_type: o.smp,
      identifier: o.identifier,
    });
  if (o.tif === 'post_only') {
    if (o.type !== 'limit') throw new ActionableError('--tif post_only is only allowed on limit orders');
    if (o.smp && o.smp !== 'none') throw new ActionableError('--tif post_only only allows --smp none (or no --smp)');
  }
  if (o.type === 'limit') {
    if (o.amount) throw new ActionableError('limit orders take --qty and --price, not --amount');
    return order('limit', { volume: need(o.qty, '--qty'), price: need(o.price, '--price') });
  }
  if (o.price) throw new ActionableError(`${o.type} orders do not take --price (use --amount for buys, --qty for sells)`);
  if (o.type === 'best' && !o.tif) throw new ActionableError('best orders require --tif ioc or --tif fok');
  if (o.type === 'market' && o.tif) throw new ActionableError('market orders do not take --tif');
  if (o.side === 'buy') {
    if (o.qty) throw new ActionableError(`${o.type} buy orders take --amount (quote to spend), not --qty`);
    return order(o.type === 'best' ? 'best' : 'price', { price: need(o.amount, '--amount') });
  }
  if (o.amount) throw new ActionableError(`${o.type} sell orders take --qty, not --amount`);
  return order(o.type === 'best' ? 'best' : 'market', { volume: need(o.qty, '--qty') });
}

export interface UpbitReplaceFlags {
  uuid?: string;
  identifier?: string;
  type: 'limit' | 'market' | 'best';
  qty?: string;
  /** Reuse the remaining volume of the cancelled order (`new_volume=remain_only`). */
  remainOnly?: boolean;
  price?: string;
  amount?: string;
  tif?: UpbitTimeInForce;
  newIdentifier?: string;
  smp?: UpbitSmpType;
}

/**
 * Flags → POST /orders/cancel_and_new body. The new order keeps the old pair and side, so for
 * market/best the direction is inferred: --amount → buy (price / best+price), --qty → sell (market / best+volume).
 */
export function buildUpbitReplace(o: UpbitReplaceFlags): UpbitCancelAndNewParams {
  if (!o.uuid && !o.identifier) throw new ActionableError('pass --uuid or --identifier of the order to replace');
  if (o.uuid && o.identifier) throw new ActionableError('pass only one of --uuid or --identifier');
  if (o.qty && o.remainOnly) throw new ActionableError('pass either --qty or --remain-only');
  const volume = o.remainOnly ? 'remain_only' : o.qty;
  const body = (new_ord_type: UpbitCancelAndNewParams['new_ord_type'], fields: Pick<UpbitCancelAndNewParams, 'new_volume' | 'new_price'>) =>
    stripUndefined<UpbitCancelAndNewParams>({
      prev_order_uuid: o.uuid,
      prev_order_identifier: o.identifier,
      new_ord_type,
      ...fields,
      new_time_in_force: o.tif,
      new_smp_type: o.smp,
      new_identifier: o.newIdentifier,
    });
  if (o.tif === 'post_only' && o.type !== 'limit') throw new ActionableError('--tif post_only is only allowed on limit orders');
  if (o.tif === 'post_only' && o.smp && o.smp !== 'none') throw new ActionableError('--tif post_only only allows --smp none');
  if (o.type === 'limit') {
    if (!volume || !o.price) throw new ActionableError('limit replacement requires --qty (or --remain-only) and --price');
    return body('limit', { new_volume: volume, new_price: o.price });
  }
  if (o.type === 'best' && !o.tif) throw new ActionableError('best replacement requires --tif ioc or --tif fok');
  if (o.type === 'market' && o.tif) throw new ActionableError('market replacement does not take --tif');
  if (o.price) throw new ActionableError(`${o.type} replacement takes --amount (buy) or --qty/--remain-only (sell), not --price`);
  if (o.amount && volume) throw new ActionableError('pass --amount (buy) or --qty/--remain-only (sell), not both');
  if (o.amount) return body(o.type === 'best' ? 'best' : 'price', { new_price: o.amount });
  if (volume) return body(o.type === 'best' ? 'best' : 'market', { new_volume: volume });
  throw new ActionableError(`${o.type} replacement requires --amount (buy) or --qty/--remain-only (sell)`);
}

/** CLI `buy|sell|all` → Upbit `bid|ask|all`. */
export function toUpbitCancelSide(side: 'buy' | 'sell' | 'all' | undefined): 'bid' | 'ask' | 'all' | undefined {
  return side === 'buy' ? 'bid' : side === 'sell' ? 'ask' : side;
}

/** At most `max` entries (Upbit caps uuid/identifier lists and pair filters). */
export function maxItems(list: unknown[] | undefined, max: number, flag: string): void {
  if (list && list.length > max) throw new ActionableError(`${flag} accepts at most ${max} entries (got ${list.length})`);
}

/** Order `identifier`: unique per account, at most 64 characters (new-order docs). Commander parser. */
export function parseOrderIdentifier(v: string): string {
  if (v.length < 1 || v.length > 64) throw new InvalidArgumentError('client id must be 1-64 characters');
  return v;
}

/** Pocket-transfer / lending `identifier`: 1-64 chars of letters, digits, `_`, `.`, `-` (docs). Commander parser. */
export function parseRequestIdentifier(v: string): string {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(v)) throw new InvalidArgumentError('client id must be 1-64 characters of A-Z a-z 0-9 _ . -');
  return v;
}

/**
 * `KRW:1500000,ETH:0.2` → `[{currency:'KRW',amount:'1500000'},{currency:'ETH',amount:'0.2'}]` (lending collaterals).
 * Amounts stay decimal strings. Commander parser.
 */
export function parseUpbitCollaterals(v: string): UpbitCollateral[] {
  const items = v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!items.length) throw new InvalidArgumentError('collaterals must look like KRW:1500000,ETH:0.2');
  return items.map((item) => {
    const m = /^([A-Za-z0-9]+):(\d+(?:\.\d+)?)$/.exec(item);
    if (!m) throw new InvalidArgumentError(`collaterals must look like KRW:1500000,ETH:0.2 (bad entry "${item}")`);
    return { currency: m[1].toUpperCase(), amount: m[2] };
  });
}

/** Exactly one of the given flags must be set. */
export function requireOneOf(opts: Record<string, unknown>, flags: string[]): void {
  const set = flags.filter((f) => opts[f] !== undefined && opts[f] !== false);
  if (set.length !== 1) {
    const names = flags.map((f) => `--${f.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`).join(' or ');
    throw new ActionableError(set.length === 0 ? `pass ${names}` : `pass only one of ${names}`);
  }
}

function stripUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}
