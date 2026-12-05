import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { OkxClient } from '../client';
import { OKX_ORD_TYPES, OKX_STP_MODES, OKX_TD_MODES, OKX_TRIGGER_PX_TYPES } from '../constants';
import type {
  OkxAmendOrderRequest,
  OkxAttachAlgoOrd,
  OkxCancelOrderRequest,
  OkxInstType,
  OkxInstrument,
  OkxOrdType,
  OkxPlaceOrderRequest,
  OkxPosSide,
  OkxSide,
  OkxTdMode,
} from '../types';
import { coinToContracts, getContractValue, instTypeOf, isContractInstType, slippageLimitPrice } from '../units';
import { dec, endpoint, ID, int, jsonArray, jsonObject, P, privateClient, publicClient, time, type ParamDef } from './shared';

export type QtyUnit = 'contracts' | 'coin';

/** SPOT → cash; EVENTS → isolated (the only mode they support); derivatives → cross. Override with --td-mode. */
export function defaultTdMode(instId: string): OkxTdMode {
  const t = instTypeOf(instId);
  return t === 'SPOT' ? 'cash' : t === 'EVENTS' ? 'isolated' : 'cross';
}

/** Order types that need a price (docs: px "Only applicable to limit, post_only, fok, ioc, mmp, mmp_and_post_only"). */
export const PRICED_ORD_TYPES = ['limit', 'post_only', 'fok', 'ioc', 'mmp', 'mmp_and_post_only'] as const;

/**
 * What `sz` means for this order (docs, Place order → sz / tgtCcy):
 * - SPOT market: tgtCcy decides — default quote_ccy for buys (spend), base_ccy for sells
 * - MARGIN (SPOT instId with tdMode cross/isolated) market buy: quote currency; other MARGIN orders: base currency
 * - SPOT/MARGIN limit-type orders: base currency
 * - FUTURES/SWAP/OPTION/EVENTS: number of contracts (1 contract = ctVal × ctMult of ctValCcy)
 */
export function sizeUnitNote(order: Pick<OkxPlaceOrderRequest, 'instId' | 'tdMode' | 'side' | 'ordType' | 'sz' | 'tgtCcy'>): string {
  const instType = instTypeOf(order.instId);
  const [base, quote] = order.instId.toUpperCase().split('-');
  if (instType !== 'SPOT') return `sz ${order.sz} = number of contracts (${instType}; contract size = ctVal × ctMult, see \`market instruments\`)`;
  const margin = order.tdMode === 'cross' || order.tdMode === 'isolated';
  if (order.ordType === 'market') {
    if (margin) return order.side === 'buy' ? `sz ${order.sz} = ${quote} to spend (MARGIN market buy)` : `sz ${order.sz} = ${base} to sell (MARGIN market sell)`;
    const tgt = order.tgtCcy ?? (order.side === 'buy' ? 'quote_ccy' : 'base_ccy');
    const ccy = tgt === 'quote_ccy' ? quote : base;
    const what = order.side === 'buy' ? (tgt === 'quote_ccy' ? 'to spend' : 'to buy') : tgt === 'quote_ccy' ? 'to receive' : 'to sell';
    return `sz ${order.sz} = ${ccy} ${what} (SPOT market, tgtCcy ${tgt}${order.tgtCcy ? '' : ' by default'})`;
  }
  return `sz ${order.sz} = ${base} (${margin ? 'MARGIN' : 'SPOT'} ${order.ordType})`;
}

/** `-t limit --tif ioc` → ordType ioc (OKX encodes time-in-force in ordType). */
export function resolveOrdType(type: string, tif?: string): OkxOrdType {
  if (!tif || tif === 'gtc') return type as OkxOrdType;
  if (type !== 'limit') throw new ActionableError(`--tif only applies to -t limit (got -t ${type})`);
  return tif as OkxOrdType;
}

/**
 * User quantity → OKX `sz`.
 * - contracts (default, OKX native): sent as-is.
 * - coin: derivatives only — coin / (ctVal × ctMult), floored to lotSz (`coinToContracts`).
 *   SPOT/MARGIN sizes are already in currency units, so coin is a no-op there.
 */
export function qtyToSz(qty: string, unit: QtyUnit, instrument?: Pick<OkxInstrument, 'instType' | 'ctVal' | 'ctMult' | 'lotSz' | 'instId'>): { sz: string; note?: string } {
  if (unit === 'contracts' || !instrument || !isContractInstType(instrument.instType)) return { sz: qty };
  const sz = coinToContracts(instrument, qty);
  if (!(Number(sz) > 0)) {
    throw new ActionableError(
      `${qty} coin is below one lot of ${instrument.instId} (1 contract = ${getContractValue(instrument)} coin, lotSz ${instrument.lotSz})`,
    );
  }
  return { sz, note: `qty ${qty} coin → ${sz} contracts (1 contract = ${getContractValue(instrument)} coin, lotSz ${instrument.lotSz})` };
}

export interface OrderFlags {
  symbol: string;
  side: OkxSide;
  type: string;
  tif?: string;
  price?: string;
  tdMode?: OkxTdMode;
  posSide?: OkxPosSide;
  ccy?: string;
  clientId?: string;
  tag?: string;
  reduceOnly?: boolean;
  tgtCcy?: 'base_ccy' | 'quote_ccy';
  banAmend?: boolean;
  pxAmendType?: '0' | '1';
  tradeQuoteCcy?: string;
  slippagePct?: string;
  stpMode?: string;
  rpiTakerAccess?: boolean;
  rpiPxRound?: boolean;
  pxUsd?: string;
  pxVol?: string;
  outcome?: 'yes' | 'no';
  speedBump?: string;
  tpTriggerPrice?: string;
  tpPrice?: string;
  tpTriggerType?: string;
  tpKind?: 'condition' | 'limit';
  slTriggerPrice?: string;
  slPrice?: string;
  slTriggerType?: string;
  attach?: Record<string, unknown>[];
  extra?: Record<string, unknown>;
  /** --max-slippage: the market order becomes a client-side capped IOC limit (sized in base currency). */
  maxSlippage?: string;
}

/** --tp-… / --sl-… flags → one attachAlgoOrds element (or the raw --attach array). */
export function buildAttachAlgoOrds(f: Partial<OrderFlags>): OkxAttachAlgoOrd[] | undefined {
  if (f.attach) return f.attach as OkxAttachAlgoOrd[];
  const tp = f.tpTriggerPrice !== undefined || (f.tpKind === 'limit' && f.tpPrice !== undefined);
  const sl = f.slTriggerPrice !== undefined;
  if (!tp && !sl) return undefined;
  const a: OkxAttachAlgoOrd = {};
  if (tp) {
    if (f.tpTriggerPrice !== undefined) a.tpTriggerPx = f.tpTriggerPrice;
    a.tpOrdPx = f.tpPrice ?? '-1';
    if (f.tpTriggerType) a.tpTriggerPxType = f.tpTriggerType as OkxAttachAlgoOrd['tpTriggerPxType'];
    if (f.tpKind) a.tpOrdKind = f.tpKind;
  }
  if (sl) {
    a.slTriggerPx = f.slTriggerPrice;
    a.slOrdPx = f.slPrice ?? '-1';
    if (f.slTriggerType) a.slTriggerPxType = f.slTriggerType as OkxAttachAlgoOrd['slTriggerPxType'];
  }
  return [a];
}

/** CLI flags + resolved sz → POST /trade/order body. */
export function buildOkxOrder(f: OrderFlags, sz: string): OkxPlaceOrderRequest {
  const ordType = resolveOrdType(f.type, f.tif);
  const instType = instTypeOf(f.symbol);
  const isSpotLike = ['SPOT', 'MARGIN'].includes(instType);
  if (f.posSide && isSpotLike) throw new ActionableError('--pos-side applies to SWAP/FUTURES only');
  if ((PRICED_ORD_TYPES as readonly string[]).includes(ordType) && f.price === undefined && f.pxUsd === undefined && f.pxVol === undefined) {
    throw new ActionableError(`-p/--price is required for -t ${f.type}${f.tif ? ` --tif ${f.tif}` : ''} (options: or --px-usd / --px-vol)`);
  }
  if (f.tgtCcy && (!isSpotLike || ordType !== 'market')) throw new ActionableError('--tgt-ccy only applies to SPOT market orders');
  const tdMode = f.tdMode ?? defaultTdMode(f.symbol);
  if (f.tgtCcy && (tdMode === 'cross' || tdMode === 'isolated') && f.maxSlippage === undefined) {
    throw new ActionableError('--tgt-ccy only applies to SPOT (tdMode cash) market orders; a MARGIN market buy is sized in quote currency, a sell in base');
  }
  if (instType === 'EVENTS' && !f.outcome) throw new ActionableError('event contracts need --outcome yes|no');
  const order: OkxPlaceOrderRequest = {
    instId: f.symbol,
    tdMode,
    side: f.side,
    ordType,
    sz,
    px: f.price,
    posSide: f.posSide,
    ccy: f.ccy,
    clOrdId: f.clientId,
    tag: f.tag,
    reduceOnly: f.reduceOnly ? true : undefined,
    tgtCcy: f.tgtCcy,
    banAmend: f.banAmend ? true : undefined,
    pxAmendType: f.pxAmendType,
    tradeQuoteCcy: f.tradeQuoteCcy,
    slippagePct: f.slippagePct,
    stpMode: f.stpMode as OkxPlaceOrderRequest['stpMode'],
    rpiTakerAccess: f.rpiTakerAccess ? true : undefined,
    rpiPxRound: f.rpiPxRound ? true : undefined,
    pxUsd: f.pxUsd,
    pxVol: f.pxVol,
    outcome: f.outcome,
    speedBump: f.speedBump,
    attachAlgoOrds: buildAttachAlgoOrds(f),
    ...(f.extra ?? {}),
  };
  for (const k of Object.keys(order)) if (order[k] === undefined) delete order[k];
  return order;
}

/** Options shared by `order place` and `order precheck`. */
function orderOptions(c: Command): Command {
  return c
    .requiredOption('-s, --symbol <instId>', 'instrument id, e.g. BTC-USDT-SWAP, BTC-USDT')
    .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .requiredOption('-t, --type <ordType>', `order type: ${OKX_ORD_TYPES.join(' | ')}`, oneOf(OKX_ORD_TYPES, 'type'))
    .requiredOption(
      '-q, --qty <qty>',
      'size: contracts for SWAP/FUTURES/OPTION/EVENTS; base currency for SPOT/MARGIN limit orders; SPOT market per --tgt-ccy (buy default = quote to spend); MARGIN market buy = quote',
      dec('qty'),
    )
    .option('--qty-unit <unit>', 'contracts (OKX native, default) | coin (derivatives: converted with ctVal, floored to lotSz)', oneOf(['contracts', 'coin'] as const, 'qty-unit'), 'contracts')
    .option('-p, --price <px>', 'limit price (required for limit, post_only, fok, ioc, mmp, mmp_and_post_only)', dec('price'))
    .option('--px-usd <px>', 'OPTION: price in USD instead of --price', dec('px-usd'))
    .option('--px-vol <iv>', 'OPTION: price as implied volatility (1 = 100%) instead of --price', dec('px-vol'))
    .option('--outcome <side>', 'EVENTS (required there): yes | no', oneOf(['yes', 'no'] as const, 'outcome'))
    .option('--speed-bump <v>', 'EVENTS non-post-only orders: 1', oneOf(['1'] as const, 'speed-bump'))
    .option('--tif <tif>', 'with -t limit: gtc (default) | ioc | fok | post_only', oneOf(['gtc', 'ioc', 'fok', 'post_only'] as const, 'tif'))
    .option('--td-mode <mode>', `trade mode: ${OKX_TD_MODES.join(' | ')} (default: cash for SPOT, cross otherwise)`, oneOf(OKX_TD_MODES, 'td-mode'))
    .option('--pos-side <side>', 'long | short (required in long_short_mode) | net', oneOf(['long', 'short', 'net'] as const, 'pos-side'))
    .option('--ccy <ccy>', 'margin currency (MARGIN orders in Futures mode)')
    .option('--client-id <clOrdId>', 'client order id (1-32 alphanumerics)')
    .option('--tag <tag>', 'order tag (1-16 alphanumerics)')
    .option('--reduce-only', 'reduce-only (MARGIN, and FUTURES/SWAP in net_mode)')
    .option('--tgt-ccy <ccy>', 'SPOT market orders: unit of --qty — base_ccy | quote_ccy (default quote_ccy for buys, base_ccy for sells)', oneOf(['base_ccy', 'quote_ccy'] as const, 'tgt-ccy'))
    .option('--ban-amend', 'SPOT market: reject instead of shrinking when balance is short')
    .option('--px-amend-type <t>', '1 = clamp px into the price limit instead of rejecting (51006)', oneOf(['0', '1'] as const, 'px-amend-type'))
    .option('--trade-quote-ccy <ccy>', 'SPOT quote currency used for trading')
    .option('--slippage-pct <fraction>', 'SPOT/margin market orders: max slippage 0-0.05 (server-side)', dec('slippage-pct'))
    .option('--max-slippage <percent>', 'market orders: send an IOC limit at best ask/bid ± percent instead (client-side cap)', dec('max-slippage'))
    .option('--stp-mode <mode>', `self-trade prevention: ${OKX_STP_MODES.join(' | ')}`, oneOf(OKX_STP_MODES, 'stp-mode'))
    .option('--rpi-taker-access', 'allow the order to take RPI liquidity')
    .option('--rpi-px-round', '-t rpi: round a price that breaks the RPI spacing rule instead of rejecting')
    .option('--tp-trigger-price <px>', 'attached take-profit trigger price', dec('tp-trigger-price'))
    .option('--tp-price <px>', 'attached take-profit order price (-1 = market, default)')
    .option('--tp-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'tp-trigger-type'))
    .option('--tp-kind <kind>', 'condition (default) | limit', oneOf(['condition', 'limit'] as const, 'tp-kind'))
    .option('--sl-trigger-price <px>', 'attached stop-loss trigger price', dec('sl-trigger-price'))
    .option('--sl-price <px>', 'attached stop-loss order price (-1 = market, default)')
    .option('--sl-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'sl-trigger-type'))
    .option('--attach <json>', 'raw attachAlgoOrds array (split TPs, trailing, ratios) or @file', jsonArray('attach'))
    .option('--extra <json>', 'extra raw fields merged into the request body', jsonObject('extra'));
}

/** Resolve sz (qty-unit) and the --max-slippage IOC price; may read public instrument/book data. */
async function prepareOrder(opts: Record<string, any>): Promise<{ order: OkxPlaceOrderRequest; notes: string[] }> {
  const notes: string[] = [];
  const instId = String(opts.symbol);
  const instType = instTypeOf(instId);
  const pub = publicClient();
  let instrument: OkxInstrument | undefined;
  if (opts.qtyUnit === 'coin' && instType === 'EVENTS') throw new ActionableError('--qty-unit coin does not apply to event contracts (sz is a number of contracts)');
  const needInstrument = (opts.qtyUnit === 'coin' && isContractInstType(instType)) || opts.maxSlippage !== undefined;
  if (needInstrument) instrument = await pub.getInstrument(instType, instId);
  const { sz, note } = qtyToSz(opts.qty, opts.qtyUnit ?? 'contracts', instrument);
  if (note) notes.push(note);
  const order = buildOkxOrder(opts as OrderFlags, sz);
  if (opts.maxSlippage !== undefined) {
    if (order.ordType !== 'market') throw new ActionableError('--max-slippage applies to -t market');
    // a SPOT market buy sizes in quote currency by default, but the IOC limit it becomes sizes in base currency
    const spotLike = instType === 'SPOT' || instType === 'MARGIN';
    const quoteSized = order.tgtCcy === 'quote_ccy' || (order.side === 'buy' && order.tgtCcy !== 'base_ccy' && instType === 'SPOT');
    if (spotLike && quoteSized) {
      throw new ActionableError('--max-slippage on a quote-sized spot market order would change the size unit; pass --tgt-ccy base_ccy, or use --slippage-pct');
    }
    delete order.tgtCcy;
    const book = (await pub.getOrderBook({ instId, sz: 1 }))?.[0];
    const ref = order.side === 'buy' ? book?.asks?.[0]?.[0] : book?.bids?.[0]?.[0];
    if (!ref) throw new ActionableError(`no ${order.side === 'buy' ? 'ask' : 'bid'} in the ${instId} book`);
    order.ordType = 'ioc';
    order.px = slippageLimitPrice(instrument!, order.side, ref, opts.maxSlippage);
    order.pxAmendType = '1';
    notes.push(`market ${order.side} capped at ${opts.maxSlippage}% from best ${order.side === 'buy' ? 'ask' : 'bid'} ${ref} → IOC @ ${order.px}`);
  }
  OkxClient.validateOrder(order);
  notes.push(sizeUnitNote(order) + (isContractInstType(instType) && opts.qtyUnit !== 'coin' ? ' — --qty-unit coin converts a coin amount' : ''));
  return { order, notes };
}

function cancelTargets(opts: { symbol: string; orderId?: string; clientId?: string }): OkxCancelOrderRequest[] {
  const ids = opts.orderId ? parseList(opts.orderId) : [];
  const cids = opts.clientId ? parseList(opts.clientId) : [];
  if (ids.length + cids.length === 0) throw new ActionableError('pass --order-id or --client-id');
  return [...ids.map((ordId) => ({ instId: opts.symbol, ordId })), ...cids.map((clOrdId) => ({ instId: opts.symbol, clOrdId }))];
}

/** Every pending order matching the filter (pages of 100 by ordId). */
async function allPending(c: OkxClient, filter: { instType?: OkxInstType; instId?: string; instFamily?: string }) {
  const out: Awaited<ReturnType<OkxClient['getOrdersPending']>> = [];
  let after: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await c.getOrdersPending({ ...filter, after, limit: 100 });
    out.push(...page);
    if (page.length < 100) break;
    after = page[page.length - 1].ordId;
  }
  return out;
}

const listParams = (): ParamDef[] => [
  P.instFamily(),
  P.instId(),
  { name: 'ordType', flag: '-t, --type', desc: 'order types, comma separated' },
  { name: 'state', desc: 'state filter' },
  P.after('records earlier than this ordId'),
  P.before('records newer than this ordId'),
  P.limit(),
];

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, amend, cancel and query orders; fills (credentials required)');

  orderOptions(writeCommand(order, 'place', 'Place an order (TP/SL attachable)'))
    .option('--exp-time <time>', 'request expiry (expTime header): discarded if the server receives it later', time('exp-time'))
    .action(
      action(async (opts) => {
        const { order: req, notes } = await prepareOrder(opts);
        const preview = { exchange: ID, action: 'order.place', request: req, note: notes.join('; ') || undefined };
        if (!confirmWrite(opts, preview)) return;
        return privateClient().placeOrder(req, { expTime: opts.expTime });
      }),
    );

  orderOptions(readCommand(order, 'precheck', 'Margin/position impact of an order without placing it (POST /trade/order-precheck)')).action(
    action(async (opts) => {
      const { order: req } = await prepareOrder(opts);
      return privateClient().orderPrecheck(req);
    }),
  );

  writeCommand(order, 'batch-place', 'Place up to 20 orders (native OKX order objects)')
    .requiredOption('--orders <json>', 'array of order objects (instId, tdMode, side, ordType, sz, px, …) or @file', jsonArray('orders'))
    .option('--exp-time <time>', 'request expiry (expTime header)', time('exp-time'))
    .action(
      action(async (opts) => {
        const orders = opts.orders as OkxPlaceOrderRequest[];
        if (orders.length > 20) throw new ActionableError('at most 20 orders per batch');
        orders.forEach((o) => OkxClient.validateOrder(o));
        if (!confirmWrite(opts, { exchange: ID, action: 'order.batch-place', request: orders })) return;
        return privateClient().placeBatchOrders(orders, { expTime: opts.expTime });
      }),
    );

  writeCommand(order, 'cancel', 'Cancel order(s) by id (several ids → batch cancel)')
    .requiredOption('-s, --symbol <instId>', 'instrument id')
    .option('--order-id <ids>', 'ordId(s), comma separated')
    .option('--client-id <ids>', 'clOrdId(s), comma separated')
    .action(
      action(async (opts) => {
        const targets = cancelTargets(opts);
        if (targets.length > 20) throw new ActionableError('at most 20 orders per cancel');
        const single = targets.length === 1;
        if (!confirmWrite(opts, { exchange: ID, action: single ? 'order.cancel' : 'order.batch-cancel', request: single ? targets[0] : targets })) return;
        const c = privateClient();
        return single ? c.cancelOrder(targets[0]) : c.cancelBatchOrders(targets);
      }),
    );

  writeCommand(order, 'batch-cancel', 'Cancel up to 20 orders across instruments')
    .requiredOption('--orders <json>', '[{"instId":"BTC-USDT","ordId":"…"}, …] or @file', jsonArray('orders'))
    .action(
      action(async (opts) => {
        const orders = opts.orders as OkxCancelOrderRequest[];
        if (!confirmWrite(opts, { exchange: ID, action: 'order.batch-cancel', request: orders })) return;
        return privateClient().cancelBatchOrders(orders);
      }),
    );

  writeCommand(order, 'cancel-all', 'Cancel every pending order matching the filter (lists them, then batch-cancels 20 at a time)')
    .option('-s, --symbol <instId>', 'only this instrument')
    .option('--inst-type <type>', 'only this instrument type', oneOf(['SPOT', 'MARGIN', 'SWAP', 'FUTURES', 'OPTION'] as const, 'inst-type'))
    .option('--inst-family <family>', 'only this instrument family')
    .action(
      action(async (opts) => {
        const filter = { instId: opts.symbol, instType: opts.instType, instFamily: opts.instFamily };
        const preview = { exchange: ID, action: 'order.cancel-all', request: filter, note: 'lists pending orders (GET /trade/orders-pending) and cancels them via /trade/cancel-batch-orders' };
        if (!confirmWrite(opts, preview)) return;
        const c = privateClient();
        const pending = await allPending(c, filter);
        const results: unknown[] = [];
        for (let i = 0; i < pending.length; i += 20) {
          const chunk = pending.slice(i, i + 20).map((o) => ({ instId: o.instId, ordId: o.ordId }));
          results.push(...(await c.cancelBatchOrders(chunk)));
        }
        return results.length ? results : { canceled: 0 };
      }),
    );

  writeCommand(order, 'amend', 'Amend price and/or size of a pending order (newSz = new TOTAL size)')
    .requiredOption('-s, --symbol <instId>', 'instrument id')
    .option('--order-id <ordId>', 'order id')
    .option('--client-id <clOrdId>', 'client order id')
    .option('--new-qty <qty>', 'new total size (unit per --qty-unit)', dec('new-qty'))
    .option('--qty-unit <unit>', 'contracts (default) | coin', oneOf(['contracts', 'coin'] as const, 'qty-unit'), 'contracts')
    .option('--new-price <px>', 'new price', dec('new-price'))
    .option('--new-px-usd <px>', 'OPTION: new price in USD', dec('new-px-usd'))
    .option('--new-px-vol <iv>', 'OPTION: new price as implied volatility', dec('new-px-vol'))
    .option('--speed-bump <v>', 'EVENTS non-post-only orders: 1', oneOf(['1'] as const, 'speed-bump'))
    .option('--rpi-taker-access', 'the amended order may take RPI liquidity (not inherited; repeat on every amend)')
    .option('--rpi-px-round', 'RPI maker orders: round a price that breaks the spacing rule')
    .option('--cxl-on-fail', 'cancel the order if the amendment fails')
    .option('--req-id <id>', 'client request id for this amendment')
    .option('--px-amend-type <t>', '1 = clamp into price limit', oneOf(['0', '1'] as const, 'px-amend-type'))
    .option('--attach <json>', 'attachAlgoOrds amendments (attachAlgoId, newTpTriggerPx, …) or @file', jsonArray('attach'))
    .option('--exp-time <time>', 'request expiry (expTime header)', time('exp-time'))
    .action(
      action(async (opts) => {
        if (!opts.orderId && !opts.clientId) throw new ActionableError('pass --order-id or --client-id');
        if (opts.newQty === undefined && opts.newPrice === undefined && opts.newPxUsd === undefined && opts.newPxVol === undefined && !opts.attach) {
          throw new ActionableError('pass --new-qty, --new-price (--new-px-usd / --new-px-vol) or --attach');
        }
        const notes: string[] = [];
        let newSz: string | undefined;
        if (opts.newQty !== undefined) {
          const instType = instTypeOf(opts.symbol);
          const inst = opts.qtyUnit === 'coin' && isContractInstType(instType) ? await publicClient().getInstrument(instType, opts.symbol) : undefined;
          const r = qtyToSz(opts.newQty, opts.qtyUnit, inst);
          newSz = r.sz;
          if (r.note) notes.push(r.note);
        }
        const req: OkxAmendOrderRequest = {
          instId: opts.symbol,
          ordId: opts.orderId,
          clOrdId: opts.clientId,
          newSz,
          newPx: opts.newPrice,
          newPxUsd: opts.newPxUsd,
          newPxVol: opts.newPxVol,
          speedBump: opts.speedBump,
          rpiTakerAccess: opts.rpiTakerAccess ? true : undefined,
          rpiPxRound: opts.rpiPxRound ? true : undefined,
          cxlOnFail: opts.cxlOnFail ? true : undefined,
          reqId: opts.reqId,
          pxAmendType: opts.pxAmendType,
          attachAlgoOrds: opts.attach,
        };
        for (const k of Object.keys(req)) if (req[k] === undefined) delete req[k];
        if (!confirmWrite(opts, { exchange: ID, action: 'order.amend', request: req, note: notes.join('; ') || undefined })) return;
        return privateClient().amendOrder(req, { expTime: opts.expTime });
      }),
    );

  writeCommand(order, 'batch-amend', 'Amend up to 20 orders')
    .requiredOption('--orders <json>', '[{"instId":"…","ordId":"…","newPx":"…"}, …] or @file', jsonArray('orders'))
    .option('--exp-time <time>', 'request expiry (expTime header)', time('exp-time'))
    .action(
      action(async (opts) => {
        const orders = opts.orders as OkxAmendOrderRequest[];
        if (!confirmWrite(opts, { exchange: ID, action: 'order.batch-amend', request: orders })) return;
        return privateClient().amendBatchOrders(orders, { expTime: opts.expTime });
      }),
    );

  writeCommand(order, 'cancel-all-after <seconds>', 'Dead-man switch: cancel all orders after N seconds (0 = off, else 10-120); repeat to extend')
    .option('--tag <tag>', 'only orders with this tag')
    .action(
      action(async (seconds: string, opts) => {
        const n = Number(seconds);
        if (!Number.isInteger(n) || (n !== 0 && (n < 10 || n > 120))) throw new ActionableError('seconds must be 0 or 10-120');
        const req = { timeOut: String(n), tag: opts.tag };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all-after', request: req })) return;
        return privateClient().cancelAllAfter(req);
      }),
    );

  writeCommand(order, 'mass-cancel', 'Cancel all MMP orders of an OPTION instrument family (optionally lock new MMP orders for N ms)')
    .requiredOption('--inst-family <family>', 'option instrument family, e.g. BTC-USD')
    .option('--lock-interval <ms>', 'lock interval in ms, 0-10000 (default 0)', int('lock-interval'))
    .action(
      action(async (opts) => {
        if (opts.lockInterval !== undefined && (opts.lockInterval < 0 || opts.lockInterval > 10_000)) throw new ActionableError('--lock-interval must be 0-10000');
        const req = { instType: 'OPTION' as const, instFamily: String(opts.instFamily), lockInterval: opts.lockInterval === undefined ? undefined : String(opts.lockInterval) };
        if (req.lockInterval === undefined) delete req.lockInterval;
        if (!confirmWrite(opts, { exchange: ID, action: 'order.mass-cancel', request: req })) return;
        return privateClient().massCancel(req);
      }),
    );

  readCommand(order, 'get', 'One order (pending or finished) by ordId or clOrdId')
    .requiredOption('-s, --symbol <instId>', 'instrument id')
    .option('--order-id <ordId>', 'order id')
    .option('--client-id <clOrdId>', 'client order id (latest match)')
    .action(
      action(async (opts) => {
        if (!opts.orderId && !opts.clientId) throw new ActionableError('pass --order-id or --client-id');
        return privateClient().getOrder({ instId: opts.symbol, ordId: opts.orderId, clOrdId: opts.clientId });
      }),
    );

  endpoint(order, {
    cmd: 'open',
    desc: 'Pending orders',
    auth: true,
    params: [P.instType(false), ...listParams()],
    run: (c, p) => c.getOrdersPending(p as never),
  });

  endpoint(order, {
    cmd: 'history',
    desc: 'Finished orders: 7 days (--archive: 3 months). Unfilled canceled orders are kept 2 h',
    auth: true,
    params: [
      P.instType(true),
      ...listParams(),
      { name: 'category', desc: 'twap | adl | full_liquidation | partial_liquidation | delivery | ddh' },
      P.begin(),
      P.end(),
      { name: 'archive', desc: 'orders-history-archive (3 months)', kind: 'flag' },
    ],
    run: (c, p) => {
      const { archive, ...rest } = p;
      return archive ? c.getOrdersHistoryArchive(rest as never) : c.getOrdersHistory(rest as never);
    },
  });

  endpoint(order, {
    cmd: 'fills',
    desc: 'Fills: 3 days (--history: 3 months, needs --inst-type)',
    auth: true,
    params: [
      P.instType(false),
      P.instFamily(),
      P.instId(),
      { name: 'ordId', flag: '--order-id', desc: 'order id' },
      { name: 'subType', desc: 'transaction type (1 buy, 2 sell, 3 open long, …)' },
      P.after('records earlier than this billId'),
      P.before('records newer than this billId'),
      P.begin(),
      P.end(),
      P.limit(),
      { name: 'history', desc: 'fills-history (3 months)', kind: 'flag' },
    ],
    run: (c, p) => {
      const { history, ...rest } = p;
      return history ? c.getFillsHistory(rest as never) : c.getFills(rest);
    },
  });

  endpoint(order, { cmd: 'rate-limit', desc: 'Sub-account order rate limit and fill ratio', auth: true, run: (c) => c.getAccountRateLimit() });

}
