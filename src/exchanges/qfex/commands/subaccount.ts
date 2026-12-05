import type { Command } from 'commander';
import { action, confirmWrite, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { ID, privateClient } from './shared';
import { addTransferCommand } from './wallet';

export function registerSubaccountCommands(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Subaccounts: separate margin/risk under one login (credentials required)');

  readCommand(sub, 'list', 'Subaccount ids (the primary account is not listed)')
    .action(action(async () => (await privateClient().listSubaccounts()).map((account_id) => ({ account_id }))));

  writeCommand(sub, 'create', 'Create a subaccount (irreversible — there is no delete endpoint)')
    .option('--name <name>', 'label, up to 64 chars')
    .action(
      action(async (opts) => {
        if (opts.name && String(opts.name).length > 64) throw new ActionableError('--name is limited to 64 characters');
        const body = opts.name ? { name: opts.name } : {};
        if (!confirmWrite(opts, { exchange: ID, action: 'subaccount.create', request: { method: 'POST', path: '/user/subaccounts', body } })) return;
        return privateClient().createSubaccount(opts.name);
      }),
    );

  readCommand(sub, 'balances', 'Equity and available balance per account (all accounts with subaccount_ops)')
    .action(action(async () => privateClient().getAccountBalances()));

  readCommand(sub, 'equities', 'Equity per account')
    .action(action(async () => privateClient().getAccountEquities()));

  addTransferCommand(sub, 'subaccount.transfer');
}
