import type { Command } from 'commander';
import { action, readCommand, writeCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import { privateClient } from './shared';
import { runTransfer, withTransferFlags } from './wallet';

export function registerSubaccount(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Sub accounts (trading accounts) of the main account (credentials required)');

  readCommand(sub, 'list', 'Sub account ids accessible to the session').action(
    action(async (opts) => {
      const res = await privateClient().getSubAccounts();
      if (isJson(opts)) return res;
      return (res?.sub_account_ids ?? []).map((id: string) => ({ sub_account_id: id }));
    }),
  );

  readCommand(sub, 'summary <subAccountId>', 'Account summary of one sub account').action(
    action(async (id: string) => privateClient().getSubAccountSummary({ subAccountId: id })),
  );

  readCommand(sub, 'spot <subAccountId>', 'Spot wallet of one sub account').action(
    action(async (id: string) => privateClient().getSpotAccountSummary({ subAccountId: id })),
  );

  readCommand(sub, 'aggregated', 'Main account + every sub account').action(action(async () => privateClient().getAggregatedAccountSummary()));

  withTransferFlags(writeCommand(sub, 'transfer', 'Move funds between sub accounts / the funding account (0) (signed)')).action(
    action(async (opts) => runTransfer(opts, 'subaccount.transfer')),
  );
}
