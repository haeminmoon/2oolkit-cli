import type { Command } from 'commander';
import { action, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { CAT_ALL, CAT_DERIV, categoryOpt, pageOpts, parseOrderFilter, privateClient, timeOpts, view } from './shared';

const upper = (v?: string) => v?.toUpperCase();

/** History of the classic account before the upgrade to the Unified Trading Account (docs /v5/pre-upgrade). */
export function registerPreUpgrade(cmd: Command): void {
  const pre = cmd.command('pre-upgrade').description('Classic-account history from before the UTA upgrade (credentials required)');

  pageOpts(timeOpts(categoryOpt(readCommand(pre, 'orders', 'Order history before the upgrade (--start/--end together, ≤7 days)'), CAT_ALL)), 50)
    .option('-s, --symbol <symbol>', 'symbol (default: USDT settle coin; pass a symbol for USDC perps)')
    .option('--base-coin <coin>', 'option base coin')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--order-filter <filter>', 'order | stop', parseOrderFilter)
    .option('--status <status>', 'order status (not for spot)')
    .action(
      action(async (opts) => {
        if ((opts.start === undefined) !== (opts.end === undefined)) throw new ActionableError('--start and --end must be used together');
        if (opts.orderFilter && opts.orderFilter !== 'Order' && opts.orderFilter !== 'StopOrder') throw new ActionableError('--order-filter must be order or stop');
        return view(
          opts,
          await privateClient().getPreUpgradeOrderHistory({
            category: opts.category,
            symbol: upper(opts.symbol),
            baseCoin: upper(opts.baseCoin),
            orderId: opts.orderId,
            orderLinkId: opts.clientId,
            orderFilter: opts.orderFilter,
            orderStatus: opts.status,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        );
      }),
    );

  pageOpts(timeOpts(categoryOpt(readCommand(pre, 'executions', 'Fills before the upgrade (default last 7 days)'), CAT_ALL)), 100)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--base-coin <coin>', 'option base coin')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--exec-type <type>', 'execution type')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getPreUpgradeExecutions({
            category: opts.category,
            symbol: upper(opts.symbol),
            baseCoin: upper(opts.baseCoin),
            orderId: opts.orderId,
            orderLinkId: opts.clientId,
            execType: opts.execType,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(timeOpts(categoryOpt(readCommand(pre, 'closed-pnl <symbol>', 'Closed P&L before the upgrade (default last 7 days)'), CAT_DERIV)), 100).action(
    action(async (symbol: string, opts) =>
      view(
        opts,
        await privateClient().getPreUpgradeClosedPnl({ category: opts.category, symbol: symbol.toUpperCase(), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }),
      ),
    ),
  );

  pageOpts(timeOpts(categoryOpt(readCommand(pre, 'transaction-log', 'USDC derivatives transaction log before the upgrade'), ['linear', 'option'])), 50)
    .option('--base-coin <coin>', 'base coin, e.g. BTC')
    .option('--type <type>', 'transaction type (docs /v5/enum#type)')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getPreUpgradeTransactionLog({
            category: opts.category,
            baseCoin: upper(opts.baseCoin),
            type: opts.type,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(readCommand(pre, 'delivery-records', 'Option delivery records before the upgrade'), 50)
    .option('-s, --symbol <symbol>', 'option symbol')
    .option('--exp-date <date>', 'expiry, e.g. 25MAR22')
    .action(
      action(async (opts) =>
        view(opts, await privateClient().getPreUpgradeDeliveryRecord({ symbol: upper(opts.symbol), expDate: upper(opts.expDate), limit: opts.limit, cursor: opts.cursor })),
      ),
    );

  pageOpts(readCommand(pre, 'settlement-records', 'USDC perpetual settlement records before the upgrade'), 50)
    .option('-s, --symbol <symbol>', 'symbol')
    .action(action(async (opts) => view(opts, await privateClient().getPreUpgradeSettlementRecord({ symbol: upper(opts.symbol), limit: opts.limit, cursor: opts.cursor }))));
}
