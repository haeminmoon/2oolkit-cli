import { randomUUID } from 'crypto';
import Decimal from 'decimal.js';
import {
  QFEX_CANCEL_ID_TYPES,
  QFEX_CLIENT_ID_MAX,
  QFEX_ORDER_TYPES,
  QFEX_SIDES,
  QFEX_STOP_ORDER_TYPES,
  QFEX_TIME_IN_FORCE,
} from './constants';
import { QfexValidationError } from './errors';
import type {
  Decimalish,
  QfexAddOrderParams,
  QfexCancelOrderParams,
  QfexFill,
  QfexModifyOrderParams,
  QfexModifyStopOrderParams,
  QfexRefdataSymbol,
  QfexStopOrderParams,
  QfexTwapParams,
} from './types';
import { num, WireNumber } from './wire';

/**
 * Pure builders: camelCase request → native trade-WebSocket `params`, validated locally.
 * Numeric fields are WireNumber so decimal strings reach the wire verbatim (see wire.ts).
 *
 * Wire facts (docs + production measurements):
 *   - `price` is required on add_order even for MARKET, where it must be exactly 0 (omitting it → InvalidJSONFormat).
 *   - MARKET: IOC or FOK. ALO: GTC only. Stop orders ignore TIF but the field is still required (legacy) → GTC.
 *   - Booleans must be JSON true/false (0/1 → InvalidJSONFormat).
 *   - client_order_id: 1–36 chars. We always send one so the response can be correlated.
 *   - modify_order requires side/order_type/reduce_only/quantity/price, all matching the resting order except qty/price.
 */

export type WireParams = Record<string, string | number | boolean | WireNumber | undefined>;

const POSITIVE_DECIMAL = /^\d+(\.\d+)?$/;

function positive(value: Decimalish | undefined, name: string): WireNumber {
  const s = value === undefined ? '' : String(value).trim();
  if (!POSITIVE_DECIMAL.test(s) || new Decimal(s).lte(0)) throw new QfexValidationError(`${name} must be a positive decimal, got "${value ?? ''}"`);
  return num(s);
}

/** Attached TP/SL price: the docs say "use 0 when unused", so 0 is allowed here (negative / non-numeric are not). */
function stopPrice(value: Decimalish, name: string): WireNumber {
  const s = String(value).trim();
  if (!POSITIVE_DECIMAL.test(s)) throw new QfexValidationError(`${name} must be a non-negative decimal (0 = none), got "${value}"`);
  return num(s);
}

function oneOfValue<T extends string>(value: string, allowed: readonly T[], name: string): T {
  if (!allowed.includes(value as T)) throw new QfexValidationError(`${name} must be one of ${allowed.join(', ')}, got "${value}"`);
  return value as T;
}

export function newClientId(): string {
  return randomUUID();
}

function clientId(value: string | undefined, name = 'client_order_id'): string {
  const id = value ?? newClientId();
  if (id.length < 1 || id.length > QFEX_CLIENT_ID_MAX) throw new QfexValidationError(`${name} must be 1-${QFEX_CLIENT_ID_MAX} characters, got ${id.length}`);
  return id;
}

function requireSymbol(symbol: string): string {
  if (!symbol || !symbol.trim()) throw new QfexValidationError('symbol is required (e.g. AAPL-USD)');
  return symbol.trim();
}

/** `add_order` params for LIMIT / MARKET / ALO (and TAKE_PROFIT / STOP_LOSS; prefer buildStopOrderParams). */
export function buildAddOrderParams(req: QfexAddOrderParams): WireParams {
  const symbol = requireSymbol(req.symbol);
  const side = oneOfValue(req.side, QFEX_SIDES, 'side');
  const orderType = oneOfValue(req.orderType, QFEX_ORDER_TYPES, 'order_type');
  const tif = oneOfValue(req.timeInForce, QFEX_TIME_IN_FORCE, 'time_in_force');
  const quantity = positive(req.quantity, 'quantity');
  const isStop = orderType === 'TAKE_PROFIT' || orderType === 'STOP_LOSS';

  let price: WireNumber;
  if (orderType === 'MARKET') {
    if (tif === 'GTC') throw new QfexValidationError('MARKET orders must be IOC or FOK');
    if (req.price !== undefined && req.price !== '' && !new Decimal(String(req.price)).isZero()) {
      throw new QfexValidationError('MARKET orders must not carry a price (the API requires price 0)');
    }
    price = num('0');
  } else {
    price = positive(req.price, isStop ? 'trigger price' : `${orderType} price`);
    if (orderType === 'ALO' && tif !== 'GTC') throw new QfexValidationError('ALO (post-only) orders must be GTC');
  }
  if (req.dark && isStop) throw new QfexValidationError('dark (private) is not supported for stop orders');
  if (isStop && (req.takeProfit !== undefined || req.stopLoss !== undefined)) {
    throw new QfexValidationError('attached take-profit/stop-loss is not supported on stop orders');
  }

  const params: WireParams = {
    symbol,
    side,
    order_type: orderType,
    order_time_in_force: tif,
    quantity,
    price,
    reduce_only: req.reduceOnly === true,
    take_profit: req.takeProfit !== undefined ? stopPrice(req.takeProfit, 'take_profit') : undefined,
    stop_loss: req.stopLoss !== undefined ? stopPrice(req.stopLoss, 'stop_loss') : undefined,
    client_order_id: clientId(req.clientOrderId),
  };
  if (req.dark) params.dark = true;
  return params;
}

/** Standalone TAKE_PROFIT / STOP_LOSS stop order (`add_order`); triggers a STOP_MARKET order. */
export function buildStopOrderParams(req: QfexStopOrderParams): WireParams {
  const params = buildAddOrderParams({
    symbol: req.symbol,
    side: req.side,
    orderType: oneOfValue(req.stopType, QFEX_STOP_ORDER_TYPES, 'stop type'),
    timeInForce: 'GTC',
    quantity: req.quantity,
    price: req.triggerPrice,
    clientOrderId: req.clientOrderId,
  });
  // Stop orders do not document reduce_only; keep the payload to the documented fields.
  delete params.reduce_only;
  return params;
}

export function buildModifyOrderParams(req: QfexModifyOrderParams): WireParams {
  if (!req.orderId) throw new QfexValidationError('order_id is required');
  if (typeof req.reduceOnly !== 'boolean') throw new QfexValidationError('reduce_only is required and must match the resting order');
  for (const [name, v] of [
    ['previous_order_margin', req.previousOrderMargin],
    ['previous_account_order_margin', req.previousAccountOrderMargin],
  ] as const) {
    if (v !== undefined && !Number.isSafeInteger(v)) throw new QfexValidationError(`${name} must be an integer`);
  }
  return {
    order_id: req.orderId,
    symbol: requireSymbol(req.symbol),
    side: oneOfValue(req.side, QFEX_SIDES, 'side'),
    order_type: oneOfValue(req.orderType, ['LIMIT', 'MARKET', 'ALO'] as const, 'order_type'),
    reduce_only: req.reduceOnly,
    quantity: positive(req.quantity, 'quantity'),
    price: positive(req.price, 'price'),
    take_profit: req.takeProfit !== undefined ? stopPrice(req.takeProfit, 'take_profit') : undefined,
    stop_loss: req.stopLoss !== undefined ? stopPrice(req.stopLoss, 'stop_loss') : undefined,
    previous_request_id: req.previousRequestId ?? undefined,
    previous_order_margin: req.previousOrderMargin,
    previous_account_order_margin: req.previousAccountOrderMargin,
  };
}

export function buildModifyStopOrderParams(req: QfexModifyStopOrderParams): WireParams {
  if (!req.stopOrderId) throw new QfexValidationError('stop_order_id is required');
  return {
    stop_order_id: req.stopOrderId,
    symbol: requireSymbol(req.symbol),
    side: oneOfValue(req.side, QFEX_SIDES, 'side'),
    order_type: oneOfValue(req.stopType, QFEX_STOP_ORDER_TYPES, 'stop type'),
    quantity: positive(req.quantity, 'quantity'),
    price: positive(req.triggerPrice, 'trigger price'),
  };
}

/** All four cancel modes put the identifier in `order_id`; `cancel_order_id_type` says how to read it. */
export function buildCancelOrderParams(req: QfexCancelOrderParams): WireParams {
  if (!req.id) throw new QfexValidationError('an order id is required');
  return {
    order_id: req.id,
    symbol: requireSymbol(req.symbol),
    cancel_order_id_type: oneOfValue(req.idType ?? 'order_id', QFEX_CANCEL_ID_TYPES, 'cancel_order_id_type'),
  };
}

export function buildTwapParams(req: QfexTwapParams): WireParams {
  if (!Number.isInteger(req.numOrders) || req.numOrders < 2) throw new QfexValidationError('num_orders must be an integer >= 2');
  if (!Number.isInteger(req.orderIntervalSecs) || req.orderIntervalSecs < 30) {
    throw new QfexValidationError('order_interval_secs must be an integer >= 30');
  }
  if (req.startTime !== undefined && !Number.isFinite(req.startTime)) throw new QfexValidationError('start_time must be unix seconds');
  return {
    symbol: requireSymbol(req.symbol),
    side: oneOfValue(req.side, QFEX_SIDES, 'side'),
    total_quantity: positive(req.totalQuantity, 'total_quantity'),
    num_orders: req.numOrders,
    order_interval_secs: req.orderIntervalSecs,
    reduce_only: req.reduceOnly === true,
    client_twap_id: clientId(req.clientTwapId, 'client_twap_id'),
    start_time: req.startTime,
    worst_price: req.worstPrice !== undefined ? positive(req.worstPrice, 'worst_price') : undefined,
  };
}

export function buildLeverageParams(symbol: string, leverage: Decimalish): WireParams {
  const lev = positive(leverage, 'leverage');
  if (new Decimal(lev.value).lt(1)) throw new QfexValidationError('leverage must be >= 1');
  return { symbol: requireSymbol(symbol), leverage: lev };
}

// ─── Precision helpers (decimal.js, string in → string out) ─────────────────────────

export type RoundMode = 'round' | 'floor' | 'ceil';

/** Round a price to the symbol's tick size. */
export function roundToTick(price: Decimalish, tickSize: Decimalish, mode: RoundMode = 'round'): string {
  const rounding = mode === 'floor' ? Decimal.ROUND_FLOOR : mode === 'ceil' ? Decimal.ROUND_CEIL : Decimal.ROUND_HALF_UP;
  const tick = new Decimal(String(tickSize));
  return new Decimal(String(price)).div(tick).toDecimalPlaces(0, rounding).times(tick).toFixed();
}

/** Floor a quantity to the lot size (the server rejects non-multiples with INVALID_TICK_SIZE_PRECISION_QUANTITY). */
export function floorToLot(quantity: Decimalish, lotSize: Decimalish): string {
  const lot = new Decimal(String(lotSize));
  return new Decimal(String(quantity)).div(lot).toDecimalPlaces(0, Decimal.ROUND_DOWN).times(lot).toFixed();
}

/** Decimal places implied by a tick/lot size ("0.001" → 3). */
export function decimalsOf(step: Decimalish): number {
  return new Decimal(String(step)).decimalPlaces();
}

export interface OrderCheck {
  errors: string[];
  warnings: string[];
}

/**
 * Check an order against refdata before sending: lot/tick multiples, min/max quantity, listed order type, symbol status,
 * and the live price band (a warning — bands move and are re-checked by the engine).
 */
export function checkOrderAgainstMarket(
  market: QfexRefdataSymbol,
  order: { orderType: string; side?: string; quantity: Decimalish; price?: Decimalish },
): OrderCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const isStop = order.orderType === 'TAKE_PROFIT' || order.orderType === 'STOP_LOSS';
  if (market.status && market.status !== 'ACTIVE') errors.push(`${market.symbol} is ${market.status}`);
  if (!isStop && market.order_types?.length && !market.order_types.includes(order.orderType)) {
    errors.push(`${market.symbol} does not accept ${order.orderType} (allowed: ${market.order_types.join(', ')})`);
  }
  const qty = new Decimal(String(order.quantity));
  if (!qty.mod(market.lot_size).isZero()) errors.push(`quantity ${order.quantity} is not a multiple of lot size ${market.lot_size}`);
  if (!isStop) {
    if (qty.lt(market.min_quantity)) errors.push(`quantity ${order.quantity} is below min_quantity ${market.min_quantity}`);
    if (qty.gt(market.max_quantity)) errors.push(`quantity ${order.quantity} is above max_quantity ${market.max_quantity}`);
  }
  if (order.orderType !== 'MARKET' && order.price !== undefined) {
    const price = new Decimal(String(order.price));
    if (!price.mod(market.tick_size).isZero()) errors.push(`price ${order.price} is not a multiple of tick size ${market.tick_size}`);
    if (!isStop && market.min_price && market.max_price) {
      if (order.side === 'BUY' && price.gt(market.max_price)) warnings.push(`buy price ${order.price} is above the current band max ${market.max_price}`);
      if (order.side === 'SELL' && price.lt(market.min_price)) warnings.push(`sell price ${order.price} is below the current band min ${market.min_price}`);
    }
  }
  return { errors, warnings };
}

export interface FillSummary {
  fills: number;
  filledQuantity: string;
  /** Quantity-weighted average price ("0" without fills). */
  averagePrice: string;
  notional: string;
  fees: string;
}

/** Aggregate fills exactly (Decimal), deduplicated by trade_id. */
export function summarizeFills(fills: QfexFill[]): FillSummary {
  const seen = new Set<string>();
  let qty = new Decimal(0);
  let notional = new Decimal(0);
  let fees = new Decimal(0);
  let count = 0;
  for (const f of fills) {
    if (f.trade_id) {
      if (seen.has(f.trade_id)) continue;
      seen.add(f.trade_id);
    }
    count++;
    const q = new Decimal(String(f.quantity));
    qty = qty.plus(q);
    notional = notional.plus(q.times(String(f.price)));
    fees = fees.plus(String(f.fee ?? 0));
  }
  return {
    fills: count,
    filledQuantity: qty.toFixed(),
    averagePrice: qty.isZero() ? '0' : notional.div(qty).toSignificantDigits(15).toFixed(),
    notional: notional.toFixed(),
    fees: fees.toFixed(),
  };
}
