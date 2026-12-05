import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseList, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BITHUMB_LEGACY_CANDLE_INTERVALS, BITHUMB_LIMITS } from '../constants';
import { parseBithumbInterval, splitBithumbMarket } from './builders';
import { publicClient } from './shared';

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Public market data (no credentials)');

  readCommand(market, 'list', 'List every trading pair')
    .option('--no-details', 'omit the market_warning (CAUTION) flag')
    .action(action(async (opts) => publicClient().getMarkets(opts.details)));

  readCommand(market, 'ticker <markets>', 'Current price snapshot, e.g. KRW-BTC,KRW-ETH (max 200)')
    .action(
      action(async (markets: string) => {
        const list = parseList(markets);
        if (list.length > BITHUMB_LIMITS.tickerMarkets) throw new ActionableError(`at most ${BITHUMB_LIMITS.tickerMarkets} markets per request`);
        return publicClient().getTicker(list);
      }),
    );

  readCommand(market, 'orderbook <markets>', 'Order book for one or more pairs')
    .action(action(async (markets: string) => publicClient().getOrderbook(parseList(markets))));

  readCommand(market, 'trades <market>', 'Recent trades')
    .option('--count <n>', 'number of trades (1-500)', (v) => parseInteger(v, 'count'))
    .option('--to <HHmmss>', 'trades before this time (KST, HHmmss or HH:mm:ss)')
    .option('--cursor <sequential_id>', 'pagination cursor (sequential_id of the last row)')
    .option('--days-ago <n>', 'look back 1-7 days', (v) => parseInteger(v, 'days-ago'))
    .action(
      action(async (m: string, opts) =>
        publicClient().getTrades({ market: m, count: opts.count, to: opts.to, cursor: opts.cursor, daysAgo: opts.daysAgo }),
      ),
    );

  readCommand(market, 'candles <market>', 'OHLCV candles, newest first')
    .option('-i, --interval <interval>', '1m,3m,5m,10m,15m,30m,60m,240m, 1d, 1w, 1M', '1d')
    .option('--count <n>', 'number of candles (max 200)', (v) => parseInteger(v, 'count'))
    .option('--to <time>', 'exclusive end time, KST (yyyy-MM-dd HH:mm:ss or yyyy-MM-ddTHH:mm:ss)')
    .option('--converting-price-unit <ccy>', 'daily candles of non-KRW pairs: add converted_trade_price (KRW)')
    .action(
      action(async (m: string, opts) => {
        const { unit, minutes } = parseBithumbInterval(opts.interval);
        return publicClient().getCandles(unit, { market: m, minutes, count: opts.count, to: opts.to, convertingPriceUnit: opts.convertingPriceUnit });
      }),
    );

  readCommand(market, 'legacy-candles <market>', 'Candles incl. the 6h/12h intervals the JWT API lacks, oldest first (legacy /public/candlestick)')
    .option('-i, --interval <interval>', BITHUMB_LEGACY_CANDLE_INTERVALS.join(', '), oneOf(BITHUMB_LEGACY_CANDLE_INTERVALS, 'interval'), '24h')
    .option('--count <n>', 'number of candles (1-200, default 200)', (v) => parseInteger(v, 'count'))
    .action(
      action(async (m: string, opts) => {
        const { order_currency, payment_currency } = splitBithumbMarket(m);
        if (opts.count !== undefined && (opts.count < 1 || opts.count > 200)) throw new ActionableError('--count must be 1-200');
        return publicClient().getLegacyCandlestick(order_currency, payment_currency, opts.interval, opts.count);
      }),
    );

  readCommand(market, 'warnings', 'Pairs under investor alert (type and step)')
    .action(action(async () => publicClient().getWarnings()));

  readCommand(market, 'notices', 'Latest exchange notices')
    .option('--count <n>', 'number of notices (1-20, default 5)', (v) => parseInteger(v, 'count'))
    .action(action(async (opts) => publicClient().getNotices(opts.count)));
}
