import type { Command } from 'commander';
import { action, oneOf, parseList, readCommand } from '../../../core/cli';
import { CANDLE_INTERVALS, CANDLE_TYPES, FUNDING_AGG_TYPES } from '../constants';
import { int, page, publicClient, rangeFrom, withKind, withRange } from './shared';

export function registerMarket(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public, no credentials)');

  withKind(readCommand(market, 'instruments', 'Instruments, filtered by kind/base/quote (all kinds by default)'))
    .option('--inactive', 'include inactive instruments')
    .option('--limit <n>', 'max rows (default 500)', int('limit'))
    .action(
      action(async (opts) =>
        publicClient().getInstruments({
          kind: opts.kind,
          base: opts.base,
          quote: opts.quote,
          isActive: opts.inactive ? undefined : true,
          limit: opts.limit,
        }),
      ),
    );

  readCommand(market, 'all-instruments', 'All instruments of the given kinds (default PERPETUAL only)')
    .option('--kind <kinds>', 'PERPETUAL,SPOT_SWAP,STABLE_PERP,… (or perp, spot, sfp)', parseList)
    .option('--inactive', 'include inactive instruments')
    .action(action(async (opts) => publicClient().getAllInstruments({ kinds: opts.kind, isActive: opts.inactive ? undefined : true })));

  readCommand(market, 'instrument <symbol>', 'One instrument (hash, decimals, tick/min size, min notional, funding interval)')
    .action(action(async (symbol: string) => publicClient().getInstrument(symbol)));

  readCommand(market, 'currencies', 'Currency ids and balance decimals').action(action(async () => publicClient().getCurrencies()));

  readCommand(market, 'ticker <symbol>', 'Ticker: prices, 24h volume, funding rate (in %), open interest')
    .action(action(async (symbol: string) => publicClient().getTicker(symbol)));

  readCommand(market, 'mini <symbol>', 'Mini ticker: best bid/ask, last, mark, index')
    .action(action(async (symbol: string) => publicClient().getMiniTicker(symbol)));

  readCommand(market, 'orderbook <symbol>', 'Order book levels')
    .option('--depth <n>', '10 | 50 | 100 | 500', (v) => Number(oneOf(['10', '50', '100', '500'] as const, 'depth')(v)), 10)
    .action(action(async (symbol: string, opts) => publicClient().getOrderbook(symbol, opts.depth)));

  readCommand(market, 'trades <symbol>', 'Most recent public trades')
    .option('--limit <n>', 'number of trades (max 1000)', int('limit'))
    .action(action(async (symbol: string, opts) => publicClient().getTrades(symbol, opts.limit)));

  withRange(readCommand(market, 'trade-history <symbol>', 'Public trade history (paginated)')).action(
    action(async (symbol: string, opts) => page(await publicClient().getTradeHistory({ instrument: symbol, ...rangeFrom(opts) }), opts)),
  );

  withRange(readCommand(market, 'candles <symbol>', 'OHLCV candles, newest first (paginated)'))
    .option('-i, --interval <interval>', Object.keys(CANDLE_INTERVALS).join(', '), '1h')
    .option('--type <type>', CANDLE_TYPES.join(' | ') + ' (spot: TRADE, MID)', (v) => oneOf(CANDLE_TYPES, 'type')(v.toUpperCase()), 'TRADE')
    .action(
      action(async (symbol: string, opts) =>
        page(await publicClient().getCandles({ instrument: symbol, interval: opts.interval, type: opts.type, ...rangeFrom(opts) }), opts),
      ),
    );

  withRange(readCommand(market, 'funding <symbol>', 'Funding rate history (rates in %)'))
    .option('--agg <type>', FUNDING_AGG_TYPES.join(' | '), (v) => oneOf(FUNDING_AGG_TYPES, 'agg')(v.toUpperCase()))
    .action(
      action(async (symbol: string, opts) =>
        page(await publicClient().getFundingRate({ instrument: symbol, aggType: opts.agg, ...rangeFrom(opts) }), opts),
      ),
    );

  readCommand(market, 'margin-rules <symbol>', 'Margin tiers / risk brackets of an instrument')
    .action(action(async (symbol: string) => publicClient().getMarginRules(symbol)));

  readCommand(market, 'assets', 'Supported assets').action(action(async () => publicClient().getSupportedAssets()));

  readCommand(market, 'collateral-assets', 'Collateral asset info (haircuts, caps)')
    .action(action(async () => publicClient().getAllCollateralAssetInfo()));

  readCommand(market, 'sfp-schedule', 'Stable-funding-perp trading schedule').action(action(async () => publicClient().getSfpTradingSchedule()));

  readCommand(market, 'time', 'Server time').action(
    action(async () => {
      const t = await publicClient().getServerTime();
      return { server_time: t.server_time, iso: new Date(Number(t.server_time)).toISOString() };
    }),
  );
}

