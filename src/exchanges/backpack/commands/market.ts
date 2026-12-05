import { Command } from 'commander';
import { parseInteger, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  DATA_SOURCES,
  DEPTH_LIMITS,
  KLINE_INTERVAL_SECONDS,
  KLINE_INTERVALS,
  KLINE_PRICE_TYPES,
  KLINES_MAX_BARS,
  TICKER_INTERVALS,
} from '../constants';
import type { BackpackDataSource, BackpackKlinePriceType } from '../types';
import { act, enumOf, parseMarketType, parseMarketTypes, parseNonNegInt, publicClient, timeOpt } from './shared';

const parseSource = enumOf(DATA_SOURCES, 'source');
const parseTickerInterval = enumOf(TICKER_INTERVALS, 'interval');
const parseDepthLimit = enumOf(DEPTH_LIMITS, 'limit');
const parsePriceType = enumOf(KLINE_PRICE_TYPES, 'price-type');
const parseKlineInterval = enumOf(KLINE_INTERVALS, 'interval');

/**
 * Resolve CLI kline flags into a request window (seconds). Without --start/--count the last 100 bars are fetched.
 * A single request covers at most 2000 bars; wider windows need --paginate.
 */
export function resolveKlineWindow(
  o: { interval: string; start?: number; end?: number; count?: number; paginate?: boolean },
  nowMs: number,
): { startTime: number; endTime?: number; maxBars?: number; paginate: boolean } {
  const secs = KLINE_INTERVAL_SECONDS[o.interval];
  if (!secs) throw new ActionableError(`unknown interval "${o.interval}"`, `use one of ${KLINE_INTERVALS.join(', ')}`);
  if (o.count !== undefined && o.count <= 0) throw new ActionableError('--count must be a positive integer');
  let endTime = o.end !== undefined ? Math.floor(o.end / 1000) : undefined;
  let startTime: number;
  let count = o.count;
  if (o.start !== undefined) {
    startTime = Math.floor(o.start / 1000);
  } else {
    count ??= 100;
    endTime ??= Math.floor(nowMs / 1000);
    startTime = endTime - count * secs;
  }
  const effectiveEnd = endTime ?? Math.floor(nowMs / 1000);
  if (effectiveEnd <= startTime) throw new ActionableError('--start must be before --end');
  const bars = Math.ceil((effectiveEnd - startTime) / secs);
  if (!o.paginate && bars > KLINES_MAX_BARS) {
    throw new ActionableError(
      `the range spans ~${bars} bars but one request returns at most ${KLINES_MAX_BARS}`,
      'add --paginate to fetch it in windows',
    );
  }
  return { startTime, endTime, maxBars: o.paginate ? count : undefined, paginate: !!o.paginate };
}

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Market data and system info (public, no credentials)');

  readCommand(market, 'status', 'Exchange status (Ok | Maintenance)').action(act(() => publicClient().getStatus()));
  readCommand(market, 'ping', 'Ping the API').action(act(() => publicClient().ping()));
  readCommand(market, 'time', 'Server time (epoch ms)').action(act(() => publicClient().getTime()));
  readCommand(market, 'wallets', "The exchange's blockchain wallets and addresses").action(act(() => publicClient().getWallets()));

  readCommand(market, 'assets', 'Assets with per-chain deposit/withdrawal limits and fees')
    .option('--country <code>', 'ISO 3166-1 alpha-2 code: only assets available there')
    .action(act((opts) => publicClient().getAssets({ country: opts.country })));

  readCommand(market, 'collateral', 'Collateral parameters per asset (haircut, IMF/MMF functions)').action(
    act(() => publicClient().getCollateralParameters()),
  );

  readCommand(market, 'list', 'Markets with filters (tick/step size, funding bounds, state)')
    .alias('markets')
    .option('--type <types>', 'market types, comma separated: SPOT,PERP,IPERP,DATED,PREDICTION,RFQ (default SPOT+PERP)', parseMarketTypes)
    .action(act((opts) => publicClient().getMarkets({ marketType: opts.type })));

  readCommand(market, 'info <symbol>', 'One market, e.g. SOL_USDC or SOL_USDC_PERP').action(
    act((symbol: string) => publicClient().getMarket(symbol)),
  );

  readCommand(market, 'ticker <symbol>', '24h (or 1w) ticker for one market')
    .option('-i, --interval <interval>', '1d | 1w', parseTickerInterval)
    .option('--source <source>', 'Venue | External (tokenized stocks, 1d only)', parseSource)
    .action(act((symbol: string, opts) => publicClient().getTicker({ symbol, interval: opts.interval, source: opts.source })));

  readCommand(market, 'tickers', 'Tickers for every market')
    .option('-i, --interval <interval>', '1d | 1w', parseTickerInterval)
    .option('--source <source>', 'Venue | External (tokenized stocks, 1d only)', parseSource)
    .action(act((opts) => publicClient().getTickers({ interval: opts.interval, source: opts.source })));

  readCommand(market, 'depth <symbol>', 'Order book snapshot (up to 5000 levels per side)')
    .alias('orderbook')
    .option('--limit <n>', `levels per side: ${DEPTH_LIMITS.join(', ')}`, parseDepthLimit)
    .action(act((symbol: string, opts) => publicClient().getDepth({ symbol, limit: opts.limit })));

  readCommand(market, 'klines <symbol>', `OHLCV candles (≤${KLINES_MAX_BARS} per request; --paginate for more)`)
    .alias('candles')
    .requiredOption('-i, --interval <interval>', KLINE_INTERVALS.join(', '), parseKlineInterval)
    .option('--start <time>', 'start (epoch ms/s or date); default: --count bars before --end', timeOpt('start'))
    .option('--end <time>', 'end (epoch ms/s or date); default now', timeOpt('end'))
    .option('--count <n>', 'number of most recent bars (default 100 when --start is absent)', (v) => parseInteger(v, 'count'))
    .option('--paginate', `walk ${KLINES_MAX_BARS}-bar windows to cover longer ranges`)
    .option('--price-type <type>', 'Last | Index | Mark', parsePriceType)
    .option('--source <source>', 'Venue | External (tokenized stocks, Last only)', parseSource)
    .option('--no-fill', 'External source only: skip buckets without a bar')
    .action(
      act(async (symbol: string, opts) => {
        const w = resolveKlineWindow(opts, Date.now());
        const base = {
          symbol,
          interval: opts.interval as string,
          startTime: w.startTime,
          endTime: w.endTime,
          priceType: opts.priceType as BackpackKlinePriceType | undefined,
          source: opts.source as BackpackDataSource | undefined,
          fill: opts.fill === false ? false : undefined,
        };
        const client = publicClient();
        return w.paginate ? client.getKlinesRange({ ...base, maxBars: w.maxBars }) : client.getKlines(base);
      }),
    );

  readCommand(market, 'mark-prices [symbol]', 'Mark price, index price and funding rate')
    .option('--market-type <type>', 'market type (default PERP)', parseMarketType)
    .action(act((symbol: string | undefined, opts) => publicClient().getMarkPrices({ symbol, marketType: opts.marketType })));

  readCommand(market, 'open-interest [symbol]', 'Open interest (all futures markets when no symbol)').action(
    act((symbol: string | undefined) => publicClient().getOpenInterest({ symbol })),
  );

  readCommand(market, 'funding-rates <symbol>', 'Funding interval rate history')
    .option('--limit <n>', 'max rows (default 100, max 10000)', (v) => parseNonNegInt(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseNonNegInt(v, 'offset'))
    .action(act((symbol: string, opts) => publicClient().getFundingIntervalRates({ symbol, limit: opts.limit, offset: opts.offset })));

  readCommand(market, 'trades <symbol>', 'Most recent public trades')
    .option('--limit <n>', 'max rows (default 100, max 1000)', (v) => parseNonNegInt(v, 'limit'))
    .action(act((symbol: string, opts) => publicClient().getRecentTrades({ symbol, limit: opts.limit })));

  readCommand(market, 'trade-history <symbol>', 'Historical public trades (offset + limit ≤ 10000)')
    .option('--limit <n>', 'max rows (default 100, max 1000)', (v) => parseNonNegInt(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseNonNegInt(v, 'offset'))
    .action(act((symbol: string, opts) => publicClient().getHistoricalTrades({ symbol, limit: opts.limit, offset: opts.offset })));
}
