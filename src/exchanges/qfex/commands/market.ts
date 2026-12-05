import type { Command } from 'commander';
import { action, oneOf, parseInteger, readCommand } from '../../../core/cli';
import { cleanOrderbook } from '../client';
import { QFEX_CANDLE_MINUTES, QFEX_HOLIDAY_MARKETS } from '../constants';
import { parseIso, parseResolution, parseSymbol, publicClient, rows } from './shared';

const HOUR = 3_600_000;

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public REST, no credentials)');

  readCommand(market, 'list', 'Symbols with reference data (tick/lot size, quantity limits, live price band, status)')
    .option('-s, --symbol <symbol>', 'one symbol, e.g. AAPL-USD', parseSymbol)
    .option('--status <status>', 'filter: ACTIVE | INACTIVE | DELISTED')
    .option('--full', 'keep market_hours / open_interest_limits (verbose)')
    .action(
      action(async (opts) => {
        let data = await publicClient().getRefdata(opts.symbol);
        if (opts.status) data = data.filter((r) => r.status === String(opts.status).toUpperCase());
        if (opts.full || opts.symbol) return data;
        return data.map(({ market_hours: _mh, open_interest_limits: _oi, order_time_in_force: _t, order_types: _o, ...rest }) => rest);
      }),
    );

  readCommand(market, 'info <symbol>', 'Full reference data of one symbol (incl. market hours and OI limits)')
    .action(action(async (symbol: string) => publicClient().getMarket(parseSymbol(symbol))));

  readCommand(market, 'tickers', 'Last price, 24h volume, open interest, index price and funding for every symbol')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(action(async (opts) => publicClient().getContracts(opts.symbol)));

  readCommand(market, 'ticker <symbol>', 'Contract stats of one symbol (last/index price, volume, OI, current & next funding)')
    .action(
      action(async (symbol: string) => {
        const s = parseSymbol(symbol);
        const [c] = await publicClient().getContracts(s);
        return c ?? null;
      }),
    );

  readCommand(market, 'orderbook <symbol>', 'Order book depth (REST; empty padding levels removed unless --raw)')
    .option('-d, --depth <n>', 'levels per side', (v) => parseInteger(v, 'depth'), 10)
    .option('--raw', 'raw exchange payload (includes zero-quantity tick padding)')
    .action(
      action(async (symbol: string, opts) => {
        const book = await publicClient().getOrderbook(parseSymbol(symbol));
        if (opts.raw) return book;
        const clean = cleanOrderbook(book);
        return { ...clean, bids: clean.bids.slice(0, opts.depth), asks: clean.asks.slice(0, opts.depth) };
      }),
    );

  readCommand(market, 'bbo <symbol>', 'Best bid/offer, mid and spread (from the REST book)')
    .action(action(async (symbol: string) => publicClient().getBbo(parseSymbol(symbol))));

  readCommand(market, 'candles <symbol>', 'OHLCV candles, newest first')
    .option('-i, --interval <interval>', '1m,5m,15m,30m,1h,4h,1d (or 1MIN,5MINS,…)', parseResolution, '1HOUR')
    .option('--start <time>', 'range start (ISO / epoch); default: --count intervals before --end', (v) => parseIso(v, 'start'))
    .option('--end <time>', 'range end (default now)', (v) => parseIso(v, 'end'))
    .option('--count <n>', 'number of candles when --start is omitted (default 100)', (v) => parseInteger(v, 'count'))
    .action(
      action(async (symbol: string, opts) => {
        const to = opts.end ? Date.parse(opts.end) : Date.now();
        const count: number = opts.count ?? 100;
        const minutes = QFEX_CANDLE_MINUTES[opts.interval as keyof typeof QFEX_CANDLE_MINUTES];
        const from = opts.start ?? to - (count + 1) * minutes * 60_000;
        const candles = await publicClient().getCandles(parseSymbol(symbol), { resolution: opts.interval, from, to });
        return opts.start ? candles : candles.slice(0, count);
      }),
    );

  const historic = (name: string, description: string, intervalFlag: 'minutes' | 'string', fetch: (symbol: string, o: any) => Promise<unknown>) => {
    const c = readCommand(market, `${name} <symbol>`, description)
      .option('--start <time>', 'range start (default 24h ago)', (v) => parseIso(v, 'start'))
      .option('--end <time>', 'range end (default now)', (v) => parseIso(v, 'end'));
    if (intervalFlag === 'minutes') c.option('--interval-minutes <n>', 'bucket size in minutes', (v) => parseInteger(v, 'interval-minutes'), 60);
    else c.option('-i, --interval <interval>', 'bucket, e.g. 1m, 5m, 1h, 1d', '1h');
    c.action(
      action(async (symbol: string, opts) => {
        const to = opts.end ?? Date.now();
        const from = opts.start ?? Date.now() - 24 * HOUR;
        return fetch(parseSymbol(symbol), { ...opts, from, to });
      }),
    );
  };

  historic('funding-history', 'Historic funding rates (decimal fractions, forward-filled)', 'minutes', (s, o) =>
    publicClient().getFundingHistory(s, { intervalMinutes: o.intervalMinutes, from: o.from, to: o.to }),
  );
  historic('open-interest', 'Historic open interest (forward-filled)', 'minutes', (s, o) =>
    publicClient().getOpenInterestHistory(s, { intervalMinutes: o.intervalMinutes, from: o.from, to: o.to }),
  );
  historic('taker-volume', 'Historic taker buy/sell quantity and notional', 'minutes', (s, o) =>
    publicClient().getTakerVolumeHistory(s, { intervalMinutes: o.intervalMinutes, from: o.from, to: o.to }),
  );
  historic('underlier', 'Historic underlier (reference market) OHLC', 'string', (s, o) =>
    publicClient().getUnderlierHistory(s, { interval: o.interval, from: o.from, to: o.to }),
  );
  historic('long-short', 'Historic long vs short user counts', 'string', (s, o) =>
    publicClient().getLongShortHistory(s, { interval: o.interval, from: o.from, to: o.to }),
  );

  readCommand(market, 'funding-schedule', 'Weekly funding-accrual hours per instrument (local time zone)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(action(async (opts) => publicClient().getFundingSchedules(opts.symbol)));

  readCommand(market, 'leverage', 'Public leverage tiers, position caps and margin-mode availability (default margin group)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(action(async (opts) => publicClient().getLeverageLimits(opts.symbol)));

  readCommand(market, 'settlement-prices', 'Current and historic settlement prices and ratios')
    .option('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .option('--start <time>', 'from', (v) => parseIso(v, 'start'))
    .option('--end <time>', 'to', (v) => parseIso(v, 'end'))
    .option('--limit <n>', '1-1000 (default 100)', (v) => parseInteger(v, 'limit'))
    .action(action(async (opts) => rows(await publicClient().getSettlementPrices({ symbol: opts.symbol, start: opts.start, end: opts.end, limit: opts.limit }), opts)));

  readCommand(market, 'settlement-calendar <symbol>', 'Settlement calendar entry (dated future used by the oracle) at a time')
    .option('--time <time>', 'instant to look up (default now)', (v) => parseIso(v, 'time'))
    .action(action(async (symbol: string, opts) => publicClient().getSettlementCalendar({ symbol: parseSymbol(symbol), time: opts.time })));

  readCommand(market, 'holidays', 'Reference-market holidays (us_equities, us_futures, kr_equities, se_equities, jp_equities, cn_equities)')
    .requiredOption('--from <date>', 'first date, YYYY-MM-DD')
    .requiredOption('--to <date>', 'last date (≤ 366 days)')
    .option('--market <market>', QFEX_HOLIDAY_MARKETS.join(' | '), oneOf(QFEX_HOLIDAY_MARKETS, 'market'))
    .action(action(async (opts) => publicClient().getMarketHolidays({ from: opts.from, to: opts.to, market: opts.market })));

  readCommand(market, 'calendar', 'Earnings and economic calendar')
    .requiredOption('--from <date>', 'first date, YYYY-MM-DD')
    .requiredOption('--to <date>', 'last date (≤ 93 days)')
    .action(action(async (opts) => publicClient().getCalendar({ from: opts.from, to: opts.to })));

  readCommand(market, 'leaderboard', 'Public top-100 leaderboard')
    .option('--duration <d>', 'e.g. 1d, 1w, 1m, all (default 1w)')
    .option('--sort <s>', 'absolute (PnL) | return')
    .option('--query <username>', 'filter usernames within the top 100')
    .action(action(async (opts) => rows(await publicClient().getLeaderboard({ duration: opts.duration, sort: opts.sort, query: opts.query }), opts)));

  readCommand(market, 'exchange-stats', 'Exchange-wide volume and open interest (DefiLlama metrics)')
    .option('--start <time>', 'from (default 24h ago)', (v) => parseIso(v, 'start'))
    .option('--end <time>', 'to (default now)', (v) => parseIso(v, 'end'))
    .option('--interval-minutes <n>', 'bucket size in minutes', (v) => parseInteger(v, 'interval-minutes'), 60)
    .action(
      action(async (opts) =>
        rows(
          await publicClient().getExchangeMetrics({ from: opts.start ?? Date.now() - 24 * HOUR, to: opts.end, intervalMinutes: opts.intervalMinutes }),
          opts,
        ),
      ),
    );
}
