import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import { buildMarginListenTokenSubscribe, BinanceMarginClient, marginRiskStreamUrl, marginUserStreamUrl } from '../margin';
import { openBinanceStream } from '../stream';
import { clientOptions, loadCredentials, loadSettings, need, needOne, O, type AuthLevel, type Params } from './shared';
import { countOpt, durationOpt, isolatedParam, pwrite, readIso, runNdjson, streamAction, writeIso, type StreamOpts } from './product-shared';

const client = (level: AuthLevel = 'signed') => new BinanceMarginClient(loadCredentials(level), clientOptions());

const STOP_TYPES = ['STOP_LOSS', 'TAKE_PROFIT'];
const STOP_LIMIT_TYPES = ['STOP_LOSS_LIMIT', 'TAKE_PROFIT_LIMIT'];

/** Mandatory parameters per order type (margin "New Order" = spot rules). Exported for tests. */
export function checkMarginOrder(p: Params): void {
  const t = p.type as string;
  if (t === 'MARKET') {
    if (p.quantity === undefined && p.quoteOrderQty === undefined) throw new ActionableError('MARKET orders need --qty or --quote-order-qty');
    return;
  }
  need(p, 'quantity');
  if (t === 'LIMIT') need(p, 'price', 'timeInForce');
  if (t === 'LIMIT_MAKER') need(p, 'price');
  if (STOP_TYPES.includes(t)) needOne(p, 'stopPrice', 'trailingDelta');
  if (STOP_LIMIT_TYPES.includes(t)) {
    need(p, 'price', 'timeInForce');
    needOne(p, 'stopPrice', 'trailingDelta');
  }
}

/** OCO: `stopLimitPrice` requires `stopLimitTimeInForce` (docs). */
export function checkMarginOco(p: Params): void {
  if (p.stopLimitPrice !== undefined) need(p, 'stopLimitTimeInForce');
}

/** Pending-leg rules shared by OTO (`pending`) and OTOCO (`pendingAbove` / `pendingBelow`). */
function checkPendingLeg(p: Params, prefix: string): void {
  const t = p[`${prefix}Type`] as string | undefined;
  if (t === undefined) return;
  const k = (s: string) => `${prefix}${s}`;
  if (t === 'LIMIT') need(p, k('Price'), k('TimeInForce'));
  if (t === 'LIMIT_MAKER') need(p, k('Price'));
  if (STOP_TYPES.includes(t)) needOne(p, k('StopPrice'), k('TrailingDelta'));
  if (STOP_LIMIT_TYPES.includes(t)) {
    need(p, k('Price'), k('TimeInForce'));
    needOne(p, k('StopPrice'), k('TrailingDelta'));
  }
  // 2026-06-15: a trailing delta makes the leg price mandatory.
  if (p[k('TrailingDelta')] !== undefined) need(p, k('Price'));
}

/** OTO notes from the docs. Exported for tests. */
export function checkMarginOto(p: Params): void {
  if (p.workingType === 'LIMIT') need(p, 'workingTimeInForce');
  checkPendingLeg(p, 'pending');
}

/** OTOCO notes from the docs. Exported for tests. */
export function checkMarginOtoco(p: Params): void {
  if (p.workingType === 'LIMIT') need(p, 'workingTimeInForce');
  checkPendingLeg(p, 'pendingAbove');
  checkPendingLeg(p, 'pendingBelow');
}

export function registerMarginCommands(root: Command): void {
  const g = root.command('margin').description('Cross / isolated margin: account, borrow/repay, orders (OCO/OTO/OTOCO), special keys, market data, user data stream (prod only)');
  const g_account = g.command('account').description('Cross margin account: details, summary, capital flow, fee data, BNB burn, max leverage, liquidations');
  const g_isolated = g.command('isolated').description('Isolated margin accounts: info, enable / disable, limit, fee data');
  const g_loan = g.command('loan').description('Borrow / repay, interest, max borrowable, small-liability exchange, liquidation loans');
  const g_market = g.command('market').description('Margin market data: pairs, assets, price index, schedules, tiers (API key)');
  const g_special_key = g.command('special-key').description('Special API keys for low-latency margin trading');
  const g_order = g.command('order').description('Margin orders (cross margin; --isolated for isolated)');
  const g_orderlist = g.command('orderlist').description('OCO / OTO / OTOCO order lists');
  const g_transfer = g.command('transfer').description('Margin transfer history and max transfer-out (to transfer: binance wallet transfer --type MAIN_MARGIN …)');
  const g_listen_key = g.command('listen-key').description('User data stream keys: v2 listenKey (cross + isolated), -v1 legacy risk-stream key, listenToken');

  // ── Account ──
  writeIso(g_account, {
    name: 'max-leverage',
    desc: 'Adjust cross margin max leverage (POST /sapi/v1/margin/max-leverage)',
    opts: [{ f: '--max-leverage <leverage>', k: 'int', req: true, d: 'Can only adjust 3 , 5 or 10，Example: maxLeverage = 5 or 3 for Cross Margin Classic; maxLeverage=10 for Cross Margin…' }],
    endpoint: 'POST /sapi/v1/margin/max-leverage',
    action: 'margin.account.max-leverage',
    run: (p) => client().adjustMaxLeverage(p as never),
  });
  writeIso(g_isolated, {
    name: 'disable',
    desc: 'Disable Isolated Margin Account (DELETE /sapi/v1/margin/isolated/account)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, O.recv],
    endpoint: 'DELETE /sapi/v1/margin/isolated/account',
    action: 'margin.isolated.disable',
    run: (p) => client().disableIsolatedAccount(p as never),
  });
  writeIso(g_isolated, {
    name: 'enable',
    desc: 'Enable Isolated Margin Account (POST /sapi/v1/margin/isolated/account)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/isolated/account',
    action: 'margin.isolated.enable',
    run: (p) => client().enableIsolatedAccount(p as never),
  });
  readIso(g_account, {
    name: 'bnb-burn',
    desc: 'Get BNB Burn Status (GET /sapi/v1/bnbBurn)',
    opts: [O.recv],
    run: (p) => client().bnbBurnStatus(p as never),
  });
  readIso(g_account, {
    name: 'summary',
    desc: 'Get Summary of Margin account (GET /sapi/v1/margin/tradeCoeff)',
    opts: [O.recv],
    run: (p) => client().accountSummary(p as never),
  });
  readIso(g_account, {
    name: 'capital-flow-v1',
    desc: 'Query Cross Isolated Margin Capital Flow (GET /sapi/v1/margin/capital-flow)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'Mandatory for Isolated data' }, { f: '-t, --type <type>', k: 'enum', c: ['TRANSFER', 'BORROW', 'REPAY', 'BUY_INCOME', 'BUY_EXPENSE', 'SELL_INCOME', 'SELL_EXPENSE', 'TRADING_COMMISSION', 'BUY_LIQUIDATION', 'SELL_LIQUIDATION', 'REPAY_LIQUIDATION', 'OTHER_LIQUIDATION', 'LIQUIDATION_FEE', 'SMALL_BALANCE_CONVERT', 'COMMISSION_RETURN', 'SMALL_CONVERT'], d: 'type' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--from-id <id>', k: 'int', d: 'start from this id' }, { f: '--limit <n>', k: 'int', d: 'max rows' }, O.recv],
    run: (p) => client().capitalFlow(p as never),
  });
  readIso(g_account, {
    name: 'capital-flow',
    desc: 'Query Cross Isolated Margin Capital Flow V2 (GET /sapi/v2/margin/capital-flow)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'Mandatory for Isolated data' }, { f: '-t, --type <type>', k: 'enum', c: ['TRANSFER', 'BORROW', 'REPAY', 'BUY_INCOME', 'BUY_EXPENSE', 'SELL_INCOME', 'SELL_EXPENSE', 'TRADING_COMMISSION', 'BUY_LIQUIDATION', 'SELL_LIQUIDATION', 'REPAY_LIQUIDATION', 'OTHER_LIQUIDATION', 'LIQUIDATION_FEE', 'SMALL_BALANCE_CONVERT', 'COMMISSION_RETURN', 'SMALL_CONVERT'], d: 'type' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--from-id <id>', k: 'int', d: 'start from this id' }, { f: '--limit <n>', k: 'int', d: 'max rows' }, O.recv],
    run: (p) => client().capitalFlowV2(p as never),
  });
  readIso(g_account, {
    name: 'info',
    desc: 'Query Cross Margin Account Details (GET /sapi/v1/margin/account)',
    opts: [O.recv],
    run: (p) => client().account(p as never),
  });
  readIso(g_account, {
    name: 'fee-data',
    desc: 'Query Cross Margin Fee Data (GET /sapi/v1/margin/crossMarginData)',
    opts: [{ f: '--vip-level <level>', k: 'int', d: 'User\'s current specific margin data will be returned if vipLevel is omitted' }, { f: '--coin <coin>', k: 'sym', d: 'coin' }, O.recv],
    run: (p) => client().crossMarginData(p as never),
  });
  readIso(g_isolated, {
    name: 'limit',
    desc: 'Query Enabled Isolated Margin Account Limit (GET /sapi/v1/margin/isolated/accountLimit)',
    opts: [O.recv],
    run: (p) => client().isolatedAccountLimit(p as never),
  });
  readIso(g_isolated, {
    name: 'account',
    desc: 'Query Isolated Margin Account Info (GET /sapi/v1/margin/isolated/account)',
    opts: [{ f: '--symbols <symbols>', k: 'sym', d: 'symbols' }, O.recv],
    run: (p) => client().isolatedAccount(p as never),
  });
  readIso(g_isolated, {
    name: 'fee-data',
    desc: 'Query Isolated Margin Fee Data (GET /sapi/v1/margin/isolatedMarginData)',
    opts: [{ f: '--vip-level <level>', k: 'int', d: 'vip level' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().isolatedMarginData(p as never),
  });
  // ── Borrow / repay ──
  readIso(g_loan, {
    name: 'next-interest-rate',
    desc: 'Get future hourly interest rate (GET /sapi/v1/margin/next-hourly-interest-rate)',
    opts: [{ f: '--assets <assets>', k: 'sym', req: true, d: 'assets' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }],
    check: (p) => isolatedParam(p, true),
    run: (p) => client().nextHourlyInterestRate(p as never),
  });
  readIso(g_loan, {
    name: 'interest-history',
    desc: 'Get Interest History (GET /sapi/v1/margin/interestHistory)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Only supports querying data from the past 90 days.' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--current <n>', k: 'int', d: 'page number (current)' }, { f: '--size <n>', k: 'int', d: 'rows per page' }, O.recv],
    run: (p) => client().interestHistory(p as never),
  });
  writeIso(g_loan, {
    name: 'borrow-repay',
    desc: 'Margin account borrow/repay (POST /sapi/v1/margin/borrow-repay)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'TRUE for Isolated Margin, FALSE for Cross Margin' }, { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' }, { f: '-t, --type <type>', k: 'enum', c: ['BORROW', 'REPAY'], req: true, d: 'type' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'Only for Isolated margin' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/borrow-repay',
    action: 'margin.loan.borrow-repay',
    check: (p) => { isolatedParam(p, true); if (p.isIsolated === 'TRUE') need(p, 'symbol'); },
    note: (p) => `${String(p.type).toLowerCase()}s ${p.amount} ${p.asset} (${p.isIsolated === 'TRUE' ? `isolated ${p.symbol}` : 'cross'})`,
    run: (p) => client().borrowRepay(p as never),
  });
  readIso(g_loan, {
    name: 'records',
    desc: 'Query borrow/repay records in Margin account (GET /sapi/v1/margin/borrow-repay)',
    opts: [{ f: '-t, --type <type>', k: 'enum', c: ['BORROW', 'REPAY'], req: true, d: 'type' }, { f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, { f: '--tx-id <id>', k: 'int', d: 'transaction id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--current <n>', k: 'int', d: 'page number (current)' }, { f: '--size <n>', k: 'int', d: 'rows per page' }, O.recv],
    check: (p) => needOne(p, 'txId', 'startTime'),
    run: (p) => client().borrowRepayRecords(p as never),
  });
  readIso(g_loan, {
    name: 'interest-rate-history',
    desc: 'Query Margin Interest Rate History (GET /sapi/v1/margin/interestRateHistory)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--vip-level <level>', k: 'int', d: 'vip level' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, O.recv],
    run: (p) => client().interestRateHistory(p as never),
  });
  readIso(g_loan, {
    name: 'max-borrowable',
    desc: 'Query Max Borrow (GET /sapi/v1/margin/maxBorrowable)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, O.recv],
    run: (p) => client().maxBorrowable(p as never),
  });
  // ── Market data ──
  readIso(g_market, {
    name: 'collateral-ratio',
    desc: 'Cross margin collateral ratio (GET /sapi/v1/margin/crossMarginCollateralRatio)',
    run: () => client('key').crossMarginCollateralRatio(),
  });
  readIso(g_market, {
    name: 'pairs',
    desc: 'Get All Cross Margin Pairs (GET /sapi/v1/margin/allPairs)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }],
    run: (p) => client('key').allPairs(p as never),
  });
  readIso(g_market, {
    name: 'isolated-pairs',
    desc: 'Get All Isolated Margin Symbol (GET /sapi/v1/margin/isolated/allPairs)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().isolatedAllPairs(p as never),
  });
  readIso(g_market, {
    name: 'assets',
    desc: 'Get All Margin Assets (GET /sapi/v1/margin/allAssets)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }],
    run: (p) => client('key').allAssets(p as never),
  });
  readIso(g_market, {
    name: 'delist-schedule',
    desc: 'Get Delist Schedule (GET /sapi/v1/margin/delist-schedule)',
    opts: [O.recv],
    run: (p) => client().delistSchedule(p as never),
  });
  readIso(g_market, {
    name: 'limit-price-pairs',
    desc: 'Get Limit Price Pairs (GET /sapi/v1/margin/limit-price-pairs)',
    run: () => client('key').limitPricePairs(),
  });
  readIso(g_market, {
    name: 'list-schedule',
    desc: 'Get list Schedule (GET /sapi/v1/margin/list-schedule)',
    opts: [O.recv],
    run: (p) => client().listSchedule(p as never),
  });
  readIso(g_market, {
    name: 'risk-liquidation-ratio',
    desc: 'Get Margin Asset Risk-Based Liquidation Ratio (GET /sapi/v1/margin/risk-based-liquidation-ratio)',
    run: () => client('key').riskBasedLiquidationRatio(),
  });
  readIso(g_market, {
    name: 'restricted-assets',
    desc: 'Get Margin Restricted Assets (GET /sapi/v1/margin/restricted-asset)',
    run: () => client('key').restrictedAssets(),
  });
  readIso(g_market, {
    name: 'isolated-tiers',
    desc: 'Query Isolated Margin Tier Data (GET /sapi/v1/margin/isolatedMarginTier)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--tier <tier>', k: 'int', d: 'tier' }, O.recv],
    run: (p) => client().isolatedMarginTier(p as never),
  });
  readIso(g_market, {
    name: 'leverage-bracket',
    desc: 'Query Liability Coin Leverage Bracket in Cross Margin Pro Mode (GET /sapi/v1/margin/leverageBracket)',
    run: () => client('key').leverageBracket(),
  });
  readIso(g_market, {
    name: 'available-inventory',
    desc: 'Query Margin Available Inventory (GET /sapi/v1/margin/available-inventory)',
    opts: [{ f: '-t, --type <type>', k: 'enum', c: ['MARGIN', 'ISOLATED'], req: true, d: 'type' }],
    run: (p) => client().availableInventory(p as never),
  });
  readIso(g_market, {
    name: 'price-index',
    desc: 'Query Margin PriceIndex (GET /sapi/v1/margin/priceIndex)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }],
    run: (p) => client('key').priceIndex(p as never),
  });
  // ── Trade ──
  writeIso(g_special_key, {
    name: 'create',
    desc: 'Create Special Key(Low-Latency Trading) (POST /sapi/v1/margin/apiKey)',
    opts: [{ f: '--api-name <name>', req: true, d: 'api name' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--ip <ip>', d: 'Can be added in batches, separated by commas. Max 30 for an API key' }, { f: '--public-key <key>', d: '1. If publicKey is inputted it will create an RSA or Ed25519 key.' }, { f: '--permission-mode <mode>', k: 'enum', c: ['TRADE', 'READ'], d: 'This parameter is only for the Ed25519 API key, and does not effact for other encryption methods. The value can be…' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/apiKey',
    action: 'margin.special-key.create',
    run: (p) => client().createSpecialKey(p as never),
  });
  writeIso(g_special_key, {
    name: 'delete',
    desc: 'Delete Special Key(Low-Latency Trading) (DELETE /sapi/v1/margin/apiKey)',
    opts: [{ f: '--special-key <key>', n: 'apiKey', d: 'the special API key to delete (if given, apiName is ignored)' }, { f: '--api-name <name>', d: 'api name' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    endpoint: 'DELETE /sapi/v1/margin/apiKey',
    action: 'margin.special-key.delete',
    check: (p) => needOne(p, 'apiKey', 'apiName'),
    note: (p) => (p.apiKey ? undefined : `deletes every special key named ${p.apiName}`),
    run: (p) => client().deleteSpecialKey(p as never),
  });
  writeIso(g_special_key, {
    name: 'edit-ip',
    desc: 'Edit ip for Special Key(Low-Latency Trading) (PUT /sapi/v1/margin/apiKey/ip)',
    opts: [{ f: '--special-key <key>', n: 'apiKey', req: true, d: 'the special API key to edit' }, { f: '--ip <ip>', req: true, d: 'Can be added in batches, separated by commas. Max 30 for an API key' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'isolated margin pair' }, O.recv],
    endpoint: 'PUT /sapi/v1/margin/apiKey/ip',
    action: 'margin.special-key.edit-ip',
    run: (p) => client().editSpecialKeyIp(p as never),
  });
  writeIso(g_special_key, {
    name: 'exit-mode',
    desc: 'Exit Special Key Mode (POST /sapi/v1/margin/exit-special-key-mode)',
    opts: [O.recv],
    endpoint: 'POST /sapi/v1/margin/exit-special-key-mode',
    action: 'margin.special-key.exit-mode',
    run: (p) => client().exitSpecialKeyMode(p as never),
  });
  readIso(g_account, {
    name: 'force-liquidations',
    desc: 'Get Force Liquidation Record (GET /sapi/v1/margin/forceLiquidationRec)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, { f: '--current <n>', k: 'int', d: 'page number (current)' }, { f: '--size <n>', k: 'int', d: 'rows per page' }, O.recv],
    run: (p) => client().forceLiquidationRecords(p as never),
  });
  readIso(g_loan, {
    name: 'small-liability-coins',
    desc: 'Get Small Liability Exchange Coin List (GET /sapi/v1/margin/exchange-small-liability)',
    opts: [O.recv],
    run: (p) => client().smallLiabilityExchangeCoins(p as never),
  });
  readIso(g_loan, {
    name: 'small-liability-history',
    desc: 'Get Small Liability Exchange History (GET /sapi/v1/margin/exchange-small-liability-history)',
    opts: [{ f: '--current <n>', k: 'int', req: true, d: 'page number (current)' }, { f: '--size <n>', k: 'int', req: true, d: 'rows per page' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, O.recv],
    run: (p) => client().smallLiabilityExchangeHistory(p as never),
  });
  writeIso(g_loan, {
    name: 'liquidation-repay',
    desc: 'Liquidation Loan Repay (POST /sapi/v1/margin/liquidation-loan/repay)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'The asset to repay (e.g. USDT, USDC)' }, { f: '--amount <amount>', k: 'dec', req: true, d: 'Repayment amount, must be greater than 0' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/liquidation-loan/repay',
    action: 'margin.loan.liquidation-repay',
    note: (p) => `repays ${p.amount} ${p.asset} of the liquidation loan`,
    run: (p) => client().liquidationLoanRepay(p as never),
  });
  writeIso(g_order, {
    name: 'cancel-all',
    desc: 'Margin Account Cancel all Open Orders on a Symbol (DELETE /sapi/v1/margin/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, O.recv],
    endpoint: 'DELETE /sapi/v1/margin/openOrders',
    action: 'margin.order.cancel-all',
    run: (p) => client().cancelOpenOrders(p as never),
  });
  writeIso(g_orderlist, {
    name: 'cancel',
    desc: 'Margin Account Cancel OCO (DELETE /sapi/v1/margin/orderList)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--order-list-id <id>', k: 'int', d: 'order list id' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'client id of the order list' }, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'new client order id' }, O.recv],
    endpoint: 'DELETE /sapi/v1/margin/orderList',
    action: 'margin.orderlist.cancel',
    check: (p) => needOne(p, 'orderListId', 'listClientOrderId'),
    run: (p) => client().cancelOrderList(p as never),
  });
  writeIso(g_order, {
    name: 'cancel',
    desc: 'Margin Account Cancel Order (DELETE /sapi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'new client order id' }, O.recv],
    endpoint: 'DELETE /sapi/v1/margin/order',
    action: 'margin.order.cancel',
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().cancelOrder(p as never),
  });
  writeIso(g_orderlist, {
    name: 'oco',
    desc: 'Margin Account New OCO (POST /sapi/v1/margin/order/oco)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'quantity' }, { f: '-p, --price <price>', k: 'dec', req: true, d: 'price' }, { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', req: true, d: 'trigger (stop) price' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'A unique Id for the entire orderList' }, { f: '--limit-client-id <id>', n: 'limitClientOrderId', d: 'A unique Id for the limit order' }, { f: '--limit-iceberg-qty <qty>', k: 'dec', d: 'limit iceberg qty' }, { f: '--stop-client-id <id>', n: 'stopClientOrderId', d: 'A unique Id for the stop loss/stop loss limit leg' }, { f: '--stop-limit-price <price>', k: 'dec', d: 'If provided, stopLimitTimeInForce is required.' }, { f: '--stop-iceberg-qty <qty>', k: 'dec', d: 'stop iceberg qty' }, { f: '--stop-limit-tif <tif>', n: 'stopLimitTimeInForce', k: 'enum', c: ['GTC', 'FOK', 'IOC'], d: 'stop limit time in force' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT', 'FULL'], d: 'response type' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_REPAY', 'AUTO_BORROW_REPAY'], d: 'side effect type' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH', 'NONE'], d: 'self-trade prevention mode' }, { f: '--auto-repay-at-cancel <bool>', k: 'bool', d: 'Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to…' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/order/oco',
    action: 'margin.orderlist.oco',
    check: checkMarginOco,
    run: (p) => client().newOco(p as never),
  });
  writeIso(g_order, {
    name: 'create',
    desc: 'Margin Account New Order (POST /sapi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['LIMIT', 'MARKET', 'STOP_LOSS', 'STOP_LOSS_LIMIT', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT', 'LIMIT_MAKER'], req: true, d: 'type' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'quantity' }, { f: '--quote-order-qty <qty>', k: 'dec', d: 'quote order qty' }, { f: '-p, --price <price>', k: 'dec', d: 'price' }, { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', d: 'Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders.' }, { f: '--client-id <id>', n: 'newClientOrderId', d: 'A unique id among open orders. Automatically generated if not sent.' }, { f: '--iceberg-qty <qty>', k: 'dec', d: 'Used with LIMIT, STOP_LOSS_LIMIT, and TAKE_PROFIT_LIMIT to create an iceberg order.' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT', 'FULL'], d: 'MARKET and LIMIT order types default to FULL, all other orders default to ACK.' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_REPAY', 'AUTO_BORROW_REPAY'], d: 'side effect type' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'time in force' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH', 'NONE'], d: 'self-trade prevention mode' }, { f: '--trailing-delta <delta>', k: 'int', d: 'Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders.' }, { f: '--auto-repay-at-cancel <bool>', k: 'bool', d: 'Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to…' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/order',
    action: 'margin.order.create',
    check: checkMarginOrder,
    note: (p) => (p.sideEffectType === 'MARGIN_BUY' || p.sideEffectType === 'AUTO_BORROW_REPAY' ? 'borrows as needed; weight 1500 (UID)' : undefined),
    run: (p) => client().newOrder(p as never),
  });
  writeIso(g_orderlist, {
    name: 'oto',
    desc: 'Margin Account New OTO (POST /sapi/v1/margin/order/oto)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--working-type <type>', k: 'enum', c: ['LIMIT', 'LIMIT_MAKER'], req: true, d: 'working type' }, { f: '--working-side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'working side' }, { f: '--working-price <price>', k: 'dec', req: true, d: 'working price' }, { f: '--working-qty <qty>', n: 'workingQuantity', k: 'dec', req: true, d: 'Sets the quantity for the working order.' }, { f: '--working-iceberg-qty <qty>', k: 'dec', req: true, d: 'This can only be used if workingTimeInForce is GTC.' }, { f: '--pending-type <type>', k: 'enum', c: ['LIMIT', 'MARKET', 'STOP_LOSS', 'STOP_LOSS_LIMIT', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT', 'LIMIT_MAKER'], req: true, d: 'pending type' }, { f: '--pending-side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'pending side' }, { f: '--pending-qty <qty>', n: 'pendingQuantity', k: 'dec', req: true, d: 'Sets the quantity for the pending order.' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'Arbitrary unique ID among open order lists. Automatically generated if not sent.A new order list with the same…' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT', 'FULL'], d: 'MARKET and LIMIT order types default to FULL, all other orders default to ACK.' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_BORROW_REPAY'], d: 'side effect type' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH', 'NONE'], d: 'self-trade prevention mode' }, { f: '--auto-repay-at-cancel <bool>', k: 'bool', d: 'Only when MARGIN_BUY order takes effect, true means that the debt generated by the order needs to be repaid after the…' }, { f: '--working-client-id <id>', n: 'workingClientOrderId', d: 'Arbitrary unique ID among open orders for the working order. Automatically generated if not sent.' }, { f: '--working-tif <tif>', n: 'workingTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'working time in force' }, { f: '--pending-client-id <id>', n: 'pendingClientOrderId', d: 'Arbitrary unique ID among open orders for the pending order. Automatically generated if not sent.' }, { f: '--pending-price <price>', k: 'dec', d: 'pending price' }, { f: '--pending-trigger-price <price>', n: 'pendingStopPrice', k: 'dec', d: 'pending stop price' }, { f: '--pending-trailing-delta <delta>', k: 'dec', d: 'pending trailing delta' }, { f: '--pending-iceberg-qty <qty>', k: 'dec', d: 'This can only be used if pendingTimeInForce is GTC.' }, { f: '--pending-tif <tif>', n: 'pendingTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'pending time in force' }],
    endpoint: 'POST /sapi/v1/margin/order/oto',
    action: 'margin.orderlist.oto',
    check: checkMarginOto,
    run: (p) => client().newOto(p as never),
  });
  writeIso(g_orderlist, {
    name: 'otoco',
    desc: 'Margin Account New OTOCO (POST /sapi/v1/margin/order/otoco)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--working-type <type>', k: 'enum', c: ['LIMIT', 'LIMIT_MAKER'], req: true, d: 'working type' }, { f: '--working-side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'working side' }, { f: '--working-price <price>', k: 'dec', req: true, d: 'working price' }, { f: '--working-qty <qty>', n: 'workingQuantity', k: 'dec', req: true, d: 'working quantity' }, { f: '--pending-side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'pending side' }, { f: '--pending-qty <qty>', n: 'pendingQuantity', k: 'dec', req: true, d: 'pending quantity' }, { f: '--pending-above-type <type>', k: 'enum', c: ['LIMIT_MAKER', 'STOP_LOSS', 'STOP_LOSS_LIMIT'], req: true, d: 'pending above type' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--side-effect-type <type>', k: 'enum', c: ['NO_SIDE_EFFECT', 'MARGIN_BUY', 'AUTO_BORROW_REPAY'], d: 'side effect type' }, { f: '--auto-repay-at-cancel <bool>', k: 'bool', d: 'Only when MARGIN_BUY order takes effect, true means that the debt generated by the order needs to be repaid after the…' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'Arbitrary unique ID among open order lists. Automatically generated if not sent. A new order list with the same…' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT', 'FULL'], d: 'response type' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH', 'NONE'], d: 'self-trade prevention mode' }, { f: '--working-client-id <id>', n: 'workingClientOrderId', d: 'Arbitrary unique ID among open orders for the working order. Automatically generated if not sent.' }, { f: '--working-iceberg-qty <qty>', k: 'dec', d: 'This can only be used if workingTimeInForce is GTC.' }, { f: '--working-tif <tif>', n: 'workingTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'working time in force' }, { f: '--pending-above-client-id <id>', n: 'pendingAboveClientOrderId', d: 'Arbitrary unique ID among open orders for the pending above order. Automatically generated if not sent.' }, { f: '--pending-above-price <price>', k: 'dec', d: 'pending above price' }, { f: '--pending-above-trigger-price <price>', n: 'pendingAboveStopPrice', k: 'dec', d: 'pending above stop price' }, { f: '--pending-above-trailing-delta <delta>', k: 'dec', d: 'pending above trailing delta' }, { f: '--pending-above-iceberg-qty <qty>', k: 'dec', d: 'This can only be used if pendingAboveTimeInForce is GTC.' }, { f: '--pending-above-tif <tif>', n: 'pendingAboveTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'pending above time in force' }, { f: '--pending-below-type <type>', k: 'enum', c: ['LIMIT_MAKER', 'STOP_LOSS', 'STOP_LOSS_LIMIT'], d: 'pending below type' }, { f: '--pending-below-client-id <id>', n: 'pendingBelowClientOrderId', d: 'Arbitrary unique ID among open orders for the pending below order. Automatically generated if not sent.' }, { f: '--pending-below-price <price>', k: 'dec', d: 'pending below price' }, { f: '--pending-below-trigger-price <price>', n: 'pendingBelowStopPrice', k: 'dec', d: 'pending below stop price' }, { f: '--pending-below-trailing-delta <delta>', k: 'dec', d: 'pending below trailing delta' }, { f: '--pending-below-iceberg-qty <qty>', k: 'dec', d: 'This can only be used if pendingBelowTimeInForce is GTC.' }, { f: '--pending-below-tif <tif>', n: 'pendingBelowTimeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK'], d: 'pending below time in force' }],
    endpoint: 'POST /sapi/v1/margin/order/otoco',
    action: 'margin.orderlist.otoco',
    check: checkMarginOtoco,
    run: (p) => client().newOtoco(p as never),
  });
  writeIso(g_account, {
    name: 'manual-liquidation',
    desc: 'Margin Manual Liquidation (POST /sapi/v1/margin/manual-liquidation)',
    opts: [{ f: '-t, --type <type>', k: 'enum', c: ['MARGIN', 'ISOLATED'], req: true, d: 'type' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'When type selects ISOLATED, symbol must be filled in' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/manual-liquidation',
    action: 'margin.account.manual-liquidation',
    check: (p) => { if (p.type === 'ISOLATED') need(p, 'symbol'); },
    run: (p) => client().manualLiquidation(p as never),
  });
  readIso(g_order, {
    name: 'rate-limit',
    desc: 'Query Current Margin Order Count Usage (GET /sapi/v1/margin/rateLimit/order)',
    opts: [{ f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().orderRateLimit(p as never),
  });
  readIso(g_loan, {
    name: 'liquidation-loan',
    desc: 'Query Liquidation Loan (GET /sapi/v1/margin/liquidation-loan)',
    opts: [O.recv],
    run: (p) => client().liquidationLoan(p as never),
  });
  readIso(g_loan, {
    name: 'liquidation-repay-history',
    desc: 'Query Liquidation Loan Repay History (GET /sapi/v1/margin/liquidation-loan/repay-history)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', d: 'Start time in Unix timestamp (milliseconds). Defaults to 7 days ago if not specified' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End time in Unix timestamp (milliseconds). Defaults to now if not specified' }, { f: '--current <n>', k: 'int', d: 'Current page number, default 1' }, { f: '--size <n>', k: 'int', d: 'Page size, default 50' }, O.recv],
    run: (p) => client().liquidationLoanRepayHistory(p as never),
  });
  readIso(g_orderlist, {
    name: 'all',
    desc: 'Query Margin Account\'s all OCO (GET /sapi/v1/margin/allOrderList)',
    opts: [{ f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--from-id <id>', k: 'int', d: 'start from this id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--limit <n>', k: 'int', d: 'max rows' }, O.recv],
    run: (p) => client().allOrderLists(p as never),
  });
  readIso(g_order, {
    name: 'all',
    desc: 'Query Margin Account\'s All Orders (GET /sapi/v1/margin/allOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--limit <n>', k: 'int', d: 'max rows' }, O.recv],
    run: (p) => client().allOrders(p as never),
  });
  readIso(g_orderlist, {
    name: 'get',
    desc: 'Query Margin Account\'s OCO (GET /sapi/v1/margin/orderList)',
    opts: [{ f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, { f: '--order-list-id <id>', k: 'int', d: 'order list id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderListId', 'origClientOrderId'),
    run: (p) => client().getOrderList(p as never),
  });
  readIso(g_orderlist, {
    name: 'open',
    desc: 'Query Margin Account\'s Open OCO (GET /sapi/v1/margin/openOrderList)',
    opts: [{ f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().openOrderLists(p as never),
  });
  readIso(g_order, {
    name: 'open',
    desc: 'Query Margin Account\'s Open Orders (GET /sapi/v1/margin/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'isolated margin pair' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, O.recv],
    check: (p) => { if (p.isIsolated === 'TRUE') need(p, 'symbol'); },
    run: (p) => client().openOrders(p as never),
  });
  readIso(g_orderlist, {
    name: 'open-oto',
    desc: 'Query Margin Account\'s Open OTO/OTOCO Order Lists (GET /sapi/v1/margin/oto/openOrderList)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().openOtoOrderLists(p as never),
  });
  readIso(g_order, {
    name: 'get',
    desc: 'Query Margin Account\'s Order (GET /sapi/v1/margin/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().getOrder(p as never),
  });
  readIso(g_order, {
    name: 'trades',
    desc: 'Query Margin Account\'s Trade List (GET /sapi/v1/margin/myTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--from-id <id>', k: 'int', d: 'start from this id' }, { f: '--limit <n>', k: 'int', d: 'max rows' }, O.recv],
    run: (p) => client().myTrades(p as never),
  });
  readIso(g_order, {
    name: 'prevented-matches',
    desc: 'Query Prevented Matches (GET /sapi/v1/margin/myPreventedMatches)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' }, { f: '--prevented-match-id <id>', k: 'int', d: 'prevented match id' }, { f: '--order-id <id>', k: 'int', d: 'exchange order id' }, { f: '--from-prevented-match-id <id>', k: 'int', d: 'from prevented match id' }, { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' }, O.recv],
    run: (p) => client().myPreventedMatches(p as never),
  });
  readIso(g_special_key, {
    name: 'get',
    desc: 'Query Special key(Low Latency Trading) (GET /sapi/v1/margin/apiKey)',
    opts: [{ f: '--special-key <key>', n: 'apiKey', req: true, d: 'the special API key to query' }, { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().specialKey(p as never),
  });
  readIso(g_special_key, {
    name: 'list',
    desc: 'Query Special key List(Low Latency Trading) (GET /sapi/v1/margin/api-key-list)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol, e.g. BTCUSDT' }, O.recv],
    run: (p) => client().specialKeyList(p as never),
  });
  writeIso(g_loan, {
    name: 'small-liability-exchange',
    desc: 'Small Liability Exchange (POST /sapi/v1/margin/exchange-small-liability)',
    opts: [{ f: '--asset-names <names>', k: 'sym', req: true, d: 'The assets list of small liability exchange' }, O.recv],
    endpoint: 'POST /sapi/v1/margin/exchange-small-liability',
    action: 'margin.loan.small-liability-exchange',
    run: (p) => client().smallLiabilityExchange(p as never),
  });
  // ── Transfer ──
  readIso(g_transfer, {
    name: 'history',
    desc: 'Get Cross Margin Transfer History (GET /sapi/v1/margin/transfer)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', d: 'asset, e.g. USDT' }, { f: '-t, --type <type>', k: 'enum', c: ['ROLL_IN', 'ROLL_OUT'], d: 'type' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' }, { f: '--current <n>', k: 'int', d: 'page number (current)' }, { f: '--size <n>', k: 'int', d: 'rows per page' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, O.recv],
    run: (p) => client().transferHistory(p as never),
  });
  readIso(g_transfer, {
    name: 'max-transferable',
    desc: 'Query Max Transfer-Out Amount (GET /sapi/v1/margin/maxTransferable)',
    opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, { f: '--isolated-symbol <symbol>', k: 'sym', d: 'isolated margin symbol' }, O.recv],
    run: (p) => client().maxTransferable(p as never),
  });
  // ── User data stream ──
  writeIso(g_listen_key, {
    name: 'close-v1',
    desc: 'Close User Data Stream (DELETE /sapi/v1/margin/listen-key)',
    endpoint: 'DELETE /sapi/v1/margin/listen-key',
    action: 'margin.listen-key.close-v1',
    run: () => client('key').closeListenKeyV1(),
  });
  writeIso(g_listen_key, {
    name: 'close',
    desc: 'Close User Data Stream V2 (DELETE /sapi/v2/margin/listen-key)',
    endpoint: 'DELETE /sapi/v2/margin/listen-key',
    action: 'margin.listen-key.close',
    run: () => client('key').closeListenKey(),
  });
  writeIso(g_listen_key, {
    name: 'keepalive-v1',
    desc: 'Keepalive User Data Stream (PUT /sapi/v1/margin/listen-key)',
    opts: [{ f: '--listen-key <key>', req: true, d: 'listen key' }],
    endpoint: 'PUT /sapi/v1/margin/listen-key',
    action: 'margin.listen-key.keepalive-v1',
    run: (p) => client('key').keepaliveListenKeyV1(p as never),
  });
  writeIso(g_listen_key, {
    name: 'keepalive',
    desc: 'Keepalive User Data Stream V2 (PUT /sapi/v2/margin/listen-key)',
    endpoint: 'PUT /sapi/v2/margin/listen-key',
    action: 'margin.listen-key.keepalive',
    run: () => client('key').keepaliveListenKey(),
  });
  writeIso(g_listen_key, {
    name: 'create-v1',
    desc: 'Start User Data Stream (POST /sapi/v1/margin/listen-key)',
    endpoint: 'POST /sapi/v1/margin/listen-key',
    action: 'margin.listen-key.create-v1',
    run: () => client('key').createListenKeyV1(),
  });
  writeIso(g_listen_key, {
    name: 'create',
    desc: 'Start User Data Stream V2 (POST /sapi/v2/margin/listen-key)',
    endpoint: 'POST /sapi/v2/margin/listen-key',
    action: 'margin.listen-key.create',
    run: () => client('key').createListenKey(),
  });

  // ── listenToken (Listen Token User Data Stream page) ──
  pwrite(g_listen_key, {
    name: 'token',
    desc: 'Create a listenToken for the WebSocket API user data stream (POST /sapi/v1/userListenToken)',
    opts: [
      { f: '-s, --symbol <symbol>', k: 'sym', d: 'isolated margin symbol (required with --isolated)' },
      { f: '--isolated', n: 'isIsolated', k: 'flag', d: 'isolated margin (default cross)' },
      { f: '--validity <ms>', k: 'int', d: 'validity in ms (default and max 24 h)' },
      O.recv,
    ],
    // this endpoint takes a BOOLEAN isIsolated (true/false), not "TRUE"/"FALSE"
    check: (p) => {
      if (p.isIsolated === 'true') need(p, 'symbol');
    },
    endpoint: 'POST /sapi/v1/userListenToken',
    action: 'margin.listen-key.token',
    run: (p) => client().createListenToken(p as never),
  });

  // ── stream ──
  const s = g.command('stream').description('Margin user data streams (NDJSON)');
  s.command('user')
    .description('Margin user data stream: v2 listenKey on wss://fstream.binance.com/private (cross + isolated), kept alive every 30 min')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts) => {
        loadSettings();
        const c = client('key');
        const { listenKey } = (await c.createListenKey()) as { listenKey: string };
        const keepalive = setInterval(() => c.keepaliveListenKey().catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        await runNdjson((emit, fail) => [openBinanceStream(marginUserStreamUrl(listenKey), { onMessage: emit, onError: fail })], opts, () => clearInterval(keepalive));
      }),
    );
  s.command('risk')
    .description('Legacy risk data stream (v1 listenKey, cross margin: margin call / liability events) on wss://margin-stream.binance.com')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts) => {
        const c = client('key');
        const { listenKey } = (await c.createListenKeyV1()) as { listenKey: string };
        const keepalive = setInterval(() => c.keepaliveListenKeyV1({ listenKey }).catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        await runNdjson((emit, fail) => [openBinanceStream(marginRiskStreamUrl(listenKey), { onMessage: emit, onError: fail })], opts, () => clearInterval(keepalive));
      }),
    );
  s.command('token')
    .description('Legacy listenToken stream: POST /sapi/v1/userListenToken, then userDataStream.subscribe.listenToken on the spot WebSocket API')
    .option('-s, --symbol <symbol>', 'isolated margin symbol (with --isolated)')
    .option('--isolated', 'isolated margin account')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts & { symbol?: string; isolated?: boolean }) => {
        if (opts.isolated && !opts.symbol) throw new ActionableError('--isolated needs --symbol');
        const res = (await client().createListenToken({ symbol: opts.symbol?.toUpperCase(), isIsolated: opts.isolated ? true : undefined })) as { token: string; expirationTime: number };
        console.error(`listenToken expires at ${new Date(res.expirationTime).toISOString()}`);
        const request = buildMarginListenTokenSubscribe(res.token);
        const url = client('none').hosts.spotWsApi;
        await runNdjson(
          (emit, fail) => [
            openBinanceStream(
              url,
              {
                onMessage: (msg) => {
                  const m = msg as { id?: string; status?: number; error?: { code?: number; msg?: string }; event?: unknown; subscriptionId?: number };
                  if (m && m.event !== undefined) return emit({ subscriptionId: m.subscriptionId ?? 0, event: m.event });
                  if (m && m.id === request.id && m.status !== 200) fail(new Error(`[binance ws-api] ${m.error?.code ?? m.status}: ${m.error?.msg ?? 'subscription failed'}`));
                },
                onError: fail,
              },
              request,
            ),
          ],
          opts,
        );
      }),
    );
}
