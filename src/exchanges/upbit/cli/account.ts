import type { Command } from 'commander';
import { action, readCommand } from '../../../core/cli';
import { privateClient } from './shared';

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Balances, trading limits and API keys (credentials required)');

  readCommand(account, 'balances', 'Balance of every currency held (calling pocket)')
    .action(action(async () => privateClient().getAccounts()));

  readCommand(account, 'order-chance <market>', 'Fees, minimum order size and available balance for a pair')
    .action(action(async (m: string) => privateClient().getOrderChance(m)));

  readCommand(account, 'api-keys', 'API keys of the account and their expiry dates')
    .action(action(async () => privateClient().listApiKeys()));
}
