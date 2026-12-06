import type { Command } from 'commander';
import { action, oneOf, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { toScaledInt } from '../orders';
import { fastWithdrawMemo } from '../signing';
import { LIGHTER_ASSET_ID } from '../types';
import { clean, confirm, parseIndex, publicClient, readClient, ROUTES, routeCode, sendAndWait, txOptions, withTxOptions } from './shared';

export function registerWallet(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Balances, transfers between accounts, secure / fast withdrawals, deposit addresses and history');

  readCommand(wallet, 'balances', 'Asset balances (spot balance, locked, margin balance) and collateral (public)')
    .option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const a = await publicClient().getAccountByIndex(opts.account, true);
        return {
          account_index: a.account_index ?? a.index,
          collateral: a.collateral,
          available_balance: a.available_balance,
          total_asset_value: a.total_asset_value,
          cross_asset_value: a.cross_asset_value,
          assets: a.assets,
        };
      }),
    );

  readCommand(wallet, 'transfer-fee', 'Transfer fee (USDC base units) that must be signed into a transfer')
    .option('--to <index>', 'destination account index', (v) => parseIndex(v, 'to'))
    .action(action(async (opts) => readClient().getTransferFeeInfo({ toAccountIndex: opts.to })));

  withTxOptions(
    writeCommand(wallet, 'transfer', 'Transfer to another Lighter account (sub-account, master, or another owner with the L1 wallet)')
      .requiredOption('--to <index>', 'destination account index', (v) => parseIndex(v, 'to'))
      .requiredOption('--amount <amount>', 'amount in asset units, e.g. 25.5', (v) => parseDecimal(v, 'amount'))
      .option('--asset <asset>', 'asset symbol or id', 'USDC')
      .option('--from-route <route>', 'perps | spot', oneOf(ROUTES, 'from-route'), 'perps')
      .option('--to-route <route>', 'perps | spot', oneOf(ROUTES, 'to-route'), 'perps')
      .option('--memo <hex>', '32-byte memo (64 hex chars)')
      .option('--l1-sign <mode>', 'auto | yes | no — L1 wallet signature (required for another owner)', oneOf(['auto', 'yes', 'no'] as const, 'l1-sign'), 'auto'),
  ).action(
    action(async (opts) => {
      const c = publicClient();
      const asset = await c.resolveAsset(opts.asset);
      const params = {
        toAccountIndex: opts.to,
        assetIndex: asset.asset_id,
        fromRouteType: routeCode(opts.fromRoute),
        toRouteType: routeCode(opts.toRoute),
        amount: toScaledInt(opts.amount, asset.decimals, 'strict', 'amount'),
        memo: opts.memo,
      };
      const preview = { ...params, asset: asset.symbol, amount: String(params.amount), amountHuman: opts.amount, l1Sign: opts.l1Sign, fee: 'from transferFeeInfo at send time' };
      if (!confirm(opts, 'wallet.transfer', { ...clean(preview), options: clean(txOptions(opts)) })) return;
      const l1Sign = opts.l1Sign === 'auto' ? 'auto' : opts.l1Sign === 'yes';
      return sendAndWait(opts, (c) => c.transfer({ ...params, l1Sign }, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(wallet, 'withdraw', 'Secure withdrawal to the account owner\'s L1 address (settles via Ethereum; 2/min, 3/2h)')
      .requiredOption('--amount <amount>', 'amount in asset units', (v) => parseDecimal(v, 'amount'))
      .option('--asset <asset>', 'asset symbol or id', 'USDC')
      .option('--route <route>', 'perps | spot', oneOf(ROUTES, 'route'), 'perps'),
  ).action(
    action(async (opts) => {
      const asset = await publicClient().resolveAsset(opts.asset);
      const params = { assetIndex: asset.asset_id, routeType: routeCode(opts.route), amount: toScaledInt(opts.amount, asset.decimals, 'strict', 'amount') };
      if (!confirm(opts, 'wallet.withdraw', { ...params, asset: asset.symbol, amount: String(params.amount), amountHuman: opts.amount, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.withdraw(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(wallet, 'fast-withdraw', 'Fast withdrawal of USDC to any Ethereum address (API key + L1 wallet; min 4 USDC)')
      .requiredOption('--to-address <address>', 'destination Ethereum address')
      .requiredOption('--amount <usdc>', 'USDC amount', (v) => parseDecimal(v, 'amount'))
      .option('--pool <index>', 'abort unless the pool account the transfer is signed to is this one (`wallet fast-withdraw-info` shows it)', (v) => parseIndex(v, 'pool'))
      .option('--max-fee <usdc>', 'abort when the transfer fee is above this', (v) => parseDecimal(v, 'max-fee')),
  ).action(
    action(async (opts) => {
      const memo = fastWithdrawMemo(opts.toAddress);
      const amount = toScaledInt(opts.amount, 6, 'strict', 'amount');
      const maxFee = opts.maxFee === undefined ? undefined : toScaledInt(opts.maxFee, 6, 'strict', 'max-fee');
      const req = {
        to_address: opts.toAddress,
        assetIndex: LIGHTER_ASSET_ID.USDC,
        amount: String(amount),
        amountHuman: opts.amount,
        memo,
        // the transfer is signed to Lighter's pool account, which pays the address out; both are read when it is sent
        pool: opts.pool !== undefined ? `account ${String(opts.pool)} (pinned: anything else aborts)` : 'the account `wallet fast-withdraw-info` names at send time — pin it with --pool',
        fee: maxFee !== undefined ? `at most ${opts.maxFee} USDC (anything above aborts)` : 'the transfer fee Lighter names at send time — bound it with --max-fee',
      };
      if (!confirm(opts, 'wallet.fast-withdraw', { ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.fastWithdraw({ toAddress: opts.toAddress, amount, expectedPool: opts.pool, maxFeeUsdc: maxFee }, txOptions(opts)));
    }),
  );

  readCommand(wallet, 'fast-withdraw-info', 'Fast-withdraw pool account and limit (auth)').action(action(async () => readClient().getFastWithdrawInfo()));
  readCommand(wallet, 'fast-bridge-info', 'Fast bridge info (public)').action(action(async () => publicClient().getFastBridgeInfo()));

  readCommand(wallet, 'deposits', 'Deposit history (auth)')
    .requiredOption('--l1 <address>', 'L1 address of the account')
    .option('--filter <f>', 'all | pending | claimable', oneOf(['all', 'pending', 'claimable'] as const, 'filter'))
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => readClient().getDepositHistory({ l1Address: opts.l1, accountIndex: opts.account, filter: opts.filter, cursor: opts.cursor })));

  readCommand(wallet, 'withdrawals', 'Withdrawal history (auth)')
    .option('--filter <f>', 'all | pending | claimable', oneOf(['all', 'pending', 'claimable'] as const, 'filter'))
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => readClient().getWithdrawHistory({ accountIndex: opts.account, filter: opts.filter, cursor: opts.cursor })));

  readCommand(wallet, 'transfers', 'Transfer history (auth)')
    .option('--type <types>', 'comma separated transfer types')
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) =>
        readClient().getTransferHistory({ accountIndex: opts.account, cursor: opts.cursor, type: opts.type ? String(opts.type).split(',') : undefined }),
      ),
    );

  readCommand(wallet, 'deposit-networks', 'Chains supported by intent (CCTP) deposit addresses').action(action(async () => publicClient().getDepositNetworks()));

  readCommand(wallet, 'deposit-latest', 'Latest bridge deposit of an L1 address')
    .requiredOption('--l1 <address>', 'L1 address')
    .action(action(async (opts) => publicClient().getDepositLatest(opts.l1)));

  writeCommand(wallet, 'intent-address', 'Create a deposit intent address (CCTP chains; RH: persistent USDG address)')
    .requiredOption('--chain-id <id>', 'source chain id (see deposit-networks)')
    .requiredOption('--from <address>', 'L1 address to credit')
    .option('--amount <amount>', 'amount hint', '0')
    .action(
      action(async (opts) => {
        if (!/^0x[0-9a-fA-F]{40}$/.test(opts.from)) throw new ActionableError('--from must be a 0x address');
        const req = { chain_id: opts.chainId, from_addr: opts.from, amount: opts.amount, is_external_deposit: true };
        if (!confirm(opts, 'wallet.intent-address', req)) return;
        return publicClient().createIntentAddress({ chainId: opts.chainId, fromAddr: opts.from, amount: opts.amount });
      }),
    );
}
