import { InvalidArgumentError } from 'commander';
import { requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { FlipsterClient, validatePlaceOrder, validateTpSl } from '../client';
import { FLIPSTER_ID, KLINE_LIMIT_MAX, KLINE_LIMIT_MIN, LEVERAGE_MAX, LEVERAGE_MIN } from '../constants';
import { FLIPSTER_CREDENTIALS } from '../credentials';
import type {
  ClosePositionRequest,
  ExecType,
  ExecutionHistoryQuery,
  GetKlineRequest,
  HistoryQuery,
  KlineInterval,
  MarginType,
  OpenPositionRequest,
  OrderSide,
  PlaceOrderRequest,
  ProductType,
  SetTpSlRequest,
  TpslOrderType,
  UpdatePositionSizeRequest,
} from '../types';
import { intervalToMs, msToNs, parseKlineInterval } from '../utils';

export const ID = FLIPSTER_ID;
const BBO = 'PRICE_MATCH_STRATEGY_COUNTERPARTY_1' as const;

/** Client for `/public/*` only (no credentials). */
export const publicClient = () => new FlipsterClient();

/** Client with credentials — required for everything else on Flipster, market data included. */
export const privateClient = () => {
  const c = requireCredentials(ID, FLIPSTER_CREDENTIALS);
  return new FlipsterClient({ apiKey: c.apiKey, secretKey: c.secretKey });
};

/** Credentials if configured (for optional pre-flight checks), without throwing. */
export const optionalCredentials = () => resolveCredentials(ID, FLIPSTER_CREDENTIALS);

// ─── Small parsers ────────────────────────────────────────────────────

/** Case-insensitive enum parser that returns the canonical (upper-case) native value. */
export function upperOneOf<T extends string>(allowed: readonly T[], name: string): (v: string) => T {
  return (value: string) => {
    const v = value.trim().toUpperCase().replace(/-/g, '_') as T;
    if (!allowed.includes(v)) throw new InvalidArgumentError(`${name} must be one of: ${allowed.map((a) => a.toLowerCase()).join(', ')}`);
    return v;
  };
}

export const parseSide = upperOneOf(['BUY', 'SELL'] as const, 'side');
export const parseMarginType = upperOneOf(['CROSS', 'ISOLATED'] as const, 'margin-type');
export const parseTif = upperOneOf(['GTC', 'IOC'] as const, 'tif');
export const parseTpslType = upperOneOf(['MARKET', 'LIMIT'] as const, 'order type');
export const parseProductType = upperOneOf(['SPOT', 'PERPETUAL'] as const, 'product-type');
export const parseExecType = upperOneOf(
  ['INVALID', 'NEW', 'TRADE', 'CANCELED', 'REPLACED', 'REJECTED', 'TRIGGERED', 'FUNDING'] as const,
  'exec-type',
);

export function parseTradeMode(value: string): 'ONE_WAY' | 'MULTIPLE_POSITIONS' {
  const v = value.trim().toUpperCase().replace(/-/g, '_');
  if (v === 'ONE_WAY' || v === 'ONEWAY') return 'ONE_WAY';
  if (v === 'MULTIPLE_POSITIONS' || v === 'MULTIPLE' || v === 'MULTI' || v === 'HEDGE') return 'MULTIPLE_POSITIONS';
  throw new InvalidArgumentError('trade mode must be one_way or multiple_positions (alias: multi)');
}

export function parseLeverage(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < LEVERAGE_MIN || n > LEVERAGE_MAX) {
    throw new InvalidArgumentError(`leverage must be an integer between ${LEVERAGE_MIN} and ${LEVERAGE_MAX}`);
  }
  return n;
}

export function parseSlot(value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isInteger(n)) throw new InvalidArgumentError('slot must be a non-negative integer');
  return n;
}

export function parseKlineLimit(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < KLINE_LIMIT_MIN || n > KLINE_LIMIT_MAX) {
    throw new InvalidArgumentError(`limit must be an integer between ${KLINE_LIMIT_MIN} and ${KLINE_LIMIT_MAX}`);
  }
  return n;
}

export function parseIntervalOpt(value: string): KlineInterval {
  try {
    return parseKlineInterval(value);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
}

export function parseDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InvalidArgumentError(`date must be YYYY-MM-DD, got "${value}"`);
  return value;
}

/** Positive decimal string. */
export function parsePositiveDecimal(name: string): (v: string) => string {
  return (value: string) => {
    const v = value.trim();
    if (!/^\d+(\.\d+)?$/.test(v) || /^0+(\.0+)?$/.test(v)) throw new InvalidArgumentError(`${name} must be a positive decimal, got "${value}"`);
    return v;
  };
}

// ─── Request builders (pure; unit-tested) ─────────────────────────────

export type CliOrderType = 'MARKET' | 'LIMIT' | 'STOP_MARKET' | 'STOP_LIMIT';
export const parseOrderType = upperOneOf(['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'] as const, 'type');

export interface OrderFlags {
  symbol: string;
  side: OrderSide;
  type: CliOrderType;
  qty?: string;
  amount?: string;
  price?: string;
  triggerPrice?: string;
  bbo?: boolean;
  reduceOnly?: boolean;
  maxSlippagePrice?: string;
  tif?: 'GTC' | 'IOC';
}

/**
 * CLI flags → Place Order body.
 *   market       → no price (tif not allowed)
 *   limit        → price = --price, or --bbo (priceMatchStrategy COUNTERPARTY_1)
 *   stop_market  → price = --trigger-price
 *   stop_limit   → price = --trigger-price, limitPrice = --price (or --bbo)
 */
export function buildPlaceOrder(o: OrderFlags): PlaceOrderRequest {
  const req: PlaceOrderRequest = { symbol: o.symbol, side: o.side, type: o.type, quantity: o.qty, amount: o.amount };
  switch (o.type) {
    case 'MARKET':
      if (o.price || o.triggerPrice || o.bbo) throw new ActionableError('market orders take no --price / --trigger-price / --bbo');
      break;
    case 'LIMIT':
      if (o.triggerPrice) throw new ActionableError('--trigger-price is for stop_market / stop_limit');
      if (o.bbo && o.price) throw new ActionableError('--bbo and --price are mutually exclusive');
      if (o.bbo) req.priceMatchStrategy = BBO;
      else if (o.price) req.price = o.price;
      else throw new ActionableError('limit orders need --price (or --bbo)');
      break;
    case 'STOP_MARKET':
      if (!o.triggerPrice) throw new ActionableError('stop_market orders need --trigger-price');
      if (o.price || o.bbo) throw new ActionableError('stop_market takes --trigger-price only (use stop_limit for a limit price)');
      req.price = o.triggerPrice;
      break;
    case 'STOP_LIMIT':
      if (!o.triggerPrice) throw new ActionableError('stop_limit orders need --trigger-price');
      if (o.bbo && o.price) throw new ActionableError('--bbo and --price are mutually exclusive');
      req.price = o.triggerPrice;
      if (o.bbo) req.priceMatchStrategy = BBO;
      else if (o.price) req.limitPrice = o.price;
      else throw new ActionableError('stop_limit orders need --price (the resting limit price) or --bbo');
      break;
  }
  if (o.reduceOnly) req.reduceOnly = true;
  req.maxSlippagePrice = o.maxSlippagePrice;
  req.timeInForce = o.tif;
  const clean = stripUndefined(req) as PlaceOrderRequest;
  validatePlaceOrder(clean);
  return clean;
}

export interface TpSlFlags {
  symbol: string;
  orderId: string;
  tp?: string;
  tpType?: TpslOrderType;
  tpLimitPrice?: string;
  tpBbo?: boolean;
  sl?: string;
  slType?: TpslOrderType;
  slLimitPrice?: string;
  slBbo?: boolean;
}

/** CLI flags → Set TP/SL body. A limit price or --*-bbo implies order type LIMIT when --*-type is omitted. */
export function buildTpSl(o: TpSlFlags): SetTpSlRequest {
  const leg = (price?: string, type?: TpslOrderType, limit?: string, bbo?: boolean) => {
    if (limit && bbo) throw new ActionableError('a TP/SL leg takes either a limit price or --bbo, not both');
    const t = type ?? (limit || bbo ? 'LIMIT' : undefined);
    return { price, type: t, limit, pms: bbo ? BBO : undefined };
  };
  const tp = leg(o.tp, o.tpType, o.tpLimitPrice, o.tpBbo);
  const sl = leg(o.sl, o.slType, o.slLimitPrice, o.slBbo);
  const req = stripUndefined({
    symbol: o.symbol,
    orderId: o.orderId,
    newTakeProfitPrice: tp.price,
    newTakeProfitOrderType: tp.type,
    newTakeProfitLimitPrice: tp.limit,
    newTakeProfitPriceMatchStrategy: tp.pms,
    newStopLossPrice: sl.price,
    newStopLossOrderType: sl.type,
    newStopLossLimitPrice: sl.limit,
    newStopLossPriceMatchStrategy: sl.pms,
  }) as unknown as SetTpSlRequest;
  if (Object.keys(req).length <= 2) throw new ActionableError('pass at least one of --tp, --sl, --tp-type, --sl-type, --tp-limit-price, --sl-limit-price');
  validateTpSl(req);
  return req;
}

export interface PositionOrderFlags {
  symbol: string;
  side: OrderSide;
  type?: 'MARKET' | 'LIMIT' | 'STOP_MARKET';
  qty?: string;
  amount?: string;
  price?: string;
  bbo?: boolean;
  tif?: 'GTC' | 'IOC';
}

export function buildOpenPosition(o: PositionOrderFlags & { leverage: number; marginType?: MarginType }): OpenPositionRequest {
  if (o.bbo && o.price) throw new ActionableError('--bbo and --price are mutually exclusive');
  if (o.type === 'LIMIT' && !o.price && !o.bbo) throw new ActionableError('limit needs --price (or --bbo)');
  if (o.type === 'STOP_MARKET' && !o.price) throw new ActionableError('stop_market needs --price (trigger price)');
  if ((o.qty ? 1 : 0) + (o.amount ? 1 : 0) !== 1) throw new ActionableError('pass exactly one of --qty or --amount');
  return stripUndefined({
    symbol: o.symbol,
    side: o.side,
    leverage: o.leverage,
    type: o.type,
    marginType: o.marginType,
    price: o.price,
    quantity: o.qty,
    amount: o.amount,
    priceMatchStrategy: o.bbo ? BBO : undefined,
    timeInForce: o.tif,
  }) as unknown as OpenPositionRequest;
}

export function buildClosePosition(o: { symbol: string; slot: number; side: OrderSide; type?: 'MARKET' | 'LIMIT'; price?: string; tif?: 'GTC' | 'IOC' }): ClosePositionRequest {
  if (o.type === 'LIMIT' && !o.price) throw new ActionableError('limit close needs --price');
  if (o.type !== 'LIMIT' && o.price) throw new ActionableError('--price is only used with -t limit');
  return stripUndefined({
    symbol: o.symbol,
    slot: o.slot,
    side: o.side,
    type: o.type,
    price: o.price,
    timeInForce: o.tif,
  }) as unknown as ClosePositionRequest;
}

export function buildUpdatePositionSize(o: PositionOrderFlags & { slot: number }): UpdatePositionSizeRequest {
  if (o.bbo && o.price) throw new ActionableError('--bbo and --price are mutually exclusive');
  if (o.type === 'LIMIT' && !o.price && !o.bbo) throw new ActionableError('limit needs --price (or --bbo)');
  if ((o.qty ? 1 : 0) + (o.amount ? 1 : 0) !== 1) throw new ActionableError('pass exactly one of --qty or --amount');
  return stripUndefined({
    symbol: o.symbol,
    slot: o.slot,
    side: o.side,
    type: o.type,
    price: o.price,
    quantity: o.qty,
    amount: o.amount,
    priceMatchStrategy: o.bbo ? BBO : undefined,
    timeInForce: o.tif,
  }) as unknown as UpdatePositionSizeRequest;
}

/** `position margin`: without --slot → POST /trade/margin {type 1|2}; with --slot → PUT …/{slot}/margin {±amount}. */
export function buildMarginAdjust(o: { symbol: string; amount: string; action: 'add' | 'reduce'; slot?: number }):
  | { endpoint: 'symbol'; request: { symbol: string; amount: string; type: 1 | 2 } }
  | { endpoint: 'slot'; request: { symbol: string; slot: number; amount: string } } {
  if (o.amount.startsWith('-')) throw new ActionableError('--amount must be positive; use --action reduce to remove margin');
  if (o.slot === undefined) {
    return { endpoint: 'symbol', request: { symbol: o.symbol, amount: o.amount, type: o.action === 'add' ? 1 : 2 } };
  }
  return { endpoint: 'slot', request: { symbol: o.symbol, slot: o.slot, amount: o.action === 'add' ? o.amount : `-${o.amount}` } };
}

/** `position leverage`: without --slot → POST /trade/leverage (needs margin type); with --slot → PUT …/{slot}/leverage. */
export function buildLeverage(o: { symbol: string; leverage: number; marginType?: MarginType; slot?: number }):
  | { endpoint: 'symbol'; request: { symbol: string; leverage: number; marginType: MarginType } }
  | { endpoint: 'slot'; request: { symbol: string; slot: number; leverage: number } } {
  if (o.slot === undefined) {
    if (!o.marginType) throw new ActionableError('--margin-type cross|isolated is required (Set Leverage sets both)', 'or pass --slot <n> to change one position (Multiple-Position Mode)');
    return { endpoint: 'symbol', request: { symbol: o.symbol, leverage: o.leverage, marginType: o.marginType } };
  }
  if (o.marginType) throw new ActionableError('--margin-type cannot be changed per slot; omit --slot to set it for the symbol');
  return { endpoint: 'slot', request: { symbol: o.symbol, slot: o.slot, leverage: o.leverage } };
}

/** Kline query: defaults end = now, start = end − interval × (limit ?? 100). Times in epoch ms → ns strings. */
export function buildKlineQuery(o: { symbol: string; interval: KlineInterval; start?: number; end?: number; limit?: number }, nowMs = Date.now()): GetKlineRequest {
  const end = o.end ?? nowMs;
  const start = o.start ?? end - intervalToMs(o.interval) * (o.limit ?? KLINE_LIMIT_MIN);
  if (start >= end) throw new ActionableError('--start must be before --end');
  return stripUndefined({
    symbol: o.symbol,
    interval: o.interval,
    startTime: msToNs(start),
    endTime: msToNs(end),
    limit: o.limit,
  }) as unknown as GetKlineRequest;
}

export function buildHistoryQuery(o: {
  productType?: ProductType;
  symbol?: string;
  limit?: number;
  before?: string;
  after?: string;
  start?: number;
  end?: number;
  orderId?: string;
  execType?: ExecType;
}): ExecutionHistoryQuery {
  if (o.before && o.after) throw new ActionableError('--before and --after are mutually exclusive');
  if (o.limit !== undefined && o.limit < 1) throw new ActionableError('--limit must be ≥ 1');
  const q: HistoryQuery & { orderId?: string; execType?: ExecType } = {
    productType: o.productType,
    symbol: o.symbol,
    count: o.limit,
    before: o.before,
    after: o.after,
    startTime: o.start !== undefined ? msToNs(o.start) : undefined,
    endTime: o.end !== undefined ? msToNs(o.end) : undefined,
    orderId: o.orderId,
    execType: o.execType,
  };
  return stripUndefined(q) as ExecutionHistoryQuery;
}

export function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = v;
  return out as Partial<T>;
}
