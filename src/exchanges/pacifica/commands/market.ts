import { Command, InvalidArgumentError } from 'commander';
import { action, oneOf, parseList, readCommand } from '../../../core/cli';
import { BOOK_AGG_LEVELS, CANDLE_INTERVALS, INTERVAL_MS, type PacificaCandleInterval } from '../constants';
import { int, paged, addPageOptions, publicClient, time } from './context';

/**
 * Default candle window: the last `limit` (default 100) bars up to `end` (default now). The start is
 * aligned to a candle boundary: the API rejects ranges spanning ≥ `limit` intervals and only returns
 * candles opening at/after `start_time` (verified live).
 */
export function candleWindow(o: { interval: PacificaCandleInterval; start?: number; end?: number; limit?: number }, now = Date.now()) {
  const end = o.end ?? now;
  const iv = INTERVAL_MS[o.interval];
  const start = o.start ?? Math.floor(end / iv) * iv - ((o.limit ?? 100) - 1) * iv;
  if (start >= end) throw new InvalidArgumentError('--start must be before --end');
  return { startTime: start, endTime: o.end, limit: o.limit };
}

function bySymbol(rows: unknown, symbol?: string): unknown {
  if (!symbol || !Array.isArray(rows)) return rows;
  return rows.filter((r) => (r as { symbol?: string }).symbol === symbol);
}

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public, no credentials). Symbols are case sensitive: BTC, kPEPE, SOL-USDC');

  readCommand(market, 'info [symbol]', 'Market specs: tick/lot size, max leverage, min/max order USD, funding, instrument type')
    .action(action(async (symbol: string | undefined) => bySymbol(await publicClient().getMarketInfo(), symbol)));

  readCommand(market, 'prices [symbol]', 'Mark/mid/oracle price, funding, open interest, 24h volume')
    .action(action(async (symbol: string | undefined) => bySymbol(await publicClient().getPrices(), symbol)));

  readCommand(market, 'book <symbol>', 'Order book (10 levels per side): l[0]=bids, l[1]=asks')
    .option('--agg-level <n>', `price aggregation: ${BOOK_AGG_LEVELS.join(', ')}`, (v) =>
      Number(oneOf(BOOK_AGG_LEVELS.map(String), 'agg-level')(v)),
    )
    .action(action(async (symbol: string, o) => publicClient().getOrderbook({ symbol, aggLevel: o.aggLevel })));

  readCommand(market, 'trades [symbol]', 'Recent trades (all markets when no symbol)')
    .action(action(async (symbol: string | undefined, o) => paged(await publicClient().getRecentTrades(symbol), o)));

  const candleCmd = (name: string, desc: string, mark: boolean) =>
    readCommand(market, `${name} <symbol>`, desc)
      .option('-i, --interval <interval>', CANDLE_INTERVALS.join(', '), oneOf(CANDLE_INTERVALS, 'interval'), '1h')
      .option('--start <time>', 'start (epoch ms/s or date; default: --limit bars before --end)', time('start'))
      .option('--end <time>', 'end (default now)', time('end'))
      .option('--limit <n>', 'max candles (default 100, max 4000)', int('limit'))
      .action(
        action(async (symbol: string, o) => {
          const w = candleWindow(o);
          const q = { symbol, interval: o.interval as PacificaCandleInterval, ...w };
          return mark ? publicClient().getMarkPriceCandles(q) : publicClient().getCandles(q);
        }),
      );
  candleCmd('candles', 'OHLCV candles (oldest first)', false);
  candleCmd('mark-candles', 'Mark-price candles', true);

  addPageOptions(readCommand(market, 'funding <symbol>', 'Funding rate history (default 200, max 4000 per page)'), 4000)
    .action(
      action(async (symbol: string, o) => paged(await publicClient().getFundingRateHistory({ symbol, limit: o.limit, cursor: o.cursor }), o)),
    );

  readCommand(market, 'funding-aggregated [symbol]', 'Current funding rates of the same market across venues')
    .action(action(async (symbol: string | undefined) => bySymbol(await publicClient().getAggregatedFundingRates(), symbol)));

  readCommand(market, 'fees', 'Fee tiers (maker/taker rates)').action(action(async () => publicClient().getFeeLevels()));

  readCommand(market, 'loan-pool', 'Unified-margin loan pool: utilization, borrow/lend rates')
    .action(action(async () => publicClient().getLoanPool()));

  readCommand(market, 'spot-assets', 'Spot collateral assets (LTV, collateral eligibility)')
    .option('--include-inactive', 'include inactive assets')
    .option('--collateral-only', 'only collateral-enabled assets')
    .action(
      action(async (o) => publicClient().getSpotAssets({ includeInactive: o.includeInactive, collateralEnabledOnly: o.collateralOnly })),
    );

  readCommand(market, 'bridge [symbol]', 'Bridge parameters: minimum deposit, withdrawal fee, mint, decimals')
    .action(action(async (symbol: string | undefined) => (symbol ? publicClient().getBridgeParameters(symbol) : publicClient().getBridgeInfo())));

  readCommand(market, 'sparklines', 'Compact close-price series')
    .option('--symbols <list>', 'comma separated (default: all)', parseList)
    .option('-i, --interval <interval>', 'candle interval (default 1h)', oneOf(CANDLE_INTERVALS, 'interval'))
    .option('--points <n>', 'points per symbol (default 16, max 168)', int('points'))
    .action(action(async (o) => publicClient().getSparklines({ symbols: o.symbols, interval: o.interval, points: o.points })));
}
