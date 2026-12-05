import type { Command } from 'commander';
import { parseDecimal, writeCommand } from '../../../core/cli';
import { buildFractionalBuy, buildFractionalCancel, buildFractionalSell, parseStockSymbol, todayKst } from '../builders';
import { submit } from './order';
import { choice, kaction, parseYmd, trCommand } from './shared';

const SIDE = { all: '%', sell: '1', buy: '2' };
const sym = (s?: string) => (s ? parseStockSymbol(s).code : undefined);

/**
 * 소수점 (fractional shares, kt14401-kt14641). Needs the 소수점 service enabled on the account. Orders are pooled and
 * executed four times a day (10:00, 11:00, 13:00, 15:00) as market (FOK) orders; buys are KRW amounts in
 * 1,000-won steps, sells are quantities in 0.001-share steps.
 */
export function registerFracCommands(root: Command): void {
  const frac = root.command('frac').description('Fractional shares: eligibility, orders, fills, balance (소수점)');

  trCommand(frac, {
    apiId: 'ka14640',
    usage: 'stocks',
    description: 'Stocks tradable in fractions (소수점 가능종목 전체조회)',
    options: (c) => c.option('--market <m>', 'all | kospi | kosdaq', choice({ all: '%', kospi: '1', kosdaq: '0' }, 'market'), '%'),
    build: (_a, o) => ({ mrkt_tp: o.market }),
    paged: true,
  });
  trCommand(frac, { apiId: 'kt14641', usage: 'check <symbol>', description: 'Whether a stock can be traded in fractions (소수점 가능여부 조회)', build: ([s]) => ({ stk_cd: sym(s) }) });
  trCommand(frac, {
    apiId: 'kt14406',
    usage: 'orderable <symbol>',
    description: 'Orderable amount (buy) / quantity (sell) (소수점 주문가능금액 조회)',
    options: (c) => c.option('--side <side>', 'buy | sell', choice({ sell: '1', buy: '2' }, 'side'), '2'),
    build: ([s], o) => ({ slby_tp: o.side, stk_cd: sym(s) }),
  });
  trCommand(frac, {
    apiId: 'kt14407',
    usage: 'balance',
    description: 'Fractional holdings (소수점 잔고조회)',
    options: (c) => c.option('--exclude-delisted', 'skip delisted stocks'),
    build: (_a, o) => ({ qry_tp: o.excludeDelisted ? '1' : '0' }),
    paged: true,
  });
  trCommand(frac, {
    apiId: 'kt14405',
    usage: 'orders',
    description: 'Pending fractional orders (소수점 미체결내역 조회)',
    options: (c) => c.option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '%').option('-s, --symbol <symbol>', 'one stock only'),
    build: (_a, o) => ({ slby_tp: o.side, stk_cd: sym(o.symbol) ?? '' }),
    paged: true,
  });
  trCommand(frac, {
    apiId: 'kt14404',
    usage: 'fills',
    description: 'Fractional fills and allocations (소수점 체결배분내역 조회)',
    options: (c) =>
      c
        .requiredOption('--start <yyyymmdd>', 'first fill date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'last fill date (default today KST)', parseYmd('end'))
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '%')
        .option('--cancelled <c>', 'all | yes | no', choice({ all: '%', yes: 'Y', no: 'N' }, 'cancelled'), '%')
        .option('--market <m>', 'all | kospi | kosdaq', choice({ all: '%', kospi: '1', kosdaq: '0' }, 'market'), '%')
        .option('--filled', 'filled only')
        .option('-s, --symbol <symbol>', 'one stock only'),
    build: (_a, o) => ({
      fr_ord_dt: o.start,
      to_ord_dt: o.end ?? todayKst(),
      slby_tp: o.side,
      cncl_yn: o.cancelled,
      mrkt_deal_tp: o.market,
      stk_cd: sym(o.symbol) ?? '',
      cntr_yn: o.filled ? 'Y' : '%',
      dcpn_proc_tp: '%',
    }),
    paged: true,
  });
  trCommand(frac, {
    apiId: 'kt14430',
    usage: 'conversions',
    description: 'Fraction → whole-share conversions (소수점 온주전환 내역 조회)',
    options: (c) =>
      c
        .requiredOption('--start <yyyymmdd>', 'from date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'to date (default today KST)', parseYmd('end'))
        .option('--status <s>', 'all | waiting | done | cancelled', choice({ all: '%', waiting: '0', done: '1', cancelled: '2' }, 'status'), '%'),
    build: (_a, o) => ({ qry_fr_dt: o.start, qry_to_dt: o.end ?? todayKst(), stat_tp: o.status }),
    paged: true,
  });

  writeCommand(frac, 'buy', 'Buy a fractional amount, executed at the next pooled run [kt14401]')
    .requiredOption('-s, --symbol <symbol>', 'stock code, e.g. 005930')
    .requiredOption('--amount <won>', 'KRW amount, 1,000-won steps (min 1000)', (v) => parseDecimal(v, 'amount'))
    .action(kaction(async (opts) => submit(opts, 'frac.buy', buildFractionalBuy({ symbol: opts.symbol, amount: opts.amount }), 'pooled market (FOK) execution at 10/11/13/15h')));

  writeCommand(frac, 'sell', 'Sell a fractional quantity, executed at the next pooled run [kt14402]')
    .requiredOption('-s, --symbol <symbol>', 'stock code, e.g. 005930')
    .requiredOption('-q, --qty <shares>', 'quantity in 0.001-share steps (min 0.001)', (v) => parseDecimal(v, 'qty'))
    .action(kaction(async (opts) => submit(opts, 'frac.sell', buildFractionalSell({ symbol: opts.symbol, qty: opts.qty }), 'pooled market (FOK) execution at 10/11/13/15h')));

  writeCommand(frac, 'cancel', 'Cancel a pending fractional order [kt14403]')
    .requiredOption('-s, --symbol <symbol>', 'stock code of the order')
    .requiredOption('--request-no <n>', 'ord_rqst_no from the order reply or `frac orders`')
    .requiredOption('--execution-date <yyyymmdd>', 'ord_exct_dt from the order reply or `frac orders`', parseYmd('execution-date'))
    .action(
      kaction(async (opts) => submit(opts, 'frac.cancel', buildFractionalCancel({ symbol: opts.symbol, requestNo: opts.requestNo, executionDate: opts.executionDate }))),
    );
}
