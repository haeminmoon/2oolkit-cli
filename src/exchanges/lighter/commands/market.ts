import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseList, readCommand } from '../../../core/cli';
import { LIGHTER_RESOLUTIONS, type LighterResolution } from '../types';
import { publicClient, timeOpt } from './shared';

const RES_MS: Record<LighterResolution, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
};

/**
 * Candle window from --start/--end/--count. The server prefers an explicit range over count_back, so
 * the range is sized to the bars requested (count_back alone can return far older bars).
 */
export function candleWindow(o: { resolution: LighterResolution; start?: number; end?: number; count?: number }, now = Date.now()) {
  const span = RES_MS[o.resolution];
  const end = o.end ?? now;
  const count = Math.min(Math.max(1, o.count ?? 100), 500);
  const start = o.start ?? end - span * (count - 1);
  if (!(end > start)) throw new Error('--end must be after --start');
  return { startTimestamp: start, endTimestamp: end, countBack: count };
}

export function registerMarket(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public): markets, order book, trades, candles, funding, stats');

  readCommand(market, 'list', 'Markets (symbol, id, type, status, fees, minimums)')
    .option('--type <type>', 'all | perp | spot', oneOf(['all', 'perp', 'spot'] as const, 'type'), 'all')
    .action(action(async (opts) => (await publicClient().getOrderBooks({ filter: opts.type })).order_books));

  readCommand(market, 'details [symbol]', 'Full market metadata (decimals, margin fractions, mark/index price, OI); all markets without a symbol')
    .option('--type <type>', 'all | perp | spot (without a symbol)', oneOf(['all', 'perp', 'spot'] as const, 'type'), 'all')
    .action(
      action(async (symbol: string | undefined, opts) => {
        const c = publicClient();
        if (!symbol) return c.getOrderBookDetails({ filter: opts.type });
        const m = await c.resolveMarket(symbol);
        const res = await c.getOrderBookDetails({ marketId: m.marketId });
        return [...(res.order_book_details ?? []), ...(res.spot_order_book_details ?? [])][0];
      }),
    );

  readCommand(market, 'book <symbol>', 'Order book: best resting orders per side, plus aggregated levels with --sig-figs')
    .option('--limit <n>', 'orders per side (1-250)', (v) => parseInteger(v, 'limit'), 20)
    .option('--sig-figs <n>', 'group levels by n significant figures of the mid (2-6)', (v) => parseInteger(v, 'sig-figs'))
    .option('--mantissa <m>', 'group size multiplier 1 | 2 | 5 (sig-figs 5 or 6)', (v) => parseInteger(v, 'mantissa'))
    .action(
      action(async (symbol: string, opts) => {
        const c = publicClient();
        const m = await c.resolveMarket(symbol);
        return c.getOrderBookOrders({ marketId: m.marketId, limit: opts.limit, nSigFigs: opts.sigFigs, mantissa: opts.mantissa });
      }),
    );

  readCommand(market, 'trades <symbol>', 'Recent trades')
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 50)
    .action(
      action(async (symbol: string, opts) => {
        const c = publicClient();
        const m = await c.resolveMarket(symbol);
        return (await c.getRecentTrades({ marketId: m.marketId, limit: opts.limit }) as { trades?: unknown[] }).trades;
      }),
    );

  const candleCmd = (name: string, desc: string) =>
    readCommand(market, `${name} <symbol>`, desc)
      .option('-i, --interval <res>', LIGHTER_RESOLUTIONS.join(' | '), oneOf(LIGHTER_RESOLUTIONS, 'interval'), '1h')
      .option('--start <time>', 'range start (epoch ms/s or ISO)', timeOpt)
      .option('--end <time>', 'range end (default now)', timeOpt)
      .option('--count <n>', 'bars when --start is omitted (max 500)', (v) => parseInteger(v, 'count'), 100);

  candleCmd('candles', 'Trade OHLCV candles (≤ 500; bars without trades are omitted)')
    .option('--timestamp-end', 'stamp each candle with its interval end')
    .option('--merge-mark-price', 'merge mark-price samples into the candles')
    .action(
      action(async (symbol: string, opts) => {
        const c = publicClient();
        const m = await c.resolveMarket(symbol);
        const w = candleWindow({ resolution: opts.interval, start: opts.start, end: opts.end, count: opts.count });
        return c.getCandles({ marketId: m.marketId, resolution: opts.interval, ...w, setTimestampToEnd: opts.timestampEnd, mergeMarkPrice: opts.mergeMarkPrice });
      }),
    );

  candleCmd('mark-candles', 'Mark price candles')
    .option('--connect-opens', 'open each candle at the previous close')
    .action(
      action(async (symbol: string, opts) => {
        const c = publicClient();
        const m = await c.resolveMarket(symbol);
        const w = candleWindow({ resolution: opts.interval, start: opts.start, end: opts.end, count: opts.count });
        return c.getMarkPriceCandles({ marketId: m.marketId, resolution: opts.interval, ...w, connectOpens: opts.connectOpens });
      }),
    );

  readCommand(market, 'price-charts [symbols]', 'Last 24h hourly prices (mark for perps, index for spot), comma separated')
    .action(
      action(async (symbols: string | undefined) => {
        const c = publicClient();
        const ids = symbols ? await Promise.all(parseList(symbols).map(async (s) => (await c.resolveMarket(s)).marketId)) : undefined;
        return c.getMarketPriceCharts(ids);
      }),
    );

  readCommand(market, 'fundings <symbol>', 'Funding history (rate = percent per hour)')
    .option('-i, --interval <res>', '1h | 1d', oneOf(['1h', '1d'] as const, 'interval'), '1h')
    .option('--start <time>', 'range start', timeOpt)
    .option('--end <time>', 'range end (default now)', timeOpt)
    .option('--count <n>', 'entries when --start is omitted (max 750)', (v) => parseInteger(v, 'count'), 24)
    .action(
      action(async (symbol: string, opts) => {
        const c = publicClient();
        const m = await c.resolveMarket(symbol);
        const span = opts.interval === '1d' ? 86_400_000 : 3_600_000;
        const end = opts.end ?? Date.now();
        const count = Math.min(Math.max(1, opts.count), 750);
        const start = opts.start ?? end - span * count;
        return c.getFundings({ marketId: m.marketId, resolution: opts.interval, startTimestamp: start, endTimestamp: end, countBack: count });
      }),
    );

  readCommand(market, 'funding-rates', 'Current funding rates across venues (rate = 8h fraction)')
    .option('-s, --symbol <symbol>', 'filter by symbol')
    .option('--exchange <name>', 'filter by venue: lighter | binance | bybit | hyperliquid')
    .action(
      action(async (opts) => {
        const res = (await publicClient().getFundingRates()) as { funding_rates?: { symbol: string; exchange: string }[] };
        return (res.funding_rates ?? []).filter(
          (r) => (!opts.symbol || r.symbol.toUpperCase() === String(opts.symbol).toUpperCase()) && (!opts.exchange || r.exchange === opts.exchange),
        );
      }),
    );

  readCommand(market, 'stats', '24h stats for every market (exchangeStats)').action(action(async () => publicClient().getExchangeStats()));

  readCommand(market, 'assets [asset]', 'Assets: Lighter decimals, min transfer/withdraw, margin parameters')
    .action(
      action(async (asset: string | undefined) => {
        const c = publicClient();
        if (!asset) return (await c.getAssetDetails()).asset_details;
        const a = await c.resolveAsset(asset);
        return (await c.getAssetDetails(a.asset_id)).asset_details;
      }),
    );

  readCommand(market, 'metrics', 'Exchange metrics (volume, fees, OI, accounts, TPS, buyback …)')
    .requiredOption('--kind <kind>', 'volume | maker_fee | taker_fee | liquidation_fee | trade_count | liquidation_count | liquidation_volume | inflow | outflow | transfer_fee | withdraw_fee | open_interest | account_count | active_account_count | tps | buyback | buyback_usdc | attribution_maker_fee | attribution_taker_fee')
    .requiredOption('--period <p>', 'h | d | w | m | q | y | all (tps: h, d, w)')
    .option('-s, --symbol <symbol>', 'one market (byMarket filter)')
    .action(
      action(async (opts) =>
        publicClient().getExchangeMetrics({ kind: opts.kind, period: opts.period, filter: opts.symbol ? 'byMarket' : undefined, value: opts.symbol }),
      ),
    );

  readCommand(market, 'execute-stats', 'Execution slippage compared across venues')
    .option('--period <p>', 'd | w | m | q | y | all', oneOf(['d', 'w', 'm', 'q', 'y', 'all'] as const, 'period'), 'd')
    .action(action(async (opts) => publicClient().getExecuteStats(opts.period)));

  readCommand(market, 'oracle [symbol]', 'Price oracle sources and caps').action(action(async (symbol?: string) => publicClient().getPriceOracleInfo(symbol)));

  readCommand(market, 'synthetic <symbol>', 'Synthetic spot (RWA) pricing info').action(action(async (symbol: string) => publicClient().getSyntheticSpotInfo(symbol)));

  readCommand(market, 'tokens', 'Token list and metadata').action(action(async () => publicClient().getTokenList()));

  // ── system ──
  const system = cmd.command('system').description('Exchange status and configuration (public)');
  readCommand(system, 'status', 'Status, network id and server time').action(action(async () => publicClient().getStatus()));
  readCommand(system, 'info', 'Contract address').action(action(async () => publicClient().getInfo()));
  readCommand(system, 'config', 'System config: pool indexes, integrator fee caps, cooldowns').action(action(async () => publicClient().getSystemConfig()));
  readCommand(system, 'l1', 'L1 contracts and RPC info (layer1BasicInfo)').action(action(async () => publicClient().getLayer1BasicInfo()));
  readCommand(system, 'announcements', 'Exchange announcements').action(action(async () => publicClient().getAnnouncements()));
  readCommand(system, 'withdrawal-delay', 'Secure withdrawal delay (seconds)').action(action(async () => publicClient().getWithdrawalDelay()));
}
