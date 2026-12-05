import type { Command } from 'commander';
import { action, oneOf, parseJson } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { CANDLE_INTERVALS } from '../constants';
import { HyperliquidWsClient, type HyperliquidSubscription } from '../ws';
import { l2Aggregation } from './market';
import { integer, loadSettings, publicClient, readUser } from './shared';

/** User-address channels (no signature needed; any address can be streamed). */
export const USER_CHANNELS = [
  'notification',
  'webData3',
  'twapStates',
  'clearinghouseState',
  'openOrders',
  'orderUpdates',
  'userEvents',
  'userFills',
  'userFundings',
  'userNonFundingLedgerUpdates',
  'activeAssetData',
  'userTwapSliceFills',
  'userTwapHistory',
  'spotState',
  'allDexsClearinghouseState',
] as const;

/** User channels that take a `dex` (docs: Subscriptions). */
const DEX_CHANNELS = new Set<string>(['twapStates', 'clearinghouseState', 'openOrders']);

interface StreamOpts {
  count?: number;
  duration?: number;
  raw?: boolean;
}

/** Print every data message as one JSON line until --count / --duration (or Ctrl-C). */
export async function runStream(subscription: HyperliquidSubscription, opts: StreamOpts): Promise<void> {
  const ws = new HyperliquidWsClient({ env: loadSettings().env, decode: !opts.raw });
  let n = 0;
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      ws.close();
      resolve();
    };
    ws.subscribe(subscription, (msg) => {
      process.stdout.write(JSON.stringify(msg) + '\n');
      if (opts.count !== undefined && ++n >= opts.count) stop();
    });
    ws.connect().catch((err) => {
      ws.close();
      reject(err);
    });
    if (opts.duration !== undefined) timer = setTimeout(stop, opts.duration * 1000);
    process.once('SIGINT', stop);
  });
}

function withStream(cmd: Command): Command {
  return cmd
    .option('--count <n>', 'exit after n messages', integer('count'))
    .option('--duration <sec>', 'exit after n seconds', integer('duration'))
    .option('--raw', 'do not decode compressed payloads');
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams as NDJSON ({"channel","data"} per line); exits after --count / --duration');

  const coinStreams: Array<[string, string, string, (coin: string, o: Record<string, unknown>) => HyperliquidSubscription]> = [
    ['trades', 'trades', 'Trades', (coin) => ({ type: 'trades', coin })],
    ['orderbook', 'l2Book', 'L2 book snapshots (≤ 20 levels, each block ≥ 0.5s apart)', (coin, o) => ({ type: 'l2Book', coin, nSigFigs: o.sigFigs, mantissa: o.mantissa })],
    ['l2', 'l2', 'L2 snapshot then incremental diffs (compressed diffs decoded under "c")', (coin, o) => ({ type: 'l2', c: coin, s: o.sigFigs, m: o.mantissa })],
    ['bbo', 'bbo', 'Best bid/offer changes per block', (coin) => ({ type: 'bbo', coin })],
    ['asset-ctx', 'activeAssetCtx', 'Asset context (mark, funding, OI, volume)', (coin) => ({ type: 'activeAssetCtx', coin })],
  ];
  for (const [name, , desc, sub] of coinStreams) {
    const c = withStream(stream.command(`${name} <coin>`).description(desc));
    if (name === 'orderbook' || name === 'l2') {
      c.option('--sig-figs <n>', 'aggregate to 2-5 significant figures', integer('sig-figs')).option('--mantissa <n>', '1 | 2 | 5 (with --sig-figs 5)', integer('mantissa'));
    }
    c.action(
      action(async (coin: string, opts) => {
        if (name === 'orderbook' || name === 'l2') l2Aggregation(opts);
        const info = await publicClient().resolveAsset(coin);
        await runStream(clean(sub(info.coin, opts)), opts);
      }),
    );
  }

  withStream(stream.command('candles <coin>').description('Candle updates'))
    .option('-i, --interval <interval>', CANDLE_INTERVALS.join(' | '), oneOf(CANDLE_INTERVALS, 'interval'), '1m')
    .action(
      action(async (coin: string, opts) => {
        const info = await publicClient().resolveAsset(coin);
        await runStream({ type: 'candle', coin: info.coin, interval: opts.interval }, opts);
      }),
    );

  withStream(stream.command('mids').description('All mids (deprecated upstream in favour of fast-ctxs)'))
    .option('--dex <name>', 'perp dex (default first perp dex)')
    .action(action(async (opts) => runStream(clean({ type: 'allMids', dex: opts.dex }), opts)));

  const global: Array<[string, string, string]> = [
    ['fast-ctxs', 'fastAssetCtxs', 'Mark/mid diffs for every coin (snapshot then changes)'],
    ['perp-ctxs', 'pac', 'Perp asset contexts of every dex (diffs)'],
    ['spot-ctxs', 'sac', 'Spot asset contexts (diffs)'],
    ['all-dexs-ctxs', 'allDexsAssetCtxs', 'Asset contexts across all dexs (deprecated upstream, use perp-ctxs)'],
    ['outcomes', 'outcomeMetaUpdates', 'Outcome created / settled / question updates'],
  ];
  for (const [name, type, desc] of global) {
    withStream(stream.command(name).description(desc)).action(action(async (opts) => runStream({ type }, opts)));
  }

  withStream(stream.command('user <channel>').description(`User channels: ${USER_CHANNELS.join(', ')}`))
    .option('--user <address>', 'account (default: configured sub-account / wallet)')
    .option('--coin <coin>', 'coin (activeAssetData)')
    .option('--dex <name>', 'perp dex (clearinghouseState, openOrders, twapStates)')
    .option('--aggregate', 'aggregateByTime (userFills)')
    .option('--portfolio-margin', 'isPortfolioMargin (spotState)')
    .action(
      action(async (channel: string, opts) => {
        const type = oneOf(USER_CHANNELS, 'channel')(channel);
        const c = publicClient();
        const user = readUser(c, opts);
        if (type === 'activeAssetData' && !opts.coin) throw new ActionableError('activeAssetData needs --coin');
        const coin = opts.coin ? (await c.resolveAsset(opts.coin)) : undefined;
        if (type === 'activeAssetData' && coin?.kind !== 'perp') throw new ActionableError('activeAssetData supports perps only');
        if (opts.dex !== undefined && !DEX_CHANNELS.has(type)) throw new ActionableError(`--dex applies to ${[...DEX_CHANNELS].join(', ')}`);
        if (coin && type !== 'activeAssetData') throw new ActionableError('--coin applies to activeAssetData');
        await runStream(
          clean({
            type,
            user,
            coin: coin?.coin,
            dex: opts.dex,
            aggregateByTime: type === 'userFills' && opts.aggregate ? true : undefined,
            isPortfolioMargin: type === 'spotState' && opts.portfolioMargin ? true : undefined,
          }),
          opts,
        );
      }),
    );

  withStream(stream.command('subscribe <subscription>').description('Any subscription object, e.g. \'{"type":"trades","coin":"ETH"}\'')).action(
    action(async (json: string, opts) => {
      const sub = parseJson(json, 'subscription') as HyperliquidSubscription;
      if (!sub || typeof sub.type !== 'string') throw new ActionableError('subscription needs a "type"');
      await runStream(sub, opts);
    }),
  );
}

function clean(sub: Record<string, unknown>): HyperliquidSubscription {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sub)) if (v !== undefined) out[k] = v;
  return out as HyperliquidSubscription;
}
