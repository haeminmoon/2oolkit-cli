import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { BITHUMB_TWAP_FREQUENCIES } from '../constants';
import { buildBithumbTwap } from './builders';
import { ID, privateClient } from './shared';

export function registerTwapCommands(cmd: Command): void {
  const twap = cmd.command('twap').description('TWAP (time-weighted) orders (credentials required)');

  writeCommand(twap, 'create', 'Split an order into child orders over time')
    .requiredOption('-s, --symbol <symbol>', 'pair (native market code), e.g. KRW-BTC')
    .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('-q, --qty <qty>', 'total quantity (sell)', (v) => parseDecimal(v, 'qty'))
    .option('--amount <amount>', 'total quote amount (buy)', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--duration <sec>', 'run time in seconds (300-43200)', (v) => parseInteger(v, 'duration'))
    .requiredOption('--frequency <sec>', BITHUMB_TWAP_FREQUENCIES.join(' | '), oneOf(BITHUMB_TWAP_FREQUENCIES, 'frequency'))
    .action(
      action(async (opts) => {
        const params = buildBithumbTwap({ ...opts, market: opts.symbol });
        if (!confirmWrite(opts, { exchange: ID, action: 'twap.create', request: params })) return;
        return privateClient().createTwapOrder(params);
      }),
    );

  readCommand(twap, 'list', 'TWAP orders')
    .option('-s, --symbol <symbol>', 'filter by pair, e.g. KRW-BTC')
    .option('--uuids <ids>', 'TWAP order ids, comma separated', parseList)
    .option('--state <state>', 'progress (default) | done | cancel', oneOf(['progress', 'done', 'cancel'] as const, 'state'))
    .option('--limit <n>', 'rows (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'order-by'))
    .option('--cursor <next_key>', 'next_key from the previous page')
    .action(
      action(async (opts) =>
        privateClient().listTwapOrders({
          market: opts.symbol,
          uuids: opts.uuids,
          state: opts.state,
          limit: opts.limit,
          orderBy: opts.orderBy,
          nextKey: opts.cursor,
        }),
      ),
    );

  writeCommand(twap, 'cancel <algo_order_id>', 'Cancel a TWAP order')
    .action(
      action(async (id: string, opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'twap.cancel', request: { algo_order_id: id } })) return;
        return privateClient().cancelTwapOrder(id);
      }),
    );
}
