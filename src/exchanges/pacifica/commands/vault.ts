import { Command } from 'commander';
import { action, confirmWrite, oneOf, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import { configuredClient, dec, ID, int, parseAddress, parseUuid, positiveDecimal, publicClient, rows } from './context';
import { sendSpec } from './order';

export function registerVaultCommands(cmd: Command): void {
  const vault = cmd.command('vault').description('Vaults (API namespace /lake): list, deposit, withdraw and manage');

  readCommand(vault, 'list', 'All vaults (newest first)')
    .option('--account <address>', 'include this account’s share balance (user_share)', parseAddress('account'))
    .option('--mine', 'include the configured account’s share balance')
    .action(
      action(async (o) => {
        const account = o.account ?? (o.mine ? configuredClient().account : undefined);
        if (o.mine && !account) throw new ActionableError('no account configured for --mine');
        return rows(await publicClient().listVaults(account), o, 'lakes');
      }),
    );

  writeCommand(vault, 'deposit <lake>', 'Deposit USDC into a vault')
    .requiredOption('--amount <usdc>', 'USDC amount', positiveDecimal('amount'))
    .option('--idempotency-key <uuid>', 'UUID preventing duplicate deposits', parseUuid('idempotency-key'))
    .action(
      action(async (lake: string, o) => {
        const spec = R.depositToVaultRequest({ lake: parseAddress('lake')(lake), amount: o.amount, idempotencyKey: o.idempotencyKey });
        if (!confirmWrite(o, { exchange: ID, action: 'vault.deposit', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(vault, 'withdraw <lake>', 'Redeem vault shares')
    .requiredOption('--shares <n>', 'shares to redeem', positiveDecimal('shares'))
    .option('--idempotency-key <uuid>', 'UUID preventing duplicate withdrawals', parseUuid('idempotency-key'))
    .action(
      action(async (lake: string, o) => {
        const spec = R.withdrawFromVaultRequest({ lake: parseAddress('lake')(lake), shares: o.shares, idempotencyKey: o.idempotencyKey });
        if (!confirmWrite(o, { exchange: ID, action: 'vault.withdraw', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(vault, 'create', 'Create a vault')
    .option('--manager <address>', 'manager address (omit: no manager yet)', parseAddress('manager'))
    .option('--nickname <name>', 'display name')
    .option('--deposit-cap <usdc>', 'max LP balance', dec('deposit-cap'))
    .option('--profit-share <fraction>', 'manager performance fee in [0,1]', dec('profit-share'))
    .option('--loss-share <fraction>', 'manager loss share (currently only "0" is accepted)', dec('loss-share'))
    .option('--min-duration-ms <ms>', 'minimum deposit lock', int('min-duration-ms'))
    .option('--manager-min-portion <fraction>', 'manager balance ratio to claim/re-enable', dec('manager-min-portion'))
    .option('--manager-liquidation-portion <fraction>', 'manager balance ratio that halts trading', dec('manager-liquidation-portion'))
    .option('--initial-deposit <usdc>', 'seed deposit', dec('initial-deposit'))
    .option('--withdraw-window <s>', 'withdrawal cycle period (seconds)', int('withdraw-window'))
    .option('--withdraw-duration <s>', 'open withdrawal time per cycle (seconds)', int('withdraw-duration'))
    .option('--referral-code <code>', 'referral code to claim for the vault')
    .option('--deposit-whitelist <addresses>', 'comma-separated depositor whitelist', parseList)
    .action(
      action(async (o) => {
        const spec = R.createVaultRequest({
          manager: o.manager,
          nickname: o.nickname,
          depositCap: o.depositCap,
          managerProfitShare: o.profitShare,
          managerLossShare: o.lossShare,
          depositMinDurationMs: o.minDurationMs,
          managerMinBalancePortion: o.managerMinPortion,
          managerLiquidationBalancePortion: o.managerLiquidationPortion,
          initialDeposit: o.initialDeposit,
          withdrawWindowS: o.withdrawWindow,
          withdrawDurationS: o.withdrawDuration,
          referralCode: o.referralCode,
          initialDepositAddressWhitelist: o.depositWhitelist,
        });
        if (!confirmWrite(o, { exchange: ID, action: 'vault.create', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(vault, 'claim-manager <lake>', 'Become the manager of a vault with an initial deposit')
    .requiredOption('--amount <usdc>', 'manager deposit', positiveDecimal('amount'))
    .action(
      action(async (lake: string, o) => {
        const spec = R.claimVaultManagerRequest({ lake: parseAddress('lake')(lake), depositAmount: o.amount });
        if (!confirmWrite(o, { exchange: ID, action: 'vault.claim-manager', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(vault, 'claim-referral <lake> <code>', 'Claim a referral code for a vault').action(
    action(async (lake: string, code: string, o) => {
      const spec = R.claimVaultReferralCodeRequest({ lake: parseAddress('lake')(lake), code });
      if (!confirmWrite(o, { exchange: ID, action: 'vault.claim-referral', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(vault, 'deposit-cap <lake> <cap>', 'Set the LP deposit cap ("none" removes it)').action(
    action(async (lake: string, cap: string, o) => {
      const spec = R.updateVaultDepositCapRequest({ lake: parseAddress('lake')(lake), depositCap: cap === 'none' ? null : dec('cap')(cap) });
      if (!confirmWrite(o, { exchange: ID, action: 'vault.deposit-cap', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  for (const kind of ['whitelist', 'blacklist'] as const) {
    writeCommand(vault, `${kind} <op> <lake> <symbols>`, `Add/remove tradable symbols on the vault ${kind} (op: add | remove)`).action(
      action(async (op: string, lake: string, symbols: string, o) => {
        const spec = R.vaultSymbolListRequest(kind, oneOf(['add', 'remove'] as const, 'op')(op), {
          lake: parseAddress('lake')(lake),
          symbols: parseList(symbols),
        });
        if (!confirmWrite(o, { exchange: ID, action: `vault.${kind}`, request: spec })) return;
        return sendSpec(spec);
      }),
    );
  }

  writeCommand(vault, 'max-leverage <op> <lake> <symbols>', 'Add/remove a per-symbol leverage cap (op: add | remove)')
    .option('-l, --leverage <n>', 'max leverage (for add)', dec('leverage'))
    .action(
      action(async (op: string, lake: string, symbols: string, o) => {
        const p = { lake: parseAddress('lake')(lake), symbols: parseList(symbols) };
        let spec: R.PacificaRequestSpec;
        if (oneOf(['add', 'remove'] as const, 'op')(op) === 'add') {
          if (!o.leverage) throw new ActionableError('add needs --leverage <n>');
          spec = R.addVaultMaxLeverageRequest({ ...p, maxLeverage: o.leverage });
        } else spec = R.removeVaultMaxLeverageRequest(p);
        if (!confirmWrite(o, { exchange: ID, action: 'vault.max-leverage', request: spec })) return;
        return sendSpec(spec);
      }),
    );
}
