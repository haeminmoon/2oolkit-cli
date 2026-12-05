import { InvalidArgumentError, type Command } from 'commander';
import { parseList, readCommand } from '../../../core/cli';
import {
  CANDLE_INTERVALS,
  INDICATOR_INVESTOR_INTERVALS,
  INDICATOR_INVESTOR_SYMBOLS,
  INDICATOR_SYMBOL_PATTERN,
  INDICATOR_SYMBOLS,
  MAX_CANDLES,
  MAX_SYMBOLS,
  MAX_TREND_RECORDS,
} from '../constants';
import { enumArg, intArg, parseDate, parseDateTime, run, tossClient, view } from './shared';

function parseIndicator(v: string): string {
  const s = String(v).trim().toUpperCase();
  if (!INDICATOR_SYMBOL_PATTERN.test(s)) throw new InvalidArgumentError(`invalid indicator symbol "${v}" (${INDICATOR_SYMBOLS.join(', ')})`);
  return s;
}

export function registerIndicator(cmd: Command): void {
  const ind = cmd
    .command('indicator')
    .description('Market indicators: KOSPI / KOSDAQ and KR treasury yields (KR_BOND_2Y…30Y)');

  readCommand(ind, 'prices [symbols]', 'Last value for catalog symbols (default: all 8)')
    .action(
      run(async (symbols: string | undefined) => {
        const list = symbols ? parseList(symbols).map(parseIndicator) : [...INDICATOR_SYMBOLS];
        if (list.length > MAX_SYMBOLS) throw new InvalidArgumentError(`at most ${MAX_SYMBOLS} symbols`);
        return tossClient().getMarketIndicatorPrices(list);
      }),
    );

  readCommand(ind, 'candles <symbol>', 'Indicator candles, newest first (1m: KOSPI/KOSDAQ only; bonds 1d only)')
    .option('-i, --interval <interval>', '1m | 1d', enumArg(CANDLE_INTERVALS, 'interval'), '1d')
    .option('--count <n>', `bars (1-${MAX_CANDLES}, default 100)`, intArg('count', 1, MAX_CANDLES))
    .option('--before <time>', 'inclusive upper bound: a nextBefore cursor, ISO 8601, epoch or date')
    .action(
      run(async (symbol: string, opts) => {
        const res = await tossClient().getMarketIndicatorCandles({
          symbol: parseIndicator(symbol),
          interval: opts.interval,
          count: opts.count,
          before: opts.before ? parseDateTime(opts.before, 'before') : undefined,
        });
        return view(opts, res, (r) => r.candles, (r) => r.nextBefore);
      }),
    );

  readCommand(ind, 'investor-trading <symbol>', 'KOSPI / KOSDAQ trading value by investor type (KRW)')
    .option('-i, --interval <interval>', INDICATOR_INVESTOR_INTERVALS.join(' | '), enumArg(INDICATOR_INVESTOR_INTERVALS, 'interval'), '1d')
    .option('--count <n>', `records (1-${MAX_TREND_RECORDS}, default 10)`, intArg('count', 1, MAX_TREND_RECORDS))
    .option('--until <date>', 'inclusive YYYY-MM-DD (pass the previous nextUntil to page back)')
    .action(
      run(async (symbol: string, opts) => {
        const res = await tossClient().getMarketIndicatorInvestorTrading({
          symbol: enumArg(INDICATOR_INVESTOR_SYMBOLS, 'symbol')(symbol),
          interval: opts.interval,
          count: opts.count,
          until: opts.until ? parseDate(opts.until, 'until') : undefined,
        });
        return view(opts, res, (r) => r.records, (r) => r.nextUntil);
      }),
    );
}
