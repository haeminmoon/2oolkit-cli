import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseJson, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BITHUMB_LIMITS, BITHUMB_TIME_IN_FORCE } from '../constants';
import {
  buildBithumbLegacyMarket,
  buildBithumbOrder,
  buildBithumbStopLimit,
  checkHistoryWindow,
  checkStateFlags,
  parseBithumbBatch,
  parseListStates,
  requireOneOf,
  splitBithumbMarket,
} from './builders';
import { ID, privateClient, timeArg } from './shared';

const ORDER_BY = oneOf(['asc', 'desc'] as const, 'order-by');
const SIDE = oneOf(['buy', 'sell'] as const, 'side');

function maxItems(list: string[] | undefined, max: number, flag: string): void {
  if (list && list.length > max) throw new ActionableError(`${flag}: at most ${max} ids per request`);
}

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, query and cancel orders (credentials required)');

  writeCommand(order, 'create', 'Place an order (POST /v2/orders)')
    .requiredOption('-s, --symbol <symbol>', 'pair (native market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', SIDE)
    .requiredOption('-t, --type <type>', 'limit | market | best', oneOf(['limit', 'market', 'best'] as const, 'type'))
    .option('-q, --qty <qty>', 'base quantity (limit, market sell, best sell)', (v) => parseDecimal(v, 'qty'))
    .option('-p, --price <price>', 'limit price', (v) => parseDecimal(v, 'price'))
    .option('--amount <amount>', 'quote amount to spend (market buy, best buy)', (v) => parseDecimal(v, 'amount'))
    .option('--tif <tif>', 'ioc | fok | post_only (KRW markets; best needs ioc|fok)', oneOf(BITHUMB_TIME_IN_FORCE, 'tif'))
    .option('--client-id <id>', 'client order id (1-36 chars: A-Z a-z 0-9 - _, unique per member)')
    .action(
      action(async (opts) => {
        const params = buildBithumbOrder({ ...opts, market: opts.symbol });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: params })) return;
        return privateClient().createOrder(params);
      }),
    );

  writeCommand(order, 'create-batch', `Place up to ${BITHUMB_LIMITS.batchOrders} orders in one request (POST /v2/orders/batch)`)
    .requiredOption(
      '--orders <json>',
      'JSON array of native orders, e.g. \'[{"market":"KRW-BTC","side":"bid","order_type":"limit","price":"84000000","volume":"0.001"}]\'',
      (v) => parseJson(v, 'orders'),
    )
    .action(
      action(async (opts) => {
        const orders = parseBithumbBatch(opts.orders);
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create-batch', request: { batch_orders: orders } })) return;
        return privateClient().createOrders(orders);
      }),
    );

  readCommand(order, 'get', 'One order with its fills, by order id (uuid) or client id')
    .option('--uuid <id>', 'order id (order_id / uuid)')
    .option('--client-id <id>', 'client order id')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['uuid', 'clientId']);
        return privateClient().getOrder({ uuid: opts.uuid, clientOrderId: opts.clientId });
      }),
    );

  readCommand(order, 'get-many', `Up to ${BITHUMB_LIMITS.searchOrders} orders by ids (POST /v2/orders/search)`)
    .option('--ids <ids>', 'order ids, comma separated', parseList)
    .option('--client-ids <ids>', 'client order ids, comma separated', parseList)
    .option('-s, --symbol <symbol>', 'filter by pair, e.g. KRW-BTC')
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['ids', 'clientIds']);
        maxItems(opts.ids ?? opts.clientIds, BITHUMB_LIMITS.searchOrders, '--ids/--client-ids');
        return privateClient().searchOrders({ orderIds: opts.ids, clientOrderIds: opts.clientIds, market: opts.symbol, orderBy: opts.orderBy });
      }),
    );

  readCommand(order, 'list', 'Page-based order list by state(s) or ids (GET /v1/orders)')
    .option('-s, --symbol <symbol>', 'filter by pair, e.g. KRW-BTC')
    .option('--state <state>', 'wait | watch | done | cancel', oneOf(['wait', 'watch', 'done', 'cancel'] as const, 'state'))
    .option('--states <states>', 'e.g. done,cancel (watch cannot be mixed with others)', parseListStates)
    .option('--uuids <ids>', 'order ids, comma separated (max 100)', parseList)
    .option('--client-ids <ids>', 'client order ids, comma separated (max 100)', parseList)
    .option('--page <n>', 'page number', (v) => parseInteger(v, 'page'))
    .option('--limit <n>', 'rows per page (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .action(
      action(async (opts) => {
        checkStateFlags(opts.state, opts.states);
        maxItems(opts.uuids, BITHUMB_LIMITS.listOrderIds, '--uuids');
        maxItems(opts.clientIds, BITHUMB_LIMITS.listOrderIds, '--client-ids');
        return privateClient().listOrders({
          market: opts.symbol,
          state: opts.state,
          states: opts.states,
          uuids: opts.uuids,
          clientOrderIds: opts.clientIds,
          page: opts.page,
          limit: opts.limit,
          orderBy: opts.orderBy,
        });
      }),
    );

  readCommand(order, 'open', 'Orders waiting to fill (GET /v2/orders/pending, cursor via --cursor)')
    .option('-s, --symbol <symbol>', 'filter by pair, e.g. KRW-BTC')
    .option('--state <state>', 'wait (default) | watch', oneOf(['wait', 'watch'] as const, 'state'))
    .option('--limit <n>', 'rows (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .option('--cursor <next_key>', 'next_key from the previous page')
    .action(
      action(async (opts) =>
        privateClient().getPendingOrders({ market: opts.symbol, state: opts.state, limit: opts.limit, orderBy: opts.orderBy, nextKey: opts.cursor }),
      ),
    );

  readCommand(order, 'closed', 'Done / cancelled orders in a ≤7-day window (GET /v2/orders/history)')
    .option('-s, --symbol <symbol>', 'filter by pair, e.g. KRW-BTC')
    .option('--state <state>', 'done | cancel', oneOf(['done', 'cancel'] as const, 'state'))
    .option('--states <states>', 'done,cancel', (v) => parseList(v).map((s) => oneOf(['done', 'cancel'] as const, 'states')(s)))
    .option('--start <time>', 'window start (epoch ms/s or date)', timeArg('start'))
    .option('--end <time>', 'window end (exclusive at second precision)', timeArg('end'))
    .option('--limit <n>', 'rows (max 1000)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .option('--cursor <next_key>', 'next_key from the previous page')
    .action(
      action(async (opts) => {
        checkStateFlags(opts.state, opts.states);
        checkHistoryWindow(opts.start, opts.end);
        return privateClient().getOrderHistory({
          market: opts.symbol,
          state: opts.state,
          states: opts.states,
          startTime: opts.start,
          endTime: opts.end,
          limit: opts.limit,
          orderBy: opts.orderBy,
          nextKey: opts.cursor,
        });
      }),
    );

  writeCommand(order, 'cancel', 'Cancel one order (DELETE /v2/order)')
    .option('--id <id>', 'order id')
    .option('--client-id <id>', 'client order id')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['id', 'clientId']);
        const request = { order_id: opts.id, client_order_id: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request })) return;
        return privateClient().cancelOrder({ orderId: opts.id, clientOrderId: opts.clientId });
      }),
    );

  writeCommand(order, 'cancel-many', `Cancel up to ${BITHUMB_LIMITS.batchCancel} orders (POST /v2/orders/cancel)`)
    .option('--ids <ids>', 'order ids, comma separated', parseList)
    .option('--client-ids <ids>', 'client order ids, comma separated', parseList)
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['ids', 'clientIds']);
        maxItems(opts.ids ?? opts.clientIds, BITHUMB_LIMITS.batchCancel, '--ids/--client-ids');
        const request = { order_ids: opts.ids, client_order_ids: opts.clientIds };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-many', request })) return;
        return privateClient().cancelOrders({ orderIds: opts.ids, clientOrderIds: opts.clientIds });
      }),
    );

  writeCommand(order, 'stop-limit', 'Stop-limit order: place --price once the market hits --watch-price (legacy API /trade/stop_limit)')
    .requiredOption('-s, --symbol <symbol>', 'pair (native market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', SIDE)
    .requiredOption('--watch-price <price>', 'trigger price', (v) => parseDecimal(v, 'watch-price'))
    .requiredOption('-p, --price <price>', 'limit price once triggered', (v) => parseDecimal(v, 'price'))
    .requiredOption('-q, --qty <qty>', 'quantity', (v) => parseDecimal(v, 'qty'))
    .action(
      action(async (opts) => {
        const params = buildBithumbStopLimit({ ...opts, market: opts.symbol });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.stop-limit', request: params })) return;
        return privateClient().placeStopLimitOrder(params);
      }),
    );

  writeCommand(order, 'legacy-market', 'Market order by coin quantity — buy N coins at market (legacy API /trade/market_buy|market_sell)')
    .requiredOption('-s, --symbol <symbol>', 'pair (native market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', SIDE)
    .requiredOption('-q, --qty <units>', 'coin quantity (max order value 1,000,000,000 KRW)', (v) => parseDecimal(v, 'qty'))
    .action(
      action(async (opts) => {
        const { endpoint, params } = buildBithumbLegacyMarket({ ...opts, market: opts.symbol });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.legacy-market', request: { endpoint, ...params } })) return;
        const client = privateClient();
        return endpoint === '/trade/market_buy' ? client.legacyMarketBuy(params) : client.legacyMarketSell(params);
      }),
    );

  writeCommand(order, 'legacy-cancel', 'Cancel by legacy order id, e.g. a stop-limit order (legacy API /trade/cancel)')
    .requiredOption('--id <order_id>', 'order id, e.g. C0101000000000000000')
    .requiredOption('-s, --symbol <symbol>', 'pair (native market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', SIDE)
    .action(
      action(async (opts) => {
        const params = { type: opts.side === 'buy' ? ('bid' as const) : ('ask' as const), order_id: opts.id, ...splitBithumbMarket(opts.symbol) };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.legacy-cancel', request: params })) return;
        return privateClient().legacyCancelOrder(params);
      }),
    );
}
