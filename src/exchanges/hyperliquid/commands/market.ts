import type { Command } from 'commander';
import { action, oneOf, readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import { ActionableError } from '../../../core/errors';
import type { HyperliquidClient } from '../client';
import { CANDLE_INTERVALS, CANDLE_MAX_PER_REQUEST, HIP3_DEX_STRIDE, INTERVAL_MS, L2_MANTISSAS, L2_SIG_FIGS, type CandleInterval } from '../constants';
import type { AssetInfo } from '../types';
import { DAY_MS, integer, publicClient, readUser, time, withUser } from './shared';

/** Validate l2Book aggregation: nSigFigs 2-5; mantissa 1 | 2 | 5 and only with nSigFigs 5 (docs: L2 book snapshot). */
export function l2Aggregation(opts: { sigFigs?: number; mantissa?: number }): { nSigFigs?: number; mantissa?: number } {
  if (opts.sigFigs !== undefined && !(L2_SIG_FIGS as readonly number[]).includes(opts.sigFigs)) {
    throw new ActionableError(`--sig-figs must be one of ${L2_SIG_FIGS.join(', ')}`);
  }
  if (opts.mantissa !== undefined) {
    if (opts.sigFigs !== 5) throw new ActionableError('--mantissa is only allowed with --sig-figs 5');
    if (!(L2_MANTISSAS as readonly number[]).includes(opts.mantissa)) throw new ActionableError(`--mantissa must be one of ${L2_MANTISSAS.join(', ')}`);
  }
  return { nSigFigs: opts.sigFigs, mantissa: opts.mantissa };
}

/** Index of an asset inside its dex's meta universe (perps) — HIP-3 ids embed it modulo 10000. */
export function universeIndex(info: AssetInfo): number {
  return info.dex ? info.asset % HIP3_DEX_STRIDE : info.asset;
}

/** Candle window: explicit start/end, else `limit` intervals back from end (default now). */
export function candleWindow(interval: CandleInterval, opts: { start?: number; end?: number; limit?: number }, now = Date.now()) {
  const end = opts.end ?? now;
  const limit = opts.limit ?? 500;
  const start = opts.start ?? end - limit * INTERVAL_MS[interval];
  return { startTime: start, endTime: end, limit };
}

export async function ticker(client: HyperliquidClient, coin: string) {
  const info = await client.resolveAsset(coin);
  if (info.kind === 'perp') {
    const [meta, ctxs] = await client.metaAndAssetCtxs(info.dex);
    const i = universeIndex(info);
    return { coin: meta.universe[i]?.name ?? info.coin, asset: info.asset, ...ctxs[i] };
  }
  if (info.kind === 'spot') {
    const [, ctxs] = await client.spotMetaAndAssetCtxs();
    const ctx = ctxs.find((c) => c.coin === info.coin);
    return { coin: info.coin, asset: info.asset, base: info.base, quote: info.quote, ...ctx };
  }
  const [mids, book] = await Promise.all([client.allMids(), client.l2Book(info.coin)]);
  return { coin: info.coin, asset: info.asset, mid: mids[info.coin], book };
}

export function registerMarketCommands(cmd: Command): void {
  const market = cmd
    .command('market')
    .description('Market data (public). Coins: BTC (perp), xyz:CL (HIP-3 dex), PURR/USDC | HYPE/USDC | @107 (spot), #10 (outcome)');

  readCommand(market, 'mids', 'Mid price of every coin (spot mids only with the first perp dex)')
    .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex)')
    .action(action(async (opts) => publicClient().allMids(opts.dex)));

  readCommand(market, 'ticker <coin>', 'Asset context: mark, mid, oracle, funding, open interest, 24h volume')
    .action(action(async (coin: string) => ticker(publicClient(), coin)));

  readCommand(market, 'asset <coin>', 'Resolve a coin to its asset id, kind, dex and szDecimals')
    .action(action(async (coin: string) => publicClient().resolveAsset(coin)));

  readCommand(market, 'meta', 'Perp universe (add --full for margin tables)')
    .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex)')
    .option('--full', 'return the whole meta payload (universe, marginTables, collateralToken)')
    .action(
      action(async (opts) => {
        const meta = await publicClient().meta(opts.dex);
        return opts.full ? meta : meta.universe;
      }),
    );

  readCommand(market, 'meta-ctxs', 'Perp universe with asset contexts (mark, funding, OI, …)')
    .option('--dex <name>', 'HIP-3 perp dex')
    .action(
      action(async (opts) => {
        const [meta, ctxs] = await publicClient().metaAndAssetCtxs(opts.dex);
        return meta.universe.map((u, i) => ({ ...u, ...ctxs[i] }));
      }),
    );

  readCommand(market, 'all-metas', 'Perp meta of every dex').action(action(async () => publicClient().allPerpMetas()));

  readCommand(market, 'spot-meta', 'Spot pairs and tokens')
    .option('--tokens', 'list tokens instead of pairs')
    .action(action(async (opts) => (await publicClient().spotMeta())[opts.tokens ? 'tokens' : 'universe']));

  readCommand(market, 'spot-ctxs', 'Spot asset contexts (mark, mid, volume, supply)')
    .action(action(async () => (await publicClient().spotMetaAndAssetCtxs())[1]));

  readCommand(market, 'dexs', 'Perp dexs (index 0 = first perp dex; HIP-3 dexs follow; --json for caps and multipliers)').action(
    action(async (opts) => {
      const dexes = (await publicClient().perpDexs()).map((d, i) => ({ index: i, ...(d ?? { name: '' }) }) as Record<string, unknown> & { index: number; name: string });
      if (isJson(opts)) return dexes;
      return dexes.map((d) => ({ index: d.index, name: d.name, fullName: d.fullName ?? '', deployer: d.deployer ?? '' }));
    }),
  );

  readCommand(market, 'dex-limits <dex>', 'OI caps and transfer limits of a builder-deployed dex')
    .action(action(async (dex: string) => publicClient().perpDexLimits(dex)));

  readCommand(market, 'dex-status [dex]', 'Total net deposit of a perp dex (default: first perp dex)')
    .action(action(async (dex?: string) => publicClient().perpDexStatus(dex ?? '')));

  readCommand(market, 'orderbook <coin>', 'L2 book snapshot (≤ 20 levels per side)')
    .option('--sig-figs <n>', 'aggregate to 2-5 significant figures', integer('sig-figs'))
    .option('--mantissa <n>', '1 | 2 | 5 (only with --sig-figs 5)', integer('mantissa'))
    .action(
      action(async (coin: string, opts) => {
        const c = publicClient();
        const agg = l2Aggregation(opts);
        const info = await c.resolveAsset(coin);
        return c.l2Book(info.coin, agg);
      }),
    );

  readCommand(market, 'trades <coin>', 'Recent trades')
    .action(
      action(async (coin: string) => {
        const c = publicClient();
        return c.recentTrades((await c.resolveAsset(coin)).coin);
      }),
    );

  readCommand(market, 'candles <coin>', 'OHLCV candles, oldest first')
    .option('-i, --interval <interval>', CANDLE_INTERVALS.join(' | '), oneOf(CANDLE_INTERVALS, 'interval'), '1h')
    .option('--limit <n>', 'number of candles (default 500; > 5000 pages backwards)', integer('limit'))
    .option('--start <time>', 'window start (epoch ms/s or date)', time('start'))
    .option('--end <time>', 'window end (default now)', time('end'))
    .action(
      action(async (coin: string, opts) => {
        const c = publicClient();
        const info = await c.resolveAsset(coin);
        const w = candleWindow(opts.interval, opts);
        const req = { coin: info.coin, interval: opts.interval as CandleInterval, startTime: w.startTime, endTime: w.endTime };
        if (opts.limit !== undefined && opts.limit > CANDLE_MAX_PER_REQUEST) return c.candleSnapshotPaginated(req, opts.limit);
        const rows = await c.candleSnapshot(req);
        return opts.limit !== undefined && rows.length > opts.limit ? rows.slice(rows.length - opts.limit) : rows;
      }),
    );

  readCommand(market, 'funding-history <coin>', 'Historical funding rates (≤ 500 rows; page with --start)')
    .option('--start <time>', 'start (default 7 days ago)', time('start'))
    .option('--end <time>', 'end (default now)', time('end'))
    .action(
      action(async (coin: string, opts) => {
        const c = publicClient();
        const info = await c.resolveAsset(coin);
        if (info.kind !== 'perp') throw new ActionableError('funding history is for perps only');
        return c.fundingHistory({ coin: info.coin, startTime: opts.start ?? Date.now() - 7 * DAY_MS, endTime: opts.end });
      }),
    );

  readCommand(market, 'predicted-fundings', 'Predicted next funding per venue (first perp dex)')
    .action(action(async () => publicClient().predictedFundings()));

  readCommand(market, 'oi-cap', 'Perps currently at their open interest cap')
    .option('--dex <name>', 'HIP-3 perp dex')
    .action(action(async (opts) => publicClient().perpsAtOpenInterestCap(opts.dex)));

  readCommand(market, 'token <token>', 'Token details by token id (0x…, 34 chars) or spot token name')
    .action(
      action(async (token: string) => {
        const c = publicClient();
        const id = /^0x[0-9a-fA-F]{32}$/.test(token) ? token : (await c.resolveToken(token)).split(':')[1];
        return c.tokenDetails(id);
      }),
    );

  readCommand(market, 'annotation <coin>', 'Perp annotation (category, description)')
    .action(action(async (coin: string) => publicClient().perpAnnotation(coin)));
  readCommand(market, 'categories', 'Perp categories').action(action(async () => publicClient().perpCategories()));
  readCommand(market, 'concise-annotations', 'Concise perp annotations').action(action(async () => publicClient().perpConciseAnnotations()));

  readCommand(market, 'lend-reserves [token]', 'Borrow/lend reserve state of every token, or one token index')
    .action(
      action(async (token?: string) => {
        const c = publicClient();
        return token === undefined ? c.allBorrowLendReserveStates() : c.borrowLendReserveState(integer('token')(token));
      }),
    );

  withUser(readCommand(market, 'spot-deploy-state', 'Spot deploy auction state of a deployer (HIP-1)')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.spotDeployState(readUser(c, opts, true));
    }),
  );

  readCommand(market, 'perp-deploy-auction', 'HIP-3 perp deploy auction status').action(action(async () => publicClient().perpDeployAuctionStatus()));
  readCommand(market, 'spot-deploy-auction', 'Spot pair deploy auction status').action(action(async () => publicClient().spotPairDeployAuctionStatus()));
  readCommand(market, 'exchange-status', 'Exchange status and server time').action(action(async () => publicClient().exchangeStatus()));
  readCommand(market, 'priority-auction', 'Gossip (read) priority auction status').action(action(async () => publicClient().gossipPriorityAuctionStatus()));
}
