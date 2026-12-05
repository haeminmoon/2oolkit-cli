import type { Command } from 'commander';
import { readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  CANDLE_INTERVALS,
  CURRENCIES,
  MARKET_COUNTRIES,
  MAX_CANDLES,
  MAX_RANKINGS,
  MAX_TRADES,
  RANKING_DURATIONS,
  RANKING_TYPES,
  type TossRankingDuration,
  type TossRankingType,
} from '../constants';
import type { TossCandlePageResponse, TossInvestorTradingRankingResponse, TossOrderbookResponse } from '../types';
import { enumArg, intArg, parseDate, parseDateTime, parseSymbol, parseSymbols, run, tossClient, view } from './shared';

/** RANKING params → request (TOP_GAINERS / TOP_LOSERS reject `realtime`). Exported for tests. */
export function buildRankingParams(o: {
  type: TossRankingType;
  market: 'KR' | 'US';
  duration: TossRankingDuration;
  excludeCaution?: boolean;
  count?: number;
}) {
  if ((o.type === 'TOP_GAINERS' || o.type === 'TOP_LOSERS') && o.duration === 'realtime') {
    throw new ActionableError(`${o.type} does not support --duration realtime (use 1d … 1y)`);
  }
  return {
    type: o.type,
    marketCountry: o.market,
    duration: o.duration,
    excludeInvestmentCaution: o.excludeCaution ? true : undefined,
    count: o.count,
  };
}

/** Orderbook as rows (asks high → low above bids high → low) for table output. */
export function orderbookRows(ob: TossOrderbookResponse): Array<Record<string, string>> {
  const asks = [...ob.asks].reverse().map((a) => ({ side: 'ask', price: a.price, volume: a.volume }));
  const bids = ob.bids.map((b) => ({ side: 'bid', price: b.price, volume: b.volume }));
  return [...asks, ...bids];
}

export function candleRows(page: TossCandlePageResponse) {
  return page.candles.map((c) => ({
    time: c.timestamp,
    open: c.openPrice,
    high: c.highPrice,
    low: c.lowPrice,
    close: c.closePrice,
    volume: c.volume,
    currency: c.currency,
  }));
}

export function registerMarket(cmd: Command): void {
  const market = cmd.command('market').description('Quotes, candles, FX, market calendars and rankings');

  readCommand(market, 'price <symbols>', 'Last price for up to 200 symbols, e.g. 005930,AAPL')
    .alias('ticker')
    .action(run(async (symbols: string) => tossClient().getPrices(parseSymbols(symbols))));

  readCommand(market, 'orderbook <symbol>', 'Order book (KR: KRX+NXT integrated; US: partial venues, not NBBO)')
    .action(
      run(async (symbol: string, opts) => {
        const ob = await tossClient().getOrderbook(parseSymbol(symbol));
        return view(opts, ob, orderbookRows);
      }),
    );

  readCommand(market, 'trades <symbol>', "Today's most recent fills")
    .option('--count <n>', `number of trades (1-${MAX_TRADES}, default 50)`, intArg('count', 1, MAX_TRADES))
    .action(run(async (symbol: string, opts) => tossClient().getTrades({ symbol: parseSymbol(symbol), count: opts.count })));

  readCommand(market, 'price-limits <symbol>', "Today's upper/lower price limits (null for US)")
    .alias('limits')
    .action(run(async (symbol: string) => tossClient().getPriceLimit(parseSymbol(symbol))));

  readCommand(market, 'candles <symbol>', 'OHLCV candles, newest first (1m: bar end time; 1d: local trading day)')
    .option('-i, --interval <interval>', '1m | 1d', enumArg(CANDLE_INTERVALS, 'interval'), '1d')
    .option('--count <n>', `bars (1-${MAX_CANDLES}; with --paginate: total to fetch)`, intArg('count', 1, 100_000))
    .option('--before <time>', 'inclusive upper bound: a nextBefore cursor, ISO 8601, epoch or date')
    .option('--no-adjusted', 'raw prices instead of split/dividend-adjusted')
    .option('--paginate', `follow nextBefore past ${MAX_CANDLES} bars until --count is reached`)
    .action(
      run(async (symbol: string, opts) => {
        const base = {
          symbol: parseSymbol(symbol),
          interval: opts.interval,
          before: opts.before ? parseDateTime(opts.before, 'before') : undefined,
          adjusted: opts.adjusted === false ? false : undefined,
        };
        if (!opts.paginate && opts.count > MAX_CANDLES) {
          throw new ActionableError(`--count is capped at ${MAX_CANDLES} per request`, 'add --paginate to fetch more');
        }
        const client = tossClient();
        const page = opts.paginate
          ? await client.getCandlesPaged({ ...base, total: opts.count ?? MAX_CANDLES })
          : await client.getCandles({ ...base, count: opts.count });
        return view(opts, page, candleRows, (p) => p.nextBefore);
      }),
    );

  readCommand(market, 'exchange-rate', 'KRW↔USD indicative rate (updated every minute)')
    .alias('fx')
    .option('--base <currency>', 'KRW | USD', enumArg(CURRENCIES, 'base'), 'USD')
    .option('--quote <currency>', 'KRW | USD', enumArg(CURRENCIES, 'quote'), 'KRW')
    .option('--at <time>', 'rate at a past instant (ISO 8601, epoch or date)')
    .action(
      run(async (opts) =>
        tossClient().getExchangeRate({
          baseCurrency: opts.base,
          quoteCurrency: opts.quote,
          dateTime: opts.at ? parseDateTime(opts.at, 'at') : undefined,
        }),
      ),
    );

  readCommand(market, 'calendar [market]', 'Sessions for the previous / current / next business day (KR or US; times in KST)')
    .option('--date <date>', 'reference date YYYY-MM-DD (US: US local date)')
    .action(
      run(async (m: string | undefined, opts) => {
        const country = enumArg(MARKET_COUNTRIES, 'market')(m ?? 'KR');
        const date = opts.date ? parseDate(opts.date) : undefined;
        const client = tossClient();
        return country === 'KR' ? client.getKrMarketCalendar(date) : client.getUsMarketCalendar(date);
      }),
    );

  readCommand(market, 'rankings', 'Top 100 by trading amount / volume / change rate')
    .requiredOption('-t, --type <type>', RANKING_TYPES.join(' | '), enumArg(RANKING_TYPES, 'type'))
    .option('-m, --market <market>', 'KR | US', enumArg(MARKET_COUNTRIES, 'market'), 'KR')
    .option('-d, --duration <duration>', RANKING_DURATIONS.join(' | '), enumArg(RANKING_DURATIONS, 'duration'), '1d')
    .option('--exclude-caution', 'exclude investment-caution stocks')
    .option('--count <n>', `1-${MAX_RANKINGS} (default 100)`, intArg('count', 1, MAX_RANKINGS))
    .action(
      run(async (opts) => {
        const res = await tossClient().getRankings(
          buildRankingParams({ type: opts.type, market: opts.market, duration: opts.duration, excludeCaution: opts.excludeCaution, count: opts.count }),
        );
        return view(opts, res, (r) => r.rankings.map((x) => ({ rank: x.rank, symbol: x.symbol, ...x.price, tradingVolume: x.tradingVolume, tradingAmount: x.tradingAmount, currency: x.currency })));
      }),
    );

  readCommand(market, 'investor-rankings', 'KR net buy / net sell leaders by foreigner, institution, individual')
    .option('--count <n>', `rows per list (1-${MAX_RANKINGS})`, intArg('count', 1, MAX_RANKINGS))
    .action(
      run(async (opts) => {
        const res = await tossClient().getInvestorTradingRankings({ count: opts.count });
        return view(opts, res, investorRankingRows);
      }),
    );
}

export function investorRankingRows(r: TossInvestorTradingRankingResponse) {
  return (['foreigner', 'institution', 'individual'] as const).flatMap((investor) => [
    ...(r[investor]?.netBuyRankings ?? []).map((x) => ({ investor, list: 'netBuy', rank: x.rank, symbol: x.symbol, amount: x.netBuyAmount, rankedAt: r[investor].rankedAt })),
    ...(r[investor]?.netSellRankings ?? []).map((x) => ({ investor, list: 'netSell', rank: x.rank, symbol: x.symbol, amount: x.netSellAmount, rankedAt: r[investor].rankedAt })),
  ]);
}
