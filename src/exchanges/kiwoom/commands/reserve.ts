import type { Command } from 'commander';
import { oneOf, parseDecimal, writeCommand } from '../../../core/cli';
import { buildReserveCancel, buildReserveModifyEnd, buildReserveModifyPrice, buildReserveOrder, todayKst } from '../builders';
import { RESERVE_KINDS, RESERVE_ORDER_TYPES } from '../constants';
import { submit } from './order';
import { choice, kaction, parseYmd, trCommand } from './shared';

const KIND_HELP = `${Object.keys(RESERVE_KINDS).join(' | ')} (or ${Object.values(RESERVE_KINDS).join('/')})`;
const TYPE_HELP = `${Object.keys(RESERVE_ORDER_TYPES).join(' | ')} (or ${Object.values(RESERVE_ORDER_TYPES).join('/')})`;
const VENUE = { krx: 'KRX', nxt: 'NXT' };

/**
 * 예약주문 (kt03311-kt03321): orders registered between 16:00 and 07:30 the next business day and sent to the
 * exchange on the order date; period reservations (기간예약) resubmit daily for up to 30 calendar days.
 */
export function registerReserveCommands(root: Command): void {
  const reserve = root.command('reserve').description('Reservation orders: register, modify, cancel, list (예약주문)');

  for (const side of ['buy', 'sell'] as const) {
    const cmd = writeCommand(reserve, side, `Reserve a ${side} order [${side === 'buy' ? 'kt03311, credit kt03315' : 'kt03312, credit kt03316'}]`)
      .requiredOption('-s, --symbol <symbol>', 'stock code, e.g. 005930')
      .requiredOption('-q, --qty <shares>', 'quantity (whole shares)', (v) => parseDecimal(v, 'qty'))
      .option('-p, --price <won>', 'limit price in KRW (omit for market)', (v) => parseDecimal(v, 'price'))
      .option('-t, --type <type>', `${TYPE_HELP}; default limit with --price, else market`)
      .option('--kind <kind>', `${KIND_HELP}; default once`)
      .option('--start <yyyymmdd>', 'period reservations: first order date', parseYmd('start'))
      .option('--end <yyyymmdd>', 'period reservations: last order date (≤ 30 days after --start)', parseYmd('end'))
      .option('--exchange <venue>', 'KRX (default) | NXT')
      .option('--credit', '신용/대출 reservation')
      .option(
        '--credit-deal <code>',
        side === 'buy' ? 'credit buy: 03 자기융자매수 (default) | 77 대주상환' : 'credit sell: 33 자기융자상환 (default) | 88 대출매도상환',
        oneOf(side === 'buy' ? (['03', '77'] as const) : (['33', '88'] as const), 'credit-deal'),
      )
      .option('--loan-date <yyyymmdd>', side === 'buy' ? 'loan date (77 대주상환 only)' : 'loan date (required for credit sells)', parseYmd('loan-date'));
    cmd.action(
      kaction(async (opts) => {
        const req = buildReserveOrder({
          side,
          symbol: opts.symbol,
          qty: opts.qty,
          price: opts.price,
          type: opts.type,
          kind: opts.kind,
          start: opts.start,
          end: opts.end,
          exchange: opts.exchange,
          credit: opts.credit,
          creditDealType: opts.creditDeal,
          loanDate: opts.loanDate,
        });
        return submit(opts, `reserve.${side}${opts.credit ? '.credit' : ''}`, req, `rsrv_ord_tp ${req.params.rsrv_ord_tp}, trde_tp ${req.params.trde_tp}`);
      }),
    );
  }

  writeCommand(reserve, 'cancel', 'Cancel a reservation [kt03313]')
    .requiredOption('--registered <yyyymmdd>', 'registration date (rgst_dt from `reserve list`)', parseYmd('registered'))
    .requiredOption('--seq <n>', 'registration sequence (rgst_seq)')
    .option('--order-date <yyyymmdd>', 'order (send) date, ord_dt (default: the registration date)', parseYmd('order-date'))
    .option('--kind <kind>', `${KIND_HELP}; default once`)
    .action(
      kaction(async (opts) =>
        submit(opts, 'reserve.cancel', buildReserveCancel({ registeredDate: opts.registered, seq: opts.seq, kind: opts.kind ?? 'once', orderDate: opts.orderDate ?? opts.registered })),
      ),
    );

  writeCommand(reserve, 'modify-price', 'Change the price of a limit/conditional reservation [kt03320]')
    .requiredOption('--registered <yyyymmdd>', 'registration date (rgst_dt)', parseYmd('registered'))
    .requiredOption('--seq <n>', 'registration sequence (rgst_seq)')
    .requiredOption('-s, --symbol <symbol>', 'stock code of the reservation')
    .requiredOption('-p, --price <won>', 'new price in KRW', (v) => parseDecimal(v, 'price'))
    .option('-t, --type <type>', 'original type: limit (default) | conditional')
    .option('--kind <kind>', `original ${KIND_HELP}; default once`)
    .option('--exchange <venue>', 'original venue: KRX (default) | NXT')
    .action(
      kaction(async (opts) =>
        submit(
          opts,
          'reserve.modify-price',
          buildReserveModifyPrice({ registeredDate: opts.registered, seq: opts.seq, symbol: opts.symbol, price: opts.price, type: opts.type, kind: opts.kind ?? 'once', exchange: opts.exchange }),
        ),
      ),
    );

  writeCommand(reserve, 'modify-end', 'Move the end date of a period reservation [kt03321]')
    .requiredOption('--registered <yyyymmdd>', 'registration date (rgst_dt)', parseYmd('registered'))
    .requiredOption('--seq <n>', 'registration sequence (rgst_seq)')
    .requiredOption('-s, --symbol <symbol>', 'stock code of the reservation')
    .requiredOption('--start <yyyymmdd>', 'original start date (cannot change)', parseYmd('start'))
    .requiredOption('--end <yyyymmdd>', 'new end date (≤ 30 days after --start)', parseYmd('end'))
    .option('--kind <kind>', 'original kind: period-remaining (default) | period-fixed')
    .option('--exchange <venue>', 'original venue: KRX (default) | NXT')
    .action(
      kaction(async (opts) =>
        submit(
          opts,
          'reserve.modify-end',
          buildReserveModifyEnd({ registeredDate: opts.registered, seq: opts.seq, symbol: opts.symbol, start: opts.start, end: opts.end, kind: opts.kind ?? 'period-remaining', exchange: opts.exchange }),
        ),
      ),
    );

  trCommand(reserve, {
    apiId: 'kt03318',
    usage: 'list',
    description: 'Reservations (예약내역 조회)',
    options: (c) =>
      c
        .option('--by <by>', 'send | registered (기준일구분)', choice({ send: '0', registered: '1' }, 'by'), '0')
        .option('--pending', 'unprocessed only (미처리)')
        .option('--date <yyyymmdd>', 'base date', parseYmd('date'))
        .option('--kind <kind>', `all | ${KIND_HELP}`, choice({ all: '0', ...RESERVE_KINDS }, 'kind'), '0')
        .option('--exchange <ex>', 'krx | nxt', choice(VENUE, 'exchange'), 'KRX'),
    build: (_a, o) => ({ base_dt_tp: o.by, qry_tp: o.pending ? '1' : '0', base_dt: o.date, rsrv_ord_tp: o.kind, dmst_stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(reserve, {
    apiId: 'kt03317',
    usage: 'daily',
    description: 'Reservations of one order date (일자별 예약 조회)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today KST)', parseYmd('date'))
        .option('--kind <kind>', `all | ${KIND_HELP}`, choice({ all: '0', ...RESERVE_KINDS }, 'kind'), '0')
        .option('--exchange <ex>', 'krx | nxt', choice(VENUE, 'exchange'), 'KRX'),
    build: (_a, o) => ({ ord_dt: o.date ?? todayKst(), rsrv_ord_tp: o.kind, dmst_stex_tp: o.exchange }),
    paged: true,
  });
}
