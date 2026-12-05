import type { Command } from 'commander';
import { confirmWrite, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { buildUsCancel, buildUsModify, buildUsOrder, buildUsReserveCancel, buildUsReserveOrder, decimalPrice, normalizeUsExchange, parseCandleInterval, usSymbol } from '../builders';
import type { KiwoomClient } from '../client';
import { RESERVE_KINDS, US_ORDER_STYLE_CODES, US_ORDER_TYPES } from '../constants';
import { renderCandles } from './market';
import { preview, submit } from './order';
import { choice, client, envNote, ID, kaction, parsePositive, parseYmd, trCommand } from './shared';

const SIDE = { all: '0', sell: '1', buy: '2' };
const FX_DIRECTION = { 'krw-usd': '1', 'usd-krw': '2' };
const exOpt = (c: Command) => c.option('--exchange <ex>', 'ND (NASDAQ) | NY (NYSE) | NA (AMEX); looked up via usa10098 when omitted');
const ex = async (sym: string, o: { exchange?: string }, c: KiwoomClient) => (o.exchange ? normalizeUsExchange(o.exchange) : c.resolveUsExchange(sym));

/** 미국주식: quotes, charts, account, orders and FX. Prices are USD decimal strings. */
export function registerUsCommands(root: Command): void {
  const us = root.command('us').description('US stocks: quotes, candles, balance, orders, FX (미국주식)');

  trCommand(us, {
    apiId: 'usa20100',
    usage: 'quote <symbol>',
    description: 'Price, OHLC, 52-week range, market cap (미국주식 현재가 종목정보)',
    options: exOpt,
    build: async ([s], o, c) => ({ stex_tp: await ex(s, o, c), stk_cd: usSymbol(s) }),
  });
  trCommand(us, {
    apiId: 'usa20101',
    usage: 'orderbook <symbol>',
    description: '10-level order book (미국주식 현재가 10호가)',
    options: exOpt,
    build: async ([s], o, c) => ({ stex_tp: await ex(s, o, c), stk_cd: usSymbol(s) }),
  });
  trCommand(us, {
    apiId: 'usa20150',
    usage: 'trades <symbol>',
    description: 'Recent trades (미국주식 상세 체결내역)',
    options: exOpt,
    build: async ([s], o, c) => ({ stex_tp: await ex(s, o, c), stk_cd: usSymbol(s) }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'usa20590',
    usage: 'daily <symbol>',
    description: 'Daily prices (미국주식 일별주가)',
    options: (c) => exOpt(c).option('--date <yyyymmdd>', 'rows before this date', parseYmd('date')),
    build: async ([s], o, c) => ({ stex_tp: await ex(s, o, c), stk_cd: usSymbol(s), base_dt: o.date }),
    paged: true,
  });

  readCommand(us, 'candles <symbol>', 'US candles, newest first; pages until --count [usa06010-usa06016]')
    .option('-i, --interval <interval>', 'ticks Nt · minutes Nm · 1d · 1w · 1M · 1y · 1Q', '1d')
    .option('--count <n>', 'number of candles (pages as needed)', parsePositive('count'))
    .option('--date <yyyymmdd>', 'start date (strt_dt)', parseYmd('date'))
    .option('--exchange <ex>', 'ND | NY | NA (looked up when omitted)')
    .option('--unadjusted', 'raw prices (수정주가 미적용)')
    .option('--krw', 'convert to KRW (환율적용)')
    .option('--normalize', 'print {time, open, high, low, close, volume} oldest first')
    .option('--next-key <key>', 'continue from a previous call')
    .option('--max-pages <n>', 'page cap (default 1000)', parsePositive('max-pages'))
    .action(
      kaction(async (symbol: string, opts) => {
        parseCandleInterval(opts.interval);
        const res = await client().getUsCandles({
          symbol,
          exchange: opts.exchange,
          interval: opts.interval,
          count: opts.count,
          startDate: opts.date,
          adjusted: !opts.unadjusted,
          krw: opts.krw,
          nextKey: opts.nextKey,
          maxPages: opts.maxPages,
        });
        return renderCandles(res, opts);
      }),
    );

  trCommand(us, {
    apiId: 'usa10099',
    usage: 'stocks',
    description: 'US stock list (미국주식 종목리스트)',
    options: (c) => c.option('--exchange <ex>', 'all | ND | NY | NA', (v) => (v.toLowerCase() === 'all' ? '%' : normalizeUsExchange(v)), '%'),
    build: (_a, o) => ({ stex_tp: o.exchange }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'usa10100',
    usage: 'info <symbol>',
    description: 'US stock info (미국주식 종목 조회)',
    options: (c) => c.option('--exchange <ex>', 'ND | NY | NA'),
    build: ([s], o) => ({ stex_tp: o.exchange ? normalizeUsExchange(o.exchange) : undefined, stk_cd: usSymbol(s) }),
  });
  trCommand(us, {
    apiId: 'usa10098',
    usage: 'exchange <symbol>',
    description: 'Which exchange lists a ticker (미국주식 거래소구분 조회)',
    build: ([s]) => ({ stk_cd: usSymbol(s) }),
  });

  // ── account ──
  trCommand(us, {
    apiId: 'ust21070',
    usage: 'balance',
    description: 'US holdings (미국주식 원장잔고확인)',
    options: (c) => c.option('--exchange <ex>', 'ND | NY | NA').option('-s, --symbol <symbol>', 'one ticker'),
    build: (_a, o) => ({ stex_tp: o.exchange ? normalizeUsExchange(o.exchange) : undefined, stk_cd: o.symbol ? usSymbol(o.symbol) : undefined }),
    paged: true,
  });
  trCommand(us, { apiId: 'ust21160', usage: 'deposit', description: 'USD deposit detail (미국주식 예수금 상세)', build: () => ({}) });
  trCommand(us, { apiId: 'ust21110', usage: 'cash', description: 'Overseas deposits by currency (해외주식 예수금)', build: () => ({}), paged: true });
  trCommand(us, {
    apiId: 'ust21050',
    usage: 'orders',
    description: 'Open US orders (미국주식 원장 미체결)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--exchange <ex>', 'ND | NY | NA')
        .option('-s, --symbol <symbol>', 'one ticker'),
    build: (_a, o) => ({ ord_dt: o.date, slby_tp: o.side, stex_tp: o.exchange ? normalizeUsExchange(o.exchange) : undefined, stk_cd: o.symbol ? usSymbol(o.symbol) : undefined }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'ust21510',
    usage: 'fills',
    description: "Today's US orders and fills (미국주식 당일 주문체결 확인)",
    options: (c) =>
      c
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--exchange <ex>', 'ND | NY | NA (with --symbol)')
        .option('-s, --symbol <symbol>', 'one ticker'),
    build: (_a, o) => ({ slby_tp: o.side, stex_tp: o.exchange ? normalizeUsExchange(o.exchange) : undefined, stk_cd: o.symbol ? usSymbol(o.symbol) : undefined }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'ust21150',
    usage: 'history',
    description: 'US orders and fills of a day (미국주식 일별 주문체결내역)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--view <view>', 'order | reverse | open | open-reverse | filled | filled-reverse', choice({ order: '1', reverse: '2', open: '3', 'open-reverse': '4', filled: '5', 'filled-reverse': '6' }, 'view'), '1')
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('-s, --symbol <symbol>', 'one ticker'),
    build: (_a, o) => ({ ord_dt: o.date, query_tp: o.view, slby_tp: o.side, stk_cd: o.symbol ? usSymbol(o.symbol) : undefined }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'ust21530',
    usage: 'pnl',
    description: 'US realized P&L (미국주식 실현손익)',
    options: (c) =>
      c
        .option('--start <yyyymmdd>', 'start date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'end date', parseYmd('end'))
        .option('--krw', 'in KRW instead of USD'),
    build: (_a, o) => ({ strt_dt: o.start, end_dt: o.end, fc_krw_tp: o.krw ? '1' : '0' }),
    paged: true,
  });
  trCommand(us, {
    apiId: 'ust31490',
    usage: 'orderable <symbol>',
    description: 'Orderable quantity at a price (미국주식 주문가능수량)',
    options: (c) => exOpt(c).requiredOption('-p, --price <usd>', 'buy price', (v) => decimalPrice(v, 'price')),
    build: async ([s], o, c) => ({ stex_tp: await ex(s, o, c), stk_cd: usSymbol(s), uv: o.price }),
  });

  // ── orders ──
  for (const side of ['buy', 'sell'] as const) {
    const cmd = writeCommand(us, side, `${side === 'buy' ? 'Buy' : 'Sell'} a US stock [${side === 'buy' ? 'ust20000' : 'ust20001'}]`)
      .requiredOption('-s, --symbol <ticker>', 'ticker, e.g. NVDA')
      .requiredOption('-q, --qty <shares>', 'whole shares', (v) => parseDecimal(v, 'qty'))
      .requiredOption('--exchange <ex>', 'ND (NASDAQ) | NY (NYSE) | NA (AMEX) — see `us exchange <symbol>`')
      .option('-p, --price <usd>', 'limit price (omit for market styles)', (v) => parseDecimal(v, 'price'))
      .option(
        '-t, --type <type>',
        `${Object.keys(US_ORDER_STYLE_CODES)
          .filter((k) => US_ORDER_TYPES[US_ORDER_STYLE_CODES[k]].sides.includes(side))
          .join(' | ')} or a code (default: limit with --price, else market)`,
      );
    if (side === 'sell') cmd.option('--trigger-price <usd>', 'STOP / STOP LIMIT trigger (stop_pric)', (v) => parseDecimal(v, 'trigger-price'));
    cmd.action(
      kaction(async (opts) => {
        const req = buildUsOrder({ side, symbol: opts.symbol, exchange: opts.exchange, qty: opts.qty, price: opts.price, type: opts.type, stopPrice: opts.triggerPrice });
        return submit(opts, `us.${side}`, req, `trde_tp ${req.params.trde_tp} = ${US_ORDER_TYPES[req.params.trde_tp].name}`);
      }),
    );
  }

  writeCommand(us, 'modify', 'Change the price of an open US order [ust20002]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .requiredOption('-s, --symbol <ticker>', 'ticker of the order')
    .requiredOption('--exchange <ex>', 'ND | NY | NA')
    .option('-p, --price <usd>', 'new limit price', (v) => parseDecimal(v, 'price'))
    .option('--trigger-price <usd>', 'new stop price (STOP / STOP LIMIT orders)', (v) => parseDecimal(v, 'trigger-price'))
    .action(
      kaction(async (opts) =>
        submit(opts, 'us.modify', buildUsModify({ symbol: opts.symbol, exchange: opts.exchange, orderId: opts.orderId, price: opts.price, stopPrice: opts.triggerPrice })),
      ),
    );

  writeCommand(us, 'cancel', 'Cancel an open US order [ust20003]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .requiredOption('-s, --symbol <ticker>', 'ticker of the order')
    .requiredOption('--exchange <ex>', 'ND | NY | NA')
    .action(kaction(async (opts) => submit(opts, 'us.cancel', buildUsCancel({ symbol: opts.symbol, exchange: opts.exchange, orderId: opts.orderId }))));

  // ── reservations (예약주문) ──
  const reserve = us.command('reserve').description('US reservation orders (미국주식 예약주문)');
  const kindHelp = `${Object.keys(RESERVE_KINDS).join(' | ')} (or ${Object.values(RESERVE_KINDS).join('/')}); default once`;
  for (const side of ['buy', 'sell'] as const) {
    const cmd = writeCommand(reserve, side, `Reserve a US ${side} order [${side === 'buy' ? 'ust21200' : 'ust21201'}]`)
      .requiredOption('-s, --symbol <ticker>', 'ticker, e.g. NVDA')
      .requiredOption('-q, --qty <shares>', 'whole shares', (v) => parseDecimal(v, 'qty'))
      .requiredOption('--exchange <ex>', 'ND (NASDAQ) | NY (NYSE) | NA (AMEX)')
      .option('-p, --price <usd>', 'limit price (omit for market styles)', (v) => parseDecimal(v, 'price'))
      .option(
        '-t, --type <type>',
        `${Object.keys(US_ORDER_STYLE_CODES)
          .filter((k) => US_ORDER_TYPES[US_ORDER_STYLE_CODES[k]].sides.includes(side))
          .join(' | ')} or a code (default: limit with --price, else market)`,
      )
      .option('--kind <kind>', kindHelp)
      .option('--start <yyyymmdd>', 'period reservations: first date', parseYmd('start'))
      .option('--end <yyyymmdd>', 'period reservations: last date (≤ 30 days after --start)', parseYmd('end'));
    if (side === 'sell') cmd.option('--trigger-price <usd>', 'STOP / STOP LIMIT trigger (stop_pric)', (v) => parseDecimal(v, 'trigger-price'));
    cmd.action(
      kaction(async (opts) => {
        const req = buildUsReserveOrder({
          side,
          symbol: opts.symbol,
          exchange: opts.exchange,
          qty: opts.qty,
          price: opts.price,
          type: opts.type,
          stopPrice: opts.triggerPrice,
          kind: opts.kind,
          start: opts.start,
          end: opts.end,
        });
        return submit(opts, `us.reserve.${side}`, req, `rsrv_ord_tp ${req.params.rsrv_ord_tp}, trde_tp ${req.params.trde_tp} = ${US_ORDER_TYPES[req.params.trde_tp].name}`);
      }),
    );
  }
  writeCommand(reserve, 'cancel', 'Cancel a US reservation [ust21203]')
    .requiredOption('--reservation-no <n>', 'rsrv_ord_no from the reservation reply or `us reserve list`')
    .requiredOption('--date <yyyymmdd>', 'reservation date (rsrv_dt)', parseYmd('date'))
    .requiredOption('-s, --symbol <ticker>', 'ticker of the reservation')
    .requiredOption('--exchange <ex>', 'ND | NY | NA')
    .action(
      kaction(async (opts) =>
        submit(opts, 'us.reserve.cancel', buildUsReserveCancel({ symbol: opts.symbol, exchange: opts.exchange, reservationNo: opts.reservationNo, date: opts.date })),
      ),
    );
  trCommand(reserve, {
    apiId: 'ust21205',
    usage: 'list',
    description: 'US reservations over a date range (미국주식 예약주문 내역조회)',
    options: (c) =>
      c
        .option('--start <yyyymmdd>', 'from reservation date (default today)', parseYmd('start'))
        .option('--end <yyyymmdd>', 'to reservation date (default today)', parseYmd('end'))
        .option('--kind <kind>', 'all | once | period-remaining | period-fixed | period', choice({ all: '0', ...RESERVE_KINDS, period: '4' }, 'kind'), '0')
        .option('--cancelled <c>', 'all | yes | no', choice({ all: '0', yes: 'Y', no: 'N' }, 'cancelled'))
        .option('--processed <p>', 'all | pending | done', choice({ all: '%', pending: '0', done: '1' }, 'processed'))
        .option('--side <side>', 'all | buy | sell', choice(SIDE, 'side'), '0')
        .option('--exchange <ex>', 'ND | NY | NA')
        .option('-s, --symbol <ticker>', 'one ticker')
        .option('--by <by>', 'send | registered (기준일구분)', choice({ send: '0', registered: '1' }, 'by')),
    build: (_a, o) => ({
      fr_rsrv_dt: o.start,
      to_rsrv_dt: o.end,
      rsrv_ord_tp: o.kind,
      rsrv_cncl_yn: o.cancelled,
      rsrv_proc_tp: o.processed,
      slby_tp: o.side,
      stex_tp: o.exchange ? normalizeUsExchange(o.exchange) : undefined,
      stk_cd: o.symbol ? usSymbol(o.symbol) : undefined,
      base_dt_tp: o.by,
    }),
    paged: true,
  });
  trCommand(reserve, {
    apiId: 'ust21204',
    usage: 'daily',
    description: 'US reservations by send date (미국주식 일자별 예약내역 조회)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order send date (default today)', parseYmd('date'))
        .option('--kind <kind>', 'all | once | period-remaining | period-fixed', choice({ all: '0', ...RESERVE_KINDS }, 'kind'), '0'),
    build: (_a, o) => ({ rsrv_ord_tp: o.kind, ord_send_dt: o.date }),
    paged: true,
  });

  // ── FX (환전) ──
  trCommand(us, {
    apiId: 'ust31301',
    usage: 'fx-rate',
    description: 'KRW/USD exchange rate (환율 조회)',
    options: (c) => c.option('--direction <d>', 'krw-usd | usd-krw', choice(FX_DIRECTION, 'direction'), '1'),
    build: (_a, o) => ({ exch_tp: o.direction }),
  });
  trCommand(us, {
    apiId: 'ust31300',
    usage: 'fx-estimate',
    description: 'Estimated FX result for an amount (환전 예상 금액 조회)',
    options: (c) =>
      c
        .option('--direction <d>', 'krw-usd | usd-krw', choice(FX_DIRECTION, 'direction'), '1')
        .option('--amount <amount>', 'amount in the sell currency', (v) => parseDecimal(v, 'amount')),
    build: (_a, o) => ({ exch_tp: o.direction, fc_exmn_amt: o.amount }),
  });
  writeCommand(us, 'fx-exchange', 'Exchange KRW↔USD [ust31302]')
    .requiredOption('--direction <d>', 'krw-usd | usd-krw', choice(FX_DIRECTION, 'direction'))
    .requiredOption('--amount <amount>', 'amount in the sell currency (KRW for krw-usd, USD for usd-krw)', (v) => parseDecimal(v, 'amount'))
    .action(
      kaction(async (opts) => {
        const req = { apiId: 'ust31302', params: { exch_tp: opts.direction, fc_exmn_amt: opts.amount } };
        if (!confirmWrite(opts, { exchange: ID, action: 'us.fx-exchange', request: preview(req), note: envNote(opts.direction === '1' ? 'sell KRW, buy USD' : 'sell USD, buy KRW') })) return undefined;
        return client().call(req.apiId, req.params);
      }),
    );
}
