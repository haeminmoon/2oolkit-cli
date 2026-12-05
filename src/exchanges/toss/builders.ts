import Decimal from 'decimal.js';
import { ActionableError } from '../../core/errors';
import {
  CLIENT_ORDER_ID_PATTERN,
  CONDITIONAL_ORDER_KINDS,
  HIGH_VALUE_ORDER_KRW,
  MAX_NUMERIC_LENGTH,
  MAX_ORDER_AMOUNT_KRW,
  ORDER_SIDES,
  ORDER_TYPES,
  SYMBOL_PATTERN,
  TIME_IN_FORCE,
  type TossConditionalOrderKind,
  type TossOrderSide,
  type TossOrderType,
  type TossTimeInForce,
} from './constants';
import type {
  TossConditionalOrderCreateRequest,
  TossConditionalOrderModifyRequest,
  TossConditionRequest,
  TossOrderCreateRequest,
  TossOrderModifyRequest,
} from './types';
import { isKrSymbol } from './util';

/**
 * Pure builders: CLI-style input → validated Toss request bodies. They enforce the documented rules locally so a
 * bad order fails before it reaches the server (and before the dry-run preview is printed). Values stay decimal
 * strings; comparisons use decimal.js.
 */

const DECIMAL_RE = /^\d+(\.\d+)?$/;
const INTEGER_RE = /^\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface TossOrderInput {
  symbol: string;
  side: string;
  type: string;
  /** Shares (integer; up to 6 decimals for US MARKET SELL). */
  qty?: string;
  /** Limit price. */
  price?: string;
  /** USD amount (US MARKET only). */
  amount?: string;
  tif?: string;
  clientOrderId?: string;
  confirmHighValue?: boolean;
}

/** POST /api/v1/orders body. */
export function buildTossOrder(o: TossOrderInput): TossOrderCreateRequest {
  const symbol = symbolOf(o.symbol);
  const side = enumOf(o.side, ORDER_SIDES, 'side');
  const orderType = enumOf(o.type, ORDER_TYPES, 'type');
  const kr = isKrSymbol(symbol);
  const hasQty = present(o.qty);
  const hasAmount = present(o.amount);
  if (hasQty === hasAmount) throw new ActionableError('pass exactly one of --qty or --amount');
  const clientOrderId = clientIdOf(o.clientOrderId);
  const extras = { ...(clientOrderId ? { clientOrderId } : {}), ...(o.confirmHighValue ? { confirmHighValueOrder: true } : {}) };

  if (hasAmount) {
    if (kr) throw new ActionableError('--amount (amount-based order) is for US stocks only');
    if (orderType !== 'MARKET') throw new ActionableError('--amount requires --type market');
    if (present(o.price)) throw new ActionableError('--price is not allowed with --amount');
    if (present(o.tif)) throw new ActionableError('--tif is not allowed with --amount');
    const orderAmount = positiveDecimal(o.amount!, '--amount');
    return { symbol, side, orderType: 'MARKET', orderAmount, ...extras };
  }

  const quantity = positiveDecimal(o.qty!, '--qty');
  if (!INTEGER_RE.test(quantity)) {
    if (kr || orderType !== 'MARKET' || side !== 'SELL') {
      throw new ActionableError('fractional --qty is only allowed for US market sell orders (use --amount for fractional buys)');
    }
    if (quantity.split('.')[1].length > 6) throw new ActionableError('fractional --qty supports at most 6 decimals');
  }

  let price: string | undefined;
  if (orderType === 'LIMIT') {
    if (!present(o.price)) throw new ActionableError('limit orders require --price');
    price = priceOf(o.price!, kr, '--price');
  } else if (present(o.price)) {
    throw new ActionableError('--price is not allowed for market orders');
  }

  let timeInForce: TossTimeInForce | undefined;
  if (present(o.tif)) {
    timeInForce = enumOf(o.tif!, TIME_IN_FORCE, 'tif');
    if (timeInForce === 'CLS' && (kr || orderType !== 'LIMIT')) throw new ActionableError('--tif cls is only for US limit orders');
    if (timeInForce === 'OPG' && !kr) throw new ActionableError('--tif opg is only for KR stocks');
  }

  if (kr && price !== undefined) checkKrNotional(new Decimal(quantity).mul(price), o.confirmHighValue);

  return { symbol, side, orderType, quantity, ...(price !== undefined ? { price } : {}), ...(timeInForce ? { timeInForce } : {}), ...extras };
}

export interface TossOrderModifyInput {
  type: string;
  qty?: string;
  price?: string;
  confirmHighValue?: boolean;
  /** Optional: enables the KR/US rules locally (KR requires --qty, US forbids it; KR prices are integers). */
  symbol?: string;
}

/**
 * POST /api/v1/orders/{orderId}/modify body. `type` is mandatory on purpose: defaulting to MARKET would turn a
 * price/quantity tweak of a resting limit order into an immediately executable market order.
 */
export function buildTossOrderModify(o: TossOrderModifyInput): TossOrderModifyRequest {
  const orderType = enumOf(o.type, ORDER_TYPES, 'type');
  const kr = present(o.symbol) ? isKrSymbol(symbolOf(o.symbol!)) : undefined;
  const body: TossOrderModifyRequest = { orderType };
  if (orderType === 'LIMIT') {
    if (!present(o.price)) throw new ActionableError('modifying to a limit order requires --price');
    body.price = priceOf(o.price!, kr === true, '--price');
  } else if (present(o.price)) {
    throw new ActionableError('--price is not allowed for market orders');
  }
  if (present(o.qty)) {
    if (kr === false) throw new ActionableError('US orders cannot change quantity (price only)');
    const q = positiveDecimal(o.qty!, '--qty');
    if (!INTEGER_RE.test(q)) throw new ActionableError('--qty must be a positive integer when modifying');
    body.quantity = q;
  } else if (kr === true) {
    throw new ActionableError('KR order modifications require --qty (변경할 수량, a positive integer)');
  }
  if (kr === true && body.price !== undefined && body.quantity !== undefined) {
    checkKrNotional(new Decimal(body.quantity).mul(body.price), o.confirmHighValue);
  }
  if (o.confirmHighValue) body.confirmHighValueOrder = true;
  return body;
}

export interface TossConditionLegInput {
  side?: string;
  triggerPrice?: string;
  price?: string;
}

export interface TossConditionalOrderInput {
  /** SINGLE | OCO | OTO */
  kind: string;
  /** LIMIT | MARKET (OCO/OTO: LIMIT only) */
  type: string;
  qty: string;
  /** YYYY-MM-DD, at most one year ahead. */
  expireDate: string;
  first: TossConditionLegInput;
  second?: TossConditionLegInput;
  confirmHighValue?: boolean;
}

/** POST /api/v1/conditional-orders body. */
export function buildTossConditionalOrder(
  o: TossConditionalOrderInput & { symbol: string; clientOrderId?: string },
): TossConditionalOrderCreateRequest {
  const symbol = symbolOf(o.symbol);
  const clientOrderId = clientIdOf(o.clientOrderId);
  const body = conditionalBody(o, isKrSymbol(symbol));
  return { symbol, ...body, ...(clientOrderId ? { clientOrderId } : {}) } as TossConditionalOrderCreateRequest;
}

/** POST /api/v1/conditional-orders/{id}/modify body (full replacement; no symbol). */
export function buildTossConditionalOrderModify(o: TossConditionalOrderInput & { symbol?: string }): TossConditionalOrderModifyRequest {
  const kr = present(o.symbol) ? isKrSymbol(symbolOf(o.symbol!)) : false;
  return conditionalBody(o, kr);
}

function conditionalBody(o: TossConditionalOrderInput, kr: boolean): TossConditionalOrderModifyRequest {
  const type = enumOf(o.kind, CONDITIONAL_ORDER_KINDS, 'kind');
  const orderType = enumOf(o.type, ORDER_TYPES, 'type');
  if (type !== 'SINGLE' && orderType !== 'LIMIT') throw new ActionableError(`${type} conditional orders support --type limit only`);
  const quantity = positiveDecimal(o.qty, '--qty');
  if (kr && !INTEGER_RE.test(quantity)) throw new ActionableError('--qty must be an integer for KR stocks');
  const expireDate = expireDateOf(o.expireDate);

  const [defFirst, defSecond] = defaultSides(type);
  const first = legOf(o.first, defFirst, orderType, kr, 'first');
  const hasSecond = !!o.second && (present(o.second.triggerPrice) || present(o.second.price) || present(o.second.side));
  let second: TossConditionRequest | undefined;
  if (type === 'SINGLE') {
    if (hasSecond) throw new ActionableError('SINGLE conditional orders take one condition (drop the --second-* flags)');
  } else {
    if (!hasSecond) throw new ActionableError(`${type} conditional orders need a second condition (--second-trigger-price, --second-price)`);
    second = legOf(o.second!, defSecond, orderType, kr, 'second');
    if (type === 'OCO') {
      if (first.orderSide !== 'SELL' || second.orderSide !== 'SELL') throw new ActionableError('OCO conditions are both SELL');
      if (!new Decimal(first.triggerPrice).gt(second.triggerPrice)) {
        throw new ActionableError('OCO needs first trigger price > current price > second trigger price');
      }
    }
    if (type === 'OTO' && (first.orderSide !== 'BUY' || second.orderSide !== 'SELL')) {
      throw new ActionableError('OTO is first BUY, then SELL');
    }
  }
  // overview.md error table: confirm-high-value-required / max-order-amount-exceeded also apply to LIMIT conditional orders.
  if (kr && orderType === 'LIMIT') {
    for (const leg of second ? [first, second] : [first]) checkKrNotional(new Decimal(quantity).mul(leg.orderPrice!), o.confirmHighValue);
  }
  return {
    type,
    quantity,
    orderType,
    expireDate,
    first,
    ...(second ? { second } : {}),
    ...(o.confirmHighValue ? { confirmHighValueOrder: true } : {}),
  };
}

function defaultSides(kind: TossConditionalOrderKind): [TossOrderSide | undefined, TossOrderSide | undefined] {
  if (kind === 'OCO') return ['SELL', 'SELL'];
  if (kind === 'OTO') return ['BUY', 'SELL'];
  return [undefined, undefined];
}

function legOf(
  leg: TossConditionLegInput,
  defaultSide: TossOrderSide | undefined,
  orderType: TossOrderType,
  kr: boolean,
  name: 'first' | 'second',
): TossConditionRequest {
  const flag = name === 'first' ? '' : 'second-';
  if (!present(leg.side) && !defaultSide) throw new ActionableError(`--${flag}side is required`);
  const orderSide = present(leg.side) ? enumOf(leg.side!, ORDER_SIDES, `${flag}side`) : defaultSide!;
  if (!present(leg.triggerPrice)) throw new ActionableError(`--${flag}trigger-price is required`);
  const triggerPrice = priceOf(leg.triggerPrice!, kr, `--${flag}trigger-price`);
  const out: TossConditionRequest = { orderSide, triggerPrice };
  if (orderType === 'LIMIT') {
    if (!present(leg.price)) throw new ActionableError(`limit conditional orders require --${flag}price (the order price)`);
    out.orderPrice = priceOf(leg.price!, kr, `--${flag}price`);
  } else if (present(leg.price)) {
    throw new ActionableError(`--${flag}price is not allowed for market conditional orders`);
  }
  return out;
}

// ─── field validators ───────────────────────────────────────────────────────

function present(v: string | undefined): boolean {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

function symbolOf(v: string): string {
  const s = String(v ?? '').trim();
  if (!SYMBOL_PATTERN.test(s)) throw new ActionableError(`invalid symbol "${v}" (KR: 6-char code like 005930, US: ticker like AAPL)`);
  return s;
}

function enumOf<T extends string>(v: string, allowed: readonly T[], name: string): T {
  const up = String(v ?? '').trim().toUpperCase();
  const hit = allowed.find((a) => a === up);
  if (!hit) throw new ActionableError(`${name} must be one of: ${allowed.map((a) => a.toLowerCase()).join(', ')}`);
  return hit;
}

function positiveDecimal(v: string, name: string): string {
  const s = String(v).trim();
  if (!DECIMAL_RE.test(s) || new Decimal(s).lte(0)) throw new ActionableError(`${name} must be a positive decimal, got "${v}"`);
  if (s.length > MAX_NUMERIC_LENGTH) throw new ActionableError(`${name} exceeds ${MAX_NUMERIC_LENGTH} characters`);
  return s;
}

/** KR: integer KRW. US: ≥ $1 → ≤ 2 decimals, < $1 → ≤ 4 decimals (the server would silently truncate the rest). */
function priceOf(v: string, kr: boolean, name: string): string {
  const s = positiveDecimal(v, name);
  const decimals = s.includes('.') ? s.split('.')[1].length : 0;
  if (kr) {
    if (decimals > 0) throw new ActionableError(`${name} must be an integer (KRW) for KR stocks`);
  } else {
    const max = new Decimal(s).lt(1) ? 4 : 2;
    if (decimals > max) throw new ActionableError(`${name} allows at most ${max} decimals for this US price (extra digits would be truncated)`);
  }
  return s;
}

function clientIdOf(v: string | undefined): string | undefined {
  if (!present(v)) return undefined;
  if (!CLIENT_ORDER_ID_PATTERN.test(v!)) throw new ActionableError('--client-id must be 1-36 characters of [A-Za-z0-9_-]');
  return v;
}

function expireDateOf(v: string): string {
  const s = String(v ?? '').trim();
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new ActionableError(`--expire must be YYYY-MM-DD, got "${v}"`);
  return s;
}

function checkKrNotional(notional: Decimal, confirmed: boolean | undefined): void {
  if (notional.gt(MAX_ORDER_AMOUNT_KRW)) {
    throw new ActionableError(`order value ${notional.toFixed()} KRW exceeds the 3,000,000,000 KRW maximum`);
  }
  if (notional.gte(HIGH_VALUE_ORDER_KRW) && !confirmed) {
    throw new ActionableError(`order value ${notional.toFixed()} KRW is ≥ 100,000,000 KRW`, 'add --confirm-high-value');
  }
}
