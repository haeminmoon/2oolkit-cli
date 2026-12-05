import { ActionableError } from '../../../core/errors';
import { priceIssue, priorityIssue, roundPrice, roundSize, sizeIssue, slippagePrice } from '../actions';
import { DEFAULT_SLIPPAGE, type Tif } from '../constants';
import type { AssetInfo, Grouping, OrderSpec } from '../types';

/**
 * CLI order flags → OrderSpec (pure; unit-tested).
 *
 *   limit               t.limit {tif}                     needs --price
 *   market              IOC limit at mid ± slippage       --price overrides the worst price
 *   stop-market         trigger {isMarket, tpsl: sl}      needs --trigger-price; limit = trigger ± slippage unless --price
 *   stop-limit          trigger {isMarket: false, sl}     needs --trigger-price and --price
 *   take-profit-market  trigger {isMarket, tpsl: tp}
 *   take-profit-limit   trigger {isMarket: false, tp}
 */
export const ORDER_TYPES = ['limit', 'market', 'stop-market', 'stop-limit', 'take-profit-market', 'take-profit-limit'] as const;
export type CliOrderType = (typeof ORDER_TYPES)[number];
export const CLI_TIFS = ['gtc', 'alo', 'ioc'] as const;
export type CliTif = (typeof CLI_TIFS)[number];

const TIF_WIRE: Record<CliTif, Tif> = { gtc: 'Gtc', alo: 'Alo', ioc: 'Ioc' };

export interface CliOrderFlags {
  side: 'buy' | 'sell';
  type: CliOrderType;
  qty: string;
  price?: string;
  triggerPrice?: string;
  tif?: CliTif;
  reduceOnly?: boolean;
  clientId?: string;
  slippage?: string;
  /** Round price/size to the asset's tick/lot instead of rejecting. */
  round?: boolean;
}

export function needsMid(f: Pick<CliOrderFlags, 'type' | 'price'>): boolean {
  return f.type === 'market' && !f.price;
}

export function buildOrderSpec(f: CliOrderFlags, info: AssetInfo, mid?: string): OrderSpec {
  const isBuy = f.side === 'buy';
  const slip = f.slippage ?? DEFAULT_SLIPPAGE;
  const need = (v: string | undefined, flag: string) => {
    if (!v) throw new ActionableError(`${f.type} orders require ${flag}`);
    return v;
  };
  const px = (v: string, label: string, mode: 'nearest' | 'up' | 'down' = 'nearest') => checkPrice(v, info, label, f.round, mode);
  const size = checkSize(f.qty, info, f.round);
  const base = { asset: info.asset, isBuy, size, reduceOnly: f.reduceOnly ?? false, cloid: f.clientId };

  switch (f.type) {
    case 'limit':
      if (f.tif === undefined || CLI_TIFS.includes(f.tif)) {
        return { ...base, price: px(need(f.price, '--price'), 'price'), orderType: { limit: { tif: TIF_WIRE[f.tif ?? 'gtc'] } } };
      }
      throw new ActionableError(`invalid --tif ${f.tif}`);
    case 'market': {
      if (f.tif && f.tif !== 'ioc') throw new ActionableError('market orders are IOC; drop --tif');
      const price = f.price ? px(f.price, 'price') : slippagePrice(need(mid, 'a mid price'), isBuy, slip, info);
      return { ...base, price, orderType: { limit: { tif: 'Ioc' } } };
    }
    case 'stop-market':
    case 'take-profit-market': {
      if (f.tif) throw new ActionableError('--tif applies to limit orders only');
      const trigger = px(need(f.triggerPrice, '--trigger-price'), 'trigger price');
      const price = f.price ? px(f.price, 'price') : slippagePrice(trigger, isBuy, slip, info);
      return { ...base, price, orderType: { trigger: { triggerPx: trigger, isMarket: true, tpsl: f.type === 'stop-market' ? 'sl' : 'tp' } } };
    }
    case 'stop-limit':
    case 'take-profit-limit': {
      if (f.tif) throw new ActionableError('--tif applies to limit orders only');
      const trigger = px(need(f.triggerPrice, '--trigger-price'), 'trigger price');
      return {
        ...base,
        price: px(need(f.price, '--price'), 'price'),
        orderType: { trigger: { triggerPx: trigger, isMarket: false, tpsl: f.type === 'stop-limit' ? 'sl' : 'tp' } },
      };
    }
    default:
      throw new ActionableError(`unknown order type ${String(f.type)}`);
  }
}

export interface TpSlFlags {
  tp?: string;
  sl?: string;
  /** Limit prices for the children; market triggers when omitted. */
  tpLimit?: string;
  slLimit?: string;
  slippage?: string;
  round?: boolean;
}

/**
 * Reduce-only TP/SL children on the opposite side of `side` for `qty`.
 * Used for brackets (grouping normalTpsl, after the entry) and position TP/SL (grouping positionTpsl).
 */
export function buildTpSlSpecs(side: 'buy' | 'sell', qty: string, info: AssetInfo, f: TpSlFlags): OrderSpec[] {
  const exit: 'buy' | 'sell' = side === 'buy' ? 'sell' : 'buy';
  const out: OrderSpec[] = [];
  const common = { side: exit, qty, reduceOnly: true, slippage: f.slippage, round: f.round };
  if (f.tp) {
    out.push(
      buildOrderSpec({ ...common, type: f.tpLimit ? 'take-profit-limit' : 'take-profit-market', triggerPrice: f.tp, price: f.tpLimit }, info),
    );
  }
  if (f.sl) {
    out.push(buildOrderSpec({ ...common, type: f.slLimit ? 'stop-limit' : 'stop-market', triggerPrice: f.sl, price: f.slLimit }, info));
  }
  return out;
}

/** Entry + optional TP/SL → orders and grouping (normalTpsl when children exist, or an explicit grouping). */
export function buildOrderRequest(
  f: CliOrderFlags & TpSlFlags & { grouping?: 'na' | 'normalTpsl' | 'positionTpsl'; priority?: number },
  info: AssetInfo,
  mid?: string,
): { orders: OrderSpec[]; grouping: Grouping } {
  const entry = buildOrderSpec(f, info, mid);
  const children = buildTpSlSpecs(f.side, entry.size, info, f);
  const orders = [entry, ...children];
  let grouping: Grouping = f.grouping ?? (children.length ? 'normalTpsl' : 'na');
  if (f.priority !== undefined) {
    if (children.length || (f.grouping && f.grouping !== 'na')) throw new ActionableError('--priority cannot be combined with TP/SL grouping');
    grouping = priorityGrouping(orders, f.priority);
  }
  return { orders, grouping };
}

/** `{p}` grouping after checking the documented priority rules (all IOC, or all non-reduce-only ALO; no outcomes). */
export function priorityGrouping(orders: OrderSpec[], p: number): Grouping {
  const issue = priorityIssue(orders, p);
  if (issue) throw new ActionableError(issue, 'priority fees: --tif ioc (or market), or --tif alo without --reduce-only');
  return { p };
}

function checkPrice(v: string, info: AssetInfo, label: string, round: boolean | undefined, mode: 'nearest' | 'up' | 'down'): string {
  if (info.kind === 'outcome') return v;
  if (round) return roundPrice(v, info, mode);
  const issue = priceIssue(v, info);
  if (issue) throw new ActionableError(`${label}: ${issue}`, 'fix the value or add --round');
  return v;
}

function checkSize(v: string, info: AssetInfo, round: boolean | undefined): string {
  if (info.kind === 'outcome') return v;
  if (round) return roundSize(v, info);
  const issue = sizeIssue(v, info);
  if (issue) throw new ActionableError(issue, 'fix the value or add --round');
  return v;
}
