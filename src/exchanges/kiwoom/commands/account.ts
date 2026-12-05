import type { Command } from 'commander';
import { parseStockSymbol, todayKst } from '../builders';
import { ACCOUNT_STEX } from '../constants';
import { choice, parseYmd, trCommand } from './shared';

const SIDE = { all: '0', sell: '1', buy: '2' };
const ORDER_VENUE = { all: '%', krx: 'KRX', nxt: 'NXT', sor: 'SOR' };
const BALANCE_VENUE = { krx: 'KRX', nxt: 'NXT' };
const sym = (s?: string) => (s ? parseStockSymbol(s).code : undefined);

/** 국내주식 > 계좌. All of these need credentials; the token's account is implied. */
export function registerAccountCommands(root: Command): void {
  const account = root.command('account').description('Balances, holdings, orders, fills and P&L (계좌)');

  trCommand(account, { apiId: 'ka00001', usage: 'list', description: 'Account number bound to the app key (계좌번호조회)', build: () => ({}) });

  trCommand(account, {
    apiId: 'kt00018',
    usage: 'balance',
    description: 'Evaluation balance with every holding (계좌평가잔고내역요청)',
    options: (c) =>
      c
        .option('--exchange <ex>', 'krx | nxt', choice(BALANCE_VENUE, 'exchange'), 'KRX')
        .option('--separate', 'list each lot separately (개별) instead of summed (합산)'),
    build: (_a, o) => ({ qry_tp: o.separate ? '2' : '1', dmst_stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00004',
    usage: 'evaluation',
    description: 'Account evaluation summary with holdings (계좌평가현황요청)',
    options: (c) =>
      c
        .option('--exchange <ex>', 'krx | nxt', choice(BALANCE_VENUE, 'exchange'), 'KRX')
        .option('--exclude-delisted', 'skip delisted stocks'),
    build: (_a, o) => ({ qry_tp: o.excludeDelisted ? '1' : '0', dmst_stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00001',
    usage: 'deposit',
    description: 'Cash, orderable and withdrawable amounts (예수금상세현황요청)',
    options: (c) => c.option('--estimate', 'estimated (추정조회) instead of regular (일반조회)'),
    build: (_a, o) => ({ qry_tp: o.estimate ? '3' : '2' }),
  });

  trCommand(account, {
    apiId: 'kt00003',
    usage: 'assets',
    description: 'Estimated deposited assets (추정자산조회요청)',
    options: (c) => c.option('--exclude-delisted', 'skip delisted stocks'),
    build: (_a, o) => ({ qry_tp: o.excludeDelisted ? '1' : '0' }),
  });

  trCommand(account, {
    apiId: 'kt00005',
    usage: 'settled',
    description: 'Filled-position balance incl. credit (체결잔고요청)',
    options: (c) => c.option('--exchange <ex>', 'krx | nxt', choice(BALANCE_VENUE, 'exchange'), 'KRX'),
    build: (_a, o) => ({ dmst_stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10075',
    usage: 'orders',
    description: 'Open (unfilled) orders (미체결요청)',
    options: (c) =>
      c
        .option('-s, --symbol <symbol>', 'one stock only')
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--exchange <ex>', 'all | krx | nxt', choice(ACCOUNT_STEX, 'exchange'), '0'),
    build: (_a, o) => ({ all_stk_tp: o.symbol ? '1' : '0', trde_tp: o.side, stk_cd: sym(o.symbol) ?? '', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10076',
    usage: 'fills',
    description: "Today's fills (체결요청)",
    options: (c) =>
      c
        .option('-s, --symbol <symbol>', 'one stock only')
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--order-id <ord_no>', 'only fills older than this order number')
        .option('--exchange <ex>', 'all | krx | nxt', choice(ACCOUNT_STEX, 'exchange'), '0'),
    build: (_a, o) => ({ stk_cd: sym(o.symbol) ?? '', qry_tp: o.symbol ? '1' : '0', sell_tp: o.side, ord_no: o.orderId ?? '', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00007',
    usage: 'history',
    description: 'Order/fill detail for a day (계좌별주문체결내역상세요청)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--view <view>', 'order | reverse | open | filled', choice({ order: '1', reverse: '2', open: '3', filled: '4' }, 'view'), '1')
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('-s, --symbol <symbol>', 'one stock only')
        .option('--from-order <ord_no>', 'start from this order number')
        .option('--exchange <ex>', 'all | krx | nxt | sor', choice(ORDER_VENUE, 'exchange'), '%'),
    build: (_a, o) => ({
      ord_dt: o.date ?? '',
      qry_tp: o.view,
      stk_bond_tp: '0',
      sell_tp: o.side,
      stk_cd: sym(o.symbol) ?? '',
      fr_ord_no: o.fromOrder ?? '',
      dmst_stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00009',
    usage: 'order-status',
    description: 'Order/fill status with totals (계좌별주문체결현황요청)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--filled', 'filled orders only')
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--market <m>', 'all | kospi | kosdaq | otcbb | ecn', choice({ all: '0', kospi: '1', kosdaq: '2', otcbb: '3', ecn: '4' }, 'market'), '0')
        .option('-s, --symbol <symbol>', 'one stock only')
        .option('--from-order <ord_no>', 'start from this order number')
        .option('--exchange <ex>', 'all | krx | nxt | sor', choice(ORDER_VENUE, 'exchange'), '%'),
    build: (_a, o) => ({
      ord_dt: o.date ?? '',
      stk_bond_tp: '0',
      mrkt_tp: o.market,
      sell_tp: o.side,
      qry_tp: o.filled ? '1' : '0',
      stk_cd: sym(o.symbol) ?? '',
      fr_ord_no: o.fromOrder ?? '',
      dmst_stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10074',
    usage: 'pnl',
    description: 'Realized P&L per day (일자별실현손익요청)',
    options: (c) =>
      c.requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start')).option('--end <yyyymmdd>', 'end date (default today)', parseYmd('end')),
    build: (_a, o) => ({ strt_dt: o.start, end_dt: o.end ?? todayKst() }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10073',
    usage: 'pnl-by-stock',
    description: 'Realized P&L per day and stock over a period (일자별종목별실현손익요청_기간)',
    options: (c) =>
      c
        .option('-s, --symbol <symbol>', 'one stock only')
        .requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'end date (default today)', parseYmd('end')),
    build: (_a, o) => ({ stk_cd: sym(o.symbol) ?? '', strt_dt: o.start, end_dt: o.end ?? todayKst() }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10077',
    usage: 'pnl-today <symbol>',
    description: "Today's realized P&L detail for a stock (당일실현손익상세요청)",
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10085',
    usage: 'returns',
    description: 'Return per holding (계좌수익률요청)',
    options: (c) => c.option('--exchange <ex>', 'all | krx | nxt', choice(ACCOUNT_STEX, 'exchange'), '0'),
    build: (_a, o) => ({ stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10170',
    usage: 'journal',
    description: "Trading journal (당일매매일지요청; last 2 months)",
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'base date (default today)', parseYmd('date'))
        .option('--odd-lot <mode>', 'same-day | all-sells', choice({ 'same-day': '1', 'all-sells': '2' }, 'odd-lot'), '1')
        .option('--cash-credit <mode>', 'all | cash | credit', choice({ all: '0', cash: '1', credit: '2' }, 'cash-credit'), '0'),
    build: (_a, o) => ({ base_dt: o.date ?? '', ottks_tp: o.oddLot, ch_crd_tp: o.cashCredit }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00011',
    usage: 'orderable <symbol>',
    description: 'Orderable quantity by margin rate (증거금율별주문가능수량조회요청)',
    options: (c) => c.option('-p, --price <won>', 'buy price (default: current price)'),
    build: ([s], o) => ({ stk_cd: parseStockSymbol(s).code, uv: o.price }),
  });

  trCommand(account, {
    apiId: 'kt00012',
    usage: 'orderable-credit <symbol>',
    description: 'Orderable quantity by credit guarantee rate (신용보증금율별주문가능수량조회요청)',
    options: (c) => c.option('-p, --price <won>', 'buy price'),
    build: ([s], o) => ({ stk_cd: parseStockSymbol(s).code, uv: o.price }),
  });

  trCommand(account, {
    apiId: 'kt00010',
    usage: 'withdrawable <symbol>',
    description: 'Orderable / withdrawable amount for a trade (주문인출가능금액요청)',
    options: (c) =>
      c
        .requiredOption('--side <side>', 'buy | sell', choice({ sell: '1', buy: '2' }, 'side'))
        .requiredOption('-p, --price <won>', 'price')
        .option('-q, --qty <n>', 'quantity')
        .option('--amount <won>', 'deposit/withdraw amount (입출금액)')
        .option('--expected-price <won>', 'expected buy price'),
    build: ([s], o) => ({ io_amt: o.amount, stk_cd: parseStockSymbol(s).code, trde_tp: o.side, trde_qty: o.qty, uv: o.price, exp_buy_unp: o.expectedPrice }),
  });

  trCommand(account, { apiId: 'kt00013', usage: 'margin', description: 'Margin detail (증거금세부내역조회요청)', build: () => ({}) });
  trCommand(account, { apiId: 'kt00017', usage: 'today', description: "Today's account status (계좌별당일현황요청)", build: () => ({}) });

  trCommand(account, {
    apiId: 'kt00008',
    usage: 'settlement',
    description: 'Next-day settlement schedule (계좌별익일결제예정내역요청)',
    options: (c) => c.option('--from <seq>', 'start settlement number'),
    build: (_a, o) => ({ strt_dcd_seq: o.from }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00015',
    usage: 'transactions',
    description: 'Consolidated transaction history (위탁종합거래내역요청)',
    options: (c) =>
      c
        .requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'end date (default today)', parseYmd('end'))
        .option('--type <tp>', 'tp code: 0 all, 1 cash in/out, 2 securities in/out, 3 trades, 4 buys, 5 sells, 6 deposits, 7 withdrawals, F FX …', '0')
        .option('--product <p>', 'all | domestic | fund | overseas | financial', choice({ all: '0', domestic: '1', fund: '2', overseas: '3', financial: '4' }, 'product'), '0')
        .option('-s, --symbol <symbol>', 'one stock only')
        .option('--currency <code>', 'currency code, e.g. USD')
        .option('--exchange <ex>', 'all | krx | nxt', choice({ all: '%', krx: 'KRX', nxt: 'NXT' }, 'exchange'), '%')
        .option('--newest-first', 'most recent first'),
    build: (_a, o) => ({
      strt_dt: o.start,
      end_dt: o.end ?? todayKst(),
      tp: o.type,
      stk_cd: sym(o.symbol),
      crnc_cd: o.currency,
      gds_tp: o.product,
      dmst_stex_tp: o.exchange,
      qry_sort_tp: o.newestFirst ? '1' : '2',
    }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'kt00016',
    usage: 'daily-returns',
    description: 'Daily account return detail (일별계좌수익률상세현황요청)',
    options: (c) => c.requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start')).option('--end <yyyymmdd>', 'end date (default today)', parseYmd('end')),
    build: (_a, o) => ({ fr_dt: o.start, to_dt: o.end ?? todayKst() }),
  });

  trCommand(account, {
    apiId: 'kt00002',
    usage: 'daily-assets',
    description: 'Estimated deposited assets per day (일별추정예탁자산현황요청)',
    options: (c) => c.requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start')).option('--end <yyyymmdd>', 'end date (default today)', parseYmd('end')),
    build: (_a, o) => ({ start_dt: o.start, end_dt: o.end ?? todayKst() }),
    paged: true,
  });

  trCommand(account, {
    apiId: 'ka10088',
    usage: 'split-order <orderId>',
    description: 'Detail of an unfilled split order (미체결 분할주문 상세)',
    build: ([id]) => ({ ord_no: id }),
    paged: true,
  });

  // ── 관심종목 ──
  trCommand(account, { apiId: 'ka01300', usage: 'watchlists', description: 'Watchlist groups (관심종목 그룹 리스트 조회)', build: () => ({}) });
  trCommand(account, {
    apiId: 'ka01301',
    usage: 'watchlist <groupId>',
    description: 'Stocks in a watchlist group (관심종목 그룹 상세 조회)',
    build: ([g]) => ({ arn_grp_id: g }),
  });
}
