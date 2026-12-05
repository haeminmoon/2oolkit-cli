import { InvalidArgumentError } from 'commander';
import { ActionableError } from '../../../core/errors';
import { BITHUMB_LIMITS, BITHUMB_MINUTE_UNITS, BITHUMB_ORDER_TYPES, BITHUMB_TIME_IN_FORCE, BITHUMB_TWAP_FREQUENCIES } from '../constants';
import type {
  BithumbCandleUnit,
  BithumbLegacyMarketOrderParams,
  BithumbOrderParams,
  BithumbStopLimitParams,
  BithumbTimeInForce,
  BithumbTwapParams,
  BithumbWithdrawCoinParams,
} from '../types';

/** Pure CLI-flag → request builders (no network, no console). */

/** `1m` … `240m`, `1d`, `1w`, `1M` → candle endpoint (Bithumb has no second or year candles). */
export function parseBithumbInterval(value: string): { unit: BithumbCandleUnit; minutes?: number } {
  const m = /^(\d+)m$/.exec(value);
  if (m) {
    const minutes = Number(m[1]);
    if (!(BITHUMB_MINUTE_UNITS as readonly number[]).includes(minutes)) {
      throw new InvalidArgumentError('minute interval must be one of 1m,3m,5m,10m,15m,30m,60m,240m');
    }
    return { unit: 'minutes', minutes };
  }
  const map: Record<string, BithumbCandleUnit> = { '1d': 'days', '1w': 'weeks', '1M': 'months' };
  if (map[value]) return { unit: map[value] };
  throw new InvalidArgumentError('interval must be 1m…240m, 1d, 1w or 1M');
}

const CLIENT_ID = /^[A-Za-z0-9_-]{1,36}$/;

export function checkClientOrderId(id: string | undefined): void {
  if (id !== undefined && !CLIENT_ID.test(id)) throw new ActionableError('client order id must be 1-36 chars of A-Z a-z 0-9 - _');
}

export interface BithumbOrderFlags {
  market: string;
  side: 'buy' | 'sell';
  type: 'limit' | 'market' | 'best';
  qty?: string;
  price?: string;
  amount?: string;
  tif?: BithumbTimeInForce;
  clientId?: string;
}

/**
 * CLI order flags → POST /v2/orders body.
 *   limit        → order_type limit  (--qty, --price; --tif ioc|fok|post_only optional, KRW markets)
 *   market buy   → order_type price  (--amount = total quote to spend)
 *   market sell  → order_type market (--qty)
 *   best buy     → order_type best   (--amount, --tif ioc|fok required, KRW markets)
 *   best sell    → order_type best   (--qty,    --tif ioc|fok required)
 */
export function buildBithumbOrder(o: BithumbOrderFlags): BithumbOrderParams {
  checkClientOrderId(o.clientId);
  const side: BithumbOrderParams['side'] = o.side === 'buy' ? 'bid' : 'ask';
  const need = (v: string | undefined, flag: string) => {
    if (!v) throw new ActionableError(`${o.type} ${o.side} order requires ${flag}`);
    return v;
  };
  const order = (order_type: BithumbOrderParams['order_type'], fields: Pick<BithumbOrderParams, 'price' | 'volume'>): BithumbOrderParams => {
    const params: BithumbOrderParams = stripUndefined({ market: o.market, side, order_type, ...fields, time_in_force: o.tif, client_order_id: o.clientId });
    checkBithumbOrderFields(params);
    return params;
  };
  if (o.type === 'limit') {
    if (o.amount) throw new ActionableError('limit orders take --qty and --price, not --amount');
    return order('limit', { price: need(o.price, '--price'), volume: need(o.qty, '--qty') });
  }
  if (o.price) throw new ActionableError(`${o.type} orders do not take --price (use --amount for buys, --qty for sells)`);
  if (o.type === 'market' && o.tif) throw new ActionableError('market orders do not take --tif');
  if (o.type === 'best' && o.tif !== 'ioc' && o.tif !== 'fok') throw new ActionableError('best orders require --tif ioc or --tif fok');
  if (o.side === 'buy') {
    if (o.qty) throw new ActionableError(`${o.type} buy orders take --amount (quote to spend), not --qty`);
    return order(o.type === 'best' ? 'best' : 'price', { price: need(o.amount, '--amount') });
  }
  if (o.amount) throw new ActionableError(`${o.type} sell orders take --qty, not --amount`);
  return order(o.type === 'best' ? 'best' : 'market', { volume: need(o.qty, '--qty') });
}

/**
 * Field rules of POST /v2/orders (and every batch entry), from the docs' input rules and `time_in_force` notes:
 *   limit  price + volume, time_in_force optional (ioc | fok | post_only)
 *   price  market buy: side bid, price = total quote amount, no volume
 *   market market sell: side ask, volume, no price
 *   best   time_in_force ioc | fok required; bid → price (total amount), ask → volume
 */
export function checkBithumbOrderFields(o: BithumbOrderParams, where = 'order'): void {
  const has = (k: 'price' | 'volume') => o[k] !== undefined && o[k] !== '';
  const fail = (msg: string): never => {
    throw new ActionableError(`${where}: ${msg}`);
  };
  if (o.time_in_force !== undefined && o.order_type !== 'limit' && o.order_type !== 'best') fail(`time_in_force is only valid for limit and best orders`);
  switch (o.order_type) {
    case 'limit':
      if (!has('price') || !has('volume')) fail('limit orders need price and volume');
      break;
    case 'price':
      if (o.side !== 'bid') fail('order_type price is a market buy (side bid)');
      if (!has('price') || has('volume')) fail('order_type price takes price (total amount) and no volume');
      break;
    case 'market':
      if (o.side !== 'ask') fail('order_type market is a market sell (side ask)');
      if (!has('volume') || has('price')) fail('order_type market takes volume and no price');
      break;
    case 'best':
      if (o.time_in_force !== 'ioc' && o.time_in_force !== 'fok') fail('best orders need time_in_force ioc or fok');
      if (o.side === 'bid' && (!has('price') || has('volume'))) fail('best buy takes price (total amount) and no volume');
      if (o.side === 'ask' && (!has('volume') || has('price'))) fail('best sell takes volume and no price');
      break;
  }
}

/** Validate a `--orders` JSON array for POST /v2/orders/batch (native field names). */
export function parseBithumbBatch(value: unknown): BithumbOrderParams[] {
  if (!Array.isArray(value) || value.length === 0) throw new ActionableError('--orders must be a non-empty JSON array');
  if (value.length > BITHUMB_LIMITS.batchOrders) throw new ActionableError(`at most ${BITHUMB_LIMITS.batchOrders} orders per batch`);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const o = raw as Record<string, unknown>;
    const where = `orders[${i}]`;
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ActionableError(`${where} must be an object`);
    const known = ['market', 'side', 'order_type', 'price', 'volume', 'time_in_force', 'client_order_id'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new ActionableError(`${where}.${k} is not a batch order field (${known.join(', ')})`);
    for (const k of ['market', 'side', 'order_type']) if (typeof o[k] !== 'string') throw new ActionableError(`${where}.${k} is required`);
    if (o.side !== 'bid' && o.side !== 'ask') throw new ActionableError(`${where}.side must be bid or ask`);
    if (!(BITHUMB_ORDER_TYPES as readonly unknown[]).includes(o.order_type)) throw new ActionableError(`${where}.order_type must be ${BITHUMB_ORDER_TYPES.join('|')}`);
    if (o.time_in_force !== undefined && !(BITHUMB_TIME_IN_FORCE as readonly unknown[]).includes(o.time_in_force)) {
      throw new ActionableError(`${where}.time_in_force must be ${BITHUMB_TIME_IN_FORCE.join('|')}`);
    }
    for (const k of ['price', 'volume']) {
      if (o[k] !== undefined && !/^\d+(\.\d+)?$/.test(String(o[k]))) throw new ActionableError(`${where}.${k} must be a decimal string`);
    }
    if (o.client_order_id !== undefined) {
      if (typeof o.client_order_id !== 'string') throw new ActionableError(`${where}.client_order_id must be a string`);
      checkClientOrderId(o.client_order_id);
      // Docs: a duplicate client_order_id inside one batch is rejected for every entry after the first.
      if (seen.has(o.client_order_id)) throw new ActionableError(`${where}.client_order_id "${o.client_order_id}" repeats an earlier entry`);
      seen.add(o.client_order_id);
    }
    const order: BithumbOrderParams = stripUndefined({
      market: o.market as string,
      side: o.side as BithumbOrderParams['side'],
      order_type: o.order_type as BithumbOrderParams['order_type'],
      price: o.price === undefined ? undefined : String(o.price),
      volume: o.volume === undefined ? undefined : String(o.volume),
      time_in_force: o.time_in_force as BithumbTimeInForce | undefined,
      client_order_id: o.client_order_id as string | undefined,
    });
    checkBithumbOrderFields(order, where);
    return order;
  });
}

/** GET /v1/orders `--states`: wait | watch | done | cancel, and `watch` (자동주문) cannot be mixed with the others. */
export function parseListStates(value: string): Array<'wait' | 'watch' | 'done' | 'cancel'> {
  const allowed = ['wait', 'watch', 'done', 'cancel'] as const;
  const list = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of list) if (!(allowed as readonly string[]).includes(s)) throw new InvalidArgumentError(`states must be a list of ${allowed.join(', ')}`);
  if (list.includes('watch') && list.some((s) => s !== 'watch')) throw new InvalidArgumentError('states: watch cannot be mixed with wait/done/cancel');
  return list as Array<(typeof allowed)[number]>;
}

/** `state` and `states` cannot be combined (GET /v1/orders, GET /v2/orders/history docs). */
export function checkStateFlags(state: unknown, states: unknown): void {
  if (state !== undefined && states !== undefined) throw new ActionableError('pass --state or --states, not both');
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** GET /v2/orders/history window: end ≥ start and at most 7 days when both are given (epoch-ms strings). */
export function checkHistoryWindow(start?: string, end?: string): void {
  if (start === undefined || end === undefined) return;
  const s = Number(start);
  const e = Number(end);
  if (e < s) throw new ActionableError('--end must not be before --start');
  if (e - s > SEVEN_DAYS_MS) throw new ActionableError('the --start/--end window is at most 7 days');
}

/** `KRW-BTC` → { order_currency: 'BTC', payment_currency: 'KRW' } (legacy API naming). */
export function splitBithumbMarket(market: string): { order_currency: string; payment_currency: string } {
  const [quote, base] = market.toUpperCase().split('-');
  if (!quote || !base) throw new ActionableError(`market must look like KRW-BTC, got "${market}"`);
  return { order_currency: base, payment_currency: quote };
}

/** Flags → legacy POST /trade/stop_limit params. */
export function buildBithumbStopLimit(o: { market: string; side: 'buy' | 'sell'; watchPrice: string; price: string; qty: string }): BithumbStopLimitParams {
  return {
    ...splitBithumbMarket(o.market),
    watch_price: o.watchPrice,
    price: o.price,
    units: o.qty,
    type: o.side === 'buy' ? 'bid' : 'ask',
  };
}

/** Flags → legacy POST /trade/market_buy | /trade/market_sell params (`units` = coin quantity). */
export function buildBithumbLegacyMarket(o: { market: string; side: 'buy' | 'sell'; qty: string }): {
  endpoint: '/trade/market_buy' | '/trade/market_sell';
  params: BithumbLegacyMarketOrderParams;
} {
  const { order_currency, payment_currency } = splitBithumbMarket(o.market);
  return {
    endpoint: o.side === 'buy' ? '/trade/market_buy' : '/trade/market_sell',
    params: { units: o.qty, order_currency, payment_currency },
  };
}

/** Flags → POST /v1/twap body (buy: --amount total, sell: --qty). */
export function buildBithumbTwap(o: { market: string; side: 'buy' | 'sell'; qty?: string; amount?: string; duration: number; frequency: string }): BithumbTwapParams {
  if (!Number.isInteger(o.duration) || o.duration < 300 || o.duration > 43200) throw new ActionableError('--duration must be 300-43200 seconds');
  if (!(BITHUMB_TWAP_FREQUENCIES as readonly string[]).includes(o.frequency)) throw new ActionableError(`--frequency must be ${BITHUMB_TWAP_FREQUENCIES.join('|')}`);
  if (o.side === 'buy') {
    if (!o.amount || o.qty) throw new ActionableError('TWAP buy takes --amount (total quote), not --qty');
    return { market: o.market, side: 'bid', price: o.amount, duration: String(o.duration), frequency: o.frequency };
  }
  if (!o.qty || o.amount) throw new ActionableError('TWAP sell takes --qty, not --amount');
  return { market: o.market, side: 'ask', volume: o.qty, duration: String(o.duration), frequency: o.frequency };
}

/** Flags → POST /v1/withdraws/coin body. Receiver fields are required for CODE-linked exchanges (see docs). */
export function buildBithumbWithdraw(o: {
  currency: string;
  netType: string;
  amount: string;
  address: string;
  secondaryAddress?: string;
  exchangeName?: string;
  receiverType?: 'personal' | 'corporation';
  receiverKoName?: string;
  receiverEnName?: string;
  receiverCorpKoName?: string;
  receiverCorpEnName?: string;
}): BithumbWithdrawCoinParams {
  // Required-field table of POST /v1/withdraws/coin (internal · CODE ID Connect · CODE personal/corporate · WHITELIST).
  if (o.receiverType) {
    if (!o.exchangeName) throw new ActionableError('--receiver-type (CODE travel-rule withdrawal) needs --exchange-name');
    if (!o.receiverKoName || !o.receiverEnName) {
      throw new ActionableError('--receiver-type needs --receiver-ko-name and --receiver-en-name (corporation: the representative)');
    }
  } else if (o.receiverKoName || o.receiverEnName || o.receiverCorpKoName || o.receiverCorpEnName) {
    throw new ActionableError('receiver names are only sent with --receiver-type personal|corporation');
  }
  if (o.receiverType === 'corporation' && (!o.receiverCorpKoName || !o.receiverCorpEnName)) {
    throw new ActionableError('corporate receivers need --receiver-corp-ko-name and --receiver-corp-en-name');
  }
  if (o.receiverType === 'personal' && (o.receiverCorpKoName || o.receiverCorpEnName)) {
    throw new ActionableError('--receiver-corp-* names are only for --receiver-type corporation');
  }
  return stripUndefined({
    currency: o.currency,
    net_type: o.netType,
    amount: o.amount,
    address: o.address,
    secondary_address: o.secondaryAddress,
    exchange_name: o.exchangeName,
    receiver_type: o.receiverType,
    receiver_ko_name: o.receiverKoName,
    receiver_en_name: o.receiverEnName,
    receiver_corp_ko_name: o.receiverCorpKoName,
    receiver_corp_en_name: o.receiverCorpEnName,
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
