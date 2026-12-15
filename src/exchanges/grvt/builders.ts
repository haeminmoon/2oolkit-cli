import Decimal from 'decimal.js';
import { namedCode } from '../../core/codes';
import {
  CANDLE_INTERVALS,
  DEFAULT_ORDER_TTL_MS,
  EDGE_READ_POSTS,
  EXCHANGE_RATE_DECIMALS,
  KIND_ALIASES,
  KINDS,
  LP_TOKEN_DECIMALS,
  MARKET_DATA_ROUTES,
  MAX_SIGNATURE_TTL_MS,
  TIF_ALIASES,
  TIME_IN_FORCE_CODE,
  TRADING_READ_ROUTES,
  WALLET_TYPES,
  type GrvtKind,
  type GrvtTimeInForce,
  type GrvtTriggerBy,
  type GrvtTriggerType,
  type GrvtWalletType,
  IMMEDIATE_ORDER_TTL_MS,
} from './constants';
import { expirationIn, generateClientOrderId, randomNonce, scaleDecimal } from './signing';
import type {
  GrvtKindFilter,
  GrvtOrder,
  GrvtOrderInput,
  GrvtTimeRange,
  GrvtTransferInput,
  GrvtTransferRequest,
  GrvtVaultBurnRequest,
  GrvtVaultInvestRequest,
  GrvtVaultRedeemRequest,
  GrvtWithdrawalInput,
  GrvtWithdrawalRequest,
} from './types';

/** Pure request builders shared by the client and the CLI (no network, no I/O). */

// ─── scalars ───────────────────────────────────────────────────────────────

/** Epoch ms (number) → unix-ns string; strings are taken as unix ns already. */
export function toNanos(t: string | number | undefined): string | undefined {
  if (t === undefined || t === null || t === '') return undefined;
  if (typeof t === 'number') return (BigInt(Math.trunc(t)) * 1_000_000n).toString();
  if (!/^\d+$/.test(t)) throw new Error(`timestamp must be unix nanoseconds, got "${t}"`);
  return t;
}

/** Range/pagination params → GRVT field names. */
export function rangeParams(r: GrvtTimeRange = {}) {
  return { start_time: toNanos(r.startTime), end_time: toNanos(r.endTime), limit: r.limit, cursor: r.cursor };
}

/** One value or a list → a list (undefined / empty stays undefined). Array-typed filters must be sent as lists (scalar → 1003). */
export function toList<T>(v: T | T[] | undefined | null): T[] | undefined {
  if (v === undefined || v === null) return undefined;
  const list = Array.isArray(v) ? v : [v];
  return list.length ? list : undefined;
}

/** kind/base/quote filter → GRVT field names (kinds normalized). */
export function kindParams(f: GrvtKindFilter = {}) {
  return {
    kind: f.kind?.length ? f.kind.map(resolveKind) : undefined,
    base: f.base?.length ? f.base : undefined,
    quote: f.quote?.length ? f.quote : undefined,
  };
}

/** `perp` / `spot` / `PERPETUAL` … → Kind. */
export function resolveKind(v: string): GrvtKind {
  const upper = v.toUpperCase();
  if ((KINDS as readonly string[]).includes(upper)) return upper as GrvtKind;
  const alias = KIND_ALIASES[v.toLowerCase()];
  if (!alias) throw new Error(`kind must be one of ${KINDS.join(', ')} (or perp, spot, sfp), got "${v}"`);
  return alias;
}

/** `gtt` / `ioc` / `fok` / `aon` / full name → TimeInForce. */
export function resolveTimeInForce(v: string): GrvtTimeInForce {
  const upper = v.toUpperCase();
  if (TIME_IN_FORCE_CODE[upper] !== undefined) return upper as GrvtTimeInForce;
  const alias = TIF_ALIASES[v.toLowerCase()];
  if (!alias) throw new Error(`time in force must be gtt, ioc, fok or aon, got "${v}"`);
  return alias;
}

/** `1m`…`4w` or `CI_1_M`… → CandlestickInterval. */
export function resolveCandleInterval(v: string): string {
  const upper = v.toUpperCase();
  if (Object.values(CANDLE_INTERVALS).includes(upper)) return upper;
  const ci = CANDLE_INTERVALS[v] ?? CANDLE_INTERVALS[v.toLowerCase()];
  if (!ci) throw new Error(`interval must be one of ${Object.keys(CANDLE_INTERVALS).join(', ')}, got "${v}"`);
  return ci;
}

/** `tp` / `sl` / full name → TriggerType. */
export function resolveTriggerType(v: string): GrvtTriggerType {
  const s = v.toLowerCase();
  if (s === 'tp' || s === 'take_profit' || s === 'take-profit') return 'TAKE_PROFIT';
  if (s === 'sl' || s === 'stop_loss' || s === 'stop-loss') return 'STOP_LOSS';
  throw new Error(`trigger type must be tp or sl, got "${v}"`);
}

export function resolveTriggerBy(v: string): GrvtTriggerBy {
  const upper = v.toUpperCase();
  if (upper === 'LAST' || upper === 'MARK' || upper === 'INDEX' || upper === 'MID') return upper;
  throw new Error(`trigger-by must be last, mark, index or mid, got "${v}"`);
}

export function isUint64(v: string): boolean {
  return /^\d+$/.test(v) && BigInt(v) < 1n << 64n;
}

// ─── orders ────────────────────────────────────────────────────────────────

export interface OrderContext {
  subAccountId?: string;
  /** Default `metadata.broker` ("" = omit). */
  broker?: string;
  builder?: string;
  builderFee?: string;
  /** Signature lifetime when `input.expiration` is not set. */
  orderTtlMs?: number;
  nowMs?: number;
}

/**
 * High-level order → unsigned wire order (signature carries nonce + expiration only).
 *
 *   limit:  { type: 'limit', price } → is_market false, limit_price
 *   market: { type: 'market' }       → is_market true, no limit_price (STABLE_PERP needs a price bound)
 *   trigger (TP/SL): metadata.trigger = { trigger_type, tpsl: { trigger_by, trigger_price, close_position } }
 */
export function buildGrvtOrder(input: GrvtOrderInput, ctx: OrderContext = {}): GrvtOrder {
  const subAccountId = input.subAccountId ?? ctx.subAccountId;
  if (!subAccountId) throw new Error('sub account id is required (set subAccountId)');
  if (!isUint64(subAccountId)) throw new Error(`sub account id must be a uint64, got "${subAccountId}"`);
  if (!input.instrument) throw new Error('instrument is required');
  if (input.side !== 'buy' && input.side !== 'sell') throw new Error('side must be buy or sell');
  if (!input.size || new Decimal(input.size).lte(0)) throw new Error('size must be a positive decimal');

  const type = input.type ?? (input.price ? 'limit' : 'market');
  const isMarket = type === 'market';
  const isStablePerp = /_SFP$/i.test(input.instrument);
  if (!isMarket && !input.price) throw new Error('limit orders need a price');
  if (isMarket && input.price && !isStablePerp) {
    throw new Error('market orders must not carry a limit price (error 2020); use a limit IOC order or --slippage-bps');
  }
  // Stable funding perps: a market order must carry its slippage bound in limit_price (7711 / STABLE_PERP_REQUIRES_PRICE_BOUND).
  if (isMarket && isStablePerp && !input.price) {
    throw new Error('stable-funding-perp market orders need a price bound (error 7711): pass the worst price you accept');
  }
  if (input.price && new Decimal(input.price).lte(0)) throw new Error('price must be positive');

  const tif = input.timeInForce ?? 'GOOD_TILL_TIME';
  // docs (create_order.post_only): "A market, IMMEDIATE_OR_CANCEL or FILL_OR_KILL order cannot be post-only."
  if (input.postOnly && (tif === 'IMMEDIATE_OR_CANCEL' || tif === 'FILL_OR_KILL')) {
    throw new Error('post-only orders cannot be IOC or FOK (error 2032)');
  }
  if (input.postOnly && isMarket) throw new Error('post-only orders cannot be market orders');
  if (input.slippageBps !== undefined) {
    if (isMarket || tif !== 'IMMEDIATE_OR_CANCEL') throw new Error('slippage protection only applies to IOC limit orders (error 7601)');
    if (!Number.isInteger(input.slippageBps) || input.slippageBps < 0 || input.slippageBps > 65535) {
      throw new Error('slippage bps must be an integer 0-65535');
    }
  }

  const clientOrderId = input.clientOrderId ?? generateClientOrderId(ctx.nowMs);
  if (!isUint64(clientOrderId)) throw new Error(`client order id must be a uint64, got "${clientOrderId}"`);
  if (BigInt(clientOrderId) === 0n) throw new Error('client order id must be non-zero (error 2011)');

  const leg = {
    instrument: input.instrument,
    size: input.size,
    ...(input.price ? { limit_price: input.price } : {}),
    is_buying_asset: input.side === 'buy',
  };

  const metadata: GrvtOrder['metadata'] = { client_order_id: clientOrderId };
  if (input.trigger) {
    const t = input.trigger;
    if (!t.triggerPrice || new Decimal(t.triggerPrice).lte(0)) throw new Error('trigger price must be positive (error 2113)');
    metadata.trigger = {
      trigger_type: t.type,
      tpsl: {
        trigger_by: t.triggerBy ?? 'LAST',
        trigger_price: t.triggerPrice,
        close_position: t.closePosition ?? false,
        is_split_position: t.isSplitPosition ?? false,
      },
    };
  }
  // the order's own tag wins over the client's, also when it says none; a word that means none is no tag (`namedCode`)
  const broker = namedCode(input.broker ?? ctx.broker);
  if (broker) metadata.broker = broker;
  if (input.slippageBps !== undefined) metadata.slippage_bps = input.slippageBps;
  if (input.metadata) Object.assign(metadata, input.metadata);
  // docs (OrderMetadata.rfq_id): a taker acceptance must be IOC or FOK; rfq_id on a non-ECN GTT order is rejected.
  if (metadata.rfq_id && !metadata.is_ecn && tif !== 'IMMEDIATE_OR_CANCEL' && tif !== 'FILL_OR_KILL') {
    throw new Error('accepting an RFQ needs time in force IOC or FOK');
  }

  // A resting (GTT) order lives as long as its signature. An order that cannot rest — market, IOC, FOK — needs the
  // signature only for the moment it is sent: signed for minutes, a copy of the request is worthless soon after.
  const rests = !isMarket && tif !== 'IMMEDIATE_OR_CANCEL' && tif !== 'FILL_OR_KILL';
  const ttl = rests ? Math.min(ctx.orderTtlMs ?? DEFAULT_ORDER_TTL_MS, MAX_SIGNATURE_TTL_MS - 60_000) : Math.min(ctx.orderTtlMs ?? IMMEDIATE_ORDER_TTL_MS, IMMEDIATE_ORDER_TTL_MS);
  const order: GrvtOrder = {
    sub_account_id: subAccountId,
    is_market: isMarket,
    time_in_force: tif,
    post_only: !!input.postOnly,
    reduce_only: !!input.reduceOnly,
    legs: [leg, ...(input.extraLegs ?? [])],
    signature: {
      expiration: input.expiration ?? expirationIn(ttl, ctx.nowMs),
      nonce: input.nonce ?? randomNonce(),
    },
    metadata,
  };
  const builder = namedCode(input.builder ?? ctx.builder);
  if (builder) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(builder)) throw new Error(`builder must be an address, got "${builder}"`);
    order.builder = builder.toLowerCase();
    order.builder_fee = input.builderFee ?? ctx.builderFee ?? '0';
  }
  return order;
}

// ─── pre-send order checks (contract.json `order_checks`, docs: Orders checked before sending) ────

/** Instrument limits used by the checks (from get_instrument). */
export interface OrderCheckInstrument {
  instrument: string;
  base_decimals: number;
  tick_size?: string;
  min_size?: string;
  min_notional?: string;
}

/** A failed check, shaped like the official order_checks vectors (signing.json). */
export interface OrderCheckRejection {
  instrument: string;
  leg: number;
  field: string;
  check: 'at_least' | 'multiple_of';
  limit: string;
  value: string;
  limit_value: string;
  nearest: string[];
  server_code: number;
  message: string;
}

export class GrvtOrderCheckError extends Error {
  constructor(public readonly rejection: OrderCheckRejection) {
    super(rejection.message);
    this.name = 'GrvtOrderCheckError';
  }
}

const UINT64_MAX = (1n << 64n) - 1n;
const PRICE_SCALE = 9;

function scaledUint64(value: string, decimals: number, field: string): bigint {
  const n = scaleDecimal(value, decimals, field);
  if (n < 0n || n > UINT64_MAX) throw new Error(`${field}: "${value}" does not fit a uint64 at ${decimals} decimals`);
  return n;
}

/** Exact integer at `decimals` → shortest decimal string ("60000.1", "0.002", "100"). */
export function formatScaled(n: bigint, decimals: number): string {
  const neg = n < 0n;
  const s = (neg ? -n : n).toString().padStart(decimals + 1, '0');
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/**
 * The SDKs' pre-send checks on every leg, in this order (first failure wins):
 *   size ≥ min_size (skip reduce-only) · limit_price multiple of tick_size (skip market) ·
 *   limit_price × size ≥ min_notional (skip market, reduce-only, close-position) · size multiple of min_size (skip reduce-only).
 * Values are compared as exact scaled integers; nothing is rounded. Malformed / over-precise / > uint64 values throw.
 * Returns the first rejection, or undefined when the order passes.
 */
export function checkOrderLimits(order: Pick<GrvtOrder, 'legs' | 'is_market' | 'reduce_only' | 'metadata'>, instruments: Record<string, OrderCheckInstrument>): OrderCheckRejection | undefined {
  const reduceOnly = !!order.reduce_only;
  const isMarket = !!order.is_market;
  const closePosition = !!order.metadata?.trigger?.tpsl?.close_position;
  for (const [i, leg] of (order.legs ?? []).entries()) {
    const inst = instruments[leg.instrument];
    if (!inst) throw new Error(`no instrument limits for "${leg.instrument}"`);
    const bd = Number(inst.base_decimals);
    const name = leg.instrument;
    const size = scaledUint64(String(leg.size).trim(), bd, `legs[${i}].size`);
    const price = isMarket ? undefined : scaledUint64(String(leg.limit_price ?? '').trim() || '0', PRICE_SCALE, `legs[${i}].limit_price`);
    const minSize = inst.min_size ? scaleDecimal(inst.min_size, bd, 'min_size') : undefined;
    const tick = inst.tick_size ? scaleDecimal(inst.tick_size, PRICE_SCALE, 'tick_size') : undefined;
    const reject = (r: Omit<OrderCheckRejection, 'instrument' | 'leg'>): OrderCheckRejection => ({ instrument: name, leg: i, ...r });
    const between = (v: bigint, step: bigint, dec: number) => {
      const lo = (v / step) * step;
      return [formatScaled(lo, dec), formatScaled(lo + step, dec)];
    };

    if (!reduceOnly && minSize !== undefined && minSize > 0n && size < minSize) {
      const lv = formatScaled(minSize, bd);
      return reject({ field: 'size', check: 'at_least', limit: 'min_size', value: String(leg.size).trim(), limit_value: lv, nearest: [lv], server_code: 2062, message: `${name}: size ${String(leg.size).trim()} is below min_size ${lv}` });
    }
    if (price !== undefined && tick !== undefined && tick > 0n && price % tick !== 0n) {
      const lv = formatScaled(tick, PRICE_SCALE);
      const nearest = between(price, tick, PRICE_SCALE);
      const v = String(leg.limit_price).trim();
      return reject({ field: 'limit_price', check: 'multiple_of', limit: 'tick_size', value: v, limit_value: lv, nearest, server_code: 2064, message: `${name}: limit_price ${v} isn't a multiple of tick_size ${lv} (nearest: ${nearest[0]} or ${nearest[1]})` });
    }
    if (price !== undefined && !reduceOnly && !closePosition && inst.min_notional) {
      const scale = PRICE_SCALE + bd;
      const minNotional = scaleDecimal(inst.min_notional, scale, 'min_notional');
      const notional = price * size;
      if (notional < minNotional) {
        const lv = formatScaled(minNotional, scale);
        const value = formatScaled(notional, scale);
        let nearest: string[] = [];
        if (price > 0n) {
          let need = (minNotional + price - 1n) / price; // ceil, at base decimals
          if (minSize && minSize > 0n) need = ((need + minSize - 1n) / minSize) * minSize;
          nearest = [formatScaled(need, bd)];
        }
        const hint = nearest.length ? ` (smallest size at this limit_price: ${nearest[0]})` : '';
        return reject({ field: 'limit_price * size', check: 'at_least', limit: 'min_notional', value, limit_value: lv, nearest, server_code: 2066, message: `${name}: limit_price * size = ${value} is below min_notional ${lv}${hint}` });
      }
    }
    if (!reduceOnly && minSize !== undefined && minSize > 0n && size % minSize !== 0n) {
      const lv = formatScaled(minSize, bd);
      const nearest = between(size, minSize, bd);
      const v = String(leg.size).trim();
      return reject({ field: 'size', check: 'multiple_of', limit: 'min_size', value: v, limit_value: lv, nearest, server_code: 2065, message: `${name}: size ${v} isn't a multiple of min_size ${lv} (nearest: ${nearest[0]} or ${nearest[1]})` });
    }
  }
  return undefined;
}

/** Throwing form of checkOrderLimits. */
export function assertOrderLimits(order: Pick<GrvtOrder, 'legs' | 'is_market' | 'reduce_only' | 'metadata'>, instruments: Record<string, OrderCheckInstrument>): void {
  const r = checkOrderLimits(order, instruments);
  if (r) throw new GrvtOrderCheckError(r);
}

export type BulkCreateShape = 'ordinary' | 'standalone TP' | 'standalone SL' | 'OCO' | 'OTO' | 'OTOCO';

/**
 * bulk_orders create rules (docs: Bulk orders): ≤ 100 orders, one instrument, distinct client_order_ids, and either
 * only ordinary orders or one of the TP/SL shapes (standalone TP, standalone SL, OCO, OTO, OTOCO).
 */
export function validateBulkCreate(orders: GrvtOrder[]): BulkCreateShape {
  if (orders.length === 0) throw new Error('bulk create needs at least one order');
  if (orders.length > 100) throw new Error('bulk_orders takes at most 100 orders');
  if (new Set(orders.map((o) => o.legs[0]?.instrument)).size > 1) throw new Error('bulk orders must all target the same instrument');
  const ids = orders.map((o) => o.metadata.client_order_id);
  if (new Set(ids).size !== ids.length) throw new Error('bulk orders need distinct client order ids');
  const triggers = orders.filter((o) => o.metadata.trigger);
  const plain = orders.filter((o) => !o.metadata.trigger);
  if (triggers.length === 0) return 'ordinary';
  const tp = triggers.filter((o) => o.metadata.trigger!.trigger_type === 'TAKE_PROFIT');
  const sl = triggers.filter((o) => o.metadata.trigger!.trigger_type === 'STOP_LOSS');
  if (tp.length > 1 || sl.length > 1 || plain.length > 1) {
    throw new Error('one request cannot mix several ordinary orders with TP/SL orders (bulk shapes: TP, SL, OCO, OTO, OTOCO)');
  }
  const sizes = new Set(orders.map((o) => new Decimal(o.legs[0].size).toFixed()));
  const side = (o: GrvtOrder) => o.legs[0].is_buying_asset;
  if (plain.length === 0) {
    if (triggers.length === 1) return tp.length ? 'standalone TP' : 'standalone SL';
    if (sizes.size !== 1 || side(tp[0]) !== side(sl[0])) throw new Error('OCO: TP and SL need the same size and side');
    return 'OCO';
  }
  if (sizes.size !== 1) throw new Error('OTO/OTOCO: parent and TP/SL need the same size');
  if (triggers.some((t) => side(t) === side(plain[0]))) throw new Error("OTO/OTOCO: TP/SL side must be opposite to the parent's");
  return triggers.length === 1 ? 'OTO' : 'OTOCO';
}

export interface BracketInput {
  instrument: string;
  side: 'buy' | 'sell';
  size: string;
  /** Parent limit price; omit for a market parent. */
  price?: string;
  timeInForce?: GrvtTimeInForce;
  postOnly?: boolean;
  takeProfit?: { triggerPrice: string; limitPrice?: string; triggerBy?: GrvtTriggerBy };
  stopLoss?: { triggerPrice: string; limitPrice?: string; triggerBy?: GrvtTriggerBy };
  subAccountId?: string;
}

/**
 * Parent + TP and/or SL for `bulk_orders` (OTO / OTOCO). Docs rules: same instrument and size across
 * all orders; TP/SL side is opposite of the parent. TP/SL children are market trigger orders unless a
 * limit price is given.
 */
export function buildBracketOrders(input: BracketInput, ctx: OrderContext = {}): GrvtOrder[] {
  if (!input.takeProfit && !input.stopLoss) throw new Error('bracket needs a take-profit and/or a stop-loss');
  const parent = buildGrvtOrder(
    {
      instrument: input.instrument,
      side: input.side,
      size: input.size,
      price: input.price,
      timeInForce: input.timeInForce,
      postOnly: input.postOnly,
      subAccountId: input.subAccountId,
    },
    ctx,
  );
  const exitSide = input.side === 'buy' ? 'sell' : 'buy';
  const child = (type: GrvtTriggerType, leg: NonNullable<BracketInput['takeProfit']>) =>
    buildGrvtOrder(
      {
        instrument: input.instrument,
        side: exitSide,
        size: input.size,
        price: leg.limitPrice,
        type: leg.limitPrice ? 'limit' : 'market',
        subAccountId: input.subAccountId,
        trigger: { type, triggerPrice: leg.triggerPrice, triggerBy: leg.triggerBy },
      },
      ctx,
    );
  const out = [parent];
  if (input.takeProfit) out.push(child('TAKE_PROFIT', input.takeProfit));
  if (input.stopLoss) out.push(child('STOP_LOSS', input.stopLoss));
  return out;
}

export interface TpslInput {
  instrument: string;
  /** Side of the exit orders (sell closes a long). */
  side: 'buy' | 'sell';
  size: string;
  takeProfit?: { triggerPrice: string; limitPrice?: string; triggerBy?: GrvtTriggerBy };
  stopLoss?: { triggerPrice: string; limitPrice?: string; triggerBy?: GrvtTriggerBy };
  closePosition?: boolean;
  reduceOnly?: boolean;
  subAccountId?: string;
}

/** Standalone TP, standalone SL, or an OCO pair (TP + SL, same size and side) for `bulk_orders`. */
export function buildTpslOrders(input: TpslInput, ctx: OrderContext = {}): GrvtOrder[] {
  const legs: [GrvtTriggerType, NonNullable<TpslInput['takeProfit']>][] = [];
  if (input.takeProfit) legs.push(['TAKE_PROFIT', input.takeProfit]);
  if (input.stopLoss) legs.push(['STOP_LOSS', input.stopLoss]);
  if (legs.length === 0) throw new Error('pass a take-profit and/or a stop-loss');
  return legs.map(([type, leg]) =>
    buildGrvtOrder(
      {
        instrument: input.instrument,
        side: input.side,
        size: input.size,
        price: leg.limitPrice,
        type: leg.limitPrice ? 'limit' : 'market',
        reduceOnly: input.reduceOnly ?? true,
        subAccountId: input.subAccountId,
        trigger: { type, triggerPrice: leg.triggerPrice, triggerBy: leg.triggerBy, closePosition: input.closePosition },
      },
      ctx,
    ),
  );
}

// ─── transfers / withdrawals ──────────────────────────────────────────────

export function buildTransferRequest(
  input: GrvtTransferInput,
  ctx: { mainAccountId?: string; ttlMs: number; nowMs?: number },
): GrvtTransferRequest {
  if (!input.currency) throw new Error('currency is required');
  if (!input.amount || new Decimal(input.amount).lte(0)) throw new Error('amount must be a positive decimal');
  for (const [k, v] of [
    ['from sub account', input.fromSubAccountId],
    ['to sub account', input.toSubAccountId],
  ] as const) {
    if (!isUint64(v)) throw new Error(`${k} must be a uint64 ("0" = main account), got "${v}"`);
  }
  if (!input.fromWalletType !== !input.toWalletType) throw new Error('set both wallet types or neither');
  const from = input.fromAccountId ?? ctx.mainAccountId;
  const to = input.toAccountId ?? ctx.mainAccountId;
  if (!from || !to) throw new Error('main account id is required for transfers');
  const req: GrvtTransferRequest = {
    from_account_id: from.toLowerCase(),
    from_sub_account_id: input.fromSubAccountId,
    to_account_id: to.toLowerCase(),
    to_sub_account_id: input.toSubAccountId,
    currency: input.currency.toUpperCase(),
    num_tokens: input.amount,
    signature: { expiration: input.expiration ?? expirationIn(ctx.ttlMs, ctx.nowMs), nonce: input.nonce ?? randomNonce() },
    transfer_type: input.transferType ?? 'STANDARD',
    transfer_metadata: input.transferMetadata ?? '',
  };
  if (input.fromWalletType && input.toWalletType) {
    req.from_wallet_type = input.fromWalletType;
    req.to_wallet_type = input.toWalletType;
  }
  return req;
}

export function buildWithdrawalRequest(
  input: GrvtWithdrawalInput,
  ctx: { mainAccountId?: string; ttlMs: number; nowMs?: number },
): GrvtWithdrawalRequest {
  if (!input.currency) throw new Error('currency is required');
  if (!input.amount || new Decimal(input.amount).lte(0)) throw new Error('amount must be a positive decimal');
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.toEthAddress ?? '')) throw new Error('to address must be an Ethereum address');
  const from = input.fromAccountId ?? ctx.mainAccountId;
  if (!from) throw new Error('main account id is required for withdrawals');
  return {
    from_account_id: from.toLowerCase(),
    to_eth_address: input.toEthAddress.toLowerCase(),
    currency: input.currency.toUpperCase(),
    num_tokens: input.amount,
    signature: { expiration: input.expiration ?? expirationIn(ctx.ttlMs, ctx.nowMs), nonce: input.nonce ?? randomNonce() },
  };
}

// ─── vaults (strategies) ───────────────────────────────────────────────────

function positive(v: string | undefined, field: string): string {
  if (!v || !/^\d*\.?\d+$|^\d+\.$/.test(v) || new Decimal(v).lte(0)) throw new Error(`${field} must be a positive decimal`);
  return v;
}

function vaultId(v: string): string {
  if (!isUint64(String(v ?? ''))) throw new Error(`vault id must be a uint64, got "${v}"`);
  return String(v);
}

/** Rate string → validated (positive, ≤ 9 decimals; exactly 1 when the currencies match). */
function exchangeRate(rate: string | undefined, from: string, to: string): string {
  if (from === to) {
    if (rate !== undefined && !new Decimal(rate).eq(1)) throw new Error('exchange rate must be 1 when the currencies are the same');
    return '1';
  }
  if (!rate) throw new Error(`converting ${from} → ${to} needs an exchange rate (vault_conversion_rate)`);
  positive(rate, 'exchange rate');
  scaleDecimal(rate, EXCHANGE_RATE_DECIMALS, 'exchange rate');
  return rate;
}

export interface VaultInvestInput {
  vaultId: string;
  /** Amount debited, in `currency`. */
  amount: string;
  /** Currency debited from the source wallet. */
  currency: string;
  /** The vault's investment currency (default: `currency`). */
  toCurrency?: string;
  /** toCurrency per unit of currency; required when converting. */
  exchangeRate?: string;
  /** "0" (default) = the funding account. */
  fromSubAccountId?: string;
  /** FUNDING for the funding account; SPOT or FUTURES for a sub account (required then). */
  fromWalletType?: GrvtWalletType;
  expiration?: string;
  nonce?: number;
}

export function buildVaultInvestRequest(input: VaultInvestInput, ctx: { ttlMs: number; nowMs?: number }): GrvtVaultInvestRequest {
  const from = String(input.currency ?? '').toUpperCase();
  const to = String(input.toCurrency ?? from).toUpperCase();
  if (!from) throw new Error('currency is required');
  const sub = String(input.fromSubAccountId ?? '0');
  if (!isUint64(sub)) throw new Error(`from sub account must be a uint64 ("0" = funding account), got "${sub}"`);
  const wallet = input.fromWalletType ?? (sub === '0' ? 'FUNDING' : undefined);
  if (!wallet) throw new Error('investing from a sub account needs a wallet type (SPOT or FUTURES)');
  if (!(WALLET_TYPES as readonly string[]).includes(wallet)) throw new Error(`wallet type must be FUNDING, SPOT or FUTURES, got "${wallet}"`);
  if ((sub === '0') !== (wallet === 'FUNDING')) throw new Error('wallet type is FUNDING exactly when investing from the funding account (sub "0")');
  return {
    vault_id: vaultId(input.vaultId),
    from_sub_account_id: sub,
    from_wallet_type: wallet,
    from_currency: from,
    from_num_tokens: positive(input.amount, 'amount'),
    to_currency: to,
    exchange_rate: exchangeRate(input.exchangeRate, from, to),
    signature: { expiration: input.expiration ?? expirationIn(ctx.ttlMs, ctx.nowMs), nonce: input.nonce ?? randomNonce() },
  };
}

export interface VaultRedeemInput {
  vaultId: string;
  /** Shares (LP tokens), up to 6 decimals. */
  shares: string;
  /** The vault's investment currency (paid by the vault). */
  currency: string;
  /** Currency paid into the funding account (default: `currency`). */
  toCurrency?: string;
  exchangeRate?: string;
  expiration?: string;
  nonce?: number;
}

export function buildVaultRedeemRequest(input: VaultRedeemInput, ctx: { ttlMs: number; nowMs?: number }): GrvtVaultRedeemRequest {
  const from = String(input.currency ?? '').toUpperCase();
  const to = String(input.toCurrency ?? from).toUpperCase();
  if (!from) throw new Error('currency is required');
  scaleDecimal(positive(input.shares, 'shares'), LP_TOKEN_DECIMALS, 'shares');
  return {
    vault_id: vaultId(input.vaultId),
    from_currency: from,
    to_currency: to,
    num_tokens: input.shares,
    exchange_rate: exchangeRate(input.exchangeRate, from, to),
    signature: { expiration: input.expiration ?? expirationIn(ctx.ttlMs, ctx.nowMs), nonce: input.nonce ?? randomNonce() },
  };
}

export function buildVaultBurnRequest(
  input: { vaultId: string; shares: string; currency: string; expiration?: string; nonce?: number },
  ctx: { ttlMs: number; nowMs?: number },
): GrvtVaultBurnRequest {
  if (!input.currency) throw new Error('currency is required');
  scaleDecimal(positive(input.shares, 'shares'), LP_TOKEN_DECIMALS, 'shares');
  return {
    vault_id: vaultId(input.vaultId),
    currency: input.currency.toUpperCase(),
    num_tokens: input.shares,
    signature: { expiration: input.expiration ?? expirationIn(ctx.ttlMs, ctx.nowMs), nonce: input.nonce ?? randomNonce() },
  };
}

// ─── responses / routing ──────────────────────────────────────────────────

/** `{ result: X }` → X. Anything else (paginated `{ result, next }`, `{ ack }`, `{ sub_account_ids }` …) is returned as is. */
export function unwrapResult<T = unknown>(body: unknown): T {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const keys = Object.keys(body);
    if (keys.length === 1 && keys[0] === 'result') return (body as { result: T }).result;
  }
  return body as T;
}

export type GrvtGateway = 'md' | 'td' | 'edge';

/** `/full/v1/ticker` → md, `/full/v1/create_order` → td, `/auth/...` and `/api/v1/...` → edge. */
export function inferGateway(path: string): GrvtGateway {
  const p = path.startsWith('/') ? path : `/${path}`;
  if (p === '/time') return 'md';
  if (p.startsWith('/auth/') || p.startsWith('/api/')) return 'edge';
  return MARKET_DATA_ROUTES.has(routeOf(p)) ? 'md' : 'td';
}

/** Last path segment: `/full/v1/open_orders` → `open_orders`. */
export function routeOf(path: string): string {
  const clean = path.split('?')[0].replace(/\/+$/, '');
  return clean.slice(clean.lastIndexOf('/') + 1);
}

/**
 * Whether a call only reads: GET /time, market-data routes, trading routes marked `access: read` in contract.json,
 * edge GETs and the edge POSTs that only query (bridge quote, referral daily data). Everything else changes state.
 */
export function isReadRoute(path: string, method = 'POST'): boolean {
  // What is classified has to be what is sent. A path with a fragment, a backslash, dot segments or the like is
  // rewritten on its way out (`cancel_all_orders#/order` is sent as `cancel_all_orders`), so it is never a read.
  if (!isPlainPath(path)) return false;
  const p = normalizePath(path).split('?')[0];
  if (p === '/time') return true;
  const gw = inferGateway(p);
  if (gw === 'edge') return method.toUpperCase() === 'GET' || EDGE_READ_POSTS.has(p);
  // a gateway route is one name after the version: `/full/v1/<route>`
  const route = /^\/(?:full|lite)\/v\d+\/([A-Za-z0-9_]+)$/.exec(p)?.[1];
  if (route === undefined) return false;
  return gw === 'md' ? MARKET_DATA_ROUTES.has(route) : TRADING_READ_ROUTES.has(route);
}

/** A path made of plain segments (and an optional plain query): nothing a URL parser would drop, decode or rewrite. */
export function isPlainPath(path: string): boolean {
  return /^\/?[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*(?:\?[A-Za-z0-9_.=&,:+-]*)?$/.test(path) && !path.includes('..');
}

/** Normalize a raw path to `/full/v1/<route>` when only a route is given (edge `/auth/…`, `/api/…` and `/time` kept). */
export function normalizePath(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  if (/^\/(full|lite)\/v\d+\//.test(p) || p.startsWith('/auth/') || p.startsWith('/api/') || p === '/time') return p;
  return `/full/v1${p}`;
}

// ─── stream selectors ─────────────────────────────────────────────────────

/** `<instrument>@<rate>` (mini/ticker), `<instrument>@<rate>-<depth>` (book.s), `<instrument>@<limit>` (trade). */
export function marketSelector(instrument: string, secondary?: string | number, depth?: string | number): string {
  if (secondary === undefined) return instrument;
  return depth === undefined ? `${instrument}@${secondary}` : `${instrument}@${secondary}-${depth}`;
}

/** `<instrument>@<CI_x>-<TYPE>` for v1.candle. */
export function candleSelector(instrument: string, interval: string, type = 'TRADE'): string {
  return `${instrument}@${resolveCandleInterval(interval)}-${type.toUpperCase()}`;
}

/** `<sub_account_id>[-<instrument>]` (order/state/fill/position/quote/algo) or `<main>[-<sub>]` (transfer). */
export function accountSelector(primary: string, secondary?: string): string {
  return secondary ? `${primary}-${secondary}` : primary;
}
