import type { Command } from 'commander';
import { readCommand } from '../../../core/cli';
import { parseCandleInterval, quoteCode } from '../builders';
import { RANK_EXCHANGES } from '../constants';
import { renderCandles } from './market';
import { choice, client, kaction, parsePositive, parseYmd, trCommand } from './shared';

const SECTOR_MARKETS = { kospi: '0', kosdaq: '1', kospi200: '2' };

/** 국내주식 > 업종 (+ 업종 charts and the 업종코드 list). Index values are ×100 integers. */
export function registerSectorCommands(root: Command): void {
  const sector = root.command('sector').description('Sector / index prices, constituents, flows and candles (업종)');
  const market = (c: Command) => c.option('--market <m>', 'kospi | kosdaq | kospi200', choice(SECTOR_MARKETS, 'market'), '0');

  trCommand(sector, {
    apiId: 'ka10101',
    usage: 'codes',
    description: 'Sector (index) codes (업종코드 리스트)',
    options: (c) =>
      c.option('--market <m>', 'kospi | kosdaq | kospi200 | kospi100 | krx100', choice({ kospi: '0', kosdaq: '1', kospi200: '2', kospi100: '4', krx100: '7' }, 'market'), '0'),
    build: (_a, o) => ({ mrkt_tp: o.market }),
  });

  trCommand(sector, {
    apiId: 'ka20001',
    usage: 'price <sector>',
    description: 'Sector index now, with intraday ticks (업종현재가요청); e.g. 001 KOSPI, 101 KOSDAQ',
    options: market,
    build: ([s], o) => ({ mrkt_tp: o.market, inds_cd: s }),
  });

  trCommand(sector, {
    apiId: 'ka20009',
    usage: 'daily <sector>',
    description: 'Sector index by day (업종현재가일별요청)',
    options: market,
    build: ([s], o) => ({ mrkt_tp: o.market, inds_cd: s }),
    paged: true,
  });

  trCommand(sector, {
    apiId: 'ka20002',
    usage: 'stocks <sector>',
    description: 'Constituent prices (업종별주가요청)',
    options: (c) => market(c).option('--exchange <ex>', 'krx | nxt | all', choice(RANK_EXCHANGES, 'exchange'), '1'),
    build: ([s], o) => ({ mrkt_tp: o.market, inds_cd: s, stex_tp: o.exchange }),
    paged: true,
  });

  trCommand(sector, {
    apiId: 'ka20003',
    usage: 'all <sector>',
    description: 'Every sector index of a market: 001 (KOSPI) or 101 (KOSDAQ) (전업종지수요청)',
    build: ([s]) => ({ inds_cd: s }),
  });

  trCommand(sector, {
    apiId: 'ka10051',
    usage: 'investors',
    description: 'Net buying by investor type per sector (업종별투자자순매수요청)',
    options: (c) =>
      c
        .option('--market <m>', 'kospi | kosdaq', choice({ kospi: '0', kosdaq: '1' }, 'market'), '0')
        .option('--quantity', 'quantities instead of amounts')
        .option('--date <yyyymmdd>', 'base date', parseYmd('date'))
        .option('--exchange <ex>', 'krx | nxt | all', choice(RANK_EXCHANGES, 'exchange'), '1'),
    build: (_a, o) => ({ mrkt_tp: o.market, amt_qty_tp: o.quantity ? '1' : '0', base_dt: o.date, stex_tp: o.exchange }),
  });

  trCommand(sector, {
    apiId: 'ka10010',
    usage: 'program <symbol>',
    description: "Program trading of a stock's sector (업종프로그램요청)",
    build: ([s]) => ({ stk_cd: quoteCode(s) }),
  });

  readCommand(sector, 'candles <sector>', 'Sector index candles, newest first; pages until --count [ka20004/05/06/07/08/19]')
    .option('-i, --interval <interval>', 'ticks 1t…30t · minutes 1m…60m · 1d · 1w · 1M · 1y', '1d')
    .option('--count <n>', 'number of candles (pages as needed)', parsePositive('count'))
    .option('--date <yyyymmdd>', 'base date (most recent bar)', parseYmd('date'))
    .option('--normalize', 'print {time, open, high, low, close, volume} oldest first')
    .option('--next-key <key>', 'continue from a previous call')
    .option('--max-pages <n>', 'page cap (default 1000)', parsePositive('max-pages'))
    .action(
      kaction(async (s: string, opts) => {
        parseCandleInterval(opts.interval);
        const res = await client().getSectorCandles({ sector: s, interval: opts.interval, count: opts.count, baseDate: opts.date, nextKey: opts.nextKey, maxPages: opts.maxPages });
        return renderCandles(res, opts);
      }),
    );
}
