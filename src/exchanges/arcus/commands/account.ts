import type { Command } from 'commander';
import { action, parseList, readCommand } from '../../../core/cli';
import { InvalidArgumentError } from 'commander';
import { makeClient, readSel, toUs, withReadAccount, withWindow } from './shared';

const INCLUDE = ['feeTier', 'volumes'] as const;
const WINDOWS = ['24h', '7d', '30d'] as const;

function listOf<T extends string>(allowed: readonly T[], name: string) {
  return (value: string): T[] => {
    const items = parseList(value) as T[];
    for (const i of items) if (!allowed.includes(i)) throw new InvalidArgumentError(`${name} must be a comma list of: ${allowed.join(', ')}`);
    return items;
  };
}

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Account state and history (public reads by address; no API key needed)');

  withReadAccount(readCommand(account, 'info', 'Balances, equity, free collateral and positions (404 until the first deposit)')).action(
    action(async (opts) => makeClient(opts).getAccount(readSel(opts))),
  );

  readCommand(account, 'stats', 'Fee tier and trading volumes')
    .option('--address <0x…>', 'account address (default: configured)')
    .option('--include <sections>', 'feeTier,volumes (default both)', listOf(INCLUDE, 'include'))
    .option('--windows <list>', '24h,7d,30d windowed stats', listOf(WINDOWS, 'windows'))
    .action(action(async (opts) => makeClient().getAccountStats({ address: opts.address, include: opts.include, windows: opts.windows })));

  withReadAccount(readCommand(account, 'portfolio', 'Equity / PnL history series')).action(action(async (opts) => makeClient(opts).getPortfolio(readSel(opts))));

  withReadAccount(readCommand(account, 'rate-limit', 'Per-subaccount order / cancel pool usage')).action(
    action(async (opts) => makeClient(opts).getRateLimit(readSel(opts))),
  );

  withWindow(withReadAccount(readCommand(account, 'funding', 'Funding payments (+ received, − paid)')))
    .option('-s, --symbol <market>', 'one market')
    .action(
      action(async (opts) =>
        makeClient(opts).getFundingPayments({ ...readSel(opts), market: opts.symbol, limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) }),
      ),
    );

  withWindow(withReadAccount(readCommand(account, 'interest', 'Borrow-interest settlements (multi-asset collateral loans)'))).action(
    action(async (opts) => makeClient(opts).getInterestPayments({ ...readSel(opts), limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) })),
  );

  withWindow(withReadAccount(readCommand(account, 'transfers', 'Deposits, withdrawals and internal transfers (amounts in USD)'))).action(
    action(async (opts) => makeClient(opts).getAccountTransferUpdates({ ...readSel(opts), limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) })),
  );

  withReadAccount(readCommand(account, 'spot-positions', 'Spot collateral holdings')).action(
    action(async (opts) => makeClient(opts).getSpotPositions(readSel(opts))),
  );

  withWindow(withReadAccount(readCommand(account, 'spot-fills', 'Spot executions (seizures, loan settlements)'))).action(
    action(async (opts) => makeClient(opts).getSpotFills({ ...readSel(opts), limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) })),
  );
}
