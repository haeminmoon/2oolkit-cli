import type { Command } from 'commander';
import { action, oneOf, parseInteger, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BITHUMB_LEGACY_SEARCH_GB } from '../constants';
import { splitBithumbMarket } from './builders';
import { privateClient } from './shared';

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Balances, fees and API keys (credentials required)');

  readCommand(account, 'balances', 'Balance of every currency held')
    .action(action(async () => privateClient().getAccounts()));

  readCommand(account, 'order-chance <market>', 'Taker/maker fees, limits and balances for a pair')
    .action(action(async (m: string) => privateClient().getOrderChance(m)));

  readCommand(account, 'api-keys', 'API keys and their expiry dates')
    .action(action(async () => privateClient().listApiKeys()));

  readCommand(account, 'transactions <market>', 'Fill / deposit / withdrawal history with per-fill fees (legacy API)')
    .option(
      '--type <searchGb>',
      '0 all · 1 buy · 2 sell · 3 withdrawing · 4 deposit · 5 withdrawal · 9 KRW depositing',
      oneOf(BITHUMB_LEGACY_SEARCH_GB, 'type'),
    )
    .option('--offset <n>', 'rows to skip', (v) => parseInteger(v, 'offset'))
    .option('--count <n>', 'rows (1-50, default 20)', (v) => parseInteger(v, 'count'))
    .action(
      action(async (m: string, opts) => {
        if (opts.count !== undefined && (opts.count < 1 || opts.count > 50)) throw new ActionableError('--count must be 1-50');
        return privateClient().getUserTransactions({
          ...splitBithumbMarket(m),
          searchGb: opts.type === undefined ? undefined : Number(opts.type),
          offset: opts.offset,
          count: opts.count,
        });
      }),
    );

  readCommand(account, 'legacy-info <market>', 'Member info and trade fee for a pair (legacy API /info/account)')
    .action(
      action(async (m: string) => {
        const { order_currency, payment_currency } = splitBithumbMarket(m);
        return privateClient().getLegacyAccount(order_currency, payment_currency);
      }),
    );

  readCommand(account, 'legacy-ticker <market>', 'Your own 24 h trade statistics and 1/7-day volume for a pair (legacy API /info/ticker)')
    .action(
      action(async (m: string) => {
        const { order_currency, payment_currency } = splitBithumbMarket(m);
        return privateClient().getLegacyMemberTicker(order_currency, payment_currency);
      }),
    );
}
