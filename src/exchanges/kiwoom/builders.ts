/**
 * Pure request builders: friendly inputs → native Kiwoom request bodies. No I/O, so the CLI and the
 * client share them and tests can pin the exact payloads. Field order follows the docs.
 */
import Decimal from 'decimal.js';
import { ActionableError } from '../../core/errors';
import {
  GOLD_ORDER_TYPES,
  MARKET_ORDER_TYPES,
  ORDER_EXCHANGES,
  ORDER_STYLE_CODES,
  ORDER_TYPES,
  PRICED_ORDER_TYPES,
  QUOTE_SUFFIX,
  RESERVE_CREDIT_TYPES,
  RESERVE_KINDS,
  RESERVE_ORDER_TYPES,
  US_EXCHANGES,
  US_ORDER_STYLE_CODES,
  US_ORDER_TYPES,
} from './constants';

export type OrderExchange = (typeof ORDER_EXCHANGES)[number];
export type UsExchange = (typeof US_EXCHANGES)[number];
/** Time-in-force: gtc = the plain code; ioc / fok; gtp = the guide's GTP variants (40/46/47). */
export type Tif = 'gtc' | 'ioc' | 'fok' | 'gtp';

// ─── symbols ──────────────────────────────────────────────────────────

/**
 * Parse a domestic symbol: `005930`, `A005930` (response form), `005930_NX` / `005930_AL`
 * (exchange-specific quote codes), or KRX alphanumeric codes such as `0088K0`.
 */
export function parseStockSymbol(symbol: string): { code: string; exchange?: OrderExchange } {
  let s = symbol.trim().toUpperCase();
  let exchange: OrderExchange | undefined;
  const m = /^(.*)_(NX|AL)$/.exec(s);
  if (m) {
    s = m[1];
    exchange = m[2] === 'NX' ? 'NXT' : 'SOR';
  }
  if (/^[AJQ][0-9A-Z]{6}$/.test(s)) s = s.slice(1);
  if (!/^[0-9A-Z]{6}$/.test(s)) {
    throw new ActionableError(`Invalid stock code "${symbol}"`, 'use a 6-character KRX code, e.g. 005930 (삼성전자)');
  }
  return { code: s, exchange };
}

/** Code for quote/chart TRs: `005930` (KRX), `005930_NX` (NXT), `005930_AL` (SOR). */
export function quoteCode(symbol: string, exchange?: string): string {
  const parsed = parseStockSymbol(symbol);
  const ex = exchange ? normalizeOrderExchange(exchange) : parsed.exchange;
  if (parsed.exchange && ex && parsed.exchange !== ex) {
    throw new ActionableError(`symbol ${symbol} is a ${parsed.exchange} code but --exchange ${ex} was given`);
  }
  return parsed.code + (ex ? QUOTE_SUFFIX[ex] : '');
}

export function normalizeOrderExchange(value: string): OrderExchange {
  const v = value.trim().toUpperCase();
  if (!(ORDER_EXCHANGES as readonly string[]).includes(v)) {
    throw new ActionableError(`Invalid exchange "${value}"`, `use one of ${ORDER_EXCHANGES.join(', ')}`);
  }
  return v as OrderExchange;
}

export function normalizeUsExchange(value: string): UsExchange {
  const v = value.trim().toUpperCase();
  const alias: Record<string, UsExchange> = { NASDAQ: 'ND', NYSE: 'NY', AMEX: 'NA' };
  const ex = (alias[v] ?? v) as UsExchange;
  if (!(US_EXCHANGES as readonly string[]).includes(ex)) {
    throw new ActionableError(`Invalid US exchange "${value}"`, 'use ND (NASDAQ), NY (NYSE) or NA (AMEX)');
  }
  return ex;
}

// ─── number checks (strings end to end) ──────────────────────────────

/** Positive whole number of shares. `allowZero` for modify/cancel ("0" = all remaining). */
export function wholeQty(value: string | undefined, name: string, allowZero = false): string {
  const v = String(value ?? '').trim();
  if (!/^\d+$/.test(v) || (!allowZero && new Decimal(v).isZero())) {
    throw new ActionableError(`${name} must be a ${allowZero ? 'non-negative' : 'positive'} whole number, got "${value ?? ''}"`);
  }
  return v.replace(/^0+(?=\d)/, '');
}

/** KRW price: positive whole won. */
export function wonPrice(value: string, name: string): string {
  const v = value.trim();
  if (!/^\d+$/.test(v) || new Decimal(v).isZero()) throw new ActionableError(`${name} must be a positive whole KRW amount, got "${value}"`);
  return v.replace(/^0+(?=\d)/, '');
}

/** USD price: positive decimal, kept as given. */
export function decimalPrice(value: string, name: string): string {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v) || new Decimal(v).lte(0)) throw new ActionableError(`${name} must be a positive decimal, got "${value}"`);
  return v;
}

export function yyyymmdd(value: string, name: string): string {
  const v = value.trim().replace(/-/g, '');
  if (!/^\d{8}$/.test(v)) throw new ActionableError(`${name} must be YYYYMMDD, got "${value}"`);
  return v;
}

/** Today in KST as YYYYMMDD. */
export function todayKst(now = Date.now()): string {
  return new Date(now + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

// ─── domestic stock orders (kt10000-kt10003, credit kt10006-kt10009) ──

export interface StockOrderInput {
  side: 'buy' | 'sell';
  symbol: string;
  qty: string;
  /** Limit price in KRW (whole won). Omit for market-style types. */
  price?: string;
  /** Style (limit, market, best, priority, mid, conditional, stop-limit, pre-market, post-close) or a raw trde_tp code. Default: limit with a price, market without. */
  type?: string;
  tif?: Tif;
  /** Stop-limit (trde_tp 28) trigger → cond_uv. */
  triggerPrice?: string;
  /** Routing: KRX (default), NXT, SOR. Mock trading supports KRX only. */
  exchange?: string;
  credit?: boolean;
  /** Credit sell 신용거래구분: 33 융자 (default), 99 융자합. */
  creditDealType?: string;
  /** Credit sell 대출일 YYYYMMDD — required for 33 (융자). */
  loanDate?: string;
}

export interface BuiltRequest<P = Record<string, string>> {
  apiId: string;
  params: P;
}

/** Resolve trde_tp from a style/code and time-in-force. */
export function resolveOrderType(type: string | undefined, tif: Tif | undefined, hasPrice: boolean): string {
  const t = (type ?? (hasPrice ? 'limit' : 'market')).trim().toLowerCase();
  if (ORDER_TYPES[t]) {
    if (tif && tif !== 'gtc') throw new ActionableError(`--tif cannot be combined with a raw trde_tp code (${t}); pick the IOC/FOK/GTP code directly`);
    return t;
  }
  const codes = ORDER_STYLE_CODES[t];
  if (!codes) {
    throw new ActionableError(
      `Unknown order type "${type}"`,
      `use ${Object.keys(ORDER_STYLE_CODES).join(', ')} or a trde_tp code (${Object.keys(ORDER_TYPES).join(', ')})`,
    );
  }
  const code = codes[tif ?? 'gtc'];
  if (!code) throw new ActionableError(`order type ${t} does not support --tif ${tif}`);
  return code;
}

export function buildStockOrder(o: StockOrderInput): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  const exchange = resolveExchange(o.exchange, parsed.exchange, o.symbol);
  const qty = wholeQty(o.qty, 'qty');
  const trdeTp = resolveOrderType(o.type, o.tif, o.price !== undefined);
  let ordUv = '';
  if (MARKET_ORDER_TYPES.has(trdeTp)) {
    if (o.price !== undefined) throw new ActionableError(`${ORDER_TYPES[trdeTp]} orders take no price (drop --price)`);
  } else if (o.price !== undefined) {
    ordUv = wonPrice(o.price, 'price');
  } else if (PRICED_ORDER_TYPES.has(trdeTp)) {
    throw new ActionableError(`${ORDER_TYPES[trdeTp]} orders require --price`);
  }
  let condUv = '';
  if (trdeTp === '28') {
    if (!o.triggerPrice) throw new ActionableError('stop-limit orders (trde_tp 28) require --trigger-price');
    condUv = wonPrice(o.triggerPrice, 'trigger-price');
  } else if (o.triggerPrice !== undefined) {
    throw new ActionableError('--trigger-price only applies to stop-limit orders (trde_tp 28)');
  }

  const params: Record<string, string> = { dmst_stex_tp: exchange, stk_cd: parsed.code, ord_qty: qty, ord_uv: ordUv, trde_tp: trdeTp };
  if (o.credit && o.side === 'sell') {
    const deal = o.creditDealType ?? '33';
    if (deal !== '33' && deal !== '99') throw new ActionableError('credit deal type must be 33 (융자) or 99 (융자합)');
    params.crd_deal_tp = deal;
    if (deal === '33' && !o.loanDate) throw new ActionableError('credit sells of type 33 (융자) require --loan-date YYYYMMDD (대출일)');
    if (o.loanDate) params.crd_loan_dt = yyyymmdd(o.loanDate, 'loan-date');
  } else if (o.creditDealType || o.loanDate) {
    throw new ActionableError('--credit-deal / --loan-date only apply to credit sells (--credit with sell)');
  }
  params.cond_uv = condUv;
  const apiId = o.credit ? (o.side === 'buy' ? 'kt10006' : 'kt10007') : o.side === 'buy' ? 'kt10000' : 'kt10001';
  return { apiId, params };
}

export interface ModifyOrderInput {
  symbol: string;
  orderId: string;
  /** New quantity; "0" modifies the whole remaining quantity. */
  qty: string;
  price: string;
  triggerPrice?: string;
  exchange?: string;
  credit?: boolean;
}

export function buildModifyOrder(o: ModifyOrderInput): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  return {
    apiId: o.credit ? 'kt10008' : 'kt10002',
    params: {
      dmst_stex_tp: resolveExchange(o.exchange, parsed.exchange, o.symbol),
      orig_ord_no: orderNumber(o.orderId),
      stk_cd: parsed.code,
      mdfy_qty: wholeQty(o.qty, 'qty', true),
      mdfy_uv: wonPrice(o.price, 'price'),
      mdfy_cond_uv: o.triggerPrice ? wonPrice(o.triggerPrice, 'trigger-price') : '',
    },
  };
}

export interface CancelOrderInput {
  symbol: string;
  orderId: string;
  /** Quantity to cancel; "0" (default) cancels everything remaining. */
  qty?: string;
  exchange?: string;
  credit?: boolean;
}

export function buildCancelOrder(o: CancelOrderInput): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  return {
    apiId: o.credit ? 'kt10009' : 'kt10003',
    params: {
      dmst_stex_tp: resolveExchange(o.exchange, parsed.exchange, o.symbol),
      orig_ord_no: orderNumber(o.orderId),
      stk_cd: parsed.code,
      cncl_qty: wholeQty(o.qty ?? '0', 'qty', true),
    },
  };
}

// ─── gold spot (금현물, kt50000-kt50003) ─────────────────────────────

/** Gold spot codes: M04020000 (금 99.99_1kg), M04020100 (미니금 99.99_100g). */
export function goldCode(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  if (!/^M\d{8}$/.test(s)) throw new ActionableError(`Invalid gold spot code "${symbol}"`, 'use M04020000 (1kg) or M04020100 (mini 100g)');
  return s;
}

export function buildGoldOrder(o: { side: 'buy' | 'sell'; symbol: string; qty: string; price: string; tif?: Tif }): BuiltRequest {
  const trdeTp = ({ gtc: '00', ioc: '10', fok: '20' } as Record<string, string | undefined>)[o.tif ?? 'gtc'];
  if (!trdeTp || !GOLD_ORDER_TYPES[trdeTp]) throw new ActionableError(`gold spot orders take --tif ioc | fok (got ${o.tif})`);
  return {
    apiId: o.side === 'buy' ? 'kt50000' : 'kt50001',
    params: { stk_cd: goldCode(o.symbol), ord_qty: wholeQty(o.qty, 'qty'), ord_uv: wonPrice(o.price, 'price'), trde_tp: trdeTp },
  };
}

export function buildGoldModify(o: { symbol: string; orderId: string; qty: string; price: string }): BuiltRequest {
  return {
    apiId: 'kt50002',
    params: { stk_cd: goldCode(o.symbol), orig_ord_no: orderNumber(o.orderId), mdfy_qty: wholeQty(o.qty, 'qty', true), mdfy_uv: wonPrice(o.price, 'price') },
  };
}

export function buildGoldCancel(o: { symbol: string; orderId: string; qty?: string }): BuiltRequest {
  return {
    apiId: 'kt50003',
    params: { orig_ord_no: orderNumber(o.orderId), stk_cd: goldCode(o.symbol), cncl_qty: wholeQty(o.qty ?? '0', 'qty', true) },
  };
}

// ─── US stocks (ust20000-ust20003) ───────────────────────────────────

export interface UsOrderInput {
  side: 'buy' | 'sell';
  symbol: string;
  exchange: string;
  qty: string;
  price?: string;
  /** limit, market, vwap-limit, twap-limit, loc, moc, stop-limit, stop, vwap, twap, or a raw code (00, 03, …). Default: limit with a price, market without. */
  type?: string;
  /** STOP / STOP LIMIT trigger (sell only) → stop_pric. */
  stopPrice?: string;
}

export function resolveUsOrderType(type: string | undefined, hasPrice: boolean): string {
  const t = (type ?? (hasPrice ? 'limit' : 'market')).trim().toLowerCase();
  const code = US_ORDER_TYPES[t] ? t : US_ORDER_STYLE_CODES[t];
  if (!code) {
    throw new ActionableError(`Unknown US order type "${type}"`, `use ${Object.keys(US_ORDER_STYLE_CODES).join(', ')} or a code (${Object.keys(US_ORDER_TYPES).join(', ')})`);
  }
  return code;
}

export function usSymbol(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(s)) throw new ActionableError(`Invalid US symbol "${symbol}"`);
  return s;
}

export function buildUsOrder(o: UsOrderInput): BuiltRequest {
  const code = resolveUsOrderType(o.type, o.price !== undefined);
  const spec = US_ORDER_TYPES[code];
  if (!spec.sides.includes(o.side)) throw new ActionableError(`${spec.name} orders are sell-only`);
  if (spec.price && o.price === undefined) throw new ActionableError(`${spec.name} orders require --price`);
  if (!spec.price && o.price !== undefined) throw new ActionableError(`${spec.name} orders take no price (drop --price)`);
  if (spec.stop && !o.stopPrice) throw new ActionableError(`${spec.name} orders require --trigger-price (stop price)`);
  if (!spec.stop && o.stopPrice !== undefined) throw new ActionableError('--trigger-price only applies to STOP / STOP LIMIT sells');
  const stk = usSymbol(o.symbol);
  const ex = normalizeUsExchange(o.exchange);
  const qty = wholeQty(o.qty, 'qty');
  const price = o.price !== undefined ? decimalPrice(o.price, 'price') : '';
  if (o.side === 'buy') {
    return { apiId: 'ust20000', params: { stex_tp: ex, stk_cd: stk, ord_qty: qty, ord_uv: price, trde_tp: code } };
  }
  return {
    apiId: 'ust20001',
    params: { stk_cd: stk, stex_tp: ex, ord_qty: qty, ord_uv: price, stop_pric: o.stopPrice ? decimalPrice(o.stopPrice, 'trigger-price') : '', trde_tp: code },
  };
}

export function buildUsModify(o: { symbol: string; exchange: string; orderId: string; price?: string; stopPrice?: string }): BuiltRequest {
  if (o.price === undefined && o.stopPrice === undefined) throw new ActionableError('modify needs --price and/or --trigger-price');
  return {
    apiId: 'ust20002',
    params: {
      orig_ord_no: orderNumber(o.orderId),
      stex_tp: normalizeUsExchange(o.exchange),
      stk_cd: usSymbol(o.symbol),
      mdfy_uv: o.price !== undefined ? decimalPrice(o.price, 'price') : '',
      stop_pric: o.stopPrice !== undefined ? decimalPrice(o.stopPrice, 'trigger-price') : '',
    },
  };
}

export function buildUsCancel(o: { symbol: string; exchange: string; orderId: string }): BuiltRequest {
  return { apiId: 'ust20003', params: { orig_ord_no: orderNumber(o.orderId), stex_tp: normalizeUsExchange(o.exchange), stk_cd: usSymbol(o.symbol) } };
}

// ─── reservation orders (예약주문, kt03311-kt03321) ──────────────────

export interface ReserveOrderInput {
  side: 'buy' | 'sell';
  symbol: string;
  qty: string;
  /** KRW, whole won. Required for limit / conditional, rejected for market. */
  price?: string;
  /** limit (00) | market (03) | conditional (05), or the code. Default: limit with a price, market without. */
  type?: string;
  /** once (1, default) | period-remaining (2) | period-fixed (3), or the code. Period reservations are limit-only. */
  kind?: string;
  /** First / last order date (YYYYMMDD) of a period reservation, at most 30 calendar days apart. */
  start?: string;
  end?: string;
  /** KRX (default) | NXT. */
  exchange?: string;
  /** 신용/대출 reservation (kt03315 / kt03316). */
  credit?: boolean;
  /** buy: 03 자기융자매수 (default) | 77 대주상환; sell: 33 자기융자상환 (default) | 88 대출매도상환. */
  creditDealType?: string;
  /** 대출일 YYYYMMDD — required for credit sells and for 77. */
  loanDate?: string;
}

function codeFrom(map: Record<string, string>, value: string | undefined, fallback: string, name: string): string {
  const v = (value ?? fallback).trim().toLowerCase();
  if (map[v]) return map[v];
  if (Object.values(map).includes(v)) return v;
  throw new ActionableError(`Invalid ${name} "${value}"`, `use ${Object.keys(map).join(', ')} (or ${Object.values(map).join(', ')})`);
}

/** Reservation orders route to KRX or NXT only (dmst_stex_tp "KRX,NXT"). */
function reserveExchange(explicit: string | undefined, fromSymbol: OrderExchange | undefined, symbol: string): 'KRX' | 'NXT' {
  const ex = resolveExchange(explicit, fromSymbol, symbol);
  if (ex === 'SOR') throw new ActionableError('reservation orders support KRX or NXT only (no SOR)');
  return ex;
}

function checkPeriod(start: string | undefined, end: string | undefined): { strt: string; end: string } {
  if (!start || !end) throw new ActionableError('period reservations need --start and --end (YYYYMMDD)');
  const s = yyyymmdd(start, 'start');
  const e = yyyymmdd(end, 'end');
  const days = (Date.UTC(+e.slice(0, 4), +e.slice(4, 6) - 1, +e.slice(6)) - Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6))) / 86_400_000;
  if (days < 0) throw new ActionableError('--end must not be before --start');
  if (days > 30) throw new ActionableError('a reservation period is at most 30 calendar days (docs: 예약주문가능기간 최대 30일)');
  return { strt: s, end: e };
}

/** kt03311 / kt03312 (cash) or kt03315 / kt03316 (신용/대출). Field order follows the docs. */
export function buildReserveOrder(o: ReserveOrderInput): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  const exchange = reserveExchange(o.exchange, parsed.exchange, o.symbol);
  const trdeTp = codeFrom(RESERVE_ORDER_TYPES, o.type, o.price !== undefined ? 'limit' : 'market', 'reservation order type');
  const kind = codeFrom(RESERVE_KINDS, o.kind, 'once', 'reservation kind');
  const qty = wholeQty(o.qty, 'qty');
  let ordUv = '';
  if (trdeTp === '03') {
    if (o.price !== undefined) throw new ActionableError('market reservations take no price (drop --price)');
  } else {
    if (o.price === undefined) throw new ActionableError('limit / conditional reservations require --price');
    ordUv = wonPrice(o.price, 'price');
  }
  let strt = '';
  let end = '';
  if (kind !== '1') {
    if (trdeTp !== '00') throw new ActionableError('period reservations are limit orders only (docs: 기간예약주문은 지정가만 가능)');
    ({ strt, end } = checkPeriod(o.start, o.end));
  } else if (o.start || o.end) {
    throw new ActionableError('--start / --end only apply to period reservations (--kind period-remaining | period-fixed)');
  }
  const params: Record<string, string> = { rsrv_ord_tp: kind, trde_tp: trdeTp };
  if (o.credit) {
    const allowed: readonly string[] = RESERVE_CREDIT_TYPES[o.side];
    const deal = o.creditDealType ?? allowed[0];
    if (!allowed.includes(deal)) throw new ActionableError(`credit ${o.side} reservations take --credit-deal ${allowed.join(' | ')}`);
    const needsLoan = o.side === 'sell' || deal === '77';
    if (needsLoan && !o.loanDate) throw new ActionableError(`credit deal ${deal} requires --loan-date YYYYMMDD (대출일, see the balance)`);
    params.crd_deal_tp = deal;
    params.crd_loan_dt = o.loanDate ? yyyymmdd(o.loanDate, 'loan-date') : '';
  } else if (o.creditDealType || o.loanDate) {
    throw new ActionableError('--credit-deal / --loan-date only apply with --credit');
  }
  Object.assign(params, { stk_cd: parsed.code, ord_qty: qty, ord_uv: ordUv, strt_dt: strt, end_dt: end, dmst_stex_tp: exchange });
  const apiId = o.credit ? (o.side === 'buy' ? 'kt03315' : 'kt03316') : o.side === 'buy' ? 'kt03311' : 'kt03312';
  return { apiId, params };
}

/** Registration of an existing reservation (kt03318 result_list: rgst_dt / rgst_seq / rsrv_ord_tp). */
export interface ReserveRef {
  /** 등록일자 YYYYMMDD. */
  registeredDate: string;
  /** 등록일련번호. */
  seq: string;
  /** 예약주문구분 of the original reservation: once | period-remaining | period-fixed (or 1/2/3). */
  kind: string;
}

function reserveSeq(value: string): string {
  const v = String(value ?? '').trim();
  if (!/^\d{1,7}$/.test(v)) throw new ActionableError(`Invalid registration sequence "${value}"`, 'use rgst_seq from `kiwoom reserve list`');
  return v;
}

/** kt03313 예약주문 취소: ord_dt (the order's send date), rgst_dt, rgst_seq, rsrv_ord_tp. */
export function buildReserveCancel(o: ReserveRef & { orderDate: string }): BuiltRequest {
  return {
    apiId: 'kt03313',
    params: {
      ord_dt: yyyymmdd(o.orderDate, 'order-date'),
      rgst_dt: yyyymmdd(o.registeredDate, 'registered'),
      rgst_seq: reserveSeq(o.seq),
      rsrv_ord_tp: codeFrom(RESERVE_KINDS, o.kind, 'once', 'reservation kind'),
    },
  };
}

/** kt03320 예약주문 단가 정정 (limit / conditional reservations only). */
export function buildReserveModifyPrice(o: ReserveRef & { symbol: string; price: string; type?: string; exchange?: string }): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  const trdeTp = codeFrom(RESERVE_ORDER_TYPES, o.type, 'limit', 'reservation order type');
  if (trdeTp === '03') throw new ActionableError('market reservations have no price to modify (docs: 시장가 예약주문은 단가정정 불가)');
  return {
    apiId: 'kt03320',
    params: {
      rgst_dt: yyyymmdd(o.registeredDate, 'registered'),
      rgst_seq: reserveSeq(o.seq),
      trde_tp: trdeTp,
      stk_cd: parsed.code,
      ord_uv: wonPrice(o.price, 'price'),
      orig_rsrv_ord_tp: codeFrom(RESERVE_KINDS, o.kind, 'once', 'reservation kind'),
      dmst_stex_tp: reserveExchange(o.exchange, parsed.exchange, o.symbol),
    },
  };
}

/** kt03321 기간예약주문 종료일자 정정 (period reservations only; start date cannot change). */
export function buildReserveModifyEnd(o: ReserveRef & { symbol: string; start: string; end: string; exchange?: string }): BuiltRequest {
  const parsed = parseStockSymbol(o.symbol);
  const kind = codeFrom(RESERVE_KINDS, o.kind, 'period-remaining', 'reservation kind');
  if (kind === '1') throw new ActionableError('only period reservations have an end date (docs: 일반예약주문은 기간정정 불가)');
  const { strt, end } = checkPeriod(o.start, o.end);
  return {
    apiId: 'kt03321',
    params: {
      rgst_dt: yyyymmdd(o.registeredDate, 'registered'),
      rgst_seq: reserveSeq(o.seq),
      trde_tp: '00',
      stk_cd: parsed.code,
      strt_dt: strt,
      end_dt: end,
      orig_rsrv_ord_tp: kind,
      dmst_stex_tp: reserveExchange(o.exchange, parsed.exchange, o.symbol),
    },
  };
}

// ─── fractional shares (소수점, kt14401-kt14403) ──────────────────────

/** kt14401: buy by amount — whole KRW in 1,000-won steps, at least 1,000 (docs: 1,000원 단위 금액 주문). */
export function buildFractionalBuy(o: { symbol: string; amount: string }): BuiltRequest {
  const amt = wonPrice(o.amount, 'amount');
  if (new Decimal(amt).lt(1000) || !new Decimal(amt).mod(1000).isZero()) {
    throw new ActionableError(`fractional buys are in 1,000-won steps (min 1,000), got ${amt}`);
  }
  return { apiId: 'kt14401', params: { stk_cd: parseStockSymbol(o.symbol).code, ord_amt: amt } };
}

/** kt14402: sell by quantity — 0.001-share steps, at least 0.001 (docs: 0.001주 단위 수량 주문). */
export function buildFractionalSell(o: { symbol: string; qty: string }): BuiltRequest {
  const v = String(o.qty ?? '').trim();
  if (!/^\d+(\.\d{1,3})?$/.test(v) || new Decimal(v).lt('0.001')) {
    throw new ActionableError(`fractional sells are in 0.001-share steps (min 0.001), got "${o.qty}"`);
  }
  return { apiId: 'kt14402', params: { stk_cd: parseStockSymbol(o.symbol).code, ord_qty: v } };
}

/** kt14403: cancel a pending fractional order (ord_exct_dt + ord_rqst_no from the order reply / kt14405). */
export function buildFractionalCancel(o: { symbol: string; requestNo: string; executionDate: string }): BuiltRequest {
  const no = String(o.requestNo ?? '').trim();
  if (!/^\d{1,9}$/.test(no)) throw new ActionableError(`Invalid order request number "${o.requestNo}"`, 'use ord_rqst_no from the order reply or `kiwoom frac orders`');
  return { apiId: 'kt14403', params: { ord_exct_dt: yyyymmdd(o.executionDate, 'execution-date'), ord_rqst_no: no, stk_cd: parseStockSymbol(o.symbol).code } };
}

// ─── US reservation orders (ust21200 / ust21201 / ust21203) ──────────

export interface UsReserveOrderInput extends UsOrderInput {
  /** once (1, default) | period-remaining (2) | period-fixed (3), or the code. */
  kind?: string;
  start?: string;
  end?: string;
}

/** ust21200 / ust21201: same trde_tp / price / stop rules as ust20000 / ust20001, plus the reservation kind. */
export function buildUsReserveOrder(o: UsReserveOrderInput): BuiltRequest {
  const base = buildUsOrder(o).params;
  const kind = codeFrom(RESERVE_KINDS, o.kind, 'once', 'reservation kind');
  let strt = '';
  let end = '';
  if (kind !== '1') ({ strt, end } = checkPeriod(o.start, o.end));
  else if (o.start || o.end) throw new ActionableError('--start / --end only apply to period reservations (--kind period-remaining | period-fixed)');
  const head = { rsrv_ord_tp: kind, rsrv_strt_dt: strt, rsrv_end_dt: end, stex_tp: base.stex_tp, stk_cd: base.stk_cd, ord_qty: base.ord_qty, ord_uv: base.ord_uv };
  if (o.side === 'buy') return { apiId: 'ust21200', params: { ...head, trde_tp: base.trde_tp } };
  return { apiId: 'ust21201', params: { ...head, stop_pric: base.stop_pric, trde_tp: base.trde_tp } };
}

/** ust21203: cancel a US reservation (rsrv_dt + rsrv_ord_no from the reservation reply / ust21205). */
export function buildUsReserveCancel(o: { symbol: string; exchange: string; reservationNo: string; date: string }): BuiltRequest {
  const no = String(o.reservationNo ?? '').trim();
  if (!/^\d{1,12}$/.test(no)) throw new ActionableError(`Invalid reservation number "${o.reservationNo}"`, 'use rsrv_ord_no from the reservation reply or `kiwoom us reserve list`');
  return { apiId: 'ust21203', params: { rsrv_dt: yyyymmdd(o.date, 'date'), rsrv_ord_no: no, stex_tp: normalizeUsExchange(o.exchange), stk_cd: usSymbol(o.symbol) } };
}

// ─── charts ──────────────────────────────────────────────────────────

export type CandleKind = 'tick' | 'minute' | 'day' | 'week' | 'month' | 'year' | 'quarter';

/** `1t 3t 5t 10t 30t` ticks, `1m 3m 5m 10m 15m 30m 45m 60m` minutes, `1d 1w 1M 1y` (US also `1Q`). */
export function parseCandleInterval(value: string): { kind: CandleKind; scope?: string } {
  const v = value.trim();
  const tick = /^(\d+)t$/.exec(v);
  if (tick) return { kind: 'tick', scope: tick[1] };
  const min = /^(\d+)m$/.exec(v);
  if (min) return { kind: 'minute', scope: min[1] };
  const fixed: Record<string, CandleKind> = { '1d': 'day', '1w': 'week', '1M': 'month', '1y': 'year', '1Q': 'quarter' };
  if (fixed[v]) return { kind: fixed[v] };
  throw new ActionableError(`Invalid interval "${value}"`, 'use 1t,3t,5t,10t,30t · 1m,3m,5m,10m,15m,30m,45m,60m · 1d · 1w · 1M · 1y');
}

const TICK_SCOPES = ['1', '3', '5', '10', '30'];
const MINUTE_SCOPES = ['1', '3', '5', '10', '15', '30', '45', '60'];
/** usa06010 / usa06011 tic_scope (documented lists differ from the domestic ones). */
const US_TICK_SCOPES = ['1', '3', '5', '10', '20', '30', '60', '120'];
const US_MINUTE_SCOPES = ['1', '3', '5', '10', '15', '30', '40', '60', '120'];

export interface CandleRequest extends BuiltRequest {
  /** Response list key holding the candles. */
  listKey: string;
  /** Row field holding the bar time (YYYYMMDDHHmmss for intraday, YYYYMMDD otherwise). */
  timeKey: 'cntr_tm' | 'dt';
}

/**
 * Stock chart TR for an interval: ka10079/80/81/82/83/94, or with `regular` the 정규장-only variants
 * ka11079/80/81/82/83/94 (same request and row fields, rows under `result_list`). `baseDate` defaults to today
 * (KST) where the TR requires it.
 */
export function buildCandleRequest(o: { symbol: string; interval: string; baseDate?: string; adjusted?: boolean; exchange?: string; regular?: boolean }): CandleRequest {
  const { kind, scope } = parseCandleInterval(o.interval);
  const stk = quoteCode(o.symbol, o.exchange);
  const upd = o.adjusted === false ? '0' : '1';
  const base = o.baseDate ? yyyymmdd(o.baseDate, 'date') : undefined;
  const pick = (all: string, allList: string, reg: string) => (o.regular ? { apiId: reg, listKey: 'result_list' } : { apiId: all, listKey: allList });
  switch (kind) {
    case 'tick':
      checkScope(scope!, TICK_SCOPES, 'tick');
      return { ...pick('ka10079', 'stk_tic_chart_qry', 'ka11079'), params: { stk_cd: stk, tic_scope: scope!, upd_stkpc_tp: upd }, timeKey: 'cntr_tm' };
    case 'minute': {
      checkScope(scope!, MINUTE_SCOPES, 'minute');
      const params: Record<string, string> = { stk_cd: stk, tic_scope: scope!, upd_stkpc_tp: upd };
      if (base) params.base_dt = base;
      return { ...pick('ka10080', 'stk_min_pole_chart_qry', 'ka11080'), params, timeKey: 'cntr_tm' };
    }
    case 'quarter':
      throw new ActionableError('quarterly candles exist for US stocks only (us candles -i 1Q)');
    default: {
      const map = {
        day: ['ka10081', 'stk_dt_pole_chart_qry', 'ka11081'],
        week: ['ka10082', 'stk_stk_pole_chart_qry', 'ka11082'],
        month: ['ka10083', 'stk_mth_pole_chart_qry', 'ka11083'],
        year: ['ka10094', 'stk_yr_pole_chart_qry', 'ka11094'],
      } as const;
      const [all, allList, reg] = map[kind];
      return { ...pick(all, allList, reg), params: { stk_cd: stk, base_dt: base ?? todayKst(), upd_stkpc_tp: upd }, timeKey: 'dt' };
    }
  }
}

/** Sector (업종) chart TR (ka20004/05/06/07/08/19). Index values are ×100 integers. */
export function buildSectorCandleRequest(o: { sector: string; interval: string; baseDate?: string }): CandleRequest {
  const { kind, scope } = parseCandleInterval(o.interval);
  const inds = o.sector.trim();
  if (!/^\d{3}$/.test(inds)) throw new ActionableError(`Invalid sector code "${o.sector}"`, 'e.g. 001 (KOSPI), 101 (KOSDAQ), 201 (KOSPI200); list with `sector codes`');
  const base = o.baseDate ? yyyymmdd(o.baseDate, 'date') : undefined;
  switch (kind) {
    case 'tick':
      checkScope(scope!, TICK_SCOPES, 'tick');
      return { apiId: 'ka20004', params: { inds_cd: inds, tic_scope: scope! }, listKey: 'inds_tic_chart_qry', timeKey: 'cntr_tm' };
    case 'minute': {
      checkScope(scope!, MINUTE_SCOPES, 'minute');
      const params: Record<string, string> = { inds_cd: inds, tic_scope: scope! };
      if (base) params.base_dt = base;
      return { apiId: 'ka20005', params, listKey: 'inds_min_pole_qry', timeKey: 'cntr_tm' };
    }
    case 'quarter':
      throw new ActionableError('quarterly candles exist for US stocks only');
    default: {
      const map = {
        day: ['ka20006', 'inds_dt_pole_qry'],
        week: ['ka20007', 'inds_stk_pole_qry'],
        month: ['ka20008', 'inds_mth_pole_qry'],
        year: ['ka20019', 'inds_yr_pole_qry'],
      } as const;
      const [apiId, listKey] = map[kind];
      return { apiId, params: { inds_cd: inds, base_dt: base ?? todayKst() }, listKey, timeKey: 'dt' };
    }
  }
}

/** US chart TR (usa06010…usa06016). Rows are in `result_list`. */
export function buildUsCandleRequest(o: {
  symbol: string;
  exchange: string;
  interval: string;
  startDate?: string;
  adjusted?: boolean;
  krw?: boolean;
}): CandleRequest {
  const { kind, scope } = parseCandleInterval(o.interval);
  const base = { stex_tp: normalizeUsExchange(o.exchange), stk_cd: usSymbol(o.symbol) };
  const upd = o.adjusted === false ? '0' : '1';
  const exrt = o.krw ? '1' : '0';
  const strt = o.startDate ? yyyymmdd(o.startDate, 'date') : undefined;
  const withDate = (p: Record<string, string>) => (strt ? { ...base, strt_dt: strt, ...p } : { ...base, ...p });
  switch (kind) {
    case 'tick':
      checkScope(scope!, US_TICK_SCOPES, 'US tick');
      return { apiId: 'usa06010', params: { ...base, tic_scope: scope!, upd_stkpc_tp: upd, exrt_appl_tp: exrt }, listKey: 'result_list', timeKey: 'cntr_tm' };
    case 'minute':
      checkScope(scope!, US_MINUTE_SCOPES, 'US minute');
      return { apiId: 'usa06011', params: withDate({ tic_scope: scope!, upd_stkpc_tp: upd, exrt_appl_tp: exrt }), listKey: 'result_list', timeKey: 'cntr_tm' };
    default: {
      const ids = { day: 'usa06012', week: 'usa06013', month: 'usa06014', year: 'usa06015', quarter: 'usa06016' } as const;
      return { apiId: ids[kind], params: withDate({ upd_stkpc_tp: upd, exrt_appl_tp: exrt }), listKey: 'result_list', timeKey: 'dt' };
    }
  }
}

function checkScope(scope: string, allowed: string[], kind: string): void {
  if (!allowed.includes(scope)) throw new ActionableError(`${kind} scope must be one of ${allowed.join(', ')} (got ${scope})`);
}

// ─── response helpers ────────────────────────────────────────────────

/** "+0000070100" → "70100", "-196888" → "196888", "-0.24" → "0.24". Kiwoom signs prices with the change direction. */
export function unsigned(value: unknown): string {
  const s = String(value ?? '').trim().replace(/^[+-]/, '');
  if (s === '') return '';
  const [int, frac] = s.split('.');
  const i = int.replace(/^0+(?=\d)/, '');
  return frac !== undefined ? `${i || '0'}.${frac}` : i;
}

/** "+0000070100" → "70100", "-00000196888" → "-196888": keeps a minus, drops '+' and padding (for P&L, change, rates). */
export function signedNumber(value: unknown): string {
  const s = String(value ?? '').trim();
  const neg = s.startsWith('-');
  const u = unsigned(s);
  return neg && u !== '' && !/^0+(\.0+)?$/.test(u) ? `-${u}` : u;
}

export interface NormalizedCandle {
  /** YYYYMMDDHHmmss (intraday) or YYYYMMDD. */
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

/** Chart rows → OHLCV decimal strings, oldest first, de-duplicated by time. */
export function normalizeCandles(rows: Array<Record<string, unknown>>, timeKey: 'cntr_tm' | 'dt'): NormalizedCandle[] {
  const byTime = new Map<string, NormalizedCandle>();
  for (const r of rows) {
    const time = String(r[timeKey] ?? '').trim();
    if (!time) continue;
    byTime.set(time, {
      time,
      open: unsigned(r.open_pric),
      high: unsigned(r.high_pric),
      low: unsigned(r.low_pric),
      close: unsigned(r.cur_prc),
      volume: unsigned(r.trde_qty ?? r.acc_trde_qty),
    });
  }
  return [...byTime.values()].sort((a, b) => a.time.localeCompare(b.time));
}

/** ka10004 payload → 10-level ladder (asks high→low, then bids high→low) for display. */
export function orderbookLadder(p: Record<string, unknown>): Array<{ side: string; level: number; price: string; qty: string; change: string }> {
  const lvl = (side: 'sel' | 'buy', i: number) =>
    i === 1 ? { price: p[`${side}_fpr_bid`], qty: p[`${side}_fpr_req`], change: p[`${side}_1th_pre_req_pre`] } : { price: p[`${side}_${i}th_pre_bid`], qty: p[`${side}_${i}th_pre_req`], change: p[`${side}_${i}th_pre_req_pre`] };
  const rows: Array<{ side: string; level: number; price: string; qty: string; change: string }> = [];
  for (let i = 10; i >= 1; i--) {
    const l = lvl('sel', i);
    rows.push({ side: 'ask', level: i, price: unsigned(l.price), qty: unsigned(l.qty), change: signedNumber(l.change) });
  }
  for (let i = 1; i <= 10; i++) {
    const l = lvl('buy', i);
    rows.push({ side: 'bid', level: i, price: unsigned(l.price), qty: unsigned(l.qty), change: signedNumber(l.change) });
  }
  return rows.filter((r) => r.price !== '' && r.price !== '0');
}

function resolveExchange(explicit: string | undefined, fromSymbol: OrderExchange | undefined, symbol: string): OrderExchange {
  const ex = explicit ? normalizeOrderExchange(explicit) : (fromSymbol ?? 'KRX');
  if (explicit && fromSymbol && fromSymbol !== ex) throw new ActionableError(`symbol ${symbol} is a ${fromSymbol} code but --exchange ${ex} was given`);
  return ex;
}

function orderNumber(value: string): string {
  const v = String(value ?? '').trim();
  if (!/^\d{1,10}$/.test(v)) throw new ActionableError(`Invalid order number "${value}"`, 'use the ord_no returned when the order was placed (e.g. 0000123)');
  return v;
}
