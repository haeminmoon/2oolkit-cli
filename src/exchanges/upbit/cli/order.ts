import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { UPBIT_SMP_TYPES, UPBIT_TIME_IN_FORCE } from '../constants';
import {
  buildUpbitOrder,
  buildUpbitReplace,
  maxItems,
  parseOrderIdentifier,
  requireOneOf,
  toUpbitCancelSide,
  type UpbitOrderFlags,
} from './builders';
import { batchCancelQuery } from '../client';
import { ID, privateClient, timeArg } from './shared';

const ORDER_BY = oneOf(['asc', 'desc'] as const, 'order-by');

/** Comma list restricted to the given order states. */
function statesList(allowed: readonly string[]) {
  return (v: string) => {
    const list = parseList(v);
    for (const x of list) oneOf(allowed, 'states')(x);
    return list;
  };
}

/** Commander opts of `order create/test` → builder flags (`--symbol` is the Upbit market code). */
function orderFlagsFrom(opts: Record<string, any>): UpbitOrderFlags {
  return {
    market: opts.symbol,
    side: opts.side,
    type: opts.type,
    qty: opts.qty,
    price: opts.price,
    amount: opts.amount,
    tif: opts.tif,
    identifier: opts.clientId,
    smp: opts.smp,
  };
}

/** Flags shared by `order create` and `order test`. */
function orderFlags(cmd: Command): Command {
  return cmd
    .requiredOption('-s, --symbol <market>', 'pair (Upbit market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .requiredOption('-t, --type <type>', 'limit | market | best', oneOf(['limit', 'market', 'best'] as const, 'type'))
    .option('-q, --qty <qty>', 'base quantity (limit, market sell, best sell)', (v) => parseDecimal(v, 'qty'))
    .option('-p, --price <price>', 'limit price', (v) => parseDecimal(v, 'price'))
    .option('--amount <amount>', 'quote amount to spend (market buy, best buy)', (v) => parseDecimal(v, 'amount'))
    .option('--tif <tif>', 'ioc | fok | post_only', oneOf(UPBIT_TIME_IN_FORCE, 'tif'))
    .option('--client-id <id>', 'client order id → identifier (unique per account, max 64 chars, never reusable)', parseOrderIdentifier)
    .option('--smp <type>', 'self-match prevention: cancel_maker | cancel_taker | reduce | none (omitted: KR applies cancel_maker, SG/ID/TH none; post_only only allows none)', oneOf(UPBIT_SMP_TYPES, 'smp'));
}

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, query and cancel orders (credentials required)');

  orderFlags(writeCommand(order, 'create', 'Place an order')).action(
    action(async (opts) => {
      const params = buildUpbitOrder(orderFlagsFrom(opts));
      if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: params })) return;
      return privateClient().createOrder(params);
    }),
  );

  orderFlags(readCommand(order, 'test', 'Validate an order with POST /orders/test (nothing is placed)')).action(
    action(async (opts) => privateClient().testOrder(buildUpbitOrder(orderFlagsFrom(opts)))),
  );

  readCommand(order, 'get', 'Look up one order by uuid or client order id (with fills)')
    .option('--uuid <uuid>', 'order uuid')
    .option('--client-id <id>', 'client order id (identifier)')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['uuid', 'clientId']);
        return privateClient().getOrder({ uuid: opts.uuid, identifier: opts.clientId });
      }),
    );

  readCommand(order, 'get-many', 'Look up up to 100 orders by uuids or client order ids')
    .option('--uuids <uuids>', 'order uuids, comma separated (max 100)', parseList)
    .option('--client-ids <ids>', 'client order ids (identifiers), comma separated (max 100)', parseList)
    .option('-s, --symbol <market>', 'filter by pair')
    .option('--order-by <dir>', 'asc | desc (by creation time)', ORDER_BY)
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['uuids', 'clientIds']);
        maxItems(opts.uuids ?? opts.clientIds, 100, opts.uuids ? '--uuids' : '--client-ids');
        return privateClient().getOrdersByIds({ uuids: opts.uuids, identifiers: opts.clientIds, market: opts.symbol, orderBy: opts.orderBy });
      }),
    );

  readCommand(order, 'open', 'Orders waiting to fill')
    .option('-s, --symbol <market>', 'filter by pair')
    .option('--state <state>', 'wait | watch', oneOf(['wait', 'watch'] as const, 'state'))
    .option('--states <states>', 'wait,watch (cannot be combined with --state)', statesList(['wait', 'watch']))
    .option('--page <n>', 'page number', (v) => parseInteger(v, 'page'))
    .option('--limit <n>', 'rows per page (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .action(
      action(async (opts) => {
        if (opts.state && opts.states) throw new ActionableError('pass --state or --states, not both');
        return privateClient().getOpenOrders({
          market: opts.symbol,
          state: opts.state,
          states: opts.states,
          page: opts.page,
          limit: opts.limit,
          orderBy: opts.orderBy,
        });
      }),
    );

  readCommand(order, 'closed', 'Done / cancelled orders (window of at most 7 days)')
    .option('-s, --symbol <market>', 'filter by pair')
    .option('--state <state>', 'done | cancel', oneOf(['done', 'cancel'] as const, 'state'))
    .option('--states <states>', 'done,cancel (cannot be combined with --state)', statesList(['done', 'cancel']))
    .option('--start <time>', 'window start (epoch ms/s or date)', timeArg('start'))
    .option('--end <time>', 'window end (epoch ms/s or date)', timeArg('end'))
    .option('--limit <n>', 'rows (max 1000, default 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .action(
      action(async (opts) => {
        if (opts.state && opts.states) throw new ActionableError('pass --state or --states, not both');
        return privateClient().getClosedOrders({
          market: opts.symbol,
          state: opts.state,
          states: opts.states,
          startTime: opts.start,
          endTime: opts.end,
          limit: opts.limit,
          orderBy: opts.orderBy,
        });
      }),
    );

  writeCommand(order, 'cancel', 'Cancel one order by uuid or client order id')
    .option('--uuid <uuid>', 'order uuid')
    .option('--client-id <id>', 'client order id (identifier)')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['uuid', 'clientId']);
        const params = opts.uuid ? { uuid: opts.uuid } : { identifier: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: params })) return;
        return privateClient().cancelOrder(params);
      }),
    );

  writeCommand(order, 'cancel-many', 'Cancel up to 20 orders by uuids or client order ids')
    .option('--uuids <uuids>', 'order uuids, comma separated (max 20)', parseList)
    .option('--client-ids <ids>', 'client order ids (identifiers), comma separated (max 20)', parseList)
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['uuids', 'clientIds']);
        maxItems(opts.uuids ?? opts.clientIds, 20, opts.uuids ? '--uuids' : '--client-ids');
        const params = opts.uuids ? { uuids: opts.uuids as string[] } : { identifiers: opts.clientIds as string[] };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-many', request: params })) return;
        return privateClient().cancelOrdersByIds(params);
      }),
    );

  writeCommand(order, 'cancel-all', 'Batch-cancel up to 300 open orders matching filters (1 call / 2 s)')
    .option('--quote <currencies>', 'only these quote markets, e.g. KRW or KRW,BTC (not with --pairs)')
    .option('--side <side>', 'buy | sell | all (default all)', oneOf(['buy', 'sell', 'all'] as const, 'side'))
    .option('--pairs <pairs>', 'only these pairs (max 20), comma separated (not with --quote)')
    .option('--excluded-pairs <pairs>', 'keep these pairs (max 20), comma separated; wins over --pairs/--quote')
    .option('--count <n>', 'max orders to cancel (default 20, max 300)', (v) => parseInteger(v, 'count'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .action(
      action(async (opts) => {
        // Docs: pairs and quote_currencies cannot be combined; excluded_pairs may be combined with either.
        if (opts.pairs && opts.quote) throw new ActionableError('pass --pairs or --quote, not both');
        maxItems(opts.pairs ? parseList(opts.pairs) : undefined, 20, '--pairs');
        maxItems(opts.excludedPairs ? parseList(opts.excludedPairs) : undefined, 20, '--excluded-pairs');
        const params = {
          quoteCurrencies: opts.quote,
          cancelSide: toUpbitCancelSide(opts.side),
          pairs: opts.pairs,
          excludedPairs: opts.excludedPairs,
          count: opts.count,
          orderBy: opts.orderBy,
        };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all', request: batchCancelQuery(params) })) return;
        return privateClient().batchCancelOrders(params);
      }),
    );

  writeCommand(order, 'replace', 'Cancel an order and place a new one on the same pair/side (cancel_and_new)')
    .option('--uuid <uuid>', 'uuid of the order to cancel')
    .option('--client-id <id>', 'client order id (identifier) of the order to cancel')
    .requiredOption('-t, --type <type>', 'new order type: limit | market | best', oneOf(['limit', 'market', 'best'] as const, 'type'))
    .option('-q, --qty <qty>', 'new quantity (limit, market sell, best sell)', (v) => parseDecimal(v, 'qty'))
    .option('--remain-only', 'reuse the remaining quantity of the cancelled order')
    .option('-p, --price <price>', 'new limit price', (v) => parseDecimal(v, 'price'))
    .option('--amount <amount>', 'quote amount (market buy, best buy)', (v) => parseDecimal(v, 'amount'))
    .option('--tif <tif>', 'ioc | fok | post_only', oneOf(UPBIT_TIME_IN_FORCE, 'tif'))
    .option('--new-client-id <id>', 'client order id (identifier) for the new order (max 64 chars)', parseOrderIdentifier)
    .option('--smp <type>', 'cancel_maker | cancel_taker | reduce | none', oneOf(UPBIT_SMP_TYPES, 'smp'))
    .action(
      action(async (opts) => {
        const params = buildUpbitReplace({ ...opts, identifier: opts.clientId, newIdentifier: opts.newClientId });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.replace', request: params })) return;
        return privateClient().cancelAndNewOrder(params);
      }),
    );
}
