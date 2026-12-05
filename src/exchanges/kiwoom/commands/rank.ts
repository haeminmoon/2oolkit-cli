import type { Command } from 'commander';
import { RANK_EXCHANGES, RANK_MARKETS } from '../constants';
import { choice, parsePositive, parseYmd, trCommand } from './shared';

/** --market (000 all / 001 KOSPI / 101 KOSDAQ) and --exchange (1 KRX / 2 NXT / 3 통합). */
function scope(c: Command, markets: Record<string, string> = RANK_MARKETS, defMarket = '000'): Command {
  return c
    .option('--market <m>', Object.keys(markets).join(' | '), choice(markets, 'market'), defMarket)
    .option('--exchange <ex>', 'krx | nxt | all', choice(RANK_EXCHANGES, 'exchange'), '1');
}

/**
 * 국내주식 > 순위정보 (and the ranking-style 종목정보 TRs). Defaults are the broadest filters
 * ("전체조회"); any other documented filter can be set with --params.
 */
export function registerRankCommands(root: Command): void {
  const rank = root.command('rank').description('Market rankings: movers, volume, value, flows (순위정보)');

  for (const [name, up] of [
    ['gainers', true],
    ['losers', false],
  ] as const) {
    trCommand(rank, {
      apiId: 'ka10027',
      usage: name,
      description: `Top ${up ? 'gainers' : 'losers'} vs previous close (전일대비등락률상위요청)`,
      options: (c) => scope(c).option('--by <by>', 'rate | amount', choice({ rate: 'rate', amount: 'amount' }, 'by'), 'rate'),
      build: (_a, o) => ({
        mrkt_tp: o.market,
        sort_tp: up ? (o.by === 'amount' ? '2' : '1') : o.by === 'amount' ? '4' : '3',
        trde_qty_cnd: '0000',
        stk_cnd: '0',
        crd_cnd: '0',
        updown_incls: '1',
        pric_cnd: '0',
        trde_prica_cnd: '0',
        stex_tp: o.exchange,
      }),
      paged: true,
    });
  }

  trCommand(rank, {
    apiId: 'ka10030',
    usage: 'volume',
    description: "Today's most traded (당일거래량상위요청)",
    options: (c) =>
      scope(c)
        .option('--by <by>', 'volume | turnover | value', choice({ volume: '1', turnover: '2', value: '3' }, 'by'), '1')
        .option('--session <s>', 'all | regular | pre | post', choice({ all: '0', regular: '1', pre: '2', post: '3' }, 'session'), '0'),
    build: (_a, o) => ({
      mrkt_tp: o.market,
      sort_tp: o.by,
      mang_stk_incls: '0',
      crd_tp: '0',
      trde_qty_tp: '0',
      pric_tp: '0',
      trde_prica_tp: '0',
      mrkt_open_tp: o.session,
      stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10032',
    usage: 'value',
    description: 'Top trading value (거래대금상위요청)',
    options: (c) => scope(c).option('--exclude-managed', 'exclude 관리종목'),
    build: (_a, o) => ({ mrkt_tp: o.market, mang_stk_incls: o.excludeManaged ? '0' : '1', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10023',
    usage: 'volume-surge',
    description: 'Volume surges (거래량급증요청)',
    options: (c) =>
      scope(c)
        .option('--by <by>', 'surge | surge-rate | drop | drop-rate', choice({ surge: '1', 'surge-rate': '2', drop: '3', 'drop-rate': '4' }, 'by'), '1')
        .option('--minutes <n>', 'compare with N minutes ago instead of the previous day', parsePositive('minutes'))
        .option('--min-volume <code>', 'trde_qty_tp: 5 (5천주), 10, 50, 100, 200, 300, 500, 1000', '5'),
    build: (_a, o) => ({
      mrkt_tp: o.market,
      sort_tp: o.by,
      tm_tp: o.minutes ? '1' : '2',
      trde_qty_tp: o.minVolume,
      tm: o.minutes !== undefined ? String(o.minutes) : undefined,
      stk_cnd: '0',
      pric_tp: '0',
      stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10031',
    usage: 'prev-volume',
    description: "Yesterday's top 100 by volume or value (전일거래량상위요청)",
    options: (c) =>
      scope(c)
        .option('--by <by>', 'volume | value', choice({ volume: '1', value: '2' }, 'by'), '1')
        .option('--from <rank>', 'first rank (0-100)', '0')
        .option('--to <rank>', 'last rank (0-100)', '100'),
    build: (_a, o) => ({ mrkt_tp: o.market, qry_tp: o.by, rank_strt: o.from, rank_end: o.to, stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10020',
    usage: 'orderbook',
    description: 'Largest bid/ask imbalances (호가잔량상위요청)',
    options: (c) =>
      scope(c, { kospi: '001', kosdaq: '101' }, '001').option(
        '--by <by>',
        'net-bid | net-ask | bid-ratio | ask-ratio',
        choice({ 'net-bid': '1', 'net-ask': '2', 'bid-ratio': '3', 'ask-ratio': '4' }, 'by'),
        '1',
      ),
    build: (_a, o) => ({ mrkt_tp: o.market, sort_tp: o.by, trde_qty_tp: '0000', stk_cnd: '0', crd_cnd: '0', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10029',
    usage: 'expected',
    description: 'Expected-execution movers during auctions (예상체결등락률상위요청)',
    options: (c) =>
      scope(c).option(
        '--by <by>',
        'rate | amount | flat | fall-rate | fall-amount | volume | upper | lower',
        choice({ rate: '1', amount: '2', flat: '3', 'fall-rate': '4', 'fall-amount': '5', volume: '6', upper: '7', lower: '8' }, 'by'),
        '1',
      ),
    build: (_a, o) => ({ mrkt_tp: o.market, sort_tp: o.by, trde_qty_cnd: '0', stk_cnd: '0', crd_cnd: '0', pric_cnd: '0', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10028',
    usage: 'open-change',
    description: 'Movers vs the open (시가대비등락률요청)',
    options: (c) =>
      scope(c)
        .option('--vs <ref>', 'open | high | low | base', choice({ open: '1', high: '2', low: '3', base: '4' }, 'vs'), '1')
        .option('--bottom', 'biggest decliners (하위) instead of risers (상위)'),
    build: (_a, o) => ({
      sort_tp: o.vs,
      trde_qty_cnd: '0000',
      mrkt_tp: o.market,
      updown_incls: '1',
      stk_cnd: '0',
      crd_cnd: '0',
      trde_prica_cnd: '0',
      flu_cnd: o.bottom ? '2' : '1',
      stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10033',
    usage: 'credit-ratio',
    description: 'Highest credit ratio (신용비율상위요청)',
    options: (c) => scope(c),
    build: (_a, o) => ({ mrkt_tp: o.market, trde_qty_tp: '0', stk_cnd: '0', updown_incls: '1', crd_cnd: '0', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka90009',
    usage: 'foreign-inst',
    description: 'Top foreign / institutional net buying and selling (외국인기관매매상위요청)',
    options: (c) =>
      scope(c)
        .option('--quantity', 'quantities (천주) instead of amounts (천만원)')
        .option('--date <yyyymmdd>', 'a past date', parseYmd('date')),
    build: (_a, o) => ({ mrkt_tp: o.market, amt_qty_tp: o.quantity ? '2' : '1', qry_dt_tp: o.date ? '1' : '0', date: o.date, stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10034',
    usage: 'foreign-period',
    description: 'Foreign net trading over a period (외인기간별매매상위요청)',
    options: (c) =>
      scope(c)
        .option('--side <side>', 'net-sell | net-buy | net', choice({ 'net-sell': '1', 'net-buy': '2', net: '3' }, 'side'), '2')
        .option('--days <d>', '0 (today), 1, 5, 10, 20, 60', '0'),
    build: (_a, o) => ({ mrkt_tp: o.market, trde_tp: o.side, dt: o.days, stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10035',
    usage: 'foreign-streak',
    description: 'Consecutive foreign net buying/selling (외인연속순매매상위요청)',
    options: (c) =>
      scope(c)
        .option('--side <side>', 'sell | buy', choice({ sell: '1', buy: '2' }, 'side'), '2')
        .option('--today', 'count from today (default: from the previous day)'),
    build: (_a, o) => ({ mrkt_tp: o.market, trde_tp: o.side, base_dt_tp: o.today ? '0' : '1', stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10065',
    usage: 'investor-intraday',
    description: 'Intraday top net buys/sells by investor type (장중투자자별매매상위요청)',
    options: (c) =>
      c
        .option('--market <m>', 'all | kospi | kosdaq', choice(RANK_MARKETS, 'market'), '000')
        .option('--side <side>', 'net-buy | net-sell', choice({ 'net-buy': '1', 'net-sell': '2' }, 'side'), '1')
        .option(
          '--investor <code>',
          'foreign (9000) | foreign-firm (9100) | fin-invest (1000) | trust (3000) | other-fin (5000) | bank (4000) | insurance (2000) | pension (6000) | state (7000) | corp (7100) | institution (9999)',
          choice({ foreign: '9000', 'foreign-firm': '9100', 'fin-invest': '1000', trust: '3000', 'other-fin': '5000', bank: '4000', insurance: '2000', pension: '6000', state: '7000', corp: '7100', institution: '9999' }, 'investor'),
          '9000',
        )
        .option('--quantity', 'quantities instead of amounts'),
    build: (_a, o) => ({ trde_tp: o.side, mrkt_tp: o.market, orgn_tp: o.investor, amt_qty_tp: o.quantity ? '2' : '1' }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka00198',
    usage: 'most-viewed',
    description: 'Most looked-up stocks (실시간종목조회순위)',
    options: (c) =>
      c.option('--window <w>', '30s | 1m | 10m | 1h | today', choice({ '1m': '1', '10m': '2', '1h': '3', today: '4', '30s': '5' }, 'window'), '1'),
    build: (_a, o) => ({ qry_tp: o.window }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka10098',
    usage: 'after-hours',
    description: 'After-hours single-price movers (시간외단일가등락율순위요청)',
    options: (c) =>
      c
        .option('--market <m>', 'all | kospi | kosdaq', choice(RANK_MARKETS, 'market'), '000')
        .option('--by <by>', 'rate | amount | fall-rate | fall-amount | flat', choice({ rate: '1', amount: '2', 'fall-rate': '3', 'fall-amount': '4', flat: '5' }, 'by'), '1'),
    build: (_a, o) => ({ mrkt_tp: o.market, sort_base: o.by, stk_cnd: '0', trde_qty_cnd: '0', crd_cnd: '0', trde_prica: '0' }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka00190',
    usage: 'block-trades',
    description: 'Largest single trades (대량체결상위)',
    options: (c) =>
      scope(c)
        .option('--side <side>', 'buy | sell', choice({ buy: '1', sell: '2' }, 'side'), '1')
        .option(
          '--min-trade <code>',
          'per-trade amount: 1 (1천만원+), 2, 3, 4, 5 (5천만원+), 10 (1억+), 30 (3억+), 50 (5억+)',
          choice({ '10m': '1', '20m': '2', '30m': '3', '40m': '4', '50m': '5', '100m': '10', '300m': '30', '500m': '50' }, 'min-trade'),
          '1',
        ),
    build: (_a, o) => ({
      mrkt_tp: o.market,
      sort_tp: o.side,
      case_pric_tp: o.minTrade,
      trde_prica_tp: '0',
      stk_tp: '0',
      trde_qty_tp: '0',
      crd_tp: '0',
      pric_tp: '0',
      mac_tp: '0',
      stex_tp: o.exchange,
    }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka11310',
    usage: 'after-market',
    description: 'NXT after-market movers (애프터마켓등락률상위; 통합 only)',
    options: (c) =>
      c
        .option('--market <m>', 'all | kospi | kosdaq', choice(RANK_MARKETS, 'market'), '000')
        .option('--by <by>', 'rate | amount | fall-rate | fall-amount | flat', choice({ rate: '1', amount: '2', 'fall-rate': '3', 'fall-amount': '4', flat: '5' }, 'by'), '1'),
    build: (_a, o) => ({ mrkt_tp: o.market, qry_tp: o.by, stex_tp: '3' }),
    paged: true,
  });

  trCommand(rank, {
    apiId: 'ka11370',
    usage: 'krx-nxt-gap',
    description: 'KRX vs NXT price disparity ranking (KRX/NXT괴리율순위)',
    options: (c) =>
      c
        .option('--market <m>', 'all | kospi | kosdaq', choice({ all: '0', kospi: '001', kosdaq: '101' }, 'market'), '0')
        .option('--by <by>', 'rate | amount', choice({ rate: '1', amount: '2' }, 'by'), '1')
        .option('--bottom', 'lowest first (하위)')
        .option('--date <yyyymmdd>', 'date', parseYmd('date'))
        .option('--krx-close', 'use the KRX regular-session close (KRX정규장종가 적용)'),
    build: (_a, o) => ({ mrkt_tp: o.market, sort_tp_1: o.by, sort_tp_2: o.bottom ? '2' : '1', dt: o.date, krx_after_tp: o.krxClose ? '1' : '0' }),
    paged: true,
  });
}
