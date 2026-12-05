import { Command } from 'commander';
import { action, confirmWrite, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import { accountRead, addPageOptions, configuredClient, dec, ID, paged, publicClient, readAccount, settings } from './context';
import { sendSpec } from './order';

function codeOrDefault(code: string | undefined): string {
  const c = code ?? settings().builderCode;
  if (!c) throw new ActionableError('no builder code: pass --code <code>');
  return c;
}

/** Builder-code owner tools (docs Builder Program). User-side approve/revoke/approvals live under `account`. */
export function registerBuilderCommands(cmd: Command): void {
  const builder = cmd.command('builder').description('Builder program (code owner): overview, trades, users, default fee rate');

  accountRead(builder, 'overview', 'Builder codes owned by the account (empty when it owns none)').action(
    action(async (o) => configuredClient().getBuilderOverview(readAccount(o))),
  );

  addPageOptions(readCommand(builder, 'trades', 'Trades carrying a builder code, with the builder fee'))
    .option('--code <code>', 'builder code (default: the builderCode setting)')
    .action(action(async (o) => paged(await publicClient().getBuilderTrades({ builderCode: codeOrDefault(o.code), limit: o.limit, cursor: o.cursor }), o)));

  readCommand(builder, 'leaderboard', 'Users of a builder code: volume and builder fees (1d/7d/30d/all time)')
    .option('--code <code>', 'builder code (default: the builderCode setting)')
    .action(action(async (o) => publicClient().getBuilderCodeLeaderboard(codeOrDefault(o.code))));

  writeCommand(builder, 'fee-rate', "Change your builder code's default fee rate for future orders (code owner only)")
    .requiredOption('--code <code>', 'builder code you own')
    .requiredOption('--rate <rate>', 'new default fee rate, e.g. 0.0002 (= 0.02%)', dec('rate'))
    .action(
      action(async (o) => {
        const spec = R.updateBuilderFeeRateRequest({ builderCode: o.code, feeRate: o.rate });
        if (!confirmWrite(o, { exchange: ID, action: 'builder.fee-rate', request: spec })) return;
        return sendSpec(spec);
      }),
    );
}
