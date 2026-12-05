import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseTime, readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import { CANDLE_TIMEFRAMES } from '../constants';
import { effectiveMarginFraction, maxLeverage } from '../margin';
import type { ArcusMarketInfo, GetMarketsResponse } from '../types';
import { parseAddress, publicClient, toUs, withWindow } from './shared';

/** Compact columns for `market list` in table mode (`--json` prints the full payload). */
export function summarizeMarkets(markets: ArcusMarketInfo[]) {
  return markets.map((m) => ({
    market: m.marketDisplayName,
    id: m.marketId,
    status: m.status,
    category: m.category,
    mark: m.markPrice,
    oracle: m.oraclePrice,
    tick: m.tickSize,
    step: m.stepSize,
    minNotional: m.minOrderNotional,
    maxLev: maxLeverage(m),
    funding1h: m.fundingRate,
    vol24h: m.volume24hNotional,
  }));
}

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public, no credentials)');

  readCommand(market, 'info', 'Service metadata and endpoint list (GET /)').action(action(async () => publicClient().getServiceInfo()));

  readCommand(market, 'health', 'Liveness check (GET /health)').action(action(async () => publicClient().getHealth()));

  readCommand(market, 'time', 'Server time in nanoseconds').action(action(async () => publicClient().getServerTime()));

  readCommand(market, 'list', 'Every market (table: summary columns; --json: full MarketInfo)')
    .option('--category <c>', 'filter: CRYPTO, EQUITIES, INDICES, COMMODITIES, FOREX (client-side)')
    .option('--online', 'only ONLINE markets (client-side)')
    .action(
      action(async (opts) => {
        const res = (await publicClient().getMarkets()) as GetMarketsResponse;
        let markets = res.markets ?? [];
        if (opts.category) markets = markets.filter((m) => String(m.category).toUpperCase() === String(opts.category).toUpperCase());
        if (opts.online) markets = markets.filter((m) => m.status === 'ONLINE');
        if (isJson(opts)) return opts.category || opts.online ? { markets } : res;
        return summarizeMarkets(markets);
      }),
    );

  readCommand(market, 'get <market>', 'Full MarketInfo for one market (display name or id)').action(
    action(async (m: string) => publicClient().getMarket(m)),
  );

  readCommand(market, 'margin <market>', 'Margin fractions and the effective IMF for a leverage (max of 1/lev, IMF, off-hours IMF)')
    .option('--leverage <n>', 'intended leverage', (v) => parseInteger(v, 'leverage'))
    .action(
      action(async (m: string, opts) => {
        const info = await publicClient().getMarket(m);
        const lev = opts.leverage ?? maxLeverage(info) ?? 1;
        return {
          market: info.marketDisplayName,
          initialMarginFraction: info.initialMarginFraction,
          offHoursInitialMarginFraction: info.offHoursInitialMarginFraction,
          maintenanceMarginFraction: info.maintenanceMarginFraction,
          maxLeverage: maxLeverage(info),
          leverage: lev,
          effectiveInitialMarginFraction: effectiveMarginFraction(lev, info.initialMarginFraction, info.offHoursInitialMarginFraction),
        };
      }),
    );

  readCommand(market, 'mids', 'Mid prices by market')
    .option('-s, --symbol <market>', 'one market')
    .action(action(async (opts) => publicClient().getMids(opts.symbol)));

  readCommand(market, 'prices', 'Oracle and mark prices by marketId')
    .option('-s, --symbol <market>', 'one market')
    .action(action(async (opts) => publicClient().getPrices(opts.symbol)));

  readCommand(market, 'bbo <market>', 'Best bid / offer').action(action(async (m: string) => publicClient().getBbo(m)));

  readCommand(market, 'orderbook <market>', 'L2 order book snapshot')
    .option('--levels <n>', 'levels per side 1-100 (default 20)', (v) => parseInteger(v, 'levels'))
    .option('--sig-figs <n>', 'aggregate to 2-5 significant figures', (v) => parseInteger(v, 'sig-figs'))
    .option('--round-step <n>', '1 | 2 | 5 (with --sig-figs 5)', (v) => parseInteger(v, 'round-step'))
    .action(action(async (m: string, opts) => publicClient().getOrderbook({ market: m, nLevels: opts.levels, sigFigs: opts.sigFigs, roundStep: opts.roundStep })));

  withWindow(readCommand(market, 'trades <market>', 'Recent public trades, newest first')).action(
    action(async (m: string, opts) => publicClient().getTrades({ market: m, limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) })),
  );

  readCommand(market, 'trade <tradeId>', 'One public trade by id')
    .requiredOption('-s, --symbol <market>', 'market of the trade (required by the API)')
    .action(action(async (id: string, opts) => publicClient().getTrade(id, opts.symbol)));

  readCommand(market, 'candles <market>', 'OHLCV candles (production returns newest first)')
    .option('-i, --interval <tf>', CANDLE_TIMEFRAMES.join(', '), oneOf(CANDLE_TIMEFRAMES, 'interval'), '1h')
    .option('--start <time>', 'from (exclusive with --countback)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'to (default now)', (v) => parseTime(v, 'end'))
    .option('--countback <n>', 'closed bars ending at --end (≤ 1500)', (v) => parseInteger(v, 'countback'))
    .action(
      action(async (m: string, opts) =>
        publicClient().getCandles({ market: m, timeframe: opts.interval, from: toUs(opts.start), to: toUs(opts.end), countback: opts.countback }),
      ),
    );

  withWindow(readCommand(market, 'funding-rates <market>', 'Historical hourly funding rates')).action(
    action(async (m: string, opts) => publicClient().getFundingRates({ market: m, limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) })),
  );

  readCommand(market, 'fee-tiers', 'Exchange-wide fee tier table').action(action(async () => publicClient().getFeeTiers()));

  readCommand(market, 'fee-schedules', 'Per-market maker/taker fees by tier')
    .option('-s, --symbol <market>', 'one market')
    .action(action(async (opts) => publicClient().getMarketFeeSchedules(opts.symbol)));

  readCommand(market, 'commission-rates', 'Referral commission rate schedule').action(action(async () => publicClient().getCommissionRates()));

  readCommand(market, 'corporate-actions', 'Stock splits and stock dividends (all markets, or one)')
    .option('-s, --symbol <market>', 'one market')
    .option('--limit <n>', 'page size (≤ 1000)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <c>', 'nextCursor of the previous page')
    .action(
      action(async (opts) =>
        opts.symbol ? publicClient().getMarketCorporateActions(opts.symbol) : publicClient().getCorporateActions({ limit: opts.limit, cursor: opts.cursor }),
      ),
    );

  readCommand(market, 'spot-assets', 'Spot collateral assets (LTVs, caps, token contracts)')
    .option('--asset <name|id>', 'one asset, e.g. SPY-USD-SPOT or 1')
    .action(action(async (opts) => publicClient().getSpotAssets(opts.asset)));

  readCommand(market, 'lending', 'Global lending attributes (borrow caps, rate, index, utilization)').action(
    action(async () => publicClient().getLendingAttributes()),
  );

  readCommand(market, 'leaderboard', 'All-traders leaderboard')
    .option('--window <w>', 'all | 30d | 24h', oneOf(['all', '30d', '24h'] as const, 'window'))
    .option('--sort-by <k>', 'volume | pnl | fees', oneOf(['volume', 'pnl', 'fees'] as const, 'sort-by'))
    .option('--address <0x…>', 'include this address’s row', parseAddress)
    .option('--limit <n>', 'rows (≤ 100)', (v) => parseInteger(v, 'limit'))
    .action(action(async (opts) => publicClient().getLeaderboard({ window: opts.window, sortBy: opts.sortBy, address: opts.address, limit: opts.limit })));
}
