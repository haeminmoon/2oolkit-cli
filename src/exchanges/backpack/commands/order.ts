import * as fs from 'fs';
import { Command } from 'commander';
import { confirmWrite, parseDecimal, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  ASSET_CLASSES,
  CANCEL_ORDER_TYPES,
  FILL_TYPES,
  MAX_BATCH_ORDERS,
  ORDER_TYPES,
  SELF_TRADE_PREVENTION,
  SLIPPAGE_TOLERANCE_TYPES,
  TIME_IN_FORCE,
  TRIGGER_BY,
} from '../constants';
import type {
  BackpackOrderType,
  BackpackSelfTradePrevention,
  BackpackSide,
  BackpackSlippageToleranceType,
  BackpackTimeInForce,
  BackpackTriggerBy,
  OrderExecutePayload,
} from '../types';
import {
  act,
  enumOf,
  exactlyOne,
  ID,
  paging,
  parseMarketType,
  parseMarketTypes,
  parseSide,
  parseUint32,
  privateClient,
  timeOpt,
  withPaging,
} from './shared';

export const parseOrderType = enumOf(ORDER_TYPES, 'type') as (v: string) => BackpackOrderType;
export const parseTif = enumOf(TIME_IN_FORCE, 'tif') as (v: string) => BackpackTimeInForce;
export const parseStp = enumOf(SELF_TRADE_PREVENTION, 'stp') as (v: string) => BackpackSelfTradePrevention;
export const parseTriggerBy = enumOf(TRIGGER_BY, 'trigger-by', { mark: 'MarkPrice', last: 'LastPrice', index: 'IndexPrice' }) as (
  v: string,
) => BackpackTriggerBy;
const parseSlippageType = enumOf(SLIPPAGE_TOLERANCE_TYPES, 'slippage-type') as (v: string) => BackpackSlippageToleranceType;
const parseCancelType = enumOf(CANCEL_ORDER_TYPES, 'type', { resting: 'RestingLimitOrder', conditional: 'ConditionalOrder' });
const dec = (name: string) => (v: string) => parseDecimal(v, name);

export interface OrderFlags {
  symbol: string;
  side: BackpackSide;
  type: BackpackOrderType;
  qty?: string;
  quoteQty?: string;
  price?: string;
  tif?: BackpackTimeInForce;
  postOnly?: boolean;
  reduceOnly?: boolean;
  clientId?: number;
  stp?: BackpackSelfTradePrevention;
  triggerPrice?: string;
  triggerBy?: BackpackTriggerBy;
  triggerQty?: string;
  takeProfitPrice?: string;
  takeProfitLimitPrice?: string;
  takeProfitTriggerBy?: BackpackTriggerBy;
  stopLossPrice?: string;
  stopLossLimitPrice?: string;
  stopLossTriggerBy?: BackpackTriggerBy;
  autoLend?: boolean;
  autoLendRedeem?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
  slippage?: string;
  slippageType?: BackpackSlippageToleranceType;
}

/** CLI order flags → `POST /api/v1/order` body, with the docs' field rules checked up front. */
export function buildOrderPayload(o: OrderFlags): OrderExecutePayload {
  const fail = (msg: string, hint?: string) => {
    throw new ActionableError(msg, hint);
  };
  const isTrigger = o.triggerPrice !== undefined;
  if (o.type === 'Limit' && o.price === undefined) fail('limit orders need --price');
  if (o.type === 'Market' && o.price !== undefined) fail('--price is only for limit orders', 'use -t limit, or drop --price');
  if (o.quoteQty !== undefined && o.type !== 'Market') fail('--quote-qty is only for market orders');
  if (o.qty !== undefined && o.quoteQty !== undefined) fail('pass either --qty or --quote-qty, not both');
  if (o.qty === undefined && o.quoteQty === undefined && !(isTrigger && o.triggerQty !== undefined)) {
    fail(o.type === 'Market' ? 'market orders need --qty or --quote-qty' : 'limit orders need --qty');
  }
  if (o.postOnly && o.type !== 'Limit') fail('--post-only is only for limit orders');
  if (o.postOnly && (o.tif === 'IOC' || o.tif === 'FOK')) fail('--post-only cannot be combined with --tif IOC/FOK');
  if (!isTrigger && (o.triggerBy !== undefined || o.triggerQty !== undefined)) fail('--trigger-by / --trigger-qty need --trigger-price');
  if (o.takeProfitPrice === undefined && (o.takeProfitLimitPrice !== undefined || o.takeProfitTriggerBy !== undefined)) {
    fail('--take-profit-limit-price / --take-profit-trigger-by need --take-profit-price');
  }
  if (o.stopLossPrice === undefined && (o.stopLossLimitPrice !== undefined || o.stopLossTriggerBy !== undefined)) {
    fail('--stop-loss-limit-price / --stop-loss-trigger-by need --stop-loss-price');
  }
  if (o.slippageType !== undefined && o.slippage === undefined) fail('--slippage-type needs --slippage');

  const body: OrderExecutePayload = { symbol: o.symbol, side: o.side, orderType: o.type };
  const set = <K extends keyof OrderExecutePayload>(k: K, v: OrderExecutePayload[K] | undefined) => {
    if (v !== undefined) body[k] = v;
  };
  set('quantity', o.qty);
  set('quoteQuantity', o.quoteQty);
  set('price', o.price);
  set('timeInForce', o.tif);
  set('postOnly', o.postOnly || undefined);
  set('reduceOnly', o.reduceOnly || undefined);
  set('clientId', o.clientId);
  set('selfTradePrevention', o.stp);
  set('triggerPrice', o.triggerPrice);
  set('triggerBy', o.triggerBy);
  set('triggerQuantity', o.triggerQty);
  set('takeProfitTriggerPrice', o.takeProfitPrice);
  set('takeProfitLimitPrice', o.takeProfitLimitPrice);
  set('takeProfitTriggerBy', o.takeProfitTriggerBy);
  set('stopLossTriggerPrice', o.stopLossPrice);
  set('stopLossLimitPrice', o.stopLossLimitPrice);
  set('stopLossTriggerBy', o.stopLossTriggerBy);
  set('autoLend', o.autoLend || undefined);
  set('autoLendRedeem', o.autoLendRedeem || undefined);
  set('autoBorrow', o.autoBorrow || undefined);
  set('autoBorrowRepay', o.autoBorrowRepay || undefined);
  set('slippageTolerance', o.slippage);
  set('slippageToleranceType', o.slippageType);
  return body;
}

/** Validate a JSON batch (native OrderExecutePayload objects). */
export function parseBatchOrders(input: unknown): OrderExecutePayload[] {
  if (!Array.isArray(input)) throw new ActionableError('batch must be a JSON array of order objects');
  if (input.length === 0 || input.length > MAX_BATCH_ORDERS) throw new ActionableError(`batch must contain 1..${MAX_BATCH_ORDERS} orders`);
  input.forEach((o, i) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ActionableError(`order #${i + 1} is not an object`);
    const r = o as Record<string, unknown>;
    for (const k of ['symbol', 'side', 'orderType']) if (r[k] === undefined) throw new ActionableError(`order #${i + 1} is missing "${k}"`);
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'number' && !Number.isInteger(v)) {
        throw new ActionableError(`order #${i + 1}: "${k}" must be a decimal string, not a float`, `e.g. "${k}": "${v}"`);
      }
    }
  });
  return input as OrderExecutePayload[];
}

/** Common option set for create (exported so `position close` and tests can reuse the parsers). */
function addOrderOptions(c: Command): Command {
  return c
    .requiredOption('-s, --symbol <symbol>', 'market, e.g. SOL_USDC or SOL_USDC_PERP')
    .requiredOption('--side <side>', 'buy | sell (Bid | Ask)', parseSide)
    .requiredOption('-t, --type <type>', 'limit | market', parseOrderType)
    .option('-q, --qty <qty>', 'base quantity', dec('qty'))
    .option('--quote-qty <qty>', 'market orders: quote amount to spend (buy) / receive (sell)', dec('quote-qty'))
    .option('-p, --price <price>', 'limit price', dec('price'))
    .option('--tif <tif>', 'GTC | IOC | FOK', parseTif)
    .option('--post-only', 'maker only (limit orders); exempt from the taker speed bump')
    .option('--reduce-only', 'only reduce a futures position')
    .option('--client-id <id>', 'client order id (uint32)', (v) => parseUint32(v, 'client-id'))
    .option('--stp <mode>', 'self-trade prevention: RejectTaker | RejectMaker | RejectBoth', parseStp)
    .option('--trigger-price <price>', 'make this a conditional (trigger) order', dec('trigger-price'))
    .option('--trigger-by <ref>', 'MarkPrice | LastPrice | IndexPrice', parseTriggerBy)
    .option('--trigger-qty <qty>', 'trigger quantity for trigger orders', dec('trigger-qty'))
    .option('--take-profit-price <price>', 'attach a take-profit trigger', dec('take-profit-price'))
    .option('--take-profit-limit-price <price>', 'take-profit limit price (market TP when omitted)', dec('take-profit-limit-price'))
    .option('--take-profit-trigger-by <ref>', 'MarkPrice | LastPrice | IndexPrice', parseTriggerBy)
    .option('--stop-loss-price <price>', 'attach a stop-loss trigger', dec('stop-loss-price'))
    .option('--stop-loss-limit-price <price>', 'stop-loss limit price (market SL when omitted)', dec('stop-loss-limit-price'))
    .option('--stop-loss-trigger-by <ref>', 'MarkPrice | LastPrice | IndexPrice', parseTriggerBy)
    .option('--auto-lend', 'spot margin: lend proceeds')
    .option('--auto-lend-redeem', 'spot margin: redeem lends if needed')
    .option('--auto-borrow', 'spot margin: borrow if needed')
    .option('--auto-borrow-repay', 'spot margin: repay borrows with proceeds')
    .option('--slippage <value>', 'slippage tolerance', dec('slippage'))
    .option('--slippage-type <type>', 'TickSize | Percent', parseSlippageType);
}

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, query and cancel orders; order and fill history (credentials required)');

  addOrderOptions(writeCommand(order, 'create', 'Place an order (limit/market, trigger, TP/SL, spot margin)')).action(
    act(async (opts) => {
      const body = buildOrderPayload(opts as OrderFlags);
      if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: body })) return;
      return privateClient().executeOrder(body);
    }),
  );

  writeCommand(order, 'batch', `Place up to ${MAX_BATCH_ORDERS} orders in one request (native order objects)`)
    .option('--orders <json>', 'JSON array, e.g. \'[{"symbol":"SOL_USDC","side":"Bid","orderType":"Limit","price":"140","quantity":"1"}]\'')
    .option('--file <path>', 'read the JSON array from a file')
    .action(
      act(async (opts) => {
        exactlyOne(opts.orders, opts.file, '--orders or --file');
        const raw = opts.orders ?? fs.readFileSync(opts.file, 'utf-8');
        const orders = parseBatchOrders(parseJson(raw, 'orders'));
        if (!confirmWrite(opts, { exchange: ID, action: 'order.batch', request: orders, note: `${orders.length} orders` })) return;
        return privateClient().executeOrders(orders);
      }),
    );

  readCommand(order, 'get', 'One order resting on the book (by order id or client id)')
    .requiredOption('-s, --symbol <symbol>', 'market')
    .option('--order-id <id>', 'order id')
    .option('--client-id <id>', 'client order id', (v) => parseUint32(v, 'client-id'))
    .action(
      act((opts) => {
        exactlyOne(opts.orderId, opts.clientId, '--order-id or --client-id');
        return privateClient().getOrder({ symbol: opts.symbol, orderId: opts.orderId, clientId: opts.clientId });
      }),
    );

  readCommand(order, 'open', 'Open orders (all markets unless --symbol)')
    .option('-s, --symbol <symbol>', 'market')
    .option('--market-type <type>', 'SPOT | PERP | …', parseMarketType)
    .action(act((opts) => privateClient().getOpenOrders({ symbol: opts.symbol, marketType: opts.marketType })));

  writeCommand(order, 'cancel', 'Cancel one order (by order id or client id)')
    .requiredOption('-s, --symbol <symbol>', 'market')
    .option('--order-id <id>', 'order id')
    .option('--client-id <id>', 'client order id', (v) => parseUint32(v, 'client-id'))
    .action(
      act(async (opts) => {
        exactlyOne(opts.orderId, opts.clientId, '--order-id or --client-id');
        const ref = opts.orderId !== undefined ? { symbol: opts.symbol, orderId: opts.orderId } : { symbol: opts.symbol, clientId: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: ref })) return;
        return privateClient().cancelOrder(ref);
      }),
    );

  writeCommand(order, 'cancel-all', 'Cancel all open orders on a market, or on every market without --symbol')
    .option('-s, --symbol <symbol>', 'market (omit for every market)')
    .option('--type <type>', 'resting | conditional (RestingLimitOrder | ConditionalOrder)', parseCancelType)
    .action(
      act(async (opts) => {
        const body: { symbol?: string; orderType?: (typeof CANCEL_ORDER_TYPES)[number] } = {};
        if (opts.symbol) body.symbol = opts.symbol;
        if (opts.type) body.orderType = opts.type;
        const note = opts.symbol ? undefined : 'cancels open orders on EVERY market';
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancelAll', request: body, note })) return;
        return privateClient().cancelOpenOrders(body);
      }),
    );

  withPaging(readCommand(order, 'history', 'Order history (filled, cancelled, expired)'))
    .option('-s, --symbol <symbol>', 'market')
    .option('--order-id <id>', 'one order')
    .option('--strategy-id <id>', 'one strategy')
    .option('--market-type <types>', 'comma separated market types', parseMarketTypes)
    .option('--asset-class <class>', 'CRYPTO | STOCK', enumOf(ASSET_CLASSES, 'asset-class'))
    .action(
      act((opts) =>
        privateClient().getOrderHistory({
          symbol: opts.symbol,
          orderId: opts.orderId,
          strategyId: opts.strategyId,
          marketType: opts.marketType,
          assetClass: opts.assetClass,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(order, 'fills', 'Fill history (own trades, incl. liquidations/ADL unless --fill-type User)'))
    .option('-s, --symbol <symbol>', 'market')
    .option('--order-id <id>', 'one order')
    .option('--strategy-id <id>', 'one strategy')
    .option('--start <time>', 'from (inclusive; epoch ms/s or date)', timeOpt('start'))
    .option('--end <time>', 'to (exclusive; epoch ms/s or date)', timeOpt('end'))
    .option('--fill-type <type>', FILL_TYPES.join(' | '), enumOf(FILL_TYPES, 'fill-type'))
    .option('--market-type <types>', 'comma separated market types', parseMarketTypes)
    .option('--asset-class <class>', 'CRYPTO | STOCK', enumOf(ASSET_CLASSES, 'asset-class'))
    .action(
      act((opts) =>
        privateClient().getFills({
          symbol: opts.symbol,
          orderId: opts.orderId,
          strategyId: opts.strategyId,
          from: opts.start,
          to: opts.end,
          fillType: opts.fillType,
          marketType: opts.marketType,
          assetClass: opts.assetClass,
          ...paging(opts),
        }),
      ),
    );
}
