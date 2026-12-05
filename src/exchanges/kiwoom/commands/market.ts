import type { Command } from 'commander';
import { parseList, readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import { normalizeCandles, orderbookLadder, parseCandleInterval, parseStockSymbol, quoteCode, todayKst, unsigned } from '../builders';
import { STOCK_LIST_MARKETS } from '../constants';
import type { KiwoomCandleResult } from '../client';
import { choice, client, cursorHint, kaction, parsePositive, parseYmd, present, trCommand } from './shared';

const exchangeOpt = (cmd: Command) => cmd.option('--exchange <KRX|NXT|SOR>', 'quote a specific venue (code suffix _NX / _AL)');
const code = (s: string, o: { exchange?: string }) => quoteCode(s, o.exchange);

export function registerMarketCommands(root: Command): void {
  const market = root.command('market').description('Quotes, order book, trades, candles and stock info (시세 · 종목정보 · 차트)');

  trCommand(market, {
    apiId: 'ka10001',
    usage: 'quote <symbol>',
    description: 'Price, OHLC, limits, PER/PBR and share data (주식기본정보요청)',
    options: exchangeOpt,
    build: ([s], o) => ({ stk_cd: code(s, o) }),
  });

  trCommand(market, {
    apiId: 'ka10004',
    usage: 'orderbook <symbol>',
    description: '10-level order book (주식호가요청)',
    options: exchangeOpt,
    build: ([s], o) => ({ stk_cd: code(s, o) }),
    render: (d) => {
      console.log(`time ${String(d.bid_req_base_tm ?? '')}  total ask ${unsigned(d.tot_sel_req)}  total bid ${unsigned(d.tot_buy_req)}`);
      return orderbookLadder(d);
    },
  });

  trCommand(market, {
    apiId: 'ka10003',
    usage: 'trades <symbol>',
    description: 'Recent trades (체결정보요청)',
    options: exchangeOpt,
    build: ([s], o) => ({ stk_cd: code(s, o) }),
    paged: true,
  });

  readCommand(market, 'candles <symbol>', 'OHLCV candles, newest first; pages via cont-yn/next-key until --count [ka10079/80/81/82/83/94; --regular ka11079-ka11094]')
    .option('-i, --interval <interval>', 'ticks 1t,3t,5t,10t,30t · minutes 1m,3m,5m,10m,15m,30m,45m,60m · 1d · 1w · 1M · 1y', '1d')
    .option('--count <n>', 'number of candles (pages as needed; default one page)', parsePositive('count'))
    .option('--date <yyyymmdd>', 'base date — most recent bar (day/week/month/year; optional for minutes)', parseYmd('date'))
    .option('--unadjusted', 'raw prices (수정주가 미적용)')
    .option('--exchange <KRX|NXT|SOR>', 'venue (code suffix _NX / _AL)')
    .option('--regular', 'regular session only (정규장 chart TRs ka11079-ka11094)')
    .option('--normalize', 'print {time, open, high, low, close, volume} oldest first instead of raw rows')
    .option('--next-key <key>', 'continue further back from a previous call')
    .option('--max-pages <n>', 'page cap (default 1000)', parsePositive('max-pages'))
    .action(
      kaction(async (symbol: string, opts) => {
        parseCandleInterval(opts.interval);
        const res = await client().getCandles({
          symbol,
          interval: opts.interval,
          count: opts.count,
          baseDate: opts.date,
          adjusted: !opts.unadjusted,
          exchange: opts.exchange,
          regular: opts.regular,
          nextKey: opts.nextKey,
          maxPages: opts.maxPages,
        });
        return renderCandles(res, opts);
      }),
    );

  trCommand(market, {
    apiId: 'ka10086',
    usage: 'daily <symbol>',
    description: 'Daily prices with investor flows (일별주가요청)',
    options: (c) =>
      exchangeOpt(c)
        .option('--date <yyyymmdd>', 'query date (default today KST)', parseYmd('date'))
        .option('--amount', 'show flows as amount (백만원) instead of quantity'),
    build: ([s], o) => ({ stk_cd: code(s, o), qry_dt: o.date ?? todayKst(), indc_tp: o.amount ? '1' : '0' }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'ka10095',
    usage: 'quotes <symbols>',
    description: 'Quotes for several stocks at once, comma separated (관심종목정보요청)',
    build: ([s]) => ({ stk_cd: parseList(s).map((x) => quoteCode(x)).join('|') }),
  });

  trCommand(market, {
    apiId: 'ka10100',
    usage: 'info <symbol>',
    description: 'Listing info: name, market, sector, shares, state (종목정보 조회)',
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
  });

  trCommand(market, {
    apiId: 'ka10099',
    usage: 'stocks',
    description: 'Every listed instrument of a market (종목정보 리스트)',
    options: (c) => c.option('--market <market>', `${Object.keys(STOCK_LIST_MARKETS).join(' | ')} or a mrkt_tp code`, choice(STOCK_LIST_MARKETS, 'market'), '0'),
    build: (_a, o) => ({ mrkt_tp: o.market }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'ka10087',
    usage: 'after-hours <symbol>',
    description: 'After-hours single-price quotes (시간외단일가요청)',
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
  });

  trCommand(market, {
    apiId: 'ka10002',
    usage: 'brokers <symbol>',
    description: 'Top buying/selling brokers today (주식거래원요청)',
    options: exchangeOpt,
    build: ([s], o) => ({ stk_cd: code(s, o) }),
  });

  trCommand(market, {
    apiId: 'ka10059',
    usage: 'investors <symbol>',
    description: 'Flows by investor type (종목별투자자기관별요청)',
    options: (c) =>
      exchangeOpt(c)
        .option('--date <yyyymmdd>', 'date (default today KST)', parseYmd('date'))
        .option('--quantity', 'quantities instead of amounts')
        .option('--side <side>', 'net | buy | sell', choice({ net: '0', buy: '1', sell: '2' }, 'side'), '0')
        .option('--unit <unit>', 'thousand | single (shares)', choice({ thousand: '1000', single: '1' }, 'unit'), '1000'),
    build: ([s], o) => ({ dt: o.date ?? todayKst(), stk_cd: code(s, o), amt_qty_tp: o.quantity ? '2' : '1', trde_tp: o.side, unit_tp: o.unit }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'ka10008',
    usage: 'foreign <symbol>',
    description: 'Foreign investor trading trend (주식외국인종목별매매동향)',
    options: exchangeOpt,
    build: ([s], o) => ({ stk_cd: code(s, o) }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'ka10014',
    usage: 'short-sale <symbol>',
    description: 'Short-selling trend (공매도추이요청)',
    options: (c) =>
      exchangeOpt(c)
        .requiredOption('--start <yyyymmdd>', 'start date', parseYmd('start'))
        .option('--end <yyyymmdd>', 'end date (default today KST)', parseYmd('end')),
    build: ([s], o) => ({ stk_cd: code(s, o), tm_tp: '1', strt_dt: o.start, end_dt: o.end ?? todayKst() }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'ka20068',
    usage: 'lending <symbol>',
    description: 'Stock lending trend for one stock (대차거래추이요청 종목별)',
    options: (c) => c.option('--start <yyyymmdd>', 'start date', parseYmd('start')).option('--end <yyyymmdd>', 'end date', parseYmd('end')),
    build: ([s], o) => ({ strt_dt: o.start, end_dt: o.end, all_tp: '0', stk_cd: parseStockSymbol(s).code }),
    paged: true,
  });

  trCommand(market, {
    apiId: 'kt20017',
    usage: 'credit-loanable <symbol>',
    description: 'Whether a stock can be bought on credit (신용융자 가능문의)',
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
  });

  trCommand(market, {
    apiId: 'ka40002',
    usage: 'etf <symbol>',
    description: 'ETF info: tracking index, NAV, tracking error (ETF종목정보요청)',
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
  });

  trCommand(market, {
    apiId: 'ka30012',
    usage: 'elw <symbol>',
    description: 'ELW details (ELW종목상세정보요청)',
    build: ([s]) => ({ stk_cd: parseStockSymbol(s).code }),
  });

  trCommand(market, {
    apiId: 'ka10102',
    usage: 'members',
    description: 'Exchange member (broker) codes (회원사 리스트)',
    build: () => ({}),
  });

  // ── 테마 ──
  const theme = root.command('theme').description('Theme groups and their stocks (테마)');
  trCommand(theme, {
    apiId: 'ka90001',
    usage: 'list',
    description: 'Theme groups with period returns (테마그룹별요청)',
    // qry_tp is 0 (전체) or 2 (종목) in the guide; theme-name search (1, thema_nm) is marked for removal
    options: (c) =>
      c
        .option('--symbol <symbol>', 'themes containing this stock')
        .option('--days <n>', 'period in days (1-99)', parsePositive('days'), 1)
        .option('--sort <sort>', 'top-return | bottom-return | top-change | bottom-change', choice({ 'top-return': '1', 'bottom-return': '2', 'top-change': '3', 'bottom-change': '4' }, 'sort'), '1')
        .option('--exchange <ex>', 'krx | nxt | all', choice({ krx: '1', nxt: '2', all: '3' }, 'exchange'), '1'),
    build: (_a, o) => ({
      qry_tp: o.symbol ? '2' : '0',
      stk_cd: o.symbol ? parseStockSymbol(o.symbol).code : undefined,
      date_tp: String(o.days),
      flu_pl_amt_tp: o.sort,
      stex_tp: o.exchange,
    }),
    paged: true,
  });
  trCommand(theme, {
    apiId: 'ka90002',
    usage: 'stocks <themeCode>',
    description: 'Stocks in a theme group (테마구성종목요청)',
    options: (c) =>
      c
        .option('--days <n>', 'period in days (1-99)', parsePositive('days'))
        .option('--exchange <ex>', 'krx | nxt | all', choice({ krx: '1', nxt: '2', all: '3' }, 'exchange'), '1'),
    build: ([t], o) => ({ date_tp: o.days !== undefined ? String(o.days) : undefined, thema_grp_cd: t, stex_tp: o.exchange }),
    paged: true,
  });
  trCommand(theme, { apiId: 'ka10106', usage: 'infostock-list', description: 'Infostock theme codes (인포스탁 테마코드 리스트)', build: () => ({}), paged: true });
  trCommand(theme, {
    apiId: 'ka10107',
    usage: 'infostock [code]',
    description: 'Stocks of an Infostock theme (인포스탁 테마상세 종목리스트)',
    build: ([code]) => ({ code }),
    paged: true,
  });
  trCommand(theme, {
    apiId: 'ka06550',
    usage: 'infostock-sector <groupCode>',
    description: 'Stocks of an Infostock sector (인포스탁 섹터 구성종목)',
    options: (c) =>
      c
        .option('--days <n>', 'period in days (1-99)', parsePositive('days'))
        .option('--exchange <ex>', 'krx | nxt | all', choice({ krx: '1', nxt: '2', all: '3' }, 'exchange'), '1'),
    build: ([g], o) => ({ date_tp: o.days !== undefined ? String(o.days) : undefined, thema_grp_cd: g, stex_tp: o.exchange }),
    paged: true,
  });
}

export function renderCandles(res: KiwoomCandleResult, opts: { normalize?: boolean; json?: boolean; output?: string }): unknown {
  cursorHint(res);
  if (opts.normalize) return normalizeCandles(res.rows, res.timeKey);
  if (isJson(opts)) return res.data;
  return present(res.data, opts, res.listKey);
}
