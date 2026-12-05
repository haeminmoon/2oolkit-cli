import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, oneOf, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { OKX_ACCOUNT } from '../constants';
import type { OkxTransferRequest, OkxWithdrawalRequest } from '../types';
import { dec, endpoint, ID, jsonObject, P, privateClient, writeEndpoint } from './shared';

/** funding | trading | 6 | 18 → OKX account id. */
export function accountId(v: string, name = 'account'): string {
  const s = v.toLowerCase();
  if (s === 'funding' || s === OKX_ACCOUNT.FUNDING) return OKX_ACCOUNT.FUNDING;
  if (s === 'trading' || s === OKX_ACCOUNT.TRADING) return OKX_ACCOUNT.TRADING;
  throw new ActionableError(`${name} must be one of: funding, trading, 6, 18 (got "${v}")`);
}

/** commander parser for --from/--to account flags. */
export const accountArg = (name: string) => (v: string) => {
  try {
    accountId(v, name);
  } catch (e) {
    throw new InvalidArgumentError((e as Error).message);
  }
  return v;
};

export function buildOkxTransfer(o: {
  ccy: string;
  amt: string;
  from: string;
  to: string;
  type?: string;
  subAcct?: string;
  loanTrans?: boolean;
  omitPosRisk?: boolean;
  clientId?: string;
}): OkxTransferRequest {
  const type = (o.type ?? '0') as OkxTransferRequest['type'];
  if (!['0', '1', '2', '3', '4'].includes(type!)) throw new ActionableError('--type must be 0-4');
  if (['1', '2', '4'].includes(type!) && !o.subAcct) throw new ActionableError(`--sub-acct is required for transfer type ${type}`);
  const req: OkxTransferRequest = {
    ccy: o.ccy,
    amt: o.amt,
    from: accountId(o.from, '--from'),
    to: accountId(o.to, '--to'),
    type: o.type ? type : undefined,
    subAcct: o.subAcct,
    loanTrans: o.loanTrans ? true : undefined,
    omitPosRisk: o.omitPosRisk ? 'true' : undefined,
    clientId: o.clientId,
  };
  if (type === '0' && req.from === req.to) throw new ActionableError('--from and --to must differ for a transfer within the account (type 0)');
  for (const k of Object.keys(req) as (keyof OkxTransferRequest)[]) if (req[k] === undefined) delete req[k];
  return req;
}

/** onchain | internal | 4 | 3 → dest. */
export function buildOkxWithdrawal(o: {
  ccy: string;
  amt: string;
  dest: string;
  toAddr: string;
  chain?: string;
  toAddrType?: string;
  areaCode?: string;
  rcvrInfo?: Record<string, string>;
  clientId?: string;
}): OkxWithdrawalRequest {
  const d = o.dest.toLowerCase();
  const dest = d === 'onchain' || d === '4' ? '4' : d === 'internal' || d === '3' ? '3' : undefined;
  if (!dest) throw new ActionableError('--dest must be onchain (4) or internal (3)');
  if (dest === '4' && !o.chain) throw new ActionableError('on-chain withdrawals need --chain (e.g. USDT-TRC20; see `wallet currencies`)');
  const req: OkxWithdrawalRequest = {
    ccy: o.ccy,
    amt: o.amt,
    dest,
    toAddr: o.toAddr,
    toAddrType: o.toAddrType as OkxWithdrawalRequest['toAddrType'],
    chain: o.chain,
    areaCode: o.areaCode,
    rcvrInfo: o.rcvrInfo,
    clientId: o.clientId,
  };
  for (const k of Object.keys(req) as (keyof OkxWithdrawalRequest)[]) if (req[k] === undefined) delete req[k];
  return req;
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Funding account: balances, transfers, deposits, withdrawals (credentials required)');

  endpoint(wallet, {
    cmd: 'currencies',
    desc: 'Currencies with chains, fees, min amounts, deposit/withdraw flags',
    auth: true,
    params: [P.ccy(false, 'currencies, comma separated')],
    run: (c, p) => c.getCurrencies(p),
  });

  endpoint(wallet, { cmd: 'balance', desc: 'Funding account balances', auth: true, params: [P.ccy(false, 'currencies, up to 20')], run: (c, p) => c.getAssetBalances(p) });
  endpoint(wallet, { cmd: 'non-tradable', desc: 'Non-tradable assets', auth: true, params: [P.ccy(false, 'currencies, up to 20')], run: (c, p) => c.getNonTradableAssets(p) });
  endpoint(wallet, {
    cmd: 'valuation',
    desc: 'Total asset valuation (funding, trading, earn …)',
    auth: true,
    params: [P.ccy(false, 'valuation unit: BTC (default), USDT, USD, KRW …')],
    run: (c, p) => c.getAssetValuation(p),
  });

  writeCommand(wallet, 'transfer', 'Move funds between funding and trading accounts (or master ↔ sub-account)')
    .requiredOption('--ccy <ccy>', 'currency, e.g. USDT')
    .requiredOption('--amt <amount>', 'amount', dec('amt'))
    .requiredOption('--from <account>', 'funding | trading (6 | 18)', accountArg('--from'))
    .requiredOption('--to <account>', 'funding | trading (6 | 18)', accountArg('--to'))
    .option('--type <type>', '0 within account (default), 1 master→sub, 2 sub→master (master key), 3 sub→master (sub key), 4 sub→sub (sub key)')
    .option('--sub-acct <name>', 'sub-account (types 1, 2, 4)')
    .option('--loan-trans', 'allow transferring borrowed coins (Spot/Multi-currency/Portfolio margin)')
    .option('--omit-pos-risk', 'ignore position risk (Portfolio margin)')
    .option('--client-id <id>', 'client id (1-32 alphanumerics)')
    .action(
      action(async (opts) => {
        const body = buildOkxTransfer(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.transfer', request: body })) return;
        return privateClient().transfer(body);
      }),
    );

  endpoint(wallet, {
    cmd: 'transfer-state',
    desc: 'State of a transfer (by --trans-id or --client-id)',
    auth: true,
    params: [{ name: 'transId', desc: 'transfer id' }, { name: 'clientId', desc: 'client id' }, { name: 'type', desc: 'transfer type 0-4' }],
    run: (c, p) => c.getTransferState(p),
  });

  endpoint(wallet, {
    cmd: 'bills',
    desc: 'Funding account bills (1 month; --history: since 2021)',
    auth: true,
    params: [
      P.ccy(false, 'currency'),
      { name: 'type', desc: 'bill type (1 deposit, 2 withdrawal, 13 canceled withdrawal, 20/21 sub transfers, 130/131 trading transfers …)' },
      { name: 'clientId', desc: 'client id of the transfer/withdrawal' },
      { name: 'thirdPartyType', desc: 'third-party custody: 1 Copper (default), 2 Komainu, 5 SCB', choices: ['1', '2', '5'] },
      P.after('records earlier than this ts (or billId with --paging-type 2)'),
      P.before('records newer than this ts'),
      P.limit(),
      { name: 'pagingType', desc: 'history only: 1 ts (default), 2 billId', choices: ['1', '2'] },
      { name: 'history', desc: 'bills-history (since 2021)', kind: 'flag' },
    ],
    run: (c, p) => {
      const { history, pagingType, ...rest } = p;
      return history ? c.getAssetBillsHistory({ ...rest, pagingType }) : c.getAssetBills(rest);
    },
  });

  endpoint(wallet, { cmd: 'deposit-address <ccy>', desc: 'Deposit addresses (per chain)', auth: true, run: (c, p) => c.getDepositAddress(p as never) });

  endpoint(wallet, {
    cmd: 'deposits',
    desc: 'Deposit history',
    auth: true,
    params: [
      P.ccy(false, 'currency'),
      { name: 'depId', desc: 'deposit id' },
      { name: 'fromWdId', desc: 'internal transfer initiator withdrawal id' },
      { name: 'txId', desc: 'transaction hash' },
      { name: 'type', desc: '3 internal, 4 on-chain', choices: ['3', '4'] },
      { name: 'state', desc: '0 waiting, 1 credited, 2 successful, 8 suspended, 11-17 …' },
      P.after('records earlier than this ts'),
      P.before('records newer than this ts'),
      P.limit(),
    ],
    run: (c, p) => c.getDepositHistory(p as never),
  });

  writeCommand(wallet, 'withdraw', 'Withdraw on-chain or internally (fee NOT included in --amt; see `wallet currencies`)')
    .requiredOption('--ccy <ccy>', 'currency, e.g. USDT')
    .requiredOption('--amt <amount>', 'amount (excluding fee)', dec('amt'))
    .requiredOption('--dest <dest>', 'onchain (4) | internal (3)')
    .requiredOption('--to-addr <address>', 'address (address:tag for memo chains) / UID, email, phone for internal')
    .option('--chain <chain>', 'chain, e.g. USDT-TRC20 (required on-chain)')
    .option('--to-addr-type <t>', 'internal: 1 address/email/phone/login name, 2 UID', oneOf(['1', '2'] as const, 'to-addr-type'))
    .option('--area-code <code>', 'phone area code (internal to a phone number)')
    .option('--rcvr-info <json>', 'Travel Rule recipient info (walletType, exchId, rcvrFirstName, …) or @file', jsonObject('rcvr-info'))
    .option('--client-id <id>', 'client id (1-32 alphanumerics)')
    .action(
      action(async (opts) => {
        const body = buildOkxWithdrawal(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: body, note: 'withdrawal fee is charged on top of amt' })) return;
        return privateClient().withdraw(body);
      }),
    );

  writeEndpoint(wallet, {
    cmd: 'cancel-withdrawal <wdId>',
    desc: 'Cancel a pending withdrawal',
    action: 'wallet.cancel-withdrawal',
    run: (c, p) => c.cancelWithdrawal(p as never),
  });

  endpoint(wallet, {
    cmd: 'withdrawals',
    desc: 'Withdrawal history',
    auth: true,
    params: [
      P.ccy(false, 'currency'),
      { name: 'wdId', desc: 'withdrawal id' },
      { name: 'clientId', desc: 'client id' },
      { name: 'txId', desc: 'transaction hash' },
      { name: 'type', desc: '3 internal, 4 on-chain', choices: ['3', '4'] },
      { name: 'state', desc: 'state code (0 waiting, 1 broadcasting, 2 success, -1 failed, -2 canceled …)' },
      P.after('records earlier than this ts'),
      P.before('records newer than this ts'),
      P.limit(),
    ],
    run: (c, p) => c.getWithdrawalHistory(p as never),
  });

  endpoint(wallet, {
    cmd: 'status',
    desc: 'Detailed deposit/withdrawal status (--wd-id, or --tx-id with --ccy --to --chain)',
    auth: true,
    params: [{ name: 'wdId', desc: 'withdrawal id' }, { name: 'txId', desc: 'deposit tx hash' }, P.ccy(false, 'currency (deposit)'), { name: 'to', desc: 'deposit address' }, { name: 'chain', desc: 'chain, e.g. USDT-ERC20' }],
    run: (c, p) => c.getDepositWithdrawStatus(p),
  });

  endpoint(wallet, { cmd: 'exchange-list', desc: 'Exchange ids for Travel Rule recipient info (public)', run: (c) => c.getExchangeList() });
  endpoint(wallet, { cmd: 'travel-rule-locked', desc: 'Deposits locked pending Travel Rule information', auth: true, run: (c) => c.getLockedTravelRuleDeposits() });

  writeEndpoint(wallet, {
    cmd: 'travel-rule-unlock <depId>',
    desc: 'Unlock a Travel Rule deposit by submitting originator information',
    action: 'wallet.travel-rule-unlock',
    params: [{ name: 'questionnaire', desc: 'originator info JSON (personType, walletType, exchId, origFirstName, …) or @file', kind: 'json', required: true }],
    run: (c, p) => c.unlockTravelRuleDeposit(p as never),
  });

  writeEndpoint(wallet, {
    cmd: 'statement-apply',
    desc: 'Request a monthly statement (last year)',
    action: 'wallet.statement-apply',
    params: [{ name: 'month', desc: 'Jan … Dec (default last month)', choices: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] }],
    run: (c, p) => c.applyMonthlyStatement(p),
  });

  endpoint(wallet, {
    cmd: 'statement <month>',
    desc: 'Monthly statement download link (Jan … Dec)',
    auth: true,
    run: (c, p) => c.getMonthlyStatement(p as never),
  });
}

export function registerConvertCommands(cmd: Command): void {
  const convert = cmd.command('convert').description('Convert (RFQ swap between currencies) and dust conversion (credentials required)');

  endpoint(convert, { cmd: 'currencies', desc: 'Convertible currencies', auth: true, run: (c) => c.getConvertCurrencies() });
  endpoint(convert, {
    cmd: 'pair',
    desc: 'Convert pair limits',
    auth: true,
    params: [{ name: 'fromCcy', desc: 'from currency', required: true }, { name: 'toCcy', desc: 'to currency', required: true }, { name: 'convertMode', desc: '0 standard, 1 large order (VIP)', choices: ['0', '1'] }],
    run: (c, p) => c.getConvertCurrencyPair(p as never),
  });

  // estimate-quote is a POST that only returns a short-lived quote (no funds move)
  endpoint(convert, {
    cmd: 'quote',
    desc: 'Request a quote (quoteId valid for a few seconds; moves no funds)',
    auth: true,
    params: [
      { name: 'baseCcy', desc: 'base currency, e.g. BTC', required: true },
      { name: 'quoteCcy', desc: 'quote currency, e.g. USDT', required: true },
      { name: 'side', desc: 'buy | sell (of baseCcy)', required: true, choices: ['buy', 'sell'] },
      { name: 'rfqSz', desc: 'amount', kind: 'dec', required: true },
      { name: 'rfqSzCcy', desc: 'currency of rfqSz', required: true },
      { name: 'clQReqId', flag: '--client-id', desc: 'client quote request id (clQReqId)' },
      { name: 'tag', desc: 'order tag (broker users)' },
      { name: 'convertMode', desc: '0 standard, 1 large order (VIP)', choices: ['0', '1'] },
    ],
    run: (c, p) => c.estimateConvertQuote(p as never),
  });

  writeEndpoint(convert, {
    cmd: 'trade',
    desc: 'Execute a quote from `convert quote`',
    action: 'convert.trade',
    params: [
      { name: 'quoteId', desc: 'quote id', required: true },
      { name: 'baseCcy', desc: 'base currency', required: true },
      { name: 'quoteCcy', desc: 'quote currency', required: true },
      { name: 'side', desc: 'buy | sell', required: true, choices: ['buy', 'sell'] },
      { name: 'sz', desc: 'amount (≤ quoted rfqSz)', kind: 'dec', required: true },
      { name: 'szCcy', desc: 'currency of sz', required: true },
      { name: 'clTReqId', flag: '--client-id', desc: 'client trade request id (clTReqId)' },
      { name: 'tag', desc: 'order tag (broker users)' },
      { name: 'convertMode', desc: '0 standard, 1 large order (VIP)', choices: ['0', '1'] },
    ],
    run: (c, p) => c.convertTrade(p as never),
  });

  endpoint(convert, {
    cmd: 'history',
    desc: 'Convert history',
    auth: true,
    params: [
      { name: 'clTReqId', flag: '--client-id', desc: 'client trade request id (clTReqId)' },
      P.after('records earlier than this ts'),
      P.before('records newer than this ts'),
      P.limit(),
      { name: 'tag', desc: 'order tag (required when the trade used one)' },
    ],
    run: (c, p) => c.getConvertHistory(p as never),
  });

  endpoint(convert, {
    cmd: 'dust-list',
    desc: 'Small balances convertible to mainstream currencies (easy convert)',
    auth: true,
    params: [{ name: 'source', desc: '1 trading (default), 2 funding', choices: ['1', '2'] }],
    run: (c, p) => c.getEasyConvertCurrencyList(p as never),
  });

  writeEndpoint(convert, {
    cmd: 'dust',
    desc: 'Convert up to 5 small balances into one mainstream currency',
    action: 'convert.dust',
    params: [
      { name: 'fromCcy', desc: 'small currencies, comma separated (max 5)', required: true },
      { name: 'toCcy', desc: 'target currency', required: true },
      { name: 'source', desc: '1 trading (default), 2 funding', choices: ['1', '2'] },
    ],
    build: (p) => ({
      fromCcy: String(p.fromCcy)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      toCcy: p.toCcy,
      source: p.source,
    }),
    run: (c, p) => c.easyConvert(p as never),
  });

  // one-click repay: pay off borrowed currencies by converting other balances
  endpoint(convert, {
    cmd: 'repay-list',
    desc: 'Debts and the currencies that can repay them (--v2: Spot mode version)',
    auth: true,
    params: [{ name: 'debtType', desc: 'v1 only: cross | isolated', choices: ['cross', 'isolated'] }, { name: 'v2', desc: 'one-click-repay-currency-list-v2', kind: 'flag' }],
    run: (c, p) => (p.v2 ? c.getOneClickRepayCurrencyListV2() : c.getOneClickRepayCurrencyList({ debtType: p.debtType })),
  });

  writeEndpoint(convert, {
    cmd: 'repay',
    desc: 'One-click repay: up to 5 debt currencies with one currency (Multi-currency margin)',
    action: 'convert.repay',
    params: [{ name: 'debtCcy', desc: 'debt currencies, comma separated (max 5)', required: true }, { name: 'repayCcy', desc: 'currency used to repay', required: true }],
    build: (p) => {
      const debtCcy = String(p.debtCcy).split(',').map((s) => s.trim()).filter(Boolean);
      if (debtCcy.length === 0 || debtCcy.length > 5) throw new ActionableError('--debt-ccy takes 1-5 currencies');
      if (debtCcy.includes(p.repayCcy)) throw new ActionableError('--repay-ccy cannot be one of the debt currencies');
      return { debtCcy, repayCcy: p.repayCcy };
    },
    run: (c, p) => c.oneClickRepay(p as never),
  });

  writeEndpoint(convert, {
    cmd: 'repay-v2',
    desc: 'One-click repay (new): one debt currency, repaid from a priority list of currencies',
    action: 'convert.repay-v2',
    params: [{ name: 'debtCcy', desc: 'debt currency', required: true }, { name: 'repayCcyList', desc: 'repay currencies in priority order, comma separated', required: true }],
    build: (p) => ({ debtCcy: p.debtCcy, repayCcyList: String(p.repayCcyList).split(',').map((s) => s.trim()).filter(Boolean) }),
    run: (c, p) => c.oneClickRepayV2(p as never),
  });

  endpoint(convert, {
    cmd: 'repay-history',
    desc: 'One-click repay history (--v2: new version)',
    auth: true,
    params: [P.after('records earlier than this ts'), P.before('records newer than this ts'), P.limit(), { name: 'v2', desc: 'one-click-repay-history-v2', kind: 'flag' }],
    run: (c, p) => {
      const { v2, ...rest } = p;
      return v2 ? c.getOneClickRepayHistoryV2(rest) : c.getOneClickRepayHistory(rest);
    },
  });

  endpoint(convert, {
    cmd: 'dust-history',
    desc: 'Easy convert history',
    auth: true,
    params: [P.after('records earlier than this ts'), P.before('records newer than this ts'), P.limit()],
    run: (c, p) => c.getEasyConvertHistory(p as never),
  });
}
