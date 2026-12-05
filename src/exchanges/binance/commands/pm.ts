import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import { BinanceFuturesClient } from '../futures';
import { BinancePortfolioMarginClient, BinancePortfolioMarginProClient, pmProUserStreamUrl, pmUserStreamUrl } from '../portfolio-margin';
import { openBinanceStream } from '../stream';
import { checkMarginOco, checkMarginOrder } from './margin';
import { clientOptions, loadCredentials, need, needOne, O, type AuthLevel, type Params } from './shared';
import { countOpt, durationOpt, exactlyOne, pread, pwrite, registerProductRaw, runNdjson, streamAction, type StreamOpts } from './product-shared';

const client = (level: AuthLevel = 'signed') => new BinancePortfolioMarginClient(loadCredentials(level), clientOptions());
const proClient = (level: AuthLevel = 'signed') => new BinancePortfolioMarginProClient(loadCredentials(level), clientOptions());

/** UM / CM order: LIMIT needs quantity, timeInForce and price (or priceMatch); MARKET needs quantity; GTD needs goodTillDate. */
export function checkPmOrder(p: Params): void {
  need(p, 'quantity');
  if (p.priceMatch !== undefined && p.price !== undefined) throw new ActionableError('--price-match cannot be combined with --price');
  if (p.type === 'LIMIT') {
    need(p, 'timeInForce');
    if (p.priceMatch === undefined) need(p, 'price');
  }
  if (p.timeInForce === 'GTD') need(p, 'goodTillDate');
}

/** UM / CM algo (conditional) order rules from the docs. Exported for tests. */
export function checkPmAlgoOrder(p: Params): void {
  const t = p.type as string;
  if (p.priceMatch !== undefined && p.price !== undefined) throw new ActionableError('--price-match cannot be combined with --price');
  if (t === 'TRAILING_STOP_MARKET') need(p, 'callbackRate');
  else need(p, 'triggerPrice');
  if ((t === 'STOP' || t === 'TAKE_PROFIT') && p.priceMatch === undefined) need(p, 'price');
  if (p.closePosition === 'true') {
    if (p.quantity !== undefined || p.reduceOnly !== undefined) throw new ActionableError('--close-position cannot be combined with --qty or --reduce-only');
    if (t !== 'STOP_MARKET' && t !== 'TAKE_PROFIT_MARKET') throw new ActionableError('--close-position works with STOP_MARKET / TAKE_PROFIT_MARKET only');
  } else need(p, 'quantity');
  if (p.timeInForce === 'GTD') need(p, 'goodTillDate');
}

/** CM conditional order (deprecated 2026-12-16 in favour of algo orders). */
export function checkPmConditionalOrder(p: Params): void {
  const t = p.strategyType as string;
  if (t === 'STOP' || t === 'TAKE_PROFIT') need(p, 'quantity', 'price', 'stopPrice');
  if (t === 'STOP_MARKET' || t === 'TAKE_PROFIT_MARKET') need(p, 'stopPrice');
  if (t === 'TRAILING_STOP_MARKET') need(p, 'callbackRate');
}

export function registerPortfolioMarginCommands(root: Command): void {
  const g = root.command('pm').description('Portfolio Margin (papi): UM / CM / margin orders, account, positions, user data stream; pm pro = Portfolio Margin Pro (prod only)');
  const g_account = g.command('account').description('Portfolio Margin account: balance, info, BNB transfer, fund collection, auto-repay, negative balance, rate limit');
  const g_cm = g.command('cm').description('COIN-M in Portfolio Margin: orders (incl. algo and conditional), positions, leverage, income, downloads');
  const g_um = g.command('um').description('USDⓈ-M in Portfolio Margin: orders (incl. algo), positions, leverage, income, trade/order downloads');
  const g_margin = g.command('margin').description('Cross margin in Portfolio Margin: orders, OCO, borrow / repay, records');
  const g_listen_key = g.command('listen-key').description('Portfolio Margin user data stream listenKey');

  // ── Account ──
  pread(g_account, {
    name: 'balance',
    desc: 'Account Balance (GET /papi/v1/balance)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, O.recv],
    run: (p) => client().balance(p as never),
  });
  pread(g_account, {
    name: 'info',
    desc: 'Account Information (GET /papi/v1/account)',
    opts: [O.recv],
    run: (p) => client().account(p as never),
  });
  pwrite(g_account, {
    name: 'bnb-transfer',
    desc: 'BNB transfer (POST /papi/v1/bnb-transfer)',
    opts: [{ f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, { f: '--transfer-side <side>', k: 'enum', c: ['TO_UM', 'FROM_UM'], req: true, d: 'transfer side' }, O.recv],
    endpoint: 'POST /papi/v1/bnb-transfer',
    action: 'pm.account.bnb-transfer',
    run: (p) => client().bnbTransfer(p as never),
  });
  pwrite(g_account, {
    name: 'auto-repay-set',
    desc: 'Change Auto-repay-futures Status (POST /papi/v1/repay-futures-switch)',
    opts: [{ f: '--auto-repay <bool>', k: 'bool', req: true, d: 'false for turn off the auto-repay futures negative balance function' }, O.recv],
    endpoint: 'POST /papi/v1/repay-futures-switch',
    action: 'pm.account.auto-repay-set',
    run: (p) => client().setAutoRepayFutures(p as never),
  });
  pwrite(g_cm, {
    name: 'leverage',
    desc: 'Change CM Initial Leverage (POST /papi/v1/cm/leverage)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--leverage <leverage>', k: 'int', req: true, d: 'target initial leverage' }, O.recv],
    endpoint: 'POST /papi/v1/cm/leverage',
    action: 'pm.cm.leverage',
    run: (p) => client().changeCmLeverage(p as never),
  });
  pwrite(g_cm, {
    name: 'position-mode-set',
    desc: 'Change CM Position Mode (POST /papi/v1/cm/positionSide/dual)',
    opts: [{ f: '--dual-side-position <bool>', k: 'bool', req: true, d: '"true": Hedge Mode; "false": One-way Mode' }, O.recv],
    endpoint: 'POST /papi/v1/cm/positionSide/dual',
    action: 'pm.cm.position-mode-set',
    run: (p) => client().changeCmPositionMode(p as never),
  });
  pwrite(g_um, {
    name: 'leverage',
    desc: 'Change UM Initial Leverage (POST /papi/v1/um/leverage)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--leverage <leverage>', k: 'int', req: true, d: 'Target initial leverage. The maximum is symbol-specific: use initialLeverage of bracket 1 from GET…' }, O.recv],
    endpoint: 'POST /papi/v1/um/leverage',
    action: 'pm.um.leverage',
    run: (p) => client().changeUmLeverage(p as never),
  });
  pwrite(g_um, {
    name: 'position-mode-set',
    desc: 'Change UM Position Mode (POST /papi/v1/um/positionSide/dual)',
    opts: [{ f: '--dual-side-position <bool>', k: 'bool', req: true, d: '"true": Hedge Mode; "false": One-way Mode' }, O.recv],
    endpoint: 'POST /papi/v1/um/positionSide/dual',
    action: 'pm.um.position-mode-set',
    run: (p) => client().changeUmPositionMode(p as never),
  });
  pread(g_cm, {
    name: 'leverage-bracket',
    desc: 'CM Notional and Leverage Brackets (GET /papi/v1/cm/leverageBracket)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().cmLeverageBracket(p as never),
  });
  pwrite(g_account, {
    name: 'auto-collection',
    desc: 'Fund Auto-collection (POST /papi/v1/auto-collection)',
    opts: [O.recv],
    endpoint: 'POST /papi/v1/auto-collection',
    action: 'pm.account.auto-collection',
    run: (p) => client().autoCollection(p as never),
  });
  pwrite(g_account, {
    name: 'asset-collection',
    desc: 'Fund Collection by Asset (POST /papi/v1/asset-collection)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--amount <amount>', k: 'dec', d: 'Amount to collect. When provided, futureType is required.' }, { f: '--future-type <type>', k: 'enum', c: ['UM', 'CM', 'OPTION'], d: 'Target wallet for the collection. OPTION is for SPAN only. Cannot be sent without amount. amount and futureType must…' }, O.recv],
    endpoint: 'POST /papi/v1/asset-collection',
    action: 'pm.account.asset-collection',
    check: (p) => { if ((p.amount === undefined) !== (p.futureType === undefined)) throw new ActionableError('--amount and --future-type go together (docs: Fund Collection by Asset)'); },
    run: (p) => client().assetCollection(p as never),
  });
  pread(g_account, {
    name: 'auto-repay',
    desc: 'Get Auto-repay-futures Status (GET /papi/v1/repay-futures-switch)',
    opts: [O.recv],
    run: (p) => client().autoRepayFutures(p as never),
  });
  pread(g_cm, {
    name: 'account',
    desc: 'Get CM Account Detail (GET /papi/v1/cm/account)',
    opts: [O.recv],
    run: (p) => client().cmAccount(p as never),
  });
  pread(g_cm, {
    name: 'position-mode',
    desc: 'Get CM Current Position Mode (GET /papi/v1/cm/positionSide/dual)',
    opts: [O.recv],
    run: (p) => client().cmPositionMode(p as never),
  });
  pread(g_cm, {
    name: 'download-orders-link',
    desc: 'Get CM Futures Order Download Link by Id (GET /papi/v1/cm/order/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().cmOrderDownloadLink(p as never),
  });
  pread(g_cm, {
    name: 'download-trades-link',
    desc: 'Get CM Futures Trade Download Link by Id (GET /papi/v1/cm/trade/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().cmTradeDownloadLink(p as never),
  });
  pread(g_cm, {
    name: 'download-income-link',
    desc: 'Get CM Futures Transaction Download Link by Id (GET /papi/v1/cm/income/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().cmIncomeDownloadLink(p as never),
  });
  pread(g_cm, {
    name: 'income',
    desc: 'Get CM Income History (GET /papi/v1/cm/income)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--income-type <type>', k: 'enum', c: ['TRANSFER', 'WELCOME_BONUS', 'FUNDING_FEE', 'REALIZED_PNL', 'COMMISSION', 'INSURANCE_CLEAR', 'DELIVERED_SETTELMENT'], d: 'income type' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().cmIncome(p as never),
  });
  pread(g_cm, {
    name: 'download-orders',
    desc: 'Get Download Id For CM Futures Order History (GET /papi/v1/cm/order/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().cmOrderDownloadId(p as never),
  });
  pread(g_cm, {
    name: 'download-trades',
    desc: 'Get Download Id For CM Futures Trade History (GET /papi/v1/cm/trade/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().cmTradeDownloadId(p as never),
  });
  pread(g_cm, {
    name: 'download-income',
    desc: 'Get Download Id For CM Futures Transaction History (GET /papi/v1/cm/income/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().cmIncomeDownloadId(p as never),
  });
  pread(g_um, {
    name: 'download-orders',
    desc: 'Get Download Id For UM Futures Order History (GET /papi/v1/um/order/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().umOrderDownloadId(p as never),
  });
  pread(g_um, {
    name: 'download-trades',
    desc: 'Get Download Id For UM Futures Trade History (GET /papi/v1/um/trade/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().umTradeDownloadId(p as never),
  });
  pread(g_um, {
    name: 'download-income',
    desc: 'Get Download Id For UM Futures Transaction History (GET /papi/v1/um/income/asyn)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'Timestamp in ms' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'Timestamp in ms' }, O.recv],
    run: (p) => client().umIncomeDownloadId(p as never),
  });
  pread(g_margin, {
    name: 'interest-history',
    desc: 'Get Margin Borrow/Loan Interest History (GET /papi/v1/margin/marginInterestHistory)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--current <n>', k: 'int', d: 'Current page number.' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, { f: '--archived <bool>', k: 'bool', d: 'Set to true to query archived data from 6 months ago.' }, O.recv],
    run: (p) => client().marginInterestHistory(p as never),
  });
  pread(g_um, {
    name: 'account',
    desc: 'Get UM Account Detail (GET /papi/v1/um/account)',
    opts: [O.recv],
    run: (p) => client().umAccount(p as never),
  });
  pread(g_um, {
    name: 'account-v2',
    desc: 'Get UM Account Detail V2 (GET /papi/v2/um/account)',
    opts: [O.recv],
    run: (p) => client().umAccountV2(p as never),
  });
  pread(g_um, {
    name: 'position-mode',
    desc: 'Get UM Current Position Mode (GET /papi/v1/um/positionSide/dual)',
    opts: [O.recv],
    run: (p) => client().umPositionMode(p as never),
  });
  pread(g_um, {
    name: 'download-orders-link',
    desc: 'Get UM Futures Order Download Link by Id (GET /papi/v1/um/order/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().umOrderDownloadLink(p as never),
  });
  pread(g_um, {
    name: 'download-trades-link',
    desc: 'Get UM Futures Trade Download Link by Id (GET /papi/v1/um/trade/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().umTradeDownloadLink(p as never),
  });
  pread(g_um, {
    name: 'download-income-link',
    desc: 'Get UM Futures Transaction Download Link by Id (GET /papi/v1/um/income/asyn/id)',
    opts: [{ f: '--download-id <id>', req: true, d: 'get by download id api' }, O.recv],
    run: (p) => client().umIncomeDownloadLink(p as never),
  });
  pread(g_um, {
    name: 'income',
    desc: 'Get UM Income History (GET /papi/v1/um/income)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--income-type <type>', k: 'enum', c: ['TRANSFER', 'WELCOME_BONUS', 'REALIZED_PNL', 'FUNDING_FEE', 'COMMISSION', 'INSURANCE_CLEAR', 'REFERRAL_KICKBACK', 'COMMISSION_REBATE', 'API_REBATE', 'CONTEST_REWARD', 'CROSS_COLLATERAL_TRANSFER', 'OPTIONS_PREMIUM_FEE', 'OPTIONS_SETTLE_PROFIT', 'INTERNAL_TRANSFER', 'DELIVERED_SETTELMENT', 'COIN_SWAP_DEPOSIT', 'COIN_SWAP_WITHDRAW', 'POSITION_LIMIT_INCREASE_FEE'], d: 'Income type.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().umIncome(p as never),
  });
  pread(g_cm, {
    name: 'commission-rate',
    desc: 'Get User Commission Rate for CM (GET /papi/v1/cm/commissionRate)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    run: (p) => client().cmCommissionRate(p as never),
  });
  pread(g_um, {
    name: 'commission-rate',
    desc: 'Get User Commission Rate for UM (GET /papi/v1/um/commissionRate)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    run: (p) => client().umCommissionRate(p as never),
  });
  pread(g_margin, {
    name: 'max-borrowable',
    desc: 'Margin Max Borrow (GET /papi/v1/margin/maxBorrowable)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, O.recv],
    run: (p) => client().marginMaxBorrowable(p as never),
  });
  pread(g_um, {
    name: 'trading-status',
    desc: 'Portfolio Margin UM Trading Quantitative Rules Indicators (GET /papi/v1/um/apiTradingStatus)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().umApiTradingStatus(p as never),
  });
  pread(g_cm, {
    name: 'positions',
    desc: 'Query CM Position Information (GET /papi/v1/cm/positionRisk)',
    opts: [{ f: '--margin-asset <asset>', k: 'sym', d: 'margin asset' }, { f: '--pair <pair>', k: 'sym', d: 'pair' }, O.recv],
    run: (p) => client().cmPositionRisk(p as never),
  });
  pread(g_margin, {
    name: 'loans',
    desc: 'Query Margin Loan Record (GET /papi/v1/margin/marginLoan)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--tx-id <id>', k: 'int', d: 'the tranId in POST/papi/v1/marginLoan' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--current <n>', k: 'int', d: 'Current page number.' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, { f: '--archived <bool>', k: 'bool', d: 'Set to true to query archived data from 6 months ago.' }, O.recv],
    check: (p) => needOne(p, 'txId', 'startTime'),
    run: (p) => client().marginLoanRecords(p as never),
  });
  pread(g_margin, {
    name: 'max-withdraw',
    desc: 'Query Margin Max Withdraw (GET /papi/v1/margin/maxWithdraw)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, O.recv],
    run: (p) => client().marginMaxWithdraw(p as never),
  });
  pread(g_margin, {
    name: 'repays',
    desc: 'Query Margin repay Record (GET /papi/v1/margin/repayLoan)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--tx-id <id>', k: 'int', d: 'the tranId in POST /papi/v1/repayLoan' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--current <n>', k: 'int', d: 'Current page number.' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, { f: '--archived <bool>', k: 'bool', d: 'Set to true to query archived data from 6 months ago.' }, O.recv],
    check: (p) => needOne(p, 'txId', 'startTime'),
    run: (p) => client().marginRepayRecords(p as never),
  });
  pread(g_account, {
    name: 'negative-interest',
    desc: 'Query Portfolio Margin Negative Balance Interest History (GET /papi/v1/portfolio/interest-history)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().negativeBalanceInterestHistory(p as never),
  });
  pread(g_um, {
    name: 'positions',
    desc: 'Query UM Position Information (GET /papi/v1/um/positionRisk)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().umPositionRisk(p as never),
  });
  pread(g_account, {
    name: 'negative-exchange-record',
    desc: 'Query User Negative Balance Auto Exchange Record (GET /papi/v1/portfolio/negative-balance-exchange-record)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'end time (epoch ms/s or ISO date)' }, O.recv],
    run: (p) => client().negativeBalanceExchangeRecord(p as never),
  });
  pread(g_account, {
    name: 'rate-limit',
    desc: 'Query User Rate Limit (GET /papi/v1/rateLimit/order)',
    opts: [O.recv],
    run: (p) => client().orderRateLimit(p as never),
  });
  pwrite(g_account, {
    name: 'repay-negative-balance',
    desc: 'Repay futures Negative Balance (POST /papi/v1/repay-futures-negative-balance)',
    opts: [O.recv],
    endpoint: 'POST /papi/v1/repay-futures-negative-balance',
    action: 'pm.account.repay-negative-balance',
    run: (p) => client().repayFuturesNegativeBalance(p as never),
  });
  pread(g_um, {
    name: 'account-config',
    desc: 'UM Futures Account Configuration (GET /papi/v1/um/accountConfig)',
    opts: [O.recv],
    run: (p) => client().umAccountConfig(p as never),
  });
  pread(g_um, {
    name: 'symbol-config',
    desc: 'UM Futures Symbol Configuration (GET /papi/v1/um/symbolConfig)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Symbol' }, O.recv],
    run: (p) => client().umSymbolConfig(p as never),
  });
  pread(g_um, {
    name: 'leverage-bracket',
    desc: 'UM Notional and Leverage Brackets (GET /papi/v1/um/leverageBracket)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().umLeverageBracket(p as never),
  });
  // ── Market data ──
  pread(g_account, {
    name: 'ping',
    desc: 'Test Connectivity (GET /papi/v1/ping)',
    run: () => client('none').ping(),
  });
  // ── Trade ──
  pwrite(g_cm, {
    name: 'algo-cancel-all',
    desc: 'Cancel All CM Algo Open Orders (DELETE /papi/v1/cm/algo/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/algo/allOpenOrders',
    action: 'pm.cm.algo-cancel-all',
    run: (p) => client().cancelAllCmAlgoOrders(p as never),
  });
  pwrite(g_cm, {
    name: 'conditional-cancel-all',
    desc: 'Cancel All CM Open Conditional Orders (DELETE /papi/v1/cm/conditional/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/conditional/allOpenOrders',
    action: 'pm.cm.conditional-cancel-all',
    run: (p) => client().cancelAllCmConditionalOrders(p as never),
  });
  pwrite(g_cm, {
    name: 'cancel-all',
    desc: 'Cancel All CM Open Orders (DELETE /papi/v1/cm/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/allOpenOrders',
    action: 'pm.cm.cancel-all',
    run: (p) => client().cancelAllCmOrders(p as never),
  });
  pwrite(g_um, {
    name: 'algo-cancel-all',
    desc: 'Cancel All UM Algo Open Orders (DELETE /papi/v1/um/algo/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/um/algo/allOpenOrders',
    action: 'pm.um.algo-cancel-all',
    run: (p) => client().cancelAllUmAlgoOrders(p as never),
  });
  pwrite(g_um, {
    name: 'cancel-all',
    desc: 'Cancel All UM Open Orders (DELETE /papi/v1/um/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/um/allOpenOrders',
    action: 'pm.um.cancel-all',
    run: (p) => client().cancelAllUmOrders(p as never),
  });
  pwrite(g_cm, {
    name: 'algo-cancel',
    desc: 'Cancel CM Algo Order (DELETE /papi/v1/cm/algo/order)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'Algo order ID' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Client algo order ID' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/algo/order',
    action: 'pm.cm.algo-cancel',
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().cancelCmAlgoOrder(p as never),
  });
  pwrite(g_cm, {
    name: 'conditional-cancel',
    desc: 'Cancel CM Conditional Order (DELETE /papi/v1/cm/conditional/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--strategy-id <id>', k: 'int', d: 'strategy id' }, { f: '--new-client-strategy-id <id>', d: 'new client strategy id' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/conditional/order',
    action: 'pm.cm.conditional-cancel',
    check: (p) => needOne(p, 'strategyId', 'newClientStrategyId'),
    run: (p) => client().cancelCmConditionalOrder(p as never),
  });
  pwrite(g_cm, {
    name: 'cancel',
    desc: 'Cancel CM Order (DELETE /papi/v1/cm/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    endpoint: 'DELETE /papi/v1/cm/order',
    action: 'pm.cm.cancel',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().cancelCmOrder(p as never),
  });
  pwrite(g_margin, {
    name: 'cancel-all',
    desc: 'Cancel Margin Account All Open Orders on a Symbol (DELETE /papi/v1/margin/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    endpoint: 'DELETE /papi/v1/margin/allOpenOrders',
    action: 'pm.margin.cancel-all',
    run: (p) => client().cancelAllMarginOrders(p as never),
  });
  pwrite(g_margin, {
    name: 'oco-cancel',
    desc: 'Cancel Margin Account OCO Orders (DELETE /papi/v1/margin/orderList)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-list-id <id>', k: 'int', d: 'Either orderListId or listClientOrderId must be provided' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'Either orderListId or listClientOrderId must be provided' }, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'Used to uniquely identify this cancel request.' }, O.recv],
    endpoint: 'DELETE /papi/v1/margin/orderList',
    action: 'pm.margin.oco-cancel',
    check: (p) => needOne(p, 'orderListId', 'listClientOrderId'),
    run: (p) => client().cancelMarginOrderList(p as never),
  });
  pwrite(g_margin, {
    name: 'cancel',
    desc: 'Cancel Margin Account Order (DELETE /papi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'Used to uniquely identify this cancel request.' }, O.recv],
    endpoint: 'DELETE /papi/v1/margin/order',
    action: 'pm.margin.cancel',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().cancelMarginOrder(p as never),
  });
  pwrite(g_um, {
    name: 'algo-cancel',
    desc: 'Cancel UM Algo Order (DELETE /papi/v1/um/algo/order)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'Algo order ID' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Client algo order ID' }, O.recv],
    endpoint: 'DELETE /papi/v1/um/algo/order',
    action: 'pm.um.algo-cancel',
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().cancelUmAlgoOrder(p as never),
  });
  pwrite(g_um, {
    name: 'cancel',
    desc: 'Cancel UM Order (DELETE /papi/v1/um/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    endpoint: 'DELETE /papi/v1/um/order',
    action: 'pm.um.cancel',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().cancelUmOrder(p as never),
  });
  pread(g_cm, {
    name: 'trades',
    desc: 'CM Account Trade List (GET /papi/v1/cm/userTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--pair <pair>', k: 'sym', d: 'pair' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--from-id <id>', k: 'int', d: 'Trade ID to fetch from.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    check: (p) => { exactlyOne(p, 'symbol', 'pair'); if (p.pair !== undefined && p.fromId !== undefined) throw new ActionableError('--pair cannot be combined with --from-id'); if (p.fromId !== undefined && (p.startTime !== undefined || p.endTime !== undefined)) throw new ActionableError('--from-id cannot be combined with --start / --end'); },
    run: (p) => client().cmUserTrades(p as never),
  });
  pread(g_cm, {
    name: 'adl-quantile',
    desc: 'CM Position ADL Quantile Estimation (GET /papi/v1/cm/adlQuantile)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().cmAdlQuantile(p as never),
  });
  pwrite(g_um, {
    name: 'tradfi-contract',
    desc: 'Futures TradFi Perps Contract (POST /papi/v1/um/stock/contract)',
    opts: [O.recv],
    endpoint: 'POST /papi/v1/um/stock/contract',
    action: 'pm.um.tradfi-contract',
    run: (p) => client().signUmTradfiContract(p as never),
  });
  pread(g_um, {
    name: 'fee-burn',
    desc: 'Get UM Futures BNB Burn Status (GET /papi/v1/um/feeBurn)',
    opts: [O.recv],
    run: (p) => client().umFeeBurn(p as never),
  });
  pwrite(g_margin, {
    name: 'borrow',
    desc: 'Margin Account Borrow (POST /papi/v1/marginLoan)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, O.recv],
    endpoint: 'POST /papi/v1/marginLoan',
    action: 'pm.margin.borrow',
    note: (p) => `borrows ${p.amount} ${p.asset}`,
    run: (p) => client().marginBorrow(p as never),
  });
  pwrite(g_margin, {
    name: 'oco',
    desc: 'Margin Account New OCO (POST /papi/v1/margin/order/oco)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'See enum definitions: order side' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'quantity' }, { f: '-p, --price <price>', k: 'dec', req: true, d: 'price' }, { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', req: true, d: 'trigger (stop) price' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'A unique Id for the entire orderList' }, { f: '--limit-client-id <id>', n: 'limitClientOrderId', d: 'A unique Id for the limit order' }, { f: '--limit-iceberg-qty <qty>', k: 'dec', d: 'limit iceberg qty' }, { f: '--stop-client-id <id>', n: 'stopClientOrderId', d: 'A unique Id for the stop loss/stop loss limit leg' }, { f: '--stop-limit-price <price>', k: 'dec', d: 'If provided, stopLimitTimeInForce is required.' }, { f: '--stop-iceberg-qty <qty>', k: 'dec', d: 'stop iceberg qty' }, { f: '--stop-limit-tif <tif>', n: 'stopLimitTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'Valid values are GTC/FOK/IOC' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: 'Set the response JSON.' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_REPAY'], d: 'NO_SIDE_EFFECT, MARGIN_BUY, AUTO_REPAY; default NO_SIDE_EFFECT.' }, O.recv],
    endpoint: 'POST /papi/v1/margin/order/oco',
    action: 'pm.margin.oco',
    check: checkMarginOco,
    run: (p) => client().newMarginOco(p as never),
  });
  pwrite(g_margin, {
    name: 'repay',
    desc: 'Margin Account Repay (POST /papi/v1/repayLoan)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, O.recv],
    endpoint: 'POST /papi/v1/repayLoan',
    action: 'pm.margin.repay',
    note: (p) => `repays ${p.amount} ${p.asset}`,
    run: (p) => client().marginRepay(p as never),
  });
  pwrite(g_margin, {
    name: 'repay-debt',
    desc: 'Margin Account Repay Debt (POST /papi/v1/margin/repay-debt)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--amount <amount>', k: 'dec', d: 'amount' }, { f: '--specify-repay-assets <assets>', d: 'Specific asset list to repay debt; Can be added in batch, separated by commas' }, O.recv],
    endpoint: 'POST /papi/v1/margin/repay-debt',
    action: 'pm.margin.repay-debt',
    run: (p) => client().marginRepayDebt(p as never),
  });
  pread(g_margin, {
    name: 'trades',
    desc: 'Margin Account Trade List (GET /papi/v1/margin/myTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--from-id <id>', k: 'int', d: 'Trade ID to fetch from.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().marginTrades(p as never),
  });
  pwrite(g_cm, {
    name: 'modify',
    desc: 'Modify CM Order (PUT /papi/v1/cm/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Order quantity' }, { f: '-p, --price <price>', k: 'dec', req: true, d: 'Order price' }, { f: '--order-id <id>', k: 'int', d: 'Order ID' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'Client order ID' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/…' }, { f: '--modify-id <id>', k: 'int', d: 'User-defined modification identifier, returned as-is in the response. Optional; not validated for uniqueness.' }, O.recv],
    endpoint: 'PUT /papi/v1/cm/order',
    action: 'pm.cm.modify',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().modifyCmOrder(p as never),
  });
  pwrite(g_um, {
    name: 'modify',
    desc: 'Modify UM Order (PUT /papi/v1/um/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Order quantity' }, { f: '-p, --price <price>', k: 'dec', req: true, d: 'Order price' }, { f: '--order-id <id>', k: 'int', d: 'Order ID' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'Client order ID' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/…' }, { f: '--modify-id <id>', k: 'int', d: 'User-defined modification identifier, returned as-is in the response. Optional; not validated for uniqueness.' }, O.recv],
    endpoint: 'PUT /papi/v1/um/order',
    action: 'pm.um.modify',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().modifyUmOrder(p as never),
  });
  pwrite(g_cm, {
    name: 'algo-create',
    desc: 'New CM Algo Order (POST /papi/v1/cm/algo/order)',
    opts: [{ f: '--algo-type <type>', k: 'enum', c: ['CONDITIONAL'], def: 'CONDITIONAL', d: 'algo type (only CONDITIONAL)' }, { f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['STOP', 'TAKE_PROFIT', 'STOP_MARKET', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'], req: true, d: 'Conditional order type' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode; LONG or SHORT for Hedge Mode' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['IOC', 'GTC', 'FOK', 'GTX'], d: 'time in force' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'Order quantity measured by contract number. Cannot be sent with closePosition=true(Close-All)' }, { f: '-p, --price <price>', k: 'dec', d: 'Order price' }, { f: '--trigger-price <price>', k: 'dec', d: 'Trigger price' }, { f: '--working-type <type>', k: 'enum', c: ['MARK_PRICE', 'CONTRACT_PRICE'], d: 'Trigger price type. Default CONTRACT_PRICE' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'Can\'t be passed together with price' }, { f: '--close-position', k: 'flag', d: 'Close-All, used with STOP_MARKET or TAKE_PROFIT_MARKET.' }, { f: '--price-protect', k: 'flag', d: 'Price protection. Default false' }, { f: '--reduce-only', k: 'flag', d: 'Cannot be sent in Hedge Mode; cannot be sent with closePosition=true' }, { f: '--activate-price <price>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET, default as latest price' }, { f: '--callback-rate <rate>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET, min 0.1, max 20 (1 = 1%)' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Unique id among open orders. Auto-generated if not sent' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: 'response type' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['NONE', 'EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH'], d: 'self-trade prevention mode' }, O.recv],
    endpoint: 'POST /papi/v1/cm/algo/order',
    action: 'pm.cm.algo-create',
    check: checkPmAlgoOrder,
    run: (p) => client().newCmAlgoOrder(p as never),
  });
  pwrite(g_cm, {
    name: 'conditional-create',
    desc: 'New CM Conditional Order (POST /papi/v1/cm/conditional/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Side' }, { f: '--strategy-type <type>', k: 'enum', c: ['STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'], req: true, d: 'strategy type' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode.' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK', 'GTX'], d: 'time in force' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'quantity' }, { f: '--reduce-only', k: 'flag', d: '"true" or "false". default "false". Cannot be sent in Hedge Mode' }, { f: '-p, --price <price>', k: 'dec', d: 'price' }, { f: '--working-type <type>', k: 'enum', c: ['MARK_PRICE', 'CONTRACT_PRICE'], d: 'stopPrice triggered by: "MARK_PRICE", "CONTRACT_PRICE". Default "CONTRACT_PRICE"' }, { f: '--price-protect', k: 'flag', d: '"true" or "false", default "false". Used with STOP/STOP_MARKET or TAKE_PROFIT/TAKE_PROFIT_MARKET orders' }, { f: '--new-client-strategy-id <id>', d: 'A unique id among open orders. Automatically generated if not sent. Can only be string following the rule:…' }, { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', d: 'Used with STOP/STOP_MARKET or TAKE_PROFIT/TAKE_PROFIT_MARKET orders.' }, { f: '--activation-price <price>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET orders.' }, { f: '--callback-rate <rate>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET orders.' }, O.recv],
    endpoint: 'POST /papi/v1/cm/conditional/order',
    action: 'pm.cm.conditional-create',
    check: checkPmConditionalOrder,
    run: (p) => client().newCmConditionalOrder(p as never),
  });
  pwrite(g_cm, {
    name: 'create',
    desc: 'New CM Order (POST /papi/v1/cm/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Side' }, { f: '-t, --type <type>', k: 'enum', c: ['LIMIT', 'MARKET'], req: true, d: 'type' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode.' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK', 'GTX'], d: 'time in force' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'Place amount' }, { f: '--reduce-only', k: 'flag', d: '"true" or "false". Cannot be sent in Hedge Mode.' }, { f: '-p, --price <price>', k: 'dec', d: 'Order price' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/…' }, { f: '--client-id <id>', n: 'newClientOrderId', d: 'A unique id among open orders. Automatically generated if not sent. Can only be string following the rule:…' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: '"ACK", "RESULT", default "ACK"' }, O.recv],
    endpoint: 'POST /papi/v1/cm/order',
    action: 'pm.cm.create',
    check: checkPmOrder,
    run: (p) => client().newCmOrder(p as never),
  });
  pwrite(g_margin, {
    name: 'create',
    desc: 'New Margin Order (POST /papi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['LIMIT', 'MARKET', 'STOP_LOSS', 'STOP_LOSS_LIMIT', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT', 'LIMIT_MAKER'], req: true, d: 'type' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'quantity' }, { f: '--quote-order-qty <qty>', k: 'dec', d: 'quote order qty' }, { f: '-p, --price <price>', k: 'dec', d: 'price' }, { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', d: 'Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders.' }, { f: '--client-id <id>', n: 'newClientOrderId', d: 'A unique id among open orders. Automatically generated if not sent.' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT', 'FULL'], d: 'Set the response JSON. ACK, RESULT, or FULL.' }, { f: '--iceberg-qty <qty>', k: 'dec', d: 'Used with LIMIT, STOP_LOSS_LIMIT, and TAKE_PROFIT_LIMIT to create an iceberg order' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_REPAY', 'AUTO_BORROW_REPAY'], d: 'side effect type' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'time in force' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['NONE', 'EXPIRE_TAKER', 'EXPIRE_BOTH', 'EXPIRE_MAKER'], d: 'NONE: No STP / EXPIRE_TAKER: expire taker order when STP triggers/ EXPIRE_MAKER: expire taker order when STP triggers/…' }, { f: '--auto-repay-at-cancel <bool>', k: 'bool', d: 'Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to…' }, O.recv],
    endpoint: 'POST /papi/v1/margin/order',
    action: 'pm.margin.create',
    check: checkMarginOrder,
    run: (p) => client().newMarginOrder(p as never),
  });
  pwrite(g_um, {
    name: 'algo-create',
    desc: 'New UM Algo Order (POST /papi/v1/um/algo/order)',
    opts: [{ f: '--algo-type <type>', k: 'enum', c: ['CONDITIONAL'], def: 'CONDITIONAL', d: 'algo type (only CONDITIONAL)' }, { f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['STOP', 'TAKE_PROFIT', 'STOP_MARKET', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'], req: true, d: 'Conditional order type' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode; LONG or SHORT for Hedge Mode' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['IOC', 'GTC', 'FOK', 'GTX', 'GTD'], d: 'time in force' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'Order quantity. Cannot be sent with closePosition=true(Close-All)' }, { f: '-p, --price <price>', k: 'dec', d: 'Order price' }, { f: '--trigger-price <price>', k: 'dec', d: 'Trigger price' }, { f: '--working-type <type>', k: 'enum', c: ['MARK_PRICE', 'CONTRACT_PRICE'], d: 'Trigger price type. Default CONTRACT_PRICE' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'Can\'t be passed together with price' }, { f: '--close-position', k: 'flag', d: 'Close-All, used with STOP_MARKET or TAKE_PROFIT_MARKET.' }, { f: '--price-protect', k: 'flag', d: 'Price protection. Default false' }, { f: '--reduce-only', k: 'flag', d: 'Cannot be sent in Hedge Mode; cannot be sent with closePosition=true' }, { f: '--activate-price <price>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET, default as latest price' }, { f: '--callback-rate <rate>', k: 'dec', d: 'Used with TRAILING_STOP_MARKET, min 0.1, max 20 (1 = 1%)' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Unique id among open orders. Auto-generated if not sent' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: 'response type' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['NONE', 'EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH'], d: 'self-trade prevention mode' }, { f: '--good-till-date <time>', k: 'time', d: 'Order cancel time for GTD timeInForce, mandatory when timeInForce is GTD' }, O.recv],
    endpoint: 'POST /papi/v1/um/algo/order',
    action: 'pm.um.algo-create',
    check: checkPmAlgoOrder,
    run: (p) => client().newUmAlgoOrder(p as never),
  });
  pwrite(g_um, {
    name: 'create',
    desc: 'New UM Order (POST /papi/v1/um/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['LIMIT', 'MARKET'], req: true, d: 'type' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode.' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK', 'GTX', 'GTD'], d: 'Valid values' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'Place amount' }, { f: '--reduce-only', k: 'flag', d: '"true" or "false". default "false". Cannot be sent in Hedge Mode .' }, { f: '-p, --price <price>', k: 'dec', d: 'Order price' }, { f: '--client-id <id>', n: 'newClientOrderId', d: 'A unique id among open orders. Automatically generated if not sent. Can only be string following the rule:…' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: 'ACK, RESULT, default ACK' }, { f: '--price-match <match>', k: 'enum', c: ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'], d: 'only avaliable for LIMIT/STOP/TAKE_PROFIT order; can be set to OPPONENT/ OPPONENT_5/ OPPONENT_10/ OPPONENT_20: /QUEUE/…' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['EXPIRE_TAKER', 'EXPIRE_BOTH', 'EXPIRE_MAKER'], d: 'EXPIRE_TAKER: expire taker order when STP triggers/ EXPIRE_MAKER: expire taker order when STP triggers/ EXPIRE_BOTH:…' }, { f: '--good-till-date <time>', k: 'time', d: 'order cancel time for timeInForce GTD, mandatory when timeInforce set to GTD; order the timestamp only retains…' }, O.recv],
    endpoint: 'POST /papi/v1/um/order',
    action: 'pm.um.create',
    check: checkPmOrder,
    run: (p) => client().newUmOrder(p as never),
  });
  pread(g_cm, {
    name: 'conditional-all',
    desc: 'Query All CM Conditional Orders (GET /papi/v1/cm/conditional/allOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--strategy-id <id>', k: 'int', d: 'strategy id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().cmConditionalAllOrders(p as never),
  });
  pread(g_cm, {
    name: 'all',
    desc: 'Query All CM Orders (GET /papi/v1/cm/allOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Symbol' }, { f: '--pair <pair>', k: 'sym', d: 'pair' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().cmAllOrders(p as never),
  });
  pread(g_cm, {
    name: 'algo-open',
    desc: 'Query All Current CM Open Algo Orders (GET /papi/v1/cm/algo/openAlgoOrders)',
    opts: [{ f: '--algo-type <type>', d: 'algo type' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--algo-id <id>', k: 'int', d: 'algo order id' }, O.recv],
    run: (p) => client().cmOpenAlgoOrders(p as never),
  });
  pread(g_cm, {
    name: 'conditional-open',
    desc: 'Query All Current CM Open Conditional Orders (GET /papi/v1/cm/conditional/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().cmOpenConditionalOrders(p as never),
  });
  pread(g_cm, {
    name: 'open',
    desc: 'Query All Current CM Open Orders (GET /papi/v1/cm/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--pair <pair>', k: 'sym', d: 'pair' }, O.recv],
    run: (p) => client().cmOpenOrders(p as never),
  });
  pread(g_um, {
    name: 'algo-open',
    desc: 'Query All Current UM Open Algo Orders (GET /papi/v1/um/algo/openAlgoOrders)',
    opts: [{ f: '--algo-type <type>', d: 'algo type' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--algo-id <id>', k: 'int', d: 'algo order id' }, O.recv],
    run: (p) => client().umOpenAlgoOrders(p as never),
  });
  pread(g_um, {
    name: 'open',
    desc: 'Query All Current UM Open Orders (GET /papi/v1/um/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().umOpenOrders(p as never),
  });
  pread(g_margin, {
    name: 'all',
    desc: 'Query All Margin Account Orders (GET /papi/v1/margin/allOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().marginAllOrders(p as never),
  });
  pread(g_um, {
    name: 'all',
    desc: 'Query All UM Orders (GET /papi/v1/um/allOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().umAllOrders(p as never),
  });
  pread(g_cm, {
    name: 'algo-history',
    desc: 'Query CM Algo Order History (GET /papi/v1/cm/algo/allAlgoOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--algo-id <id>', k: 'int', d: 'Only return orders >= this algoId' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--limit <n>', k: 'int', d: 'Default 500; max 1000' }, O.recv],
    run: (p) => client().cmAlgoOrderHistory(p as never),
  });
  pread(g_cm, {
    name: 'conditional-history',
    desc: 'Query CM Conditional Order History (GET /papi/v1/cm/conditional/orderHistory)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--strategy-id <id>', k: 'int', d: 'strategy id' }, { f: '--new-client-strategy-id <id>', d: 'new client strategy id' }, O.recv],
    check: (p) => needOne(p, 'strategyId', 'newClientStrategyId'),
    run: (p) => client().cmConditionalOrderHistory(p as never),
  });
  pread(g_cm, {
    name: 'amendments',
    desc: 'Query CM Modify Order History (GET /papi/v1/cm/orderAmendment)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'Order ID' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'Client order ID' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().cmOrderAmendments(p as never),
  });
  pread(g_cm, {
    name: 'get',
    desc: 'Query CM Order (GET /papi/v1/cm/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getCmOrder(p as never),
  });
  pread(g_cm, {
    name: 'algo-get',
    desc: 'Query Current CM Open Algo Order (GET /papi/v1/cm/algo/algoOrder)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'Algo order ID' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Client algo order ID' }, O.recv],
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().getCmAlgoOrder(p as never),
  });
  pread(g_cm, {
    name: 'conditional-get',
    desc: 'Query Current CM Open Conditional Order (GET /papi/v1/cm/conditional/openOrder)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--strategy-id <id>', k: 'int', d: 'strategy id' }, { f: '--new-client-strategy-id <id>', d: 'new client strategy id' }, O.recv],
    check: (p) => needOne(p, 'strategyId', 'newClientStrategyId'),
    run: (p) => client().getCmOpenConditionalOrder(p as never),
  });
  pread(g_cm, {
    name: 'open-get',
    desc: 'Query Current CM Open Order (GET /papi/v1/cm/openOrder)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Trading pair.' }, { f: '--order-id <id>', k: 'int', d: 'Order ID.' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'User-defined order ID.' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getCmOpenOrder(p as never),
  });
  pread(g_margin, {
    name: 'open',
    desc: 'Query Current Margin Open Order (GET /papi/v1/margin/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, O.recv],
    run: (p) => client().marginOpenOrders(p as never),
  });
  pread(g_um, {
    name: 'algo-get',
    desc: 'Query Current UM Open Algo Order (GET /papi/v1/um/algo/algoOrder)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'Algo order ID' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'Client algo order ID' }, O.recv],
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().getUmAlgoOrder(p as never),
  });
  pread(g_um, {
    name: 'open-get',
    desc: 'Query Current UM Open Order (GET /papi/v1/um/openOrder)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getUmOpenOrder(p as never),
  });
  pread(g_margin, {
    name: 'get',
    desc: 'Query Margin Account Order (GET /papi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getMarginOrder(p as never),
  });
  pread(g_margin, {
    name: 'oco-all',
    desc: 'Query Margin Account\'s all OCO (GET /papi/v1/margin/allOrderList)',
    opts: [{ f: '--from-id <id>', k: 'int', d: 'Trade ID to fetch from.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().marginAllOrderLists(p as never),
  });
  pread(g_margin, {
    name: 'oco-get',
    desc: 'Query Margin Account\'s OCO (GET /papi/v1/margin/orderList)',
    opts: [{ f: '--order-list-id <id>', k: 'int', d: 'Either orderListId or listClientOrderId must be provided' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'orderListId or listClientOrderId must be provided.' }, O.recv],
    check: (p) => needOne(p, 'orderListId', 'origClientOrderId'),
    run: (p) => client().getMarginOrderList(p as never),
  });
  pread(g_margin, {
    name: 'oco-open',
    desc: 'Query Margin Account\'s Open OCO (GET /papi/v1/margin/openOrderList)',
    opts: [O.recv],
    run: (p) => client().marginOpenOrderLists(p as never),
  });
  pread(g_um, {
    name: 'algo-history',
    desc: 'Query UM Algo Order History (GET /papi/v1/um/algo/allAlgoOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--algo-id <id>', k: 'int', d: 'Only return orders >= this algoId' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--limit <n>', k: 'int', d: 'Default 500; max 1000' }, O.recv],
    run: (p) => client().umAlgoOrderHistory(p as never),
  });
  pread(g_um, {
    name: 'amendments',
    desc: 'Query UM Modify Order History (GET /papi/v1/um/orderAmendment)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'Order ID' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'Client order ID' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().umOrderAmendments(p as never),
  });
  pread(g_um, {
    name: 'get',
    desc: 'Query UM Order (GET /papi/v1/um/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getUmOrder(p as never),
  });
  pread(g_cm, {
    name: 'force-orders',
    desc: 'Query User\'s CM Force Orders (GET /papi/v1/cm/forceOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--auto-close-type <type>', k: 'enum', c: ['LIQUIDATION', 'ADL'], d: 'LIQUIDATION for liquidation orders, ADL for ADL orders.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().cmForceOrders(p as never),
  });
  pread(g_margin, {
    name: 'force-orders',
    desc: 'Query User\'s Margin Force Orders (GET /papi/v1/margin/forceOrders)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--current <n>', k: 'int', d: 'Current page number.' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().marginForceOrders(p as never),
  });
  pread(g_um, {
    name: 'force-orders',
    desc: 'Query User\'s UM Force Orders (GET /papi/v1/um/forceOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--auto-close-type <type>', k: 'enum', c: ['LIQUIDATION', 'ADL'], d: 'LIQUIDATION for liquidation orders, ADL for ADL orders.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().umForceOrders(p as never),
  });
  pwrite(g_um, {
    name: 'fee-burn-set',
    desc: 'Toggle BNB Burn On UM Futures Trade (POST /papi/v1/um/feeBurn)',
    opts: [{ f: '--fee-burn <bool>', k: 'bool', req: true, d: '"true": Fee Discount On; "false": Fee Discount Off' }, O.recv],
    endpoint: 'POST /papi/v1/um/feeBurn',
    action: 'pm.um.fee-burn-set',
    run: (p) => client().setUmFeeBurn(p as never),
  });
  pread(g_um, {
    name: 'trades',
    desc: 'UM Account Trade List (GET /papi/v1/um/userTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Symbol' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Timestamp in ms to get funding from INCLUSIVE.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'Timestamp in ms to get funding until INCLUSIVE.' }, { f: '--from-id <id>', k: 'int', d: 'Trade ID to fetch from.' }, { f: '--limit <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => client().umUserTrades(p as never),
  });
  pread(g_um, {
    name: 'adl-quantile',
    desc: 'UM Position ADL Quantile Estimation (GET /papi/v1/um/adlQuantile)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().umAdlQuantile(p as never),
  });
  // ── User data stream ──
  pwrite(g_listen_key, {
    name: 'close',
    desc: 'Close User Data Stream (DELETE /papi/v1/listenKey)',
    endpoint: 'DELETE /papi/v1/listenKey',
    action: 'pm.listen-key.close',
    run: () => client('key').closeListenKey(),
  });
  pwrite(g_listen_key, {
    name: 'keepalive',
    desc: 'Keepalive User Data Stream (PUT /papi/v1/listenKey)',
    endpoint: 'PUT /papi/v1/listenKey',
    action: 'pm.listen-key.keepalive',
    run: () => client('key').keepaliveListenKey(),
  });
  pwrite(g_listen_key, {
    name: 'create',
    desc: 'Start User Data Stream (POST /papi/v1/listenKey)',
    endpoint: 'POST /papi/v1/listenKey',
    action: 'pm.listen-key.create',
    run: () => client('key').createListenKey(),
  });

  const g_pro = g.command('pro').description('Portfolio Margin Pro (/sapi/…/portfolio): account, collateral rates, delta mode, margin call level, transfers');

  // ── Account ──
  pwrite(g_pro, {
    name: 'bnb-transfer',
    desc: 'BNB transfer (POST /sapi/v1/portfolio/bnb-transfer)',
    opts: [{ f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, { f: '--transfer-side <side>', k: 'enum', c: ['TO_UM', 'FROM_UM'], req: true, d: 'transfer side' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/bnb-transfer',
    action: 'pm.pro.bnb-transfer',
    run: (p) => proClient().bnbTransfer(p as never),
  });
  pwrite(g_pro, {
    name: 'auto-repay-set',
    desc: 'Change Auto-repay-futures Status (POST /sapi/v1/portfolio/repay-futures-switch)',
    opts: [{ f: '--auto-repay <bool>', k: 'bool', req: true, d: 'false for turn off the auto-repay futures negative balance function' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/repay-futures-switch',
    action: 'pm.pro.auto-repay-set',
    run: (p) => proClient().setAutoRepayFutures(p as never),
  });
  pwrite(g_pro, {
    name: 'margin-call-delete',
    desc: 'Delete Margin Call Level (DELETE /sapi/v1/portfolio/margin-call-level)',
    opts: [O.recv],
    endpoint: 'DELETE /sapi/v1/portfolio/margin-call-level',
    action: 'pm.pro.margin-call-delete',
    run: (p) => proClient().deleteMarginCallLevel(p as never),
  });
  pwrite(g_pro, {
    name: 'auto-collection',
    desc: 'Fund Auto-collection (POST /sapi/v1/portfolio/auto-collection)',
    opts: [O.recv],
    endpoint: 'POST /sapi/v1/portfolio/auto-collection',
    action: 'pm.pro.auto-collection',
    run: (p) => proClient().autoCollection(p as never),
  });
  pwrite(g_pro, {
    name: 'asset-collection',
    desc: 'Fund Collection by Asset (POST /sapi/v1/portfolio/asset-collection)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--amount <amount>', k: 'dec', d: 'Amount to collect. When provided, futureType is required.' }, { f: '--future-type <type>', k: 'enum', c: ['UM', 'CM', 'OPTION'], d: 'Target wallet for the collection. OPTION is for SPAN only. Cannot be sent without amount. amount and futureType must…' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/asset-collection',
    action: 'pm.pro.asset-collection',
    check: (p) => { if ((p.amount === undefined) !== (p.futureType === undefined)) throw new ActionableError('--amount and --future-type go together (docs: Fund Collection by Asset)'); },
    run: (p) => proClient().assetCollection(p as never),
  });
  pread(g_pro, {
    name: 'auto-repay',
    desc: 'Get Auto-repay-futures Status (GET /sapi/v1/portfolio/repay-futures-switch)',
    opts: [O.recv],
    run: (p) => proClient().autoRepayFutures(p as never),
  });
  pread(g_pro, {
    name: 'delta-mode',
    desc: 'Get Delta Mode Status (GET /sapi/v1/portfolio/delta-mode)',
    opts: [O.recv],
    run: (p) => proClient().deltaMode(p as never),
  });
  pread(g_pro, {
    name: 'margin-call',
    desc: 'Get Margin Call Level (GET /sapi/v1/portfolio/margin-call-level)',
    opts: [O.recv],
    run: (p) => proClient().marginCallLevel(p as never),
  });
  pread(g_pro, {
    name: 'balance',
    desc: 'Get Portfolio Margin Pro Account Balance (GET /sapi/v1/portfolio/balance)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, O.recv],
    run: (p) => proClient().balance(p as never),
  });
  pread(g_pro, {
    name: 'account',
    desc: 'Get Portfolio Margin Pro Account Info (GET /sapi/v1/portfolio/account)',
    opts: [O.recv],
    run: (p) => proClient().account(p as never),
  });
  pread(g_pro, {
    name: 'span-account',
    desc: 'Get Portfolio Margin Pro SPAN Account Info (GET /sapi/v2/portfolio/account)',
    opts: [O.recv],
    run: (p) => proClient().spanAccount(p as never),
  });
  pread(g_pro, {
    name: 'earn-asset-balance',
    desc: 'Get Transferable Earn Asset Balance for Portfolio Margin (GET /sapi/v1/portfolio/earn-asset-balance)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'LDUSDT only' }, { f: '--transfer-type <type>', k: 'enum', c: ['EARN_TO_FUTURE', 'FUTURE_TO_EARN'], req: true, d: 'transfer type' }, O.recv],
    run: (p) => proClient().earnAssetBalance(p as never),
  });
  pwrite(g_pro, {
    name: 'bankruptcy-repay',
    desc: 'Portfolio Margin Pro Bankruptcy Loan Repay (POST /sapi/v1/portfolio/repay)',
    opts: [O.recv],
    endpoint: 'POST /sapi/v1/portfolio/repay',
    action: 'pm.pro.bankruptcy-repay',
    run: (p) => proClient().repayBankruptcyLoan(p as never),
  });
  pread(g_pro, {
    name: 'bankruptcy-loan',
    desc: 'Query Portfolio Margin Pro Bankruptcy Loan Amount (GET /sapi/v1/portfolio/pmLoan)',
    opts: [O.recv],
    run: (p) => proClient().bankruptcyLoan(p as never),
  });
  pread(g_pro, {
    name: 'bankruptcy-history',
    desc: 'Query Portfolio Margin Pro Bankruptcy Loan Repay History (GET /sapi/v1/portfolio/pmloan-history)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', d: 'Start time' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End time' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, { f: '--current <n>', k: 'int', d: 'Currently querying page. Start from 1.' }, O.recv],
    run: (p) => proClient().bankruptcyLoanRepayHistory(p as never),
  });
  pread(g_pro, {
    name: 'negative-interest',
    desc: 'Query Portfolio Margin Pro Negative Balance Interest History (GET /sapi/v1/portfolio/interest-history)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start time' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End time' }, { f: '--size <n>', k: 'int', d: 'Number of results returned.' }, O.recv],
    run: (p) => proClient().negativeBalanceInterestHistory(p as never),
  });
  pwrite(g_pro, {
    name: 'repay-negative-balance',
    desc: 'Repay futures Negative Balance (POST /sapi/v1/portfolio/repay-futures-negative-balance)',
    opts: [O.recv],
    endpoint: 'POST /sapi/v1/portfolio/repay-futures-negative-balance',
    action: 'pm.pro.repay-negative-balance',
    run: (p) => proClient().repayFuturesNegativeBalance(p as never),
  });
  pwrite(g_pro, {
    name: 'margin-call-set',
    desc: 'Set Margin Call Level (POST /sapi/v1/portfolio/margin-call-level)',
    opts: [{ f: '--margin-call-level <level>', k: 'dec', req: true, d: 'The value must be within the range [1.1, 2.0].' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/margin-call-level',
    action: 'pm.pro.margin-call-set',
    run: (p) => proClient().setMarginCallLevel(p as never),
  });
  pwrite(g_pro, {
    name: 'delta-mode-set',
    desc: 'Switch Delta Mode (POST /sapi/v1/portfolio/delta-mode)',
    opts: [{ f: '--delta-enabled <bool>', k: 'bool', req: true, d: 'true to enable Delta mode; false to disable Delta mode' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/delta-mode',
    action: 'pm.pro.delta-mode-set',
    run: (p) => proClient().switchDeltaMode(p as never),
  });
  pwrite(g_pro, {
    name: 'earn-asset-transfer',
    desc: 'Transfer LDUSDT/RWUSD for Portfolio Margin (POST /sapi/v1/portfolio/earn-asset-transfer)',
    opts: [{ f: '-a, --asset <asset>', k: 'enum', c: ['LDUSDT', 'RWUSD'], req: true, d: 'asset, e.g. USDT' }, { f: '--transfer-type <type>', k: 'enum', c: ['EARN_TO_FUTURE', 'FUTURE_TO_EARN'], req: true, d: 'transfer type' }, { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, O.recv],
    endpoint: 'POST /sapi/v1/portfolio/earn-asset-transfer',
    action: 'pm.pro.earn-asset-transfer',
    run: (p) => proClient().earnAssetTransfer(p as never),
  });
  // ── Market data ──
  pread(g_pro, {
    name: 'asset-leverage',
    desc: 'Get Portfolio Margin Asset Leverage (GET /sapi/v1/portfolio/margin-asset-leverage)',
    run: () => proClient().assetLeverage(),
  });
  pread(g_pro, {
    name: 'tiered-collateral-rates',
    desc: 'Get Portfolio Margin Tiered Collateral Rates (GET /sapi/v2/portfolio/retail/collateralRate)',
    run: () => proClient('key').retailTieredCollateralRate(),
  });
  pread(g_pro, {
    name: 'collateral-rate',
    desc: 'Portfolio Margin Collateral Rate (GET /sapi/v1/portfolio/collateralRate)',
    run: () => proClient('key').collateralRate(),
  });
  pread(g_pro, {
    name: 'pro-tiered-collateral-rate',
    desc: 'Portfolio Margin Pro Tiered Collateral Rate (GET /sapi/v2/portfolio/collateralRate)',
    opts: [O.recv],
    run: (p) => proClient().tieredCollateralRate(p as never),
  });
  pread(g_pro, {
    name: 'asset-index-price',
    desc: 'Query Portfolio Margin Asset Index Price (GET /sapi/v1/portfolio/asset-index-price)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }],
    run: (p) => proClient('key').assetIndexPrice(p as never),
  });

  // ── stream ──
  const s = g.command('stream').description('Portfolio Margin user data streams (NDJSON)');
  s.command('user')
    .description('PM user data stream (listenKey from POST /papi/v1/listenKey on wss://fstream.binance.com/pm, kept alive every 30 min)')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts) => {
        const c = client('key');
        const { listenKey } = (await c.createListenKey()) as { listenKey: string };
        const keepalive = setInterval(() => c.keepaliveListenKey().catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        await runNdjson((emit, fail) => [openBinanceStream(pmUserStreamUrl(listenKey), { onMessage: emit, onError: fail })], opts, () => clearInterval(keepalive));
      }),
    );
  s.command('pro')
    .description('PM Pro stream (riskLevelChange, PM_PRO_ACCOUNT_UPDATE) on wss://fstream.binance.com/pm-classic with the USDⓈ-M listenKey (POST /fapi/v1/listenKey)')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts) => {
        const um = new BinanceFuturesClient(loadCredentials('key', 'futures'), clientOptions());
        const { listenKey } = (await um.createListenKey()) as { listenKey: string };
        const keepalive = setInterval(() => um.keepaliveListenKey().catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        await runNdjson((emit, fail) => [openBinanceStream(pmProUserStreamUrl(listenKey), { onMessage: emit, onError: fail })], opts, () => clearInterval(keepalive));
      }),
    );

  registerProductRaw(g, '/papi/', (level) => client(level));
}
