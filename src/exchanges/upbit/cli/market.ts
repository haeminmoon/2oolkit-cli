import type { Command } from 'commander';
import { action, parseInteger, parseList, readCommand } from '../../../core/cli';
import { parseUpbitInterval } from './builders';
import { publicClient } from './shared';

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Quotation API (public, no credentials)');

  readCommand(market, 'list', 'List every trading pair')
    .option('--no-details', 'omit warning/caution flags')
    .action(action(async (opts) => publicClient().getMarkets(opts.details)));

  readCommand(market, 'ticker <markets>', 'Current price snapshot, e.g. KRW-BTC,KRW-ETH')
    .action(action(async (markets: string) => publicClient().getTicker(parseList(markets))));

  readCommand(market, 'tickers', 'Snapshot of every pair quoted in the given currencies')
    .option('--quote <currencies>', 'quote currencies, comma separated', 'KRW')
    .action(action(async (opts) => publicClient().getTickerAll(parseList(opts.quote))));

  readCommand(market, 'orderbook <markets>', 'Order book for one or more pairs')
    .option('--level <unit>', 'price aggregation unit (KRW pairs only; see `market instruments`)')
    .option('--count <n>', 'number of price levels (default 30)', (v) => parseInteger(v, 'count'))
    .action(action(async (markets: string, opts) => publicClient().getOrderbook(parseList(markets), opts.level, opts.count)));

  readCommand(market, 'instruments <markets>', 'Tick size and supported orderbook levels per pair')
    .action(action(async (markets: string) => publicClient().getOrderbookInstruments(parseList(markets))));

  readCommand(market, 'levels <markets>', 'Supported orderbook grouping levels (deprecated by Upbit; use instruments)')
    .action(action(async (markets: string) => publicClient().getOrderbookSupportedLevels(parseList(markets))));

  readCommand(market, 'trades <market>', 'Recent trades')
    .option('--count <n>', 'number of trades (max 500)', (v) => parseInteger(v, 'count'))
    .option('--to <HHmmss>', 'last trade time (UTC, HHmmss or HH:mm:ss)')
    .option('--cursor <sequential_id>', 'pagination cursor')
    .option('--days-ago <n>', 'look back 1-7 days', (v) => parseInteger(v, 'days-ago'))
    .action(
      action(async (m: string, opts) =>
        publicClient().getTrades({ market: m, count: opts.count, to: opts.to, cursor: opts.cursor, daysAgo: opts.daysAgo }),
      ),
    );

  readCommand(market, 'candles <market>', 'OHLCV candles, newest first')
    .option('-i, --interval <interval>', '1s, 1m,3m,5m,10m,15m,30m,60m,240m, 1d, 1w, 1M, 1y', '1d')
    .option('--count <n>', 'number of candles (max 200)', (v) => parseInteger(v, 'count'))
    .option('--to <time>', 'exclusive end time, ISO 8601 (e.g. 2026-12-01T00:00:00+09:00)')
    .option('--converting-price-unit <ccy>', 'daily candles only: add converted_trade_price in this currency (KRW)')
    .action(
      action(async (m: string, opts) => {
        const { unit, minutes } = parseUpbitInterval(opts.interval);
        return publicClient().getCandles(unit, {
          market: m,
          minutes,
          count: opts.count,
          to: opts.to,
          convertingPriceUnit: opts.convertingPriceUnit,
        });
      }),
    );
}
