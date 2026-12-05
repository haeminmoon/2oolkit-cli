import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { BITHUMB_DEPOSIT_STATES, BITHUMB_KRW_DEPOSIT_STATES, BITHUMB_RECEIVER_TYPES, BITHUMB_WITHDRAW_STATES } from '../constants';
import type { BithumbTransferListParams } from '../types';
import { buildBithumbWithdraw } from './builders';
import { ID, privateClient, publicClient } from './shared';

function historyFlags(cmd: Command, states: readonly string[], withCurrency = true): Command {
  if (withCurrency) cmd.option('-c, --currency <ccy>', 'currency, e.g. BTC');
  if (states) cmd.option('--state <state>', states.join(' | '), oneOf(states, 'state'));
  return cmd
    .option('--uuids <uuids>', 'uuids, comma separated', parseList)
    .option('--txids <txids>', 'transaction ids, comma separated', parseList)
    .option('--page <n>', 'page number', (v) => parseInteger(v, 'page'))
    .option('--limit <n>', 'rows per page (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'order-by'));
}

function historyParams(opts: Record<string, any>): BithumbTransferListParams {
  return {
    currency: opts.currency,
    state: opts.state,
    uuids: opts.uuids,
    txids: opts.txids,
    page: opts.page,
    limit: opts.limit,
    orderBy: opts.orderBy,
  };
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Deposits, withdrawals, fees and wallet status');

  readCommand(wallet, 'fees [currency]', 'Deposit/withdrawal fees per network (public; ALL when omitted)')
    .action(action(async (currency: string | undefined) => publicClient().getFees(currency ?? 'ALL')));

  readCommand(wallet, 'status', 'Deposit/withdrawal status and block state per currency (credentials)')
    .action(action(async () => privateClient().getWalletStatus()));

  // ── withdrawals ──
  readCommand(wallet, 'withdraw-chance', 'Withdrawal limits, fee and balance for a currency/network')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .action(action(async (opts) => privateClient().getWithdrawChance(opts.currency, opts.netType)));

  readCommand(wallet, 'withdraw-addresses', 'Allow-listed withdrawal addresses')
    .action(action(async () => privateClient().listWithdrawalAddresses()));

  writeCommand(wallet, 'withdraw', 'Withdraw a digital asset (receiver fields depend on the destination; see docs)')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .requiredOption('--amount <amount>', 'amount', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--address <address>', 'allow-listed destination address')
    .option('--secondary-address <tag>', 'destination tag / memo when required')
    .option('--exchange-name <name>', 'destination exchange name in English (not for internal transfers)')
    .option('--receiver-type <type>', 'personal | corporation (CODE travel-rule exchanges)', oneOf(BITHUMB_RECEIVER_TYPES, 'receiver-type'))
    .option('--receiver-ko-name <name>', 'receiver Korean name (corporation: representative)')
    .option('--receiver-en-name <name>', 'receiver English name (corporation: representative)')
    .option('--receiver-corp-ko-name <name>', 'corporation Korean name')
    .option('--receiver-corp-en-name <name>', 'corporation English name')
    .action(
      action(async (opts) => {
        const params = buildBithumbWithdraw(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: params })) return;
        return privateClient().withdrawCoin(params);
      }),
    );

  writeCommand(wallet, 'withdraw-krw', 'Withdraw KRW to the registered bank account (kakao 2FA)')
    .requiredOption('--amount <krw>', 'amount in KRW', (v) => parseDecimal(v, 'amount'))
    .option('--two-factor <type>', '2FA channel (only kakao is documented)', oneOf(['kakao'] as const, 'two-factor'), 'kakao')
    .action(
      action(async (opts) => {
        const params = { amount: opts.amount, two_factor_type: opts.twoFactor };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw-krw', request: params })) return;
        return privateClient().withdrawKrw(params);
      }),
    );

  readCommand(wallet, 'withdrawal', 'One withdrawal by uuid or txid')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .option('--uuid <uuid>', 'withdrawal id')
    .option('--txid <txid>', 'transaction id')
    .action(action(async (opts) => privateClient().getWithdrawal({ currency: opts.currency, uuid: opts.uuid, txid: opts.txid })));

  historyFlags(readCommand(wallet, 'withdrawals', 'Digital-asset withdrawal history'), BITHUMB_WITHDRAW_STATES).action(
    action(async (opts) => privateClient().listWithdrawals(historyParams(opts))),
  );

  historyFlags(readCommand(wallet, 'krw-withdrawals', 'KRW withdrawal history'), BITHUMB_WITHDRAW_STATES, false).action(
    action(async (opts) => privateClient().listKrwWithdrawals(historyParams(opts))),
  );

  writeCommand(wallet, 'cancel-withdrawal <withdrawal_id>', 'Cancel a pending digital-asset withdrawal')
    .action(
      action(async (id: string, opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.cancel-withdrawal', request: { withdrawal_id: id } })) return;
        return privateClient().cancelWithdrawal(id);
      }),
    );

  // ── deposits ──
  readCommand(wallet, 'deposit-address', 'Deposit address for a currency/network')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .action(action(async (opts) => privateClient().getDepositAddress(opts.currency, opts.netType)));

  readCommand(wallet, 'deposit-addresses', 'Every deposit address')
    .action(action(async () => privateClient().listDepositAddresses()));

  writeCommand(wallet, 'create-deposit-address', 'Request a new deposit address (async — poll deposit-address)')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .action(
      action(async (opts) => {
        const params = { currency: opts.currency, net_type: opts.netType };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.create-deposit-address', request: params })) return;
        return privateClient().createDepositAddress(opts.currency, opts.netType);
      }),
    );

  writeCommand(wallet, 'deposit-krw', 'Deposit KRW from the registered bank account (kakao 2FA)')
    .requiredOption('--amount <krw>', 'amount in KRW', (v) => parseDecimal(v, 'amount'))
    .option('--two-factor <type>', '2FA channel (only kakao is documented)', oneOf(['kakao'] as const, 'two-factor'), 'kakao')
    .action(
      action(async (opts) => {
        const params = { amount: opts.amount, two_factor_type: opts.twoFactor };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.deposit-krw', request: params })) return;
        return privateClient().depositKrw(params);
      }),
    );

  readCommand(wallet, 'deposit', 'One deposit by uuid or txid')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .option('--uuid <uuid>', 'deposit id')
    .option('--txid <txid>', 'transaction id')
    .action(action(async (opts) => privateClient().getDeposit({ currency: opts.currency, uuid: opts.uuid, txid: opts.txid })));

  historyFlags(readCommand(wallet, 'deposits', 'Digital-asset deposit history'), BITHUMB_DEPOSIT_STATES).action(
    action(async (opts) => privateClient().listDeposits(historyParams(opts))),
  );

  historyFlags(readCommand(wallet, 'krw-deposits', 'KRW deposit history'), BITHUMB_KRW_DEPOSIT_STATES, false).action(
    action(async (opts) => privateClient().listKrwDeposits(historyParams(opts))),
  );
}
