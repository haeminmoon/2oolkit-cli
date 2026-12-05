import type { Command } from 'commander';
import { action, confirmWrite, parseInteger, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { buildHistoryQuery, ID, parseProductType, parseTradeMode, privateClient } from './shared';

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Account summary, margin, balances, fees, trade mode (credentials required)');

  readCommand(account, 'info', 'Account summary (GET /account). ⚠ totalMarginBalance/availableBalance are unreliable — see `equity`')
    .action(action(async () => privateClient().getAccountInfo()));

  readCommand(account, 'margin', 'Per-currency margin: cross/isolated available, reserved, margin balance, cross margin ratio')
    .option('--currency <code>', 'filter by currency, e.g. USDT')
    .action(action(async (opts) => privateClient().getMarginInfo({ currency: opts.currency })));

  readCommand(account, 'balance', 'Per-asset balance, available and max withdrawable')
    .option('--asset <code>', 'filter by asset, e.g. USDT')
    .action(action(async (opts) => privateClient().getBalance({ asset: opts.asset })));

  readCommand(account, 'equity', 'Total account value = max(/account wallet+uPnL, /account/margin cross+isolated+uPnL) — production-verified')
    .option('--with-raw', 'include the raw /account and /account/margin payloads')
    .action(
      action(async (opts) => {
        const { raw, ...equity } = await privateClient().getAccountEquity();
        return opts.withRaw ? { ...equity, raw } : equity;
      }),
    );

  readCommand(account, 'fee-rate', 'Trading fee tiers (level, required 30d volume / asset balance, fee rate)')
    .action(action(async () => privateClient().getFeeRate()));

  readCommand(account, 'funding', 'Funding settlements (execution history filtered to execType FUNDING)')
    .option('-s, --symbol <symbol>', 'filter by symbol, e.g. BTCUSDT.PERP')
    .option('--product-type <type>', 'spot | perpetual', parseProductType)
    .option('--limit <n>', 'items per page (server default 64)', (v) => parseInteger(v, 'limit'))
    .option('--before <cursor>', 'cursor (uuid) for older items')
    .option('--after <cursor>', 'cursor (uuid) for newer items')
    .option('--start <time>', 'start time (inclusive)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (inclusive)', (v) => parseTime(v, 'end'))
    .action(action(async (opts) => privateClient().getFundingHistory(buildHistoryQuery(opts))));

  writeCommand(account, 'trade-mode <mode>', 'Set trade mode: one_way | multiple_positions (only while no position is open)')
    .action(
      action(async (mode: string, opts) => {
        const request = { tradeMode: parseTradeMode(mode) };
        if (!confirmWrite(opts, { exchange: ID, action: 'account.trade-mode', request })) return;
        return privateClient().setTradeMode(request);
      }),
    );
}
