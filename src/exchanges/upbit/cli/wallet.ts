import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { UPBIT_DEPOSIT_STATES, UPBIT_TWO_FACTOR_TYPES, UPBIT_WITHDRAW_STATES } from '../constants';
import type { UpbitTransferListParams, UpbitWithdrawCoinParams } from '../types';
import { maxItems, requireOneOf } from './builders';
import { ID, privateClient } from './shared';

const ORDER_BY = oneOf(['asc', 'desc'] as const, 'order-by');

function historyFlags(cmd: Command, states: readonly string[]): Command {
  return cmd
    .option('-c, --currency <ccy>', 'currency code, e.g. BTC')
    .option('--state <state>', states.join(' | '), oneOf(states, 'state'))
    .option('--uuids <uuids>', 'uuids, comma separated (max 100)', parseList)
    .option('--txids <txids>', 'transaction ids, comma separated (max 100)', parseList)
    .option('--limit <n>', 'rows per page (max 100)', (v) => parseInteger(v, 'limit'))
    .option('--page <n>', 'page number', (v) => parseInteger(v, 'page'))
    .option('--order-by <dir>', 'asc | desc', ORDER_BY)
    .option('--from <uuid>', 'cursor: rows after this uuid')
    .option('--to <uuid>', 'cursor: rows before this uuid');
}

function historyParams(opts: Record<string, any>): UpbitTransferListParams {
  maxItems(opts.uuids, 100, '--uuids');
  maxItems(opts.txids, 100, '--txids');
  return {
    currency: opts.currency,
    state: opts.state,
    uuids: opts.uuids,
    txids: opts.txids,
    limit: opts.limit,
    page: opts.page,
    orderBy: opts.orderBy,
    from: opts.from,
    to: opts.to,
  };
}

/** Flags → POST /withdraws/coin body. Exported for tests. */
export function buildUpbitWithdraw(o: {
  currency: string;
  netType: string;
  amount: string;
  address: string;
  secondaryAddress?: string;
  internal?: boolean;
}): UpbitWithdrawCoinParams {
  return {
    currency: o.currency,
    net_type: o.netType,
    amount: o.amount,
    address: o.address,
    secondary_address: o.secondaryAddress,
    transaction_type: o.internal ? 'internal' : undefined,
  };
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Deposits, withdrawals, travel rule and wallet status (credentials required)');

  // ── withdrawals ──
  readCommand(wallet, 'withdraw-chance', 'Withdrawal limits, fee and balance for a currency/network')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC or KRW')
    .option('--net-type <net>', 'network, e.g. BTC — required for digital assets, omit for KRW (see `wallet withdraw-addresses`)')
    .action(
      action(async (opts) => {
        if (!opts.netType && String(opts.currency).toUpperCase() !== 'KRW') {
          throw new ActionableError('--net-type is required for digital assets (omit it only for KRW)');
        }
        return privateClient().getWithdrawChance(opts.currency, opts.netType);
      }),
    );

  readCommand(wallet, 'withdraw-addresses', 'Allow-listed withdrawal addresses')
    .action(action(async () => privateClient().listWithdrawalAddresses()));

  writeCommand(wallet, 'withdraw', 'Withdraw a digital asset to an allow-listed address')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .requiredOption('--amount <amount>', 'amount to withdraw', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--address <address>', 'destination (must be allow-listed)')
    .option('--secondary-address <tag>', 'destination tag / memo when the address requires one')
    .option('--internal', 'instant internal transfer to another Upbit account (transaction_type=internal)')
    .action(
      action(async (opts) => {
        const params = buildUpbitWithdraw(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: params })) return;
        return privateClient().withdrawCoin(params);
      }),
    );

  writeCommand(wallet, 'withdraw-krw', 'Withdraw KRW to the linked bank account (confirm with 2FA)')
    .requiredOption('--amount <krw>', 'amount in KRW', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--two-factor <type>', 'kakao | naver | hana', oneOf(UPBIT_TWO_FACTOR_TYPES, 'two-factor'))
    .action(
      action(async (opts) => {
        const params = { amount: opts.amount, two_factor_type: opts.twoFactor };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw-krw', request: params })) return;
        return privateClient().withdrawKrw(params);
      }),
    );

  readCommand(wallet, 'withdrawal', 'One withdrawal by uuid or txid (latest when neither is given)')
    .option('--uuid <uuid>', 'withdrawal uuid')
    .option('--txid <txid>', 'transaction id')
    .option('-c, --currency <ccy>', 'currency filter')
    .action(action(async (opts) => privateClient().getWithdrawal({ uuid: opts.uuid, txid: opts.txid, currency: opts.currency })));

  historyFlags(readCommand(wallet, 'withdrawals', 'Withdrawal history'), UPBIT_WITHDRAW_STATES).action(
    action(async (opts) => {
      // list-withdrawals docs: uuids[] and txids[] cannot be used together (no such rule for deposits).
      if (opts.uuids && opts.txids) throw new ActionableError('--uuids and --txids cannot be combined');
      return privateClient().listWithdrawals(historyParams(opts));
    }),
  );

  writeCommand(wallet, 'cancel-withdrawal <uuid>', 'Cancel a pending digital-asset withdrawal')
    .action(
      action(async (uuid: string, opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.cancel-withdrawal', request: { uuid } })) return;
        return privateClient().cancelWithdrawal(uuid);
      }),
    );

  // ── deposits ──
  readCommand(wallet, 'deposit-chance', 'Deposit availability for a currency/network')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .action(action(async (opts) => privateClient().getDepositChance(opts.currency, opts.netType)));

  readCommand(wallet, 'deposit-address', 'Deposit address for a currency/network')
    .requiredOption('-c, --currency <ccy>', 'currency, e.g. BTC')
    .requiredOption('--net-type <net>', 'network, e.g. BTC')
    .action(action(async (opts) => privateClient().getDepositAddress(opts.currency, opts.netType)));

  readCommand(wallet, 'deposit-addresses', 'Every generated deposit address')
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

  writeCommand(wallet, 'deposit-krw', 'Deposit KRW from the linked bank account (confirm with 2FA)')
    .requiredOption('--amount <krw>', 'amount in KRW', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--two-factor <type>', 'kakao | naver | hana', oneOf(UPBIT_TWO_FACTOR_TYPES, 'two-factor'))
    .action(
      action(async (opts) => {
        const params = { amount: opts.amount, two_factor_type: opts.twoFactor };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.deposit-krw', request: params })) return;
        return privateClient().depositKrw(params);
      }),
    );

  readCommand(wallet, 'deposit', 'One deposit by uuid or txid (latest when neither is given)')
    .option('--uuid <uuid>', 'deposit uuid')
    .option('--txid <txid>', 'transaction id')
    .option('-c, --currency <ccy>', 'currency filter')
    .action(action(async (opts) => privateClient().getDeposit({ uuid: opts.uuid, txid: opts.txid, currency: opts.currency })));

  historyFlags(readCommand(wallet, 'deposits', 'Deposit history'), UPBIT_DEPOSIT_STATES).action(
    action(async (opts) => privateClient().listDeposits(historyParams(opts))),
  );

  // ── travel rule ──
  readCommand(wallet, 'travel-rule-vasps', 'Exchanges supporting account-owner (travel rule) verification')
    .action(action(async () => privateClient().listTravelRuleVasps()));

  writeCommand(wallet, 'travel-rule-verify', 'Verify the sender of a deposit (1 request per deposit / 10 min)')
    .requiredOption('--vasp <uuid>', 'uuid of the sending exchange (see travel-rule-vasps)')
    .option('--deposit-uuid <uuid>', 'verify by deposit uuid')
    .option('--txid <txid>', 'verify by transaction id (needs --currency and --net-type)')
    .option('-c, --currency <ccy>', 'currency (with --txid)')
    .option('--net-type <net>', 'network (with --txid)')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['depositUuid', 'txid']);
        const client = () => privateClient();
        if (opts.depositUuid) {
          const params = { deposit_uuid: opts.depositUuid, vasp_uuid: opts.vasp };
          if (!confirmWrite(opts, { exchange: ID, action: 'wallet.travel-rule-verify', request: params })) return;
          return client().verifyTravelRuleByUuid(params);
        }
        if (!opts.currency || !opts.netType) throw new ActionableError('--txid needs --currency and --net-type');
        const params = { vasp_uuid: opts.vasp, txid: opts.txid, currency: opts.currency, net_type: opts.netType };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.travel-rule-verify', request: params })) return;
        return client().verifyTravelRuleByTxid(params);
      }),
    );

  // ── service ──
  readCommand(wallet, 'status', 'Deposit/withdrawal service status per currency and network')
    .action(action(async () => privateClient().getWalletStatus()));
}
