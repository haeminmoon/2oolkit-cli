import { randomUUID } from 'crypto';
import type { Command } from 'commander';
import { action, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { CONVERT_ACCOUNT_TYPES } from '../constants';
import type { InternalTransferRequest, UniversalTransferRequest, WithdrawRequest } from '../types';
import { CAT_POS, categoryOpt, choiceArg, dec, int, json, oneOfLower, pageOpts, privateClient, send, timeOpts, view, withExtra } from './shared';

const upper = (v?: string) => v?.toUpperCase();

export function buildTransferRequest(o: { coin: string; amount: string; from: string; to: string; transferId?: string }): InternalTransferRequest {
  const from = o.from.toUpperCase();
  const to = o.to.toUpperCase();
  if (from === to) throw new ActionableError('--from and --to must differ');
  return { transferId: o.transferId ?? randomUUID(), coin: o.coin.toUpperCase(), amount: o.amount, fromAccountType: from, toAccountType: to };
}

export function buildUniversalTransferRequest(o: {
  coin: string;
  amount: string;
  from: string;
  to: string;
  fromMember: string;
  toMember: string;
  transferId?: string;
}): UniversalTransferRequest {
  return {
    transferId: o.transferId ?? randomUUID(),
    coin: o.coin.toUpperCase(),
    amount: o.amount,
    fromMemberId: int('from-member')(o.fromMember),
    toMemberId: int('to-member')(o.toMember),
    fromAccountType: o.from.toUpperCase(),
    toAccountType: o.to.toUpperCase(),
  };
}

export function buildWithdrawRequest(o: {
  coin: string;
  address: string;
  amount: string;
  chain?: string;
  tag?: string;
  accountType?: string;
  forceChain?: string;
  feeType?: string;
  requestId?: string;
  questionnaire?: unknown;
  beneficiary?: unknown;
  purpose?: string;
  params?: unknown;
}): WithdrawRequest {
  const forceChain = o.forceChain === undefined ? undefined : (Number(oneOfLower(['0', '1', '2'] as const, 'force-chain')(o.forceChain)) as 0 | 1 | 2);
  if (forceChain !== 2 && !o.chain) throw new ActionableError('--chain is required unless --force-chain 2 (internal transfer by UID)');
  return withExtra<WithdrawRequest>(
    {
      coin: o.coin.toUpperCase(),
      chain: o.chain?.toUpperCase(),
      address: o.address,
      tag: o.tag,
      amount: o.amount,
      accountType: (o.accountType ?? 'FUND').toUpperCase(),
      forceChain,
      feeType: o.feeType === undefined ? undefined : (Number(oneOfLower(['0', '1'] as const, 'fee-type')(o.feeType)) as 0 | 1),
      requestId: o.requestId,
      questionnaire: o.questionnaire === undefined ? undefined : typeof o.questionnaire === 'string' ? o.questionnaire : JSON.stringify(o.questionnaire),
      beneficiary: o.beneficiary as Record<string, unknown> | undefined,
      transactionPurpose: o.purpose,
    },
    o.params,
  );
}

/** ms → s for /v5/asset/fundinghistory (createTimeFrom/To are seconds). */
const toSeconds = (ms?: number) => (ms === undefined ? undefined : Math.floor(ms / 1000));

export function registerWallet(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Funding: balances, transfers, deposits, withdrawals, convert (credentials required)');

  readCommand(wallet, 'coin-info [coin]', 'Coins, chains, deposit/withdraw status and fees').action(
    action(async (coin: string | undefined, opts) => view(opts, await privateClient().getCoinInfo({ coin: upper(coin) }))),
  );

  readCommand(wallet, 'balance', 'All coin balances of an account type (UNIFIED requires --coin)')
    .option('--account-type <type>', 'FUND | UNIFIED', 'FUND')
    .option('--coin <coins>', 'coins, comma separated (≤10 for UNIFIED)')
    .option('--member-id <uid>', 'sub UID (master key)')
    .option('--with-bonus', 'include bonus')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getAllCoinsBalance({
            accountType: opts.accountType.toUpperCase(),
            coin: opts.coin ? parseList(opts.coin) : undefined,
            memberId: opts.memberId,
            withBonus: opts.withBonus ? 1 : undefined,
          }),
        ),
      ),
    );

  readCommand(wallet, 'coin-balance <coin>', 'One coin balance incl. transferable / safe amounts')
    .option('--account-type <type>', 'UNIFIED | FUND', 'UNIFIED')
    .option('--to-account-type <type>', 'target account type (transferable amount)')
    .option('--member-id <uid>', 'sub UID (master key)')
    .option('--to-member-id <uid>', 'target UID (transferable amount)')
    .option('--with-bonus', 'include bonus')
    .option('--with-transfer-safe', 'include delayed-withdraw safe amount')
    .option('--with-ltv-safe', 'include LTV transfer safe amount (OTC loan; needs --to-account-type)')
    .action(
      action(async (coin: string, opts) =>
        privateClient().getSingleCoinBalance({
          coin: coin.toUpperCase(),
          accountType: opts.accountType.toUpperCase(),
          toAccountType: upper(opts.toAccountType),
          memberId: opts.memberId,
          toMemberId: opts.toMemberId,
          withBonus: opts.withBonus ? 1 : undefined,
          withTransferSafeAmount: opts.withTransferSafe ? 1 : undefined,
          withLtvTransferSafeAmount: opts.withLtvSafe ? 1 : undefined,
        }),
      ),
    );

  readCommand(wallet, 'overview', 'Asset valuation across account types')
    .option('--account-type <type>', 'account type (all when omitted)')
    .option('--member-id <uid>', 'sub UID (master key)')
    .option('--valuation <fiat>', 'valuation currency (default USD)')
    .action(action(async (opts) => privateClient().getAssetOverview({ accountType: opts.accountType, memberId: opts.memberId, valuationCurrency: upper(opts.valuation) })));

  readCommand(wallet, 'total-assets', 'Master + sub accounts total assets')
    .option('--coin <coin>', 'quote coin (default BTC)')
    .action(action(async (opts) => privateClient().getTotalMembersAssets({ coin: upper(opts.coin) })));

  readCommand(wallet, 'withdrawable <coin>', 'Withdrawable amount (incl. delayed amount)').action(
    action(async (coin: string) => privateClient().getWithdrawableAmount({ coin: coin.toUpperCase() })),
  );

  readCommand(wallet, 'transferable-coins', 'Coins transferable between two account types')
    .requiredOption('--from <type>', 'from account type (UNIFIED | FUND)')
    .requiredOption('--to <type>', 'to account type')
    .action(action(async (opts) => privateClient().getTransferableCoins({ fromAccountType: opts.from.toUpperCase(), toAccountType: opts.to.toUpperCase() })));

  writeCommand(wallet, 'transfer', 'Internal transfer between account types of this UID (UNIFIED ↔ FUND)')
    .requiredOption('--coin <coin>', 'coin')
    .requiredOption('--amount <amount>', 'amount', dec('amount'))
    .requiredOption('--from <type>', 'UNIFIED | FUND')
    .requiredOption('--to <type>', 'UNIFIED | FUND')
    .option('--transfer-id <uuid>', 'transfer UUID (generated when omitted)')
    .action(
      action(async (opts) => {
        const req = buildTransferRequest(opts);
        return send(opts, 'wallet.transfer', req, () => privateClient().createInternalTransfer(req), 'PENDING/STATUS_UNKNOWN → check `wallet transfers --transfer-id`');
      }),
    );

  pageOpts(timeOpts(readCommand(wallet, 'transfers', 'Internal transfer records')), 50)
    .option('--transfer-id <uuid>', 'transfer id')
    .option('--coin <coin>', 'coin')
    .option('--status <status>', 'SUCCESS | PENDING | FAILED')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getInternalTransferRecords({
            transferId: opts.transferId,
            coin: upper(opts.coin),
            status: opts.status,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  writeCommand(wallet, 'universal-transfer', 'Transfer between UIDs (master ↔ sub, sub ↔ sub)')
    .requiredOption('--coin <coin>', 'coin')
    .requiredOption('--amount <amount>', 'amount', dec('amount'))
    .requiredOption('--from-member <uid>', 'source UID')
    .requiredOption('--to-member <uid>', 'destination UID')
    .requiredOption('--from <type>', 'source account type (UNIFIED | FUND)')
    .requiredOption('--to <type>', 'destination account type')
    .option('--transfer-id <uuid>', 'transfer UUID (generated when omitted)')
    .action(
      action(async (opts) => {
        const req = buildUniversalTransferRequest(opts);
        return send(opts, 'wallet.universal-transfer', req, () => privateClient().createUniversalTransfer(req));
      }),
    );

  pageOpts(timeOpts(readCommand(wallet, 'universal-transfers', 'Universal (cross-UID) transfer records')), 50)
    .option('--transfer-id <uuid>', 'transfer id')
    .option('--coin <coin>', 'coin')
    .option('--status <status>', 'SUCCESS | PENDING | FAILED')
    .option('--from-member <uid>', 'source UID')
    .option('--to-member <uid>', 'destination UID')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getUniversalTransferRecords({
            transferId: opts.transferId,
            coin: upper(opts.coin),
            status: opts.status,
            fromMemberId: opts.fromMember,
            toMemberId: opts.toMember,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  readCommand(wallet, 'sub-uids', 'Sub UIDs usable for universal transfers').action(action(async () => privateClient().getSubUidList()));

  readCommand(wallet, 'deposit-address <coin>', 'Deposit address(es) of this UID')
    .option('--chain <chain>', 'chain (from coin-info → chains[].chain)')
    .action(action(async (coin: string, opts) => privateClient().getMasterDepositAddress({ coin: coin.toUpperCase(), chainType: opts.chain })));

  readCommand(wallet, 'sub-deposit-address <coin>', 'Deposit address of a sub UID (master key)')
    .requiredOption('--chain <chain>', 'chain')
    .requiredOption('--sub-uid <uid>', 'sub UID')
    .action(action(async (coin: string, opts) => privateClient().getSubDepositAddress({ coin: coin.toUpperCase(), chainType: opts.chain, subMemberId: opts.subUid })));

  pageOpts(timeOpts(readCommand(wallet, 'deposits', 'On-chain deposit records')), 50)
    .option('--coin <coin>', 'coin')
    .option('--id <id>', 'internal deposit id')
    .option('--tx-id <txid>', 'transaction hash')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getDepositRecords({ id: opts.id, txID: opts.txId, coin: upper(opts.coin), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(wallet, 'sub-deposits', 'On-chain deposit records of a sub UID (master key)')), 50)
    .requiredOption('--sub-uid <uid>', 'sub UID')
    .option('--coin <coin>', 'coin')
    .option('--id <id>', 'internal deposit id')
    .option('--tx-id <txid>', 'transaction hash')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getSubDepositRecords({
            subMemberId: opts.subUid,
            id: opts.id,
            txID: opts.txId,
            coin: upper(opts.coin),
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(wallet, 'internal-deposits', 'Off-chain (internal) deposit records')), 50)
    .option('--coin <coin>', 'coin')
    .option('--tx-id <txid>', 'internal transfer id')
    .action(
      action(async (opts) =>
        view(opts, await privateClient().getInternalDepositRecords({ txID: opts.txId, coin: upper(opts.coin), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor })),
      ),
    );

  writeCommand(wallet, 'deposit-account', 'Default account for incoming deposits: UNIFIED | FUND | EARN')
    .addArgument(choiceArg('<accountType>', 'UNIFIED | FUND | EARN', ['UNIFIED', 'FUND', 'EARN']))
    .action(
      action(async (accountType: string, opts) => {
        const req = { accountType };
        return send(opts, 'wallet.deposit-account', req, () => privateClient().setDepositAccount(req));
      }),
    );

  writeCommand(wallet, 'deposit-originator', 'Submit travel-rule originator info for a deposit')
    .requiredOption('--deposit-id <id>', 'deposit record id', int('deposit-id'))
    .requiredOption('--questionnaire <json>', 'travel-rule questionnaire JSON', json('questionnaire'))
    .option('--sub-account-id <uid>', 'broker sub-account UID', int('sub-account-id'))
    .action(
      action(async (opts) => {
        const req = withExtra({ depositId: opts.depositId, questionnaire: JSON.stringify(opts.questionnaire), subAccountId: opts.subAccountId });
        return send(opts, 'wallet.deposit-originator', req, () => privateClient().submitDepositOriginatorInfo(req));
      }),
    );

  writeCommand(wallet, 'withdraw', 'On-chain withdrawal (address must be in the address book)')
    .requiredOption('--coin <coin>', 'coin')
    .requiredOption('--address <address>', 'address (or UID with --force-chain 2)')
    .requiredOption('--amount <amount>', 'amount', dec('amount'))
    .option('--chain <chain>', 'chain (required unless --force-chain 2)')
    .option('--tag <tag>', 'tag / memo')
    .option('--account-type <type>', 'FUND (default) | UTA | EARN')
    .option('--force-chain <n>', '0 internal if possible (default) | 1 force on-chain | 2 UID transfer')
    .option('--fee-type <n>', '0 amount is received (default) | 1 fee deducted from amount')
    .option('--request-id <id>', 'idempotency id (≤32 alphanumerics)')
    .option('--questionnaire <json>', 'travel-rule questionnaire JSON', json('questionnaire'))
    .option('--beneficiary <json>', 'travel-rule beneficiary JSON', json('beneficiary'))
    .option('--purpose <text>', 'transaction purpose (Bybit TR)')
    .option('--params <json>', 'extra native fields (JSON object)', json('params'))
    .action(
      action(async (opts) => {
        const req = buildWithdrawRequest(opts);
        return send(opts, 'wallet.withdraw', req, () => privateClient().withdraw(req), 'funds leave Bybit; timestamp is added when sent');
      }),
    );

  writeCommand(wallet, 'withdraw-cancel <id>', 'Cancel a pending withdrawal').action(
    action(async (id: string, opts) => send(opts, 'wallet.withdraw-cancel', { id }, () => privateClient().cancelWithdrawal({ id }))),
  );

  pageOpts(timeOpts(readCommand(wallet, 'withdrawals', 'Withdrawal records')), 50)
    .option('--coin <coin>', 'coin')
    .option('--withdraw-id <id>', 'withdrawal id')
    .option('--tx-id <txid>', 'transaction hash')
    .option('--type <n>', '0 on-chain (default) | 1 off-chain | 2 all', oneOfLower(['0', '1', '2'] as const, 'type'))
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getWithdrawalRecords({
            withdrawID: opts.withdrawId,
            txID: opts.txId,
            coin: upper(opts.coin),
            withdrawType: opts.type === undefined ? undefined : (Number(opts.type) as 0 | 1 | 2),
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(readCommand(wallet, 'addresses', 'Withdrawal address book'), 50)
    .option('--coin <coin>', 'coin (baseCoin = universal addresses)')
    .option('--chain <chain>', 'chain')
    .option('--address-type <n>', '0 on-chain | 1 internal | 2 all', oneOfLower(['0', '1', '2'] as const, 'address-type'))
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getWithdrawalAddresses({
            coin: opts.coin,
            chain: opts.chain,
            addressType: opts.addressType === undefined ? undefined : (Number(opts.addressType) as 0 | 1 | 2),
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  readCommand(wallet, 'vasps', 'Exchanges (VASPs) for travel-rule beneficiary info').action(action(async () => privateClient().getVaspList()));

  pageOpts(timeOpts(categoryOpt(readCommand(wallet, 'delivery-records', 'Futures / option delivery records (default 30 days)'), CAT_POS)), 50)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--exp-date <date>', 'expiry, e.g. 25MAR22')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getDeliveryRecord({
            category: opts.category,
            symbol: upper(opts.symbol),
            expDate: opts.expDate,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(wallet, 'settlement-records', 'USDC perpetual session settlement records')), 50)
    .option('-s, --symbol <symbol>', 'symbol')
    .action(
      action(async (opts) =>
        view(opts, await privateClient().getSettlementRecord({ symbol: upper(opts.symbol), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor })),
      ),
    );

  timeOpts(readCommand(wallet, 'funding-history', 'Funding account transactions (≤7-day window)'))
    .option('--limit <n>', 'rows (1-100)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (opts) => {
        if ((opts.start === undefined) !== (opts.end === undefined)) throw new ActionableError('--start and --end must be used together');
        return privateClient().getFundingAccountHistory({ createTimeFrom: toSeconds(opts.start), createTimeTo: toSeconds(opts.end), limit: opts.limit, cursor: opts.cursor });
      }),
    );

  pageOpts(readCommand(wallet, 'exchange-records', 'Coin exchange records'), 50)
    .option('--from-coin <coin>', 'from coin')
    .option('--to-coin <coin>', 'to coin')
    .action(action(async (opts) => privateClient().getCoinExchangeRecords({ fromCoin: upper(opts.fromCoin), toCoin: upper(opts.toCoin), limit: opts.limit, cursor: opts.cursor })));

  // ── convert ──
  const acct = oneOfLower(CONVERT_ACCOUNT_TYPES, 'account-type');

  readCommand(wallet, 'convert-coins', 'Convertible coins')
    .requiredOption('--account-type <type>', CONVERT_ACCOUNT_TYPES.join(' | '), acct)
    .option('--coin <coin>', 'coin')
    .option('--side <n>', '0 from-coin list | 1 to-coin list', oneOfLower(['0', '1'] as const, 'side'))
    .action(
      action(async (opts) =>
        privateClient().getConvertCoinList({ accountType: opts.accountType, coin: upper(opts.coin), side: opts.side === undefined ? undefined : (Number(opts.side) as 0 | 1) }),
      ),
    );

  writeCommand(wallet, 'convert-quote', 'Request a convert quote (execute with convert-confirm)')
    .requiredOption('--account-type <type>', CONVERT_ACCOUNT_TYPES.join(' | '), acct)
    .requiredOption('--from <coin>', 'coin to sell')
    .requiredOption('--to <coin>', 'coin to buy')
    .requiredOption('--amount <amount>', 'amount of --from to sell', dec('amount'))
    .option('--request-id <id>', 'custom request id')
    .action(
      action(async (opts) => {
        const req = withExtra({
          accountType: opts.accountType,
          fromCoin: opts.from.toUpperCase(),
          toCoin: opts.to.toUpperCase(),
          requestCoin: opts.from.toUpperCase(),
          requestAmount: opts.amount,
          requestId: opts.requestId,
        });
        return send(opts, 'wallet.convert-quote', req, () => privateClient().requestConvertQuote(req));
      }),
    );

  writeCommand(wallet, 'convert-confirm <quoteTxId>', 'Execute a convert quote').action(
    action(async (quoteTxId: string, opts) => send(opts, 'wallet.convert-confirm', { quoteTxId }, () => privateClient().confirmConvertQuote({ quoteTxId }))),
  );

  readCommand(wallet, 'convert-status <quoteTxId>', 'Convert result')
    .requiredOption('--account-type <type>', CONVERT_ACCOUNT_TYPES.join(' | '), acct)
    .action(action(async (quoteTxId: string, opts) => privateClient().getConvertStatus({ quoteTxId, accountType: opts.accountType })));

  readCommand(wallet, 'convert-history', 'Convert history')
    .option('--account-type <types>', 'wallet type(s), comma separated')
    .option('--index <n>', 'page number (from 1)', int('index'))
    .option('--limit <n>', 'page size (≤100)', int('limit'))
    .action(action(async (opts) => privateClient().getConvertHistory({ accountType: opts.accountType, index: opts.index, limit: opts.limit })));

  readCommand(wallet, 'small-balances', 'Coins eligible for small-balance convert (unified)')
    .option('--from-coin <coin>', 'source coin')
    .action(action(async (opts) => privateClient().getSmallBalanceCoins({ fromCoin: upper(opts.fromCoin) })));

  writeCommand(wallet, 'small-balance-quote', 'Quote converting small balances (≤20 coins) into MNT/USDT/USDC')
    .requiredOption('--coins <list>', 'source coins, comma separated', parseList)
    .requiredOption('--to <coin>', 'MNT | USDT | USDC')
    .action(
      action(async (opts) => {
        const req = { accountType: 'eb_convert_uta' as const, fromCoinList: opts.coins.map((c: string) => c.toUpperCase()), toCoin: opts.to.toUpperCase() };
        return send(opts, 'wallet.small-balance-quote', req, () => privateClient().requestSmallBalanceQuote(req));
      }),
    );

  writeCommand(wallet, 'small-balance-confirm <quoteId>', 'Execute a small-balance convert quote').action(
    action(async (quoteId: string, opts) => send(opts, 'wallet.small-balance-confirm', { quoteId }, () => privateClient().confirmSmallBalanceQuote({ quoteId }))),
  );

  timeOpts(readCommand(wallet, 'small-balance-history', 'Small-balance convert history'))
    .option('--account-type <type>', 'eb_convert_uta | eb_convert_funding')
    .option('--quote-id <id>', 'quote id')
    .option('--cursor <page>', 'page number')
    .option('--size <n>', 'page size (≤100)')
    .action(
      action(async (opts) =>
        privateClient().getSmallBalanceHistory({ accountType: opts.accountType, quoteId: opts.quoteId, startTime: opts.start, endTime: opts.end, cursor: opts.cursor, size: opts.size }),
      ),
    );
}
