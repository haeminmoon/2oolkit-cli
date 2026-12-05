import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError, ExchangeError } from '../../../core/errors';
import type { QfexOrderType, QfexSide, QfexStopOrderType, QfexTimeInForce } from '../constants';
import { isQfexRejectedStatus } from '../constants';
import {
  buildAddOrderParams,
  buildCancelOrderParams,
  buildModifyOrderParams,
  buildModifyStopOrderParams,
  buildStopOrderParams,
  buildTwapParams,
  type WireParams,
} from '../orders';
import type { QfexOrderResponse } from '../types';
import { toPlain } from '../wire';
import {
  failIfRejected,
  ID,
  parseIso,
  parseSide,
  parseSymbol,
  parseUnixSeconds,
  privateClient,
  rows,
  timeoutOption,
  validateOrder,
  withSession,
} from './shared';

// ─── Flag → payload builders (pure; unit-tested) ─────────────────────────────────

export interface OrderCreateFlags {
  symbol: string;
  side: QfexSide;
  type: 'limit' | 'market' | 'alo';
  qty: string;
  price?: string;
  tif?: 'gtc' | 'ioc' | 'fok';
  reduceOnly?: boolean;
  dark?: boolean;
  tp?: string;
  sl?: string;
  clientId?: string;
}

/** CLI flags → add_order params. TIF defaults: GTC for limit/alo, IOC for market. */
export function buildOrderFromFlags(o: OrderCreateFlags): WireParams {
  const orderType = o.type.toUpperCase() as QfexOrderType;
  const tif = (o.tif?.toUpperCase() ?? (orderType === 'MARKET' ? 'IOC' : 'GTC')) as QfexTimeInForce;
  if (orderType !== 'MARKET' && !o.price) throw new ActionableError(`${o.type} orders require --price`);
  return buildAddOrderParams({
    symbol: o.symbol,
    side: o.side,
    orderType,
    timeInForce: tif,
    quantity: o.qty,
    price: orderType === 'MARKET' ? undefined : o.price,
    reduceOnly: o.reduceOnly,
    dark: o.dark,
    takeProfit: o.tp,
    stopLoss: o.sl,
    clientOrderId: o.clientId,
  });
}

export function parseStopType(v: string): QfexStopOrderType {
  const s = v.trim().toUpperCase().replace(/-/g, '_');
  if (s === 'TP' || s === 'TAKE_PROFIT') return 'TAKE_PROFIT';
  if (s === 'SL' || s === 'STOP_LOSS') return 'STOP_LOSS';
  throw new InvalidArgumentError('type must be take-profit (tp) or stop-loss (sl)');
}

/** Fill modify_order's mandatory fields (side, order_type, reduce_only, quantity, price) from the live order. */
export function mergeModify(
  flags: { symbol: string; orderId: string; side?: QfexSide; type?: string; reduceOnly?: boolean; qty?: string; price?: string; tp?: string; sl?: string },
  current?: QfexOrderResponse | null,
): WireParams {
  const pick = <T>(flag: T | undefined, live: T | undefined, name: string): T => {
    if (flag !== undefined) return flag;
    if (live !== undefined && live !== null) return live;
    throw new ActionableError(`cannot determine ${name} for order ${flags.orderId}`, `pass --${name}`);
  };
  const liveType = current?.type;
  return buildModifyOrderParams({
    orderId: flags.orderId,
    symbol: flags.symbol,
    side: pick(flags.side, current?.side, 'side'),
    orderType: pick(flags.type?.toUpperCase(), liveType, 'type') as 'LIMIT' | 'MARKET' | 'ALO',
    reduceOnly: pick(flags.reduceOnly, current ? current.reduce_only === true : undefined, 'reduce-only'),
    quantity: pick(flags.qty, current?.quantity !== undefined ? String(current.quantity) : undefined, 'qty'),
    price: pick(flags.price, current?.price !== undefined ? String(current.price) : undefined, 'price'),
    takeProfit: flags.tp,
    stopLoss: flags.sl,
  });
}

export type ModifyFlags = Parameters<typeof mergeModify>[0];

/** Mandatory modify_order fields not given as flags (read from the live order with get_order when sent). */
export function modifyFieldsFromLiveOrder(flags: ModifyFlags): string[] {
  const missing: string[] = [];
  if (flags.side === undefined) missing.push('side');
  if (flags.type === undefined) missing.push('order_type');
  if (flags.reduceOnly === undefined) missing.push('reduce_only');
  if (flags.qty === undefined) missing.push('quantity');
  if (flags.price === undefined) missing.push('price');
  return missing;
}

export const FROM_LIVE_ORDER = '<from live order>';

/**
 * Dry-run payload for `order modify` without opening the trade WebSocket: the exact request when every mandatory field
 * is a flag, otherwise the known fields plus `<from live order>` placeholders for what get_order will supply.
 */
export function previewModify(flags: ModifyFlags): { params: Record<string, unknown>; fromLiveOrder: string[] } {
  const fromLiveOrder = modifyFieldsFromLiveOrder(flags);
  if (fromLiveOrder.length === 0) return { params: toPlain(mergeModify(flags)), fromLiveOrder };
  const placeholder = { side: 'BUY' as QfexSide, type: 'LIMIT', reduceOnly: false, qty: '1', price: '1' };
  const filled: ModifyFlags = {
    ...flags,
    side: flags.side ?? placeholder.side,
    type: flags.type ?? placeholder.type,
    reduceOnly: flags.reduceOnly ?? placeholder.reduceOnly,
    qty: flags.qty ?? placeholder.qty,
    price: flags.price ?? placeholder.price,
  };
  // Validate the given fields exactly as the real request will, then mask the placeholders.
  const params = toPlain<Record<string, unknown>>(mergeModify(filled));
  for (const f of fromLiveOrder) params[f] = FROM_LIVE_ORDER;
  return { params, fromLiveOrder };
}

const preview = (type: string, params: WireParams) => ({ type, params: toPlain(params) });

function failIfStatusRejected<T>(reply: T): T {
  const status = (reply as { status?: unknown } | null)?.status;
  if (typeof status === 'string' && isQfexRejectedStatus(status)) throw new ExchangeError(ID, status, `request rejected: ${status}`, reply);
  return reply;
}

const decimal = (name: string) => (v: string) => parseDecimal(v, name);

export function registerOrderCommands(cmd: Command): void {
  // ── order ──
  const order = cmd.command('order').description('Place, modify, cancel and query orders (trade WebSocket; credentials required)');

  writeCommand(order, 'create', 'Place a LIMIT / MARKET / ALO (post-only) order, optionally with attached TP/SL')
    .requiredOption('-s, --symbol <symbol>', 'e.g. AAPL-USD', parseSymbol)
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .option('-t, --type <type>', 'limit | market | alo', oneOf(['limit', 'market', 'alo'] as const, 'type'), 'limit')
    .requiredOption('-q, --qty <qty>', 'quantity (multiple of lot size)', decimal('qty'))
    .option('-p, --price <price>', 'limit price (limit/alo)', decimal('price'))
    .option('--tif <tif>', 'gtc | ioc | fok (default: gtc, market: ioc)', oneOf(['gtc', 'ioc', 'fok'] as const, 'tif'))
    .option('--reduce-only', 'only reduce the current position')
    .option('--dark', 'private order (rests privately / matches private liquidity only)')
    .option('--tp <price>', 'attached take-profit price', decimal('tp'))
    .option('--sl <price>', 'attached stop-loss price', decimal('sl'))
    .option('--client-id <id>', 'client order id, 1-36 chars (default: random UUID)')
    .option('--no-validate', 'skip the tick/lot/limit check against live refdata')
    .option('--no-wait', 'return the first reply only (no fill/terminal-status tracking)')
    .option('--settle <ms>', 'GTC orders: also report an immediate fill or cancel (e.g. crossing ALO) seen within this window', timeoutOption, 300)
    .option('--timeout <ms>', 'reply timeout (IOC/FOK/market: also the fill wait)', timeoutOption, 15_000)
    .action(
      action(async (opts) => {
        const params = buildOrderFromFlags(opts);
        if (opts.validate) {
          await validateOrder({ symbol: opts.symbol, orderType: String(params.order_type), side: opts.side, quantity: opts.qty, price: opts.price });
        }
        const immediate = params.order_time_in_force !== 'GTC';
        const note = params.order_type === 'ALO' ? undefined : 'LIMIT/MARKET orders pass a 500 ms speed bump before matching';
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: preview('add_order', params), note })) return;
        return withSession(
          async (s) => {
            if (!opts.wait) return failIfRejected(await s.sendAddOrder(params, opts.timeout));
            const terminalWaitMs = immediate ? opts.timeout : opts.settle;
            return failIfRejected(await s.sendAddOrderAndWait(params, { timeoutMs: opts.timeout, terminalWaitMs }));
          },
          ['order_responses', 'fills'],
        );
      }),
    );

  writeCommand(order, 'cancel', 'Cancel by order id (one order) or client id (every order of the symbol with that id)')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .option('--order-id <id>', 'exchange order id (UUID)')
    .option('--client-id <id>', 'client order id')
    .action(
      action(async (opts) => {
        if (!!opts.orderId === !!opts.clientId) throw new ActionableError('pass exactly one of --order-id or --client-id');
        const params = buildCancelOrderParams({
          symbol: opts.symbol,
          id: opts.orderId ?? opts.clientId,
          idType: opts.orderId ? 'order_id' : 'client_order_id',
        });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: preview('cancel_order', params) })) return;
        return withSession(async (s) =>
          failIfStatusRejected(await s.cancelOrder({ symbol: opts.symbol, id: String(params.order_id), idType: params.cancel_order_id_type as never })),
        );
      }),
    );

  writeCommand(order, 'cancel-all', 'Cancel every open order of the account (or of one symbol)')
    .option('-s, --symbol <symbol>', 'only this symbol', parseSymbol)
    .action(
      action(async (opts) => {
        const params = opts.symbol ? { symbol: opts.symbol } : {};
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all', request: { type: 'cancel_all_orders', params } })) return;
        return withSession(async (s) => s.cancelAllOrders(opts.symbol));
      }),
    );

  writeCommand(order, 'modify', 'Amend price / quantity / attached TP-SL (unspecified mandatory fields are read from the live order)')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('--order-id <id>', 'current order id (a successful modify returns a NEW id)')
    .option('-p, --price <price>', 'new price', decimal('price'))
    .option('-q, --qty <qty>', 'new quantity', decimal('qty'))
    .option('--tp <price>', 'attached take-profit (0 = none)', decimal('tp'))
    .option('--sl <price>', 'attached stop-loss (0 = none)', decimal('sl'))
    .option('--side <side>', 'must match the order (default: read from the order)', parseSide)
    .option('-t, --type <type>', 'limit | market | alo, must match (default: read from the order)', oneOf(['limit', 'market', 'alo'] as const, 'type'))
    .option('--reduce-only', 'the order is reduce-only (default: read from the order)')
    .option('--no-reduce-only', 'the order is not reduce-only')
    .action(
      action(async (opts) => {
        if (opts.price === undefined && opts.qty === undefined && opts.tp === undefined && opts.sl === undefined) {
          throw new ActionableError('nothing to change', 'pass --price, --qty, --tp or --sl');
        }
        const flags: ModifyFlags = { ...opts, orderId: opts.orderId };
        // The preview never opens the (authenticated) trade WebSocket: fields not given as flags are shown as
        // placeholders and read from the live order with get_order only once --yes is given.
        const { params: previewParams, fromLiveOrder } = previewModify(flags);
        const note = [
          fromLiveOrder.length ? `with --yes, ${fromLiveOrder.join(', ')} ${fromLiveOrder.length === 1 ? 'is' : 'are'} read from the live order (get_order) first` : '',
          'a successful modify returns a NEW order id',
          previewParams.order_type === 'ALO' ? '' : 'LIMIT/MARKET modifies pass a 500 ms speed bump',
        ]
          .filter(Boolean)
          .join('; ');
        if (!confirmWrite(opts, { exchange: ID, action: 'order.modify', request: { type: 'modify_order', params: previewParams }, note })) return;
        return withSession(async (s) => {
          let current: QfexOrderResponse | null | undefined;
          if (fromLiveOrder.length) {
            current = await s.getOrder(opts.symbol, opts.orderId);
            if (!current) throw new ActionableError(`order ${opts.orderId} is not an active order on ${opts.symbol}`, '2oolkit qfex order open');
          }
          const params = mergeModify(flags, current);
          return failIfStatusRejected(
            await s.modifyOrder({
              orderId: String(params.order_id),
              symbol: String(params.symbol),
              side: params.side as QfexSide,
              orderType: params.order_type as 'LIMIT',
              reduceOnly: params.reduce_only === true,
              quantity: String(params.quantity),
              price: String(params.price),
              takeProfit: params.take_profit !== undefined ? String(params.take_profit) : undefined,
              stopLoss: params.stop_loss !== undefined ? String(params.stop_loss) : undefined,
            }),
          );
        });
      }),
    );

  readCommand(order, 'get', 'One active order (filled/cancelled orders: see `order history`)')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('--order-id <id>', 'order id')
    .action(
      action(async (opts) =>
        withSession(async (s) => {
          const o = await s.getOrder(opts.symbol, opts.orderId);
          if (!o) throw new ActionableError(`no active order ${opts.orderId} on ${opts.symbol}`, '2oolkit qfex order history --order-id <id>');
          return o;
        }),
      ),
    );

  readCommand(order, 'open', 'Active orders (incl. partially filled); --json also lists active TWAPs')
    .option('-s, --symbol <symbol>', 'symbol filter', parseSymbol)
    .option('--limit <n>', 'max rows', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseInteger(v, 'offset'))
    .action(
      action(async (opts) => {
        const res = await withSession((s) => s.getUserOrders({ symbol: opts.symbol, limit: opts.limit, offset: opts.offset }));
        return opts.json || opts.output === 'json' ? res : res.orders;
      }),
    );

  readCommand(order, 'history', 'Historic (filled or terminally closed) orders')
    .option('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .option('--order-id <id>', 'order id')
    .option('--client-id <id>', 'client order id')
    .option('--side <side>', 'BUY | SELL', parseSide)
    .option('-t, --type <type>', 'order type, e.g. LIMIT, MARKET, ALO, STOP_MARKET, TWAP_LIMIT', (v) => v.toUpperCase())
    .option('--status <status>', 'order status, e.g. FILLED, CANCELLED', (v) => v.toUpperCase())
    .option('--start <time>', 'from', (v) => parseIso(v, 'start'))
    .option('--end <time>', 'to', (v) => parseIso(v, 'end'))
    .option('--limit <n>', '1-1000 (default 100)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseInteger(v, 'offset'))
    .action(
      action(async (opts) =>
        rows(
          await privateClient().getHistoricOrders({
            symbol: opts.symbol,
            orderId: opts.orderId,
            clientOrderId: opts.clientId,
            orderSide: opts.side,
            orderType: opts.type,
            orderStatus: opts.status,
            start: opts.start,
            end: opts.end,
            limit: opts.limit,
            offset: opts.offset,
          }),
          opts,
        ),
      ),
    );

  readCommand(order, 'fills', 'Your executions (REST /user/trade; --ws uses the trade WebSocket history)')
    .option('-s, --symbol <symbol>', 'symbol (REST only)', parseSymbol)
    .option('--order-id <id>', 'exchange order id')
    .option('-t, --type <type>', 'order type filter (REST only)', (v) => v.toUpperCase())
    .option('--side <side>', 'BUY | SELL (REST only)', parseSide)
    .option('--start <time>', 'from')
    .option('--end <time>', 'to')
    .option('--limit <n>', '1-1000 (default 100)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseInteger(v, 'offset'))
    .option('--ws', 'query over the trade WebSocket (get_user_trades)')
    .action(
      action(async (opts) => {
        if (opts.ws) {
          return withSession((s) =>
            s.getUserTrades({
              limit: opts.limit,
              offset: opts.offset,
              orderId: opts.orderId,
              startTs: opts.start ? parseUnixSeconds(opts.start, 'start') : undefined,
              endTs: opts.end ? parseUnixSeconds(opts.end, 'end') : undefined,
            }),
          );
        }
        return rows(
          await privateClient().getUserTrades({
            symbol: opts.symbol,
            exchangeOrderId: opts.orderId,
            orderType: opts.type,
            orderDirection: opts.side,
            start: opts.start ? parseIso(opts.start, 'start') : undefined,
            end: opts.end ? parseIso(opts.end, 'end') : undefined,
            limit: opts.limit,
            offset: opts.offset,
          }),
          opts,
        );
      }),
    );

  // ── stop ──
  const stop = cmd.command('stop').description('Standalone take-profit / stop-loss orders (trigger → STOP_MARKET)');

  writeCommand(stop, 'create', 'Place a take-profit or stop-loss order; --side is the side that reduces the position')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('--side <side>', 'buy | sell (closing side)', parseSide)
    .requiredOption('-t, --type <type>', 'take-profit (tp) | stop-loss (sl)', parseStopType)
    .requiredOption('--trigger-price <price>', 'trigger price (multiple of tick size)', decimal('trigger-price'))
    .requiredOption('-q, --qty <qty>', 'quantity (multiple of lot size)', decimal('qty'))
    .option('--client-id <id>', 'client order id, 1-36 chars')
    .option('--no-validate', 'skip the tick/lot check against live refdata')
    .action(
      action(async (opts) => {
        const params = buildStopOrderParams({
          symbol: opts.symbol,
          side: opts.side,
          stopType: opts.type,
          quantity: opts.qty,
          triggerPrice: opts.triggerPrice,
          clientOrderId: opts.clientId,
        });
        if (opts.validate) await validateOrder({ symbol: opts.symbol, orderType: opts.type, quantity: opts.qty, price: opts.triggerPrice });
        if (!confirmWrite(opts, { exchange: ID, action: 'stop.create', request: preview('add_order', params) })) return;
        return withSession(async (s) => failIfRejected(await s.sendAddOrder(params)), ['order_responses', 'stop_orders']);
      }),
    );

  writeCommand(stop, 'modify', 'Change the trigger price / quantity of a stop order')
    .requiredOption('--stop-id <id>', 'stop order id')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('--side <side>', 'must match the stop order', parseSide)
    .requiredOption('-t, --type <type>', 'take-profit | stop-loss, must match', parseStopType)
    .requiredOption('--trigger-price <price>', 'new trigger price', decimal('trigger-price'))
    .requiredOption('-q, --qty <qty>', 'new quantity', decimal('qty'))
    .action(
      action(async (opts) => {
        const req = { stopOrderId: opts.stopId, symbol: opts.symbol, side: opts.side, stopType: opts.type, quantity: opts.qty, triggerPrice: opts.triggerPrice };
        const params = buildModifyStopOrderParams(req);
        if (!confirmWrite(opts, { exchange: ID, action: 'stop.modify', request: preview('modify_stop_order', params) })) return;
        return withSession(async (s) => failIfStatusRejected(await s.modifyStopOrder(req)), ['order_responses', 'stop_orders']);
      }),
    );

  writeCommand(stop, 'cancel', 'Cancel a stop order')
    .requiredOption('--stop-id <id>', 'stop order id')
    .action(
      action(async (opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'stop.cancel', request: { type: 'cancel_stop_order', params: { stop_order_id: opts.stopId } } })) return;
        return withSession(async (s) => failIfStatusRejected(await s.cancelStopOrder(opts.stopId)), ['order_responses', 'stop_orders']);
      }),
    );

  // ── twap ──
  const twap = cmd.command('twap').description('TWAP orders (child IOC orders at fixed intervals)');

  writeCommand(twap, 'create', 'Start a TWAP')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .requiredOption('-q, --qty <qty>', 'total quantity (average child size must be >= min_quantity)', decimal('qty'))
    .requiredOption('--orders <n>', 'number of child orders (>= 2)', (v) => parseInteger(v, 'orders'))
    .requiredOption('--interval <sec>', 'seconds between child orders (>= 30)', (v) => parseInteger(v, 'interval'))
    .option('--reduce-only', 'only reduce the current position')
    .option('--client-id <id>', 'client TWAP id, 1-36 chars (default: random UUID)')
    .option('--start <time>', 'first child order time (default now)')
    .option('--worst-price <price>', 'IOC limit for every child (max for buys / min for sells)', decimal('worst-price'))
    .action(
      action(async (opts) => {
        const req = {
          symbol: opts.symbol,
          side: opts.side,
          totalQuantity: opts.qty,
          numOrders: opts.orders,
          orderIntervalSecs: opts.interval,
          reduceOnly: opts.reduceOnly,
          clientTwapId: opts.clientId,
          startTime: opts.start ? parseUnixSeconds(opts.start, 'start') : undefined,
          worstPrice: opts.worstPrice,
        };
        const params = buildTwapParams(req);
        if (!confirmWrite(opts, { exchange: ID, action: 'twap.create', request: preview('add_twap', params) })) return;
        return withSession(async (s) => s.addTwap({ ...req, clientTwapId: String(params.client_twap_id) }));
      }),
    );

  writeCommand(twap, 'cancel', 'Cancel a TWAP by TWAP id or client TWAP id')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .option('--twap-id <id>', 'TWAP id')
    .option('--client-id <id>', 'client TWAP id')
    .action(
      action(async (opts) => {
        if (!!opts.twapId === !!opts.clientId) throw new ActionableError('pass exactly one of --twap-id or --client-id');
        const req = { symbol: opts.symbol, id: opts.twapId ?? opts.clientId, idType: opts.twapId ? ('twap_id' as const) : ('client_twap_id' as const) };
        if (!confirmWrite(opts, { exchange: ID, action: 'twap.cancel', request: preview('cancel_order', buildCancelOrderParams(req)) })) return;
        return withSession(async (s) => failIfStatusRejected(await s.cancelOrder(req)));
      }),
    );

  readCommand(twap, 'list', 'Active TWAPs')
    .option('-s, --symbol <symbol>', 'symbol filter', parseSymbol)
    .action(action(async (opts) => (await withSession((s) => s.getUserOrders({ symbol: opts.symbol }))).twaps));

  readCommand(twap, 'history', 'Completed or cancelled TWAPs')
    .option('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .option('--limit <n>', '1-1000 (default 100)', (v) => parseInteger(v, 'limit'))
    .action(action(async (opts) => rows(await privateClient().getHistoricTwaps({ symbol: opts.symbol, limit: opts.limit }), opts)));
}
