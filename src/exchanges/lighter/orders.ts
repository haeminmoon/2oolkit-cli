import Decimal from 'decimal.js';
import {
  LIGHTER_GROUPING_TYPE,
  LIGHTER_LIMITS,
  LIGHTER_ORDER_TYPE,
  LIGHTER_TIME_IN_FORCE,
  type LighterInt,
  type LighterMarketDetail,
  type LighterOrderParams,
  type LighterOrderTypeCode,
  type LighterTimeInForceCode,
} from './types';

/**
 * Human units ↔ signed integers, and order construction rules.
 * Pure functions (no network): the CLI previews their output before signing; library users call them directly.
 *
 * Rules follow docs.lighter.xyz "Signing Transactions" / "Order Types & Matching" and the official
 * signer's Validate (re-checked by LighterSigner before anything is signed).
 */

/** The market fields order construction needs (from orderBookDetails). */
export interface LighterMarketMeta {
  marketId: number;
  symbol: string;
  marketType: string;
  status: string;
  sizeDecimals: number;
  priceDecimals: number;
  minBaseAmount: string;
  minQuoteAmount: string;
  /** perp only: 10000 / min_initial_margin_fraction */
  maxLeverage?: number;
}

export function marketMeta(d: LighterMarketDetail): LighterMarketMeta {
  const minImf = Number(d.min_initial_margin_fraction ?? 0);
  return {
    marketId: d.market_id,
    symbol: d.symbol,
    marketType: d.market_type,
    status: d.status,
    sizeDecimals: d.size_decimals,
    priceDecimals: d.price_decimals,
    minBaseAmount: String(d.min_base_amount),
    minQuoteAmount: String(d.min_quote_amount),
    maxLeverage: d.market_type === 'perp' && minImf > 0 ? Math.floor(LIGHTER_LIMITS.MARGIN_FRACTION_TICK / minImf) : undefined,
  };
}

/**
 * strict: reject values with more decimals than allowed (CLI default — never silently change a price)
 * floor / ceil / round: size floors, price rounds half-up, worst price rounds against the taker
 */
export type LighterRounding = 'strict' | 'floor' | 'ceil' | 'round';

export function toScaledInt(value: string | number, decimals: number, mode: LighterRounding = 'strict', name = 'value'): bigint {
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    throw new Error(`Lighter ${name} is not a number: ${value}`);
  }
  if (!d.isFinite() || d.isNegative()) throw new Error(`Lighter ${name} must be a non-negative number: ${value}`);
  const scaled = d.times(new Decimal(10).pow(decimals));
  let out: Decimal;
  if (mode === 'strict') {
    if (!scaled.isInteger()) throw new Error(`Lighter ${name} ${value} has more than ${decimals} decimals (pass --round to round it)`);
    out = scaled;
  } else if (mode === 'floor') out = scaled.floor();
  else if (mode === 'ceil') out = scaled.ceil();
  else out = scaled.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return BigInt(out.toFixed(0));
}

export function fromScaledInt(value: LighterInt, decimals: number): string {
  return new Decimal(String(value)).div(new Decimal(10).pow(decimals)).toFixed(decimals);
}

export const LIGHTER_ORDER_KINDS = [
  'limit',
  'market',
  'stop-loss',
  'stop-loss-limit',
  'take-profit',
  'take-profit-limit',
  'twap',
] as const;
export type LighterOrderKind = (typeof LIGHTER_ORDER_KINDS)[number];

export const LIGHTER_TIFS = ['gtt', 'ioc', 'post-only'] as const;
export type LighterTif = (typeof LIGHTER_TIFS)[number];

const KIND_CODE: Record<LighterOrderKind, LighterOrderTypeCode> = {
  limit: LIGHTER_ORDER_TYPE.LIMIT,
  market: LIGHTER_ORDER_TYPE.MARKET,
  'stop-loss': LIGHTER_ORDER_TYPE.STOP_LOSS,
  'stop-loss-limit': LIGHTER_ORDER_TYPE.STOP_LOSS_LIMIT,
  'take-profit': LIGHTER_ORDER_TYPE.TAKE_PROFIT,
  'take-profit-limit': LIGHTER_ORDER_TYPE.TAKE_PROFIT_LIMIT,
  twap: LIGHTER_ORDER_TYPE.TWAP,
};

const TIF_CODE: Record<LighterTif, LighterTimeInForceCode> = {
  gtt: LIGHTER_TIME_IN_FORCE.GOOD_TILL_TIME,
  ioc: LIGHTER_TIME_IN_FORCE.IMMEDIATE_OR_CANCEL,
  'post-only': LIGHTER_TIME_IN_FORCE.POST_ONLY,
};

/** Default resting/trigger order lifetime (same as the official SDK). */
export const DEFAULT_ORDER_TTL_MS = 28 * 24 * 3600_000;
/** Default slippage for market orders without an explicit worst price. */
export const DEFAULT_MARKET_SLIPPAGE_PERCENT = '1';
/** Default post-trigger slippage for TP/SL market orders (official example). */
export const DEFAULT_TRIGGER_SLIPPAGE_PERCENT = '3';
/** Margin kept from both ends of time windows so a value never crosses a bound on its way to the server. */
const TIME_BOUND_MARGIN_MS = 10_000;

export interface LighterOrderInput {
  side: 'buy' | 'sell';
  type: LighterOrderKind;
  /** base size in coins ("0" = whole position, reduce-only TP/SL only) */
  size: string;
  /** limit price; for market/TP/SL/TWAP the worst acceptable fill price */
  price?: string;
  triggerPrice?: string;
  /** limit and TP/SL-limit orders only (default gtt) */
  tif?: LighterTif;
  reduceOnly?: boolean;
  clientOrderIndex?: LighterInt;
  /** absolute expiry (ms). Resting/trigger orders default to now + 28 days; TWAP: end of the run */
  expiry?: number;
  /** reference price for computing the worst price when `price` is omitted (market: best opposite quote) */
  refPrice?: string;
  /** percent applied to refPrice / triggerPrice when `price` is omitted */
  slippage?: string;
  /** how to scale human values (default strict) */
  rounding?: Exclude<LighterRounding, 'floor' | 'ceil'>;
  /** check min_base_amount / min_quote_amount for resting orders (default true) */
  checkMinimums?: boolean;
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    throw new Error(`Lighter order needs ${what}`);
  }
  return v;
}

/** Worst acceptable price from a reference price and a slippage percent, rounded against the taker. */
export function worstPrice(market: LighterMarketMeta, side: 'buy' | 'sell', refPrice: string, slippagePercent: string): bigint {
  const ref = new Decimal(refPrice);
  const slip = new Decimal(slippagePercent);
  if (!ref.isFinite() || ref.lte(0)) throw new Error(`Lighter reference price is invalid: ${refPrice}`);
  if (!slip.isFinite() || slip.isNegative() || slip.gte(100)) throw new Error(`Lighter slippage percent is invalid: ${slippagePercent}`);
  const factor = side === 'buy' ? new Decimal(1).plus(slip.div(100)) : new Decimal(1).minus(slip.div(100));
  const p = toScaledInt(ref.times(factor).toString(), market.priceDecimals, side === 'buy' ? 'ceil' : 'floor', 'price');
  if (p < 1n || p > LIGHTER_LIMITS.MAX_ORDER_PRICE) throw new Error(`Lighter price is out of range for ${market.symbol}`);
  return p;
}

export function resolveExpiry(expiry: number | undefined, now: number, maxMs = LIGHTER_LIMITS.MAX_ORDER_EXPIRY_MS): number {
  const at = expiry ?? now + DEFAULT_ORDER_TTL_MS;
  const ahead = at - now;
  if (!(ahead >= LIGHTER_LIMITS.MIN_ORDER_EXPIRY_MS + TIME_BOUND_MARGIN_MS) || ahead > maxMs - TIME_BOUND_MARGIN_MS) {
    throw new Error('Lighter order expiry must be 5 minutes to 30 days ahead (TWAP: 5 minutes to 24 hours)');
  }
  return at;
}

/** Resting orders must clear both min_base_amount and min_quote_amount (taker and reduce-only orders are left to the server). */
export function checkOrderMinimums(market: LighterMarketMeta, baseAmount: bigint, price: bigint): void {
  const size = new Decimal(fromScaledInt(baseAmount, market.sizeDecimals));
  const notional = size.times(fromScaledInt(price, market.priceDecimals));
  if (size.lt(market.minBaseAmount)) {
    throw new Error(`Lighter order size ${size} is below the minimum ${market.minBaseAmount} for ${market.symbol}`);
  }
  if (notional.lt(market.minQuoteAmount)) {
    throw new Error(`Lighter order value ${notional.toFixed(2)} is below the minimum ${market.minQuoteAmount} for ${market.symbol}`);
  }
}

/**
 * Human order → signed order params.
 *   limit             price required; tif gtt (default) | post-only | ioc; expiry 0 for ioc
 *   market            IOC, expiry 0; price = worst price, or refPrice ± slippage (default 1%)
 *   stop-loss / take-profit         IOC market when triggered; triggerPrice required;
 *                                    price = worst price, or triggerPrice ± slippage (default 3%)
 *   stop-loss-limit / take-profit-limit  triggerPrice + price required; tif gtt | post-only
 *   twap              GTT, price = worst price, expiry = end of the run (5 min – 24 h)
 */
export function buildOrderParams(market: LighterMarketMeta, input: LighterOrderInput, now = Date.now()): LighterOrderParams {
  const kind = input.type;
  const code = KIND_CODE[kind];
  if (code === undefined) throw new Error(`Lighter order type must be one of ${LIGHTER_ORDER_KINDS.join(', ')}`);
  const strict = input.rounding !== 'round';
  const isAsk = input.side === 'sell';
  const isTrigger = kind.startsWith('stop-loss') || kind.startsWith('take-profit');
  const sizeMode: LighterRounding = strict ? 'strict' : 'floor';
  const priceMode: LighterRounding = strict ? 'strict' : 'round';
  const baseAmount = toScaledInt(need(input.size, '--qty'), market.sizeDecimals, sizeMode, 'size');
  if (baseAmount === 0n && !(input.reduceOnly && isTrigger)) {
    throw new Error(`Lighter order size rounds to 0 for ${market.symbol} (0 = whole position: reduce-only TP/SL only)`);
  }
  const px = (v: string, name: string) => {
    const p = toScaledInt(v, market.priceDecimals, priceMode, name);
    if (p < 1n || p > LIGHTER_LIMITS.MAX_ORDER_PRICE) throw new Error(`Lighter ${name} is out of range for ${market.symbol}: ${v}`);
    return p;
  };
  const base = {
    marketIndex: market.marketId,
    clientOrderIndex: input.clientOrderIndex ?? 0,
    baseAmount,
    isAsk,
    type: code,
    reduceOnly: input.reduceOnly ?? false,
  };

  let params: LighterOrderParams;
  if (kind === 'limit') {
    const tif = input.tif ?? 'gtt';
    params = {
      ...base,
      price: px(need(input.price, '--price'), 'price'),
      timeInForce: TIF_CODE[tif],
      triggerPrice: 0,
      orderExpiry: tif === 'ioc' ? 0 : resolveExpiry(input.expiry, now),
    };
  } else if (kind === 'market') {
    if (input.tif && input.tif !== 'ioc') throw new Error('Lighter market orders are always IOC');
    const price =
      input.price !== undefined
        ? px(input.price, 'price')
        : worstPrice(market, input.side, need(input.refPrice, '--price (worst price) or a reference price'), input.slippage ?? DEFAULT_MARKET_SLIPPAGE_PERCENT);
    params = { ...base, price, timeInForce: TIF_CODE.ioc, triggerPrice: 0, orderExpiry: 0 };
  } else if (kind === 'stop-loss' || kind === 'take-profit') {
    if (input.tif && input.tif !== 'ioc') throw new Error('Lighter TP/SL market orders are always IOC');
    const trigger = need(input.triggerPrice, '--trigger-price');
    const price =
      input.price !== undefined
        ? px(input.price, 'price')
        : worstPrice(market, input.side, trigger, input.slippage ?? DEFAULT_TRIGGER_SLIPPAGE_PERCENT);
    params = {
      ...base,
      price,
      timeInForce: TIF_CODE.ioc,
      triggerPrice: px(trigger, 'trigger price'),
      orderExpiry: resolveExpiry(input.expiry, now),
    };
  } else if (kind === 'stop-loss-limit' || kind === 'take-profit-limit') {
    const tif = input.tif ?? 'gtt';
    if (tif === 'ioc') throw new Error('Lighter TP/SL limit orders rest on the book: use gtt or post-only');
    params = {
      ...base,
      price: px(need(input.price, '--price'), 'price'),
      timeInForce: TIF_CODE[tif],
      triggerPrice: px(need(input.triggerPrice, '--trigger-price'), 'trigger price'),
      orderExpiry: resolveExpiry(input.expiry, now),
    };
  } else {
    // twap
    if (input.tif && input.tif !== 'gtt') throw new Error('Lighter TWAP orders are always good-till-time');
    params = {
      ...base,
      price: px(need(input.price, '--price (worst price)'), 'price'),
      timeInForce: TIF_CODE.gtt,
      triggerPrice: 0,
      orderExpiry: resolveExpiry(need(input.expiry, '--expiry (TWAP end time)'), now, 24 * 3600_000),
    };
  }

  const resting = kind === 'limit' && params.timeInForce !== TIF_CODE.ioc;
  if (resting && !params.reduceOnly && input.checkMinimums !== false) {
    checkOrderMinimums(market, baseAmount, BigInt(params.price));
  }
  return params;
}

export interface LighterTpSlInput {
  /** entry side */
  side: 'buy' | 'sell';
  size: string;
  /** limit entry price; omit for a market (IOC) entry */
  price?: string;
  /** reference price for a market entry (best opposite quote) */
  refPrice?: string;
  /** entry slippage percent for a market entry (default 1) */
  slippage?: string;
  takeProfit?: string;
  stopLoss?: string;
  /** limit prices turn the TP/SL into …-limit orders */
  takeProfitLimit?: string;
  stopLossLimit?: string;
  /** post-trigger slippage percent for market TP/SL (default 3) */
  triggerSlippage?: string;
  /** expiry of the TP/SL children (and of a limit entry) */
  expiry?: number;
  clientOrderIndexes?: LighterInt[];
  rounding?: 'strict' | 'round';
}

/**
 * Entry + TP and/or SL in one CreateGroupedOrders tx (OTOCO with both, OTO with one).
 * Children are reduce-only, opposite side, base amount 0 (they follow the entry fill).
 */
export function buildTpSlGroup(market: LighterMarketMeta, input: LighterTpSlInput, now = Date.now()): { groupingType: number; orders: LighterOrderParams[] } {
  if (input.takeProfit === undefined && input.stopLoss === undefined) {
    throw new Error('Lighter grouped order needs --tp and/or --sl');
  }
  const ids = input.clientOrderIndexes ?? [];
  const expiry = resolveExpiry(input.expiry, now);
  const entry = buildOrderParams(
    market,
    {
      side: input.side,
      type: input.price === undefined ? 'market' : 'limit',
      size: input.size,
      price: input.price,
      refPrice: input.refPrice,
      slippage: input.slippage,
      tif: input.price === undefined ? undefined : 'gtt',
      clientOrderIndex: ids[0],
      expiry: input.price === undefined ? undefined : expiry,
      rounding: input.rounding,
    },
    now,
  );
  const exit: 'buy' | 'sell' = input.side === 'buy' ? 'sell' : 'buy';
  const child = (kind: 'take-profit' | 'stop-loss', trigger: string, limit: string | undefined, id: LighterInt | undefined) =>
    buildOrderParams(
      market,
      {
        side: exit,
        type: limit !== undefined ? (`${kind}-limit` as LighterOrderKind) : kind,
        size: '0',
        price: limit,
        triggerPrice: trigger,
        slippage: input.triggerSlippage,
        reduceOnly: true,
        clientOrderIndex: id,
        expiry,
        rounding: input.rounding,
      },
      now,
    );
  const orders = [entry];
  let next = 1;
  if (input.takeProfit !== undefined) orders.push(child('take-profit', input.takeProfit, input.takeProfitLimit, ids[next++]));
  if (input.stopLoss !== undefined) orders.push(child('stop-loss', input.stopLoss, input.stopLossLimit, ids[next++]));
  return {
    groupingType:
      orders.length === 3 ? LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_A_ONE_CANCELS_THE_OTHER : LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_THE_OTHER,
    orders,
  };
}

/**
 * OCO: TP + SL on an existing position (same side, same size, both reduce-only, shared expiry).
 * `side` is the closing side (sell to close a long).
 */
export function buildOcoGroup(
  market: LighterMarketMeta,
  input: {
    side: 'buy' | 'sell';
    size: string;
    takeProfit: string;
    stopLoss: string;
    takeProfitLimit?: string;
    stopLossLimit?: string;
    triggerSlippage?: string;
    expiry?: number;
    clientOrderIndexes?: LighterInt[];
    rounding?: 'strict' | 'round';
  },
  now = Date.now(),
): { groupingType: number; orders: LighterOrderParams[] } {
  const expiry = resolveExpiry(input.expiry, now);
  const ids = input.clientOrderIndexes ?? [];
  const leg = (kind: 'take-profit' | 'stop-loss', trigger: string, limit: string | undefined, id: LighterInt | undefined) =>
    buildOrderParams(
      market,
      {
        side: input.side,
        type: limit !== undefined ? (`${kind}-limit` as LighterOrderKind) : kind,
        size: input.size,
        price: limit,
        triggerPrice: trigger,
        slippage: input.triggerSlippage,
        reduceOnly: true,
        clientOrderIndex: id,
        expiry,
        rounding: input.rounding,
      },
      now,
    );
  return {
    groupingType: LIGHTER_GROUPING_TYPE.ONE_CANCELS_THE_OTHER,
    orders: [leg('take-profit', input.takeProfit, input.takeProfitLimit, ids[0]), leg('stop-loss', input.stopLoss, input.stopLossLimit, ids[1])],
  };
}

/** Leverage (e.g. "5" or "12.5") → initial margin fraction in 1/10000 units (floor, as the official examples). */
export function leverageToMarginFraction(leverage: string | number): number {
  const lev = new Decimal(leverage);
  if (!lev.isFinite() || lev.lt(1)) throw new Error(`Lighter leverage must be >= 1: ${leverage}`);
  const imf = new Decimal(LIGHTER_LIMITS.MARGIN_FRACTION_TICK).div(lev).floor().toNumber();
  if (imf < 1) throw new Error(`Lighter leverage is too high: ${leverage}`);
  return imf;
}

/** JSON-friendly view of signed params (bigints → strings) for previews and logs. */
export function describeOrder(market: LighterMarketMeta, p: LighterOrderParams): Record<string, unknown> {
  const typeName = (Object.keys(KIND_CODE) as LighterOrderKind[]).find((k) => KIND_CODE[k] === Number(p.type));
  const tifName = (Object.keys(TIF_CODE) as LighterTif[]).find((k) => TIF_CODE[k] === Number(p.timeInForce));
  return {
    market: `${market.symbol} (${market.marketId})`,
    side: p.isAsk ? 'sell' : 'buy',
    type: typeName,
    tif: tifName,
    size: fromScaledInt(p.baseAmount, market.sizeDecimals),
    price: fromScaledInt(p.price, market.priceDecimals),
    triggerPrice: p.triggerPrice && BigInt(p.triggerPrice) !== 0n ? fromScaledInt(p.triggerPrice, market.priceDecimals) : undefined,
    reduceOnly: !!p.reduceOnly,
    orderExpiry: p.orderExpiry && Number(p.orderExpiry) !== 0 ? new Date(Number(p.orderExpiry)).toISOString() : 0,
    signed: {
      MarketIndex: String(p.marketIndex),
      ClientOrderIndex: String(p.clientOrderIndex ?? 0),
      BaseAmount: String(p.baseAmount),
      Price: String(p.price),
      IsAsk: p.isAsk ? 1 : 0,
      Type: Number(p.type),
      TimeInForce: Number(p.timeInForce),
      ReduceOnly: p.reduceOnly ? 1 : 0,
      TriggerPrice: String(p.triggerPrice ?? 0),
      OrderExpiry: String(p.orderExpiry ?? 0),
    },
  };
}
