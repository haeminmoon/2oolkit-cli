import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { OKX_ALGO_ORD_TYPES, OKX_TD_MODES, OKX_TRIGGER_PX_TYPES } from '../constants';
import type { OkxAlgoOrdType, OkxAmendAlgoRequest, OkxCancelAlgoRequest, OkxInstrument, OkxPlaceAlgoOrderRequest, OkxPosSide, OkxSide, OkxTdMode } from '../types';
import { instTypeOf, isContractInstType } from '../units';
import { defaultTdMode, qtyToSz, type QtyUnit } from './order';
import { dec, endpoint, ID, jsonArray, jsonObject, P, privateClient, publicClient } from './shared';

export interface AlgoFlags {
  symbol: string;
  side: OkxSide;
  type: OkxAlgoOrdType;
  tdMode?: OkxTdMode;
  posSide?: OkxPosSide;
  ccy?: string;
  tag?: string;
  tgtCcy?: 'base_ccy' | 'quote_ccy';
  clientId?: string;
  closeFraction?: string;
  tradeQuoteCcy?: string;
  reduceOnly?: boolean;
  // conditional / oco
  tpTriggerPrice?: string;
  tpPrice?: string;
  tpTriggerType?: string;
  tpKind?: 'condition' | 'limit';
  slTriggerPrice?: string;
  slPrice?: string;
  slTriggerType?: string;
  cxlOnClosePos?: boolean;
  // trigger
  triggerPrice?: string;
  orderPrice?: string;
  triggerType?: string;
  advanceOrdType?: 'fok' | 'ioc' | 'chase';
  chaseParams?: Record<string, unknown>[];
  attach?: Record<string, unknown>[];
  // trailing
  callbackRatio?: string;
  callbackSpread?: string;
  activePrice?: string;
  // twap / iceberg
  pxVar?: string;
  pxSpread?: string;
  szLimit?: string;
  pxLimit?: string;
  timeInterval?: string;
  lmtOrderNumber?: string;
  aggressiveness?: 'radical' | 'mid' | 'conservative';
  triggerParams?: Record<string, unknown>[];
  // chase
  chaseType?: 'distance' | 'ratio';
  chaseVal?: string;
  maxChaseType?: 'distance' | 'ratio';
  maxChaseVal?: string;
  extra?: Record<string, unknown>;
}

const req = (cond: unknown, msg: string) => {
  if (!cond) throw new ActionableError(msg);
};

/**
 * CLI flags + resolved sz → POST /trade/order-algo body, with the per-type requirements from the docs:
 *   conditional     TP and/or SL (trigger + order price; -1 = market)        one-way stop
 *   oco             TP and SL                                                 one-cancels-the-other
 *   trigger         triggerPx + orderPx (-1 = market) | advanceOrdType chase
 *   move_order_stop callbackRatio XOR callbackSpread [+ activePx]            trailing stop
 *   twap            szLimit, pxLimit, timeInterval, pxVar XOR pxSpread
 *   smart_iceberg   szLimit, lmtOrderNumber, aggressiveness [+ pxLimit, triggerParams]
 *   chase           [chaseType/chaseVal, maxChaseType+maxChaseVal]           FUTURES/SWAP
 * sz or closeFraction ("1" = whole position, conditional/oco on FUTURES/SWAP) is required.
 */
export function buildOkxAlgoOrder(f: AlgoFlags, sz?: string): OkxPlaceAlgoOrderRequest {
  req(sz !== undefined || f.closeFraction !== undefined, 'pass --qty or --close-fraction 1');
  const o: OkxPlaceAlgoOrderRequest = {
    instId: f.symbol,
    tdMode: f.tdMode ?? defaultTdMode(f.symbol),
    side: f.side,
    ordType: f.type,
    sz,
    posSide: f.posSide,
    ccy: f.ccy,
    tag: f.tag,
    tgtCcy: f.tgtCcy,
    algoClOrdId: f.clientId,
    closeFraction: f.closeFraction,
    tradeQuoteCcy: f.tradeQuoteCcy,
    reduceOnly: f.reduceOnly ? true : undefined,
  };
  const tp = f.tpTriggerPrice !== undefined || (f.tpKind === 'limit' && f.tpPrice !== undefined);
  const sl = f.slTriggerPrice !== undefined;
  switch (f.type) {
    case 'conditional':
    case 'oco':
      req(f.type === 'oco' ? tp && sl : tp || sl, f.type === 'oco' ? 'oco needs both --tp-trigger-price and --sl-trigger-price' : 'conditional needs --tp-trigger-price and/or --sl-trigger-price');
      if (tp) {
        o.tpTriggerPx = f.tpTriggerPrice;
        o.tpOrdPx = f.tpPrice ?? '-1';
        o.tpTriggerPxType = f.tpTriggerType as OkxPlaceAlgoOrderRequest['tpTriggerPxType'];
        o.tpOrdKind = f.tpKind;
      }
      if (sl) {
        o.slTriggerPx = f.slTriggerPrice;
        o.slOrdPx = f.slPrice ?? '-1';
        o.slTriggerPxType = f.slTriggerType as OkxPlaceAlgoOrderRequest['slTriggerPxType'];
      }
      if (f.cxlOnClosePos) o.cxlOnClosePos = true;
      break;
    case 'trigger':
      req(f.triggerPrice, 'trigger needs --trigger-price');
      req(f.orderPrice !== undefined || f.advanceOrdType === 'chase', 'trigger needs --order-price (-1 = market) unless --advance-ord-type chase');
      o.triggerPx = f.triggerPrice;
      o.orderPx = f.orderPrice;
      o.triggerPxType = f.triggerType as OkxPlaceAlgoOrderRequest['triggerPxType'];
      o.advanceOrdType = f.advanceOrdType;
      if (f.advanceOrdType === 'chase') req(f.chaseParams, '--advance-ord-type chase needs --chase-params');
      o.advChaseParams = f.chaseParams;
      o.attachAlgoOrds = f.attach as OkxPlaceAlgoOrderRequest['attachAlgoOrds'];
      break;
    case 'move_order_stop':
      req((f.callbackRatio === undefined) !== (f.callbackSpread === undefined), 'trailing stop needs exactly one of --callback-ratio / --callback-spread');
      o.callbackRatio = f.callbackRatio;
      o.callbackSpread = f.callbackSpread;
      o.activePx = f.activePrice;
      break;
    case 'twap':
      req(f.szLimit && f.pxLimit && f.timeInterval, 'twap needs --sz-limit, --px-limit and --time-interval');
      req((f.pxVar === undefined) !== (f.pxSpread === undefined), 'twap needs exactly one of --px-var / --px-spread');
      Object.assign(o, { pxVar: f.pxVar, pxSpread: f.pxSpread, szLimit: f.szLimit, pxLimit: f.pxLimit, timeInterval: f.timeInterval });
      break;
    case 'smart_iceberg':
      req(f.szLimit && f.lmtOrderNumber && f.aggressiveness, 'smart_iceberg needs --sz-limit, --lmt-order-number and --aggressiveness');
      Object.assign(o, { szLimit: f.szLimit, lmtOrderNumber: f.lmtOrderNumber, aggressiveness: f.aggressiveness, pxLimit: f.pxLimit, triggerParams: f.triggerParams });
      break;
    case 'chase':
      req((f.maxChaseType === undefined) === (f.maxChaseVal === undefined), '--max-chase-type and --max-chase-val go together');
      Object.assign(o, { chaseType: f.chaseType, chaseVal: f.chaseVal, maxChaseType: f.maxChaseType, maxChaseVal: f.maxChaseVal });
      break;
  }
  Object.assign(o, f.extra ?? {});
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

export function registerAlgoCommands(cmd: Command): void {
  const algo = cmd.command('algo').description('Algo orders: TP/SL (conditional, oco), trigger, trailing, TWAP, iceberg, chase (credentials required)');

  writeCommand(algo, 'place', 'Place an algo order')
    .requiredOption('-s, --symbol <instId>', 'instrument id')
    .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .requiredOption('-t, --type <ordType>', OKX_ALGO_ORD_TYPES.join(' | '), oneOf(OKX_ALGO_ORD_TYPES, 'type'))
    .option('-q, --qty <qty>', 'size (unit per --qty-unit)', dec('qty'))
    .option('--qty-unit <unit>', 'contracts (default) | coin', oneOf(['contracts', 'coin'] as const, 'qty-unit'), 'contracts')
    .option('--close-fraction <f>', 'conditional/oco on FUTURES/SWAP: 1 = close the whole position (instead of --qty)', oneOf(['1'] as const, 'close-fraction'))
    .option('--td-mode <mode>', `trade mode: ${OKX_TD_MODES.join(' | ')} (default: cash for SPOT, cross otherwise)`, oneOf(OKX_TD_MODES, 'td-mode'))
    .option('--pos-side <side>', 'long | short (long_short_mode) | net', oneOf(['long', 'short', 'net'] as const, 'pos-side'))
    .option('--ccy <ccy>', 'margin currency')
    .option('--tag <tag>', 'order tag (1-16 alphanumerics)')
    .option('--tgt-ccy <ccy>', 'SPOT market buy conditional: base_ccy | quote_ccy', oneOf(['base_ccy', 'quote_ccy'] as const, 'tgt-ccy'))
    .option('--client-id <algoClOrdId>', 'client algo id (1-32 alphanumerics)')
    .option('--trade-quote-ccy <ccy>', 'SPOT quote currency')
    .option('--reduce-only', 'reduce-only')
    .option('--tp-trigger-price <px>', '[conditional/oco] take-profit trigger price', dec('tp-trigger-price'))
    .option('--tp-price <px>', '[conditional/oco] take-profit order price (-1 = market, default)')
    .option('--tp-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'tp-trigger-type'))
    .option('--tp-kind <kind>', 'condition (default) | limit', oneOf(['condition', 'limit'] as const, 'tp-kind'))
    .option('--sl-trigger-price <px>', '[conditional/oco] stop-loss trigger price', dec('sl-trigger-price'))
    .option('--sl-price <px>', '[conditional/oco] stop-loss order price (-1 = market, default)')
    .option('--sl-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'sl-trigger-type'))
    .option('--cxl-on-close-pos', '[conditional/oco] cancel when the position is fully closed (needs --reduce-only)')
    .option('--trigger-price <px>', '[trigger] activation price', dec('trigger-price'))
    .option('--order-price <px>', '[trigger] order price once triggered (-1 = market)')
    .option('--trigger-type <t>', '[trigger] last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'trigger-type'))
    .option('--advance-ord-type <t>', '[trigger] fok | ioc | chase', oneOf(['fok', 'ioc', 'chase'] as const, 'advance-ord-type'))
    .option('--chase-params <json>', '[trigger chase] advChaseParams array or @file', jsonArray('chase-params'))
    .option('--attach <json>', '[trigger] attachAlgoOrds (TP/SL after fill) or @file', jsonArray('attach'))
    .option('--callback-ratio <r>', '[move_order_stop] callback ratio, 0.01 = 1%', dec('callback-ratio'))
    .option('--callback-spread <d>', '[move_order_stop] callback price distance', dec('callback-spread'))
    .option('--active-price <px>', '[move_order_stop] activation price', dec('active-price'))
    .option('--px-var <r>', '[twap] price variance ratio 0.0001-0.01', dec('px-var'))
    .option('--px-spread <d>', '[twap] price variance constant', dec('px-spread'))
    .option('--sz-limit <sz>', '[twap] average slice size / [smart_iceberg] min size per execution', dec('sz-limit'))
    .option('--px-limit <px>', '[twap/smart_iceberg] price limit', dec('px-limit'))
    .option('--time-interval <sec>', '[twap] seconds between slices')
    .option('--lmt-order-number <n>', '[smart_iceberg] number of limit order splits')
    .option('--aggressiveness <a>', '[smart_iceberg] radical | mid | conservative', oneOf(['radical', 'mid', 'conservative'] as const, 'aggressiveness'))
    .option('--trigger-params <json>', '[smart_iceberg] triggerParams array or @file', jsonArray('trigger-params'))
    .option('--chase-type <t>', '[chase] distance (default) | ratio', oneOf(['distance', 'ratio'] as const, 'chase-type'))
    .option('--chase-val <v>', '[chase] distance or ratio from best bid/ask', dec('chase-val'))
    .option('--max-chase-type <t>', '[chase] distance | ratio', oneOf(['distance', 'ratio'] as const, 'max-chase-type'))
    .option('--max-chase-val <v>', '[chase] maximum chase distance/ratio', dec('max-chase-val'))
    .option('--extra <json>', 'extra raw fields merged into the body', jsonObject('extra'))
    .action(
      action(async (opts) => {
        let sz: string | undefined;
        let note: string | undefined;
        if (opts.qty !== undefined) {
          const instType = instTypeOf(opts.symbol);
          let inst: OkxInstrument | undefined;
          if (opts.qtyUnit === 'coin' && isContractInstType(instType)) inst = await publicClient().getInstrument(instType, opts.symbol);
          ({ sz, note } = qtyToSz(opts.qty, opts.qtyUnit as QtyUnit, inst));
        }
        const body = buildOkxAlgoOrder(opts as AlgoFlags, sz);
        if (!confirmWrite(opts, { exchange: ID, action: 'algo.place', request: body, note })) return;
        return privateClient().placeAlgoOrder(body);
      }),
    );

  writeCommand(algo, 'cancel', 'Cancel algo orders (up to 10)')
    .option('-s, --symbol <instId>', 'instrument id (with --algo-id / --client-id)')
    .option('--algo-id <ids>', 'algoId(s), comma separated')
    .option('--client-id <ids>', 'algoClOrdId(s), comma separated')
    .option('--orders <json>', '[{"instId":"…","algoId":"…"}, …] or @file', jsonArray('orders'))
    .action(
      action(async (opts) => {
        let orders: OkxCancelAlgoRequest[];
        if (opts.orders) orders = opts.orders as OkxCancelAlgoRequest[];
        else {
          if (!opts.symbol) throw new ActionableError('pass -s/--symbol with --algo-id/--client-id, or --orders');
          const ids = opts.algoId ? parseList(opts.algoId) : [];
          const cids = opts.clientId ? parseList(opts.clientId) : [];
          orders = [...ids.map((algoId) => ({ instId: opts.symbol, algoId })), ...cids.map((algoClOrdId) => ({ instId: opts.symbol, algoClOrdId }))];
        }
        if (orders.length === 0) throw new ActionableError('nothing to cancel: pass --algo-id, --client-id or --orders');
        if (!confirmWrite(opts, { exchange: ID, action: 'algo.cancel', request: orders })) return;
        return privateClient().cancelAlgoOrders(orders);
      }),
    );

  writeCommand(algo, 'amend', 'Amend a pending TP/SL (conditional/oco) or trigger order')
    .requiredOption('-s, --symbol <instId>', 'instrument id')
    .option('--algo-id <id>', 'algo id')
    .option('--client-id <id>', 'client algo id')
    .option('--new-qty <qty>', 'new size (native unit)', dec('new-qty'))
    .option('--new-tp-trigger-price <px>', 'new TP trigger price (0 deletes the TP)')
    .option('--new-tp-price <px>', 'new TP order price (-1 = market)')
    .option('--new-tp-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'new-tp-trigger-type'))
    .option('--new-sl-trigger-price <px>', 'new SL trigger price (0 deletes the SL)')
    .option('--new-sl-price <px>', 'new SL order price (-1 = market)')
    .option('--new-sl-trigger-type <t>', 'last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'new-sl-trigger-type'))
    .option('--new-trigger-price <px>', '[trigger] new trigger price')
    .option('--new-order-price <px>', '[trigger] new order price (-1 = market)')
    .option('--new-trigger-type <t>', '[trigger] last | index | mark', oneOf(OKX_TRIGGER_PX_TYPES, 'new-trigger-type'))
    .option('--attach <json>', '[trigger] attachAlgoOrds amendments or @file', jsonArray('attach'))
    .option('--chase-params <json>', '[trigger chase] advChaseParams amendments or @file', jsonArray('chase-params'))
    .option('--cxl-on-fail', 'cancel the algo order if the amendment fails')
    .option('--req-id <id>', 'client request id')
    .action(
      action(async (opts) => {
        if (!opts.algoId && !opts.clientId) throw new ActionableError('pass --algo-id or --client-id');
        const body: OkxAmendAlgoRequest = {
          instId: opts.symbol,
          algoId: opts.algoId,
          algoClOrdId: opts.clientId,
          cxlOnFail: opts.cxlOnFail ? true : undefined,
          reqId: opts.reqId,
          newSz: opts.newQty,
          newTpTriggerPx: opts.newTpTriggerPrice,
          newTpOrdPx: opts.newTpPrice,
          newTpTriggerPxType: opts.newTpTriggerType,
          newSlTriggerPx: opts.newSlTriggerPrice,
          newSlOrdPx: opts.newSlPrice,
          newSlTriggerPxType: opts.newSlTriggerType,
          newTriggerPx: opts.newTriggerPrice,
          newOrdPx: opts.newOrderPrice,
          newTriggerPxType: opts.newTriggerType,
          attachAlgoOrds: opts.attach,
          advChaseParams: opts.chaseParams,
        };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        if (!confirmWrite(opts, { exchange: ID, action: 'algo.amend', request: body })) return;
        return privateClient().amendAlgoOrder(body);
      }),
    );

  readCommand(algo, 'get', 'One algo order by algoId or algoClOrdId')
    .option('--algo-id <id>', 'algo id')
    .option('--client-id <id>', 'client algo id')
    .action(
      action(async (opts) => {
        if (!opts.algoId && !opts.clientId) throw new ActionableError('pass --algo-id or --client-id');
        return privateClient().getAlgoOrder({ algoId: opts.algoId, algoClOrdId: opts.clientId });
      }),
    );

  const typeParam = { name: 'ordType', flag: '-t, --type', desc: `algo type(s): ${OKX_ALGO_ORD_TYPES.join(' | ')} (conditional,oco together allowed)`, required: true };
  endpoint(algo, {
    cmd: 'open',
    desc: 'Pending algo orders',
    auth: true,
    params: [typeParam, { name: 'algoId', desc: 'algo id' }, P.instType(false, ['SPOT', 'SWAP', 'FUTURES', 'MARGIN']), P.instId(), P.after('records earlier than this algoId'), P.before('records newer than this algoId'), P.limit()],
    run: (c, p) => c.getAlgoOrdersPending(p as never),
  });

  endpoint(algo, {
    cmd: 'history',
    desc: 'Finished algo orders (3 months); needs --state or --algo-id',
    auth: true,
    params: [
      typeParam,
      { name: 'state', desc: 'effective | canceled | order_failed', choices: ['effective', 'canceled', 'order_failed'] },
      { name: 'algoId', desc: 'algo id' },
      P.instType(false, ['SPOT', 'SWAP', 'FUTURES', 'MARGIN']),
      P.instId(),
      P.after('records earlier than this algoId'),
      P.before('records newer than this algoId'),
      P.limit(),
    ],
    run: (c, p) => c.getAlgoOrdersHistory(p as never),
  });
}
