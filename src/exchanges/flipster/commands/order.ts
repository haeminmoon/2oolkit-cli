import type { Command } from 'commander';
import { action, confirmWrite, parseInteger, parseTime, readCommand, writeCommand } from '../../../core/cli';
import {
  buildHistoryQuery,
  buildPlaceOrder,
  buildTpSl,
  ID,
  parseExecType,
  parseOrderType,
  parsePositiveDecimal,
  parseProductType,
  parseSide,
  parseTif,
  parseTpslType,
  privateClient,
} from './shared';

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, modify (TP/SL), list and cancel orders; order and fill history (credentials required)');

  writeCommand(order, 'create', 'Place an order (One-Way Mode, or slot 0 in Multiple-Position Mode)')
    .requiredOption('-s, --symbol <symbol>', 'symbol, e.g. BTCUSDT.PERP')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .requiredOption('-t, --type <type>', 'market | limit | stop_market | stop_limit', parseOrderType)
    .option('-q, --qty <qty>', 'size in base asset (exactly one of --qty / --amount)', parsePositiveDecimal('qty'))
    .option('--amount <amount>', 'size as quote notional, e.g. 100 (USDT)', parsePositiveDecimal('amount'))
    .option('-p, --price <price>', 'limit price (limit), resting limit price (stop_limit)', parsePositiveDecimal('price'))
    .option('--trigger-price <price>', 'trigger price (stop_market, stop_limit)', parsePositiveDecimal('trigger-price'))
    .option('--bbo', 'price from the counterparty best price (priceMatchStrategy COUNTERPARTY_1) instead of --price')
    .option('--reduce-only', 'only reduce/close the position (One-Way close)')
    .option('--max-slippage-price <price>', 'never execute worse than this price', parsePositiveDecimal('max-slippage-price'))
    .option('--tif <tif>', 'gtc | ioc (limit / stop_limit only; market and stop_market must omit it)', parseTif)
    .option('--no-check-tradable', 'skip the GET /trade/symbol pre-flight check')
    .action(
      action(async (opts) => {
        const request = buildPlaceOrder({ ...opts });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request })) return;
        const client = privateClient();
        if (opts.checkTradable) await client.assertSymbolsTradable([request.symbol]);
        return client.placeOrder(request);
      }),
    );

  writeCommand(order, 'tpsl', 'Attach or replace take-profit / stop-loss on an order or position (omitted legs stay unchanged)')
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--order-id <id>', 'order id (uuid)')
    .option('--tp <price>', 'take-profit trigger price', parsePositiveDecimal('tp'))
    .option('--tp-type <type>', 'market | limit execution when TP fires', parseTpslType)
    .option('--tp-limit-price <price>', 'TP limit price (implies --tp-type limit)', parsePositiveDecimal('tp-limit-price'))
    .option('--tp-bbo', 'TP limit at the counterparty best price at trigger time (implies --tp-type limit)')
    .option('--sl <price>', 'stop-loss trigger price', parsePositiveDecimal('sl'))
    .option('--sl-type <type>', 'market | limit execution when SL fires', parseTpslType)
    .option('--sl-limit-price <price>', 'SL limit price (implies --sl-type limit)', parsePositiveDecimal('sl-limit-price'))
    .option('--sl-bbo', 'SL limit at the counterparty best price at trigger time (implies --sl-type limit)')
    .action(
      action(async (opts) => {
        const request = buildTpSl({ ...opts });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.tpsl', request, note: 'TP/SL on the wrong side of the price can trigger immediately' }))
          return;
        return privateClient().setTpSl(request);
      }),
    );

  readCommand(order, 'open', 'Pending orders (resting limits and untriggered stops)')
    .alias('pending')
    .option('-s, --symbol <symbol>', 'filter by symbol')
    .action(action(async (opts) => privateClient().getPendingOrders({ symbol: opts.symbol })));

  writeCommand(order, 'cancel', 'Cancel one pending order')
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--order-id <id>', 'order id (uuid)')
    .action(
      action(async (opts) => {
        const request = { symbol: opts.symbol, orderId: opts.orderId };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request })) return;
        return privateClient().cancelOrder(request);
      }),
    );

  writeCommand(order, 'cancel-all', 'Cancel every pending order (composite: list, then cancel one by one)')
    .option('-s, --symbol <symbol>', 'only this symbol')
    .action(
      action(async (opts) => {
        const request = { symbol: opts.symbol ?? '(all symbols)' };
        const note = 'no native cancel-all: GET /trade/order, then DELETE /trade/order for each pending order';
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all', request, note })) return;
        return privateClient().cancelAllOrders({ symbol: opts.symbol });
      }),
    );

  readCommand(order, 'history', 'Order history (final states), cursor paginated')
    .option('-s, --symbol <symbol>', 'filter by symbol')
    .option('--product-type <type>', 'spot | perpetual', parseProductType)
    .option('--limit <n>', 'items per page (server default 64)', (v) => parseInteger(v, 'limit'))
    .option('--before <cursor>', 'cursor (uuid) for older items')
    .option('--after <cursor>', 'cursor (uuid) for newer items')
    .option('--start <time>', 'start time (inclusive)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (inclusive)', (v) => parseTime(v, 'end'))
    .action(action(async (opts) => privateClient().getOrderHistory(buildHistoryQuery(opts))));

  readCommand(order, 'fills', 'Execution history (trades, cancels, triggers, funding), cursor paginated')
    .option('-s, --symbol <symbol>', 'filter by symbol')
    .option('--order-id <id>', 'filter by order id')
    .option('--exec-type <type>', 'new | trade | canceled | replaced | rejected | triggered | funding', parseExecType)
    .option('--product-type <type>', 'spot | perpetual', parseProductType)
    .option('--limit <n>', 'items per page (server default 64)', (v) => parseInteger(v, 'limit'))
    .option('--before <cursor>', 'cursor (uuid) for older items')
    .option('--after <cursor>', 'cursor (uuid) for newer items')
    .option('--start <time>', 'start time (inclusive)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (inclusive)', (v) => parseTime(v, 'end'))
    .action(action(async (opts) => privateClient().getExecutionHistory(buildHistoryQuery(opts))));
}
