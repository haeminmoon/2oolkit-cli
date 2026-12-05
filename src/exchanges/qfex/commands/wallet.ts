import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { buildBankAccountBody, buildFiatWithdrawBody, buildTransferQuery, buildWithdrawBody, type QfexClient } from '../client';
import { QFEX_BANK_ACCOUNT_TYPES, QFEX_FIAT_DEPOSIT_RAILS, QFEX_FIAT_WITHDRAW_RAILS, QFEX_FUNDING_NETWORKS } from '../constants';
import type { QfexBankAccountParams } from '../types';
import { toPlain } from '../wire';
import { ID, parseUuid, privateClient } from './shared';

const network = oneOf(QFEX_FUNDING_NETWORKS, 'network');

export interface BankAccountFlags {
  firstName: string;
  lastName: string;
  routingNumber: string;
  bankName: string;
  accountNumber: string;
  type: QfexBankAccountParams['type'];
  street: string;
  street2?: string;
  country: string;
  state?: string;
  city: string;
  postalCode: string;
}

/** `wallet bank-account-add` flags → client params (pure; unit-tested). */
export function bankAccountFromFlags(o: BankAccountFlags): QfexBankAccountParams {
  return {
    firstName: o.firstName,
    lastName: o.lastName,
    routingNumber: o.routingNumber,
    bankName: o.bankName,
    accountNumber: o.accountNumber,
    type: o.type,
    streetLine1: o.street,
    streetLine2: o.street2,
    country: o.country,
    state: o.state,
    city: o.city,
    postalCode: o.postalCode,
  };
}

/** `main` / `primary` → the primary account id (from /user/subaccounts/balance, needs subaccount_ops); UUIDs pass through. */
export async function resolveAccount(client: QfexClient, value: string): Promise<string> {
  if (!['main', 'primary', 'master'].includes(value.toLowerCase())) return parseUuid(value);
  const accounts = await client.getAccountBalances();
  const master = accounts.find((a) => a.is_master);
  if (!master) {
    throw new ActionableError('could not resolve the primary account id (key needs subaccount_ops / all-accounts access)', 'pass the primary account UUID instead of "main"');
  }
  return master.account_id;
}

/** Shared by `wallet transfer` and `subaccount transfer`. */
export function addTransferCommand(group: Command, actionName: string): void {
  writeCommand(group, 'transfer', 'Move balance between your primary account and subaccounts (use "main" for the primary)')
    .requiredOption('--from <account>', 'source account UUID or "main"')
    .requiredOption('--to <account>', 'destination account UUID or "main"')
    .requiredOption('--amount <usd>', 'amount', (v) => parseDecimal(v, 'amount'))
    .action(
      action(async (opts) => {
        const needsLookup = [opts.from, opts.to].some((v: string) => ['main', 'primary', 'master'].includes(v.toLowerCase()));
        const client = needsLookup ? privateClient() : undefined;
        const src = client ? await resolveAccount(client, opts.from) : parseUuid(opts.from);
        const dst = client ? await resolveAccount(client, opts.to) : parseUuid(opts.to);
        const query = buildTransferQuery({ srcAccountId: src, dstAccountId: dst, amount: opts.amount });
        const request = { method: 'POST', path: '/user/transfer', query, body: { amount: Number(opts.amount) } };
        if (!confirmWrite(opts, { exchange: ID, action: actionName, request })) return;
        return (client ?? privateClient()).transfer({ srcAccountId: src, dstAccountId: dst, amount: opts.amount });
      }),
    );
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Crypto and USD deposits/withdrawals (banker.qfex.com, primary account) and internal transfers (credentials required)');

  readCommand(wallet, 'deposit-address', 'Deposit address (ARBITRUM_ONE → USDC, TRON → USDT); provisioned on first call')
    .option('-n, --network <network>', QFEX_FUNDING_NETWORKS.join(' | '), network, 'ARBITRUM_ONE')
    .action(action(async (opts) => privateClient().getDepositAddress(opts.network)));

  writeCommand(wallet, 'rotate-address', 'Replace the deposit address (key needs deposit_withdraw)')
    .option('-n, --network <network>', QFEX_FUNDING_NETWORKS.join(' | '), network, 'ARBITRUM_ONE')
    .action(
      action(async (opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.rotate-address', request: { method: 'POST', host: 'banker', path: '/address/rotate', query: { network: opts.network } } })) return;
        return privateClient().rotateDepositAddress(opts.network);
      }),
    );

  readCommand(wallet, 'withdrawal-addresses', 'Registered (approved) crypto withdrawal addresses')
    .action(action(async () => privateClient().getWithdrawalAddresses()));

  readCommand(wallet, 'withdrawable', 'Withdrawable USD of the primary account')
    .action(action(async () => privateClient().getWithdrawableBalance()));

  writeCommand(wallet, 'withdraw', 'Withdraw crypto to a registered address (gross amount; fees deducted). Not idempotent.')
    .requiredOption('--amount <usd>', 'gross amount to debit (>= 1)', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--address <address>', 'registered destination address')
    .requiredOption('-n, --network <network>', QFEX_FUNDING_NETWORKS.join(' | '), network)
    .action(
      action(async (opts) => {
        const body = buildWithdrawBody({ amount: opts.amount, address: opts.address, network: opts.network });
        const note = 'POST /withdraw is not idempotent — after a timeout, check `account executions --type withdrawal` before retrying';
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: { method: 'POST', host: 'banker', path: '/withdraw', body: toPlain(body) }, note })) {
          return;
        }
        return privateClient().withdraw({ amount: opts.amount, address: opts.address, network: opts.network });
      }),
    );

  addTransferCommand(wallet, 'wallet.transfer');

  // ── USD (bank) funding — banker.qfex.com, key needs deposit_withdraw (all-accounts keys only) ──

  readCommand(wallet, 'fiat-deposit-reference', 'Account-specific reference to put on a USD bank transfer (beneficiary details: QFEX app)')
    .option('--rail <rail>', QFEX_FIAT_DEPOSIT_RAILS.join(' | '), oneOf(QFEX_FIAT_DEPOSIT_RAILS, 'rail'), 'ach_push')
    .action(action(async (opts) => privateClient().getFiatDepositReference(opts.rail)));

  writeCommand(wallet, 'bank-account-add', 'Link a USD withdrawal bank account (returns its id)')
    .requiredOption('--first-name <name>', 'account holder first name')
    .requiredOption('--last-name <name>', 'account holder last name')
    .requiredOption('--routing-number <n>', 'ABA routing number')
    .requiredOption('--bank-name <name>', 'bank name')
    .requiredOption('--account-number <n>', 'bank account number')
    .option('-t, --type <type>', QFEX_BANK_ACCOUNT_TYPES.join(' | '), oneOf(QFEX_BANK_ACCOUNT_TYPES, 'type'), 'checking')
    .requiredOption('--street <line>', 'street line 1 (must include a street number)')
    .option('--street2 <line>', 'street line 2')
    .requiredOption('--country <iso3>', 'ISO 3166-1 alpha-3, e.g. USA')
    .option('--state <state>', 'state (required for US addresses)')
    .requiredOption('--city <city>', 'city')
    .requiredOption('--postal-code <code>', 'postal code')
    .action(
      action(async (opts) => {
        const params = bankAccountFromFlags(opts);
        const body = buildBankAccountBody(params);
        const request = { method: 'POST', host: 'banker', path: '/bank-account', query: { currency: 'usd' }, body };
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.bank-account-add', request, redact: ['account_number', 'routing_number'] })) return;
        return privateClient().createBankAccount(params);
      }),
    );

  writeCommand(wallet, 'bank-account-remove', 'Remove a linked bank account')
    .requiredOption('--id <uuid>', 'bank-account id', parseUuid)
    .action(
      action(async (opts) => {
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.bank-account-remove', request: { method: 'DELETE', host: 'banker', path: `/bank-account/${opts.id}` } })) return;
        return privateClient().deleteBankAccount(opts.id);
      }),
    );

  writeCommand(wallet, 'fiat-withdraw', 'Withdraw USD to a linked bank account (amount >= 10; fees deducted). Not idempotent.')
    .requiredOption('--amount <usd>', 'amount (>= 10)', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--bank-account <uuid>', 'bank-account id from `wallet bank-account-add`', parseUuid)
    .option('--rail <rail>', QFEX_FIAT_WITHDRAW_RAILS.join(' | '), oneOf(QFEX_FIAT_WITHDRAW_RAILS, 'rail'), 'ach_push')
    .action(
      action(async (opts) => {
        const params = { amount: opts.amount, paymentRail: opts.rail, bankAccountId: opts.bankAccount };
        const body = buildFiatWithdrawBody(params);
        const note = 'POST /fiat-withdraw is not idempotent — after a timeout, check `account executions --type withdrawal` before retrying';
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.fiat-withdraw', request: { method: 'POST', host: 'banker', path: '/fiat-withdraw', body: toPlain(body) }, note })) {
          return;
        }
        return privateClient().fiatWithdraw(params);
      }),
    );
}
