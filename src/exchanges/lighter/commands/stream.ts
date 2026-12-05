import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseJson, parseList } from '../../../core/cli';
import { ActionableError, handleError } from '../../../core/errors';
import { LIGHTER_RESOLUTIONS } from '../types';
import { LIGHTER_WS_MAX_MARKET_IDS, LIGHTER_WS_MAX_SUBSCRIPTIONS, LighterOrderBookState, LighterWsClient, type LighterWsSubscription } from '../ws';
import { parseIndex, publicClient, readClient } from './shared';

interface StreamOpts {
  count?: number;
  duration?: number;
  authConnection?: boolean;
  readonly?: boolean;
}

/**
 * market_stats / spot_market_stats subscription for "all", one id, or several ids. Several ids use the bare
 * channel with market_ids — one subscription of at most 500 markets: "A request that would take the
 * subscription above 500 markets is rejected and changes nothing" (docs), so more than 500 is refused here.
 */
export function statsSubscriptions(channel: 'market_stats' | 'spot_market_stats', ids: number[] | 'all', partial = false): LighterWsSubscription[] {
  const extra = partial ? { partial: true } : undefined;
  if (ids === 'all') return [{ channel: `${channel}/all`, params: extra }];
  const uniq = [...new Set(ids)];
  if (uniq.length === 1 && !partial) return [{ channel: `${channel}/${uniq[0]}` }];
  if (uniq.length > LIGHTER_WS_MAX_MARKET_IDS) {
    throw new ActionableError(`${channel} takes at most ${LIGHTER_WS_MAX_MARKET_IDS} markets per subscription`, 'use "all" instead');
  }
  return [{ channel, params: { market_ids: uniq, ...(extra ?? {}) } }];
}

/**
 * Connect, subscribe, print one JSON object per line; stop after --count messages or --duration seconds.
 * `transform` may turn a frame into another object (or undefined to skip it).
 */
async function runStream(
  subs: LighterWsSubscription[],
  opts: StreamOpts,
  auth: { token?: () => string },
  transform?: (msg: Record<string, unknown>, ws: LighterWsClient) => unknown,
): Promise<void> {
  let printed = 0;
  if (subs.length > LIGHTER_WS_MAX_SUBSCRIPTIONS) {
    throw new ActionableError(`at most ${LIGHTER_WS_MAX_SUBSCRIPTIONS} subscriptions per connection (500 on Robinhood Chain)`);
  }
  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = () => {
      if (timer) clearTimeout(timer);
      ws.close();
      resolve();
    };
    const ws: LighterWsClient = new LighterWsClient({
      url: publicClient().wsUrl,
      authToken: auth.token,
      authenticateConnection: opts.authConnection ? 'header' : false,
      readonly: opts.readonly,
      // authenticated / shutdown notices are not data: report them on stderr, do not count them
      onControl: (msg) => process.stderr.write(JSON.stringify({ control: msg.type, ...msg }) + '\n'),
      onMessage: (msg) => {
        const out = transform ? transform(msg, ws) : msg;
        if (out === undefined) return;
        process.stdout.write(JSON.stringify(out) + '\n');
        printed++;
        if (opts.count !== undefined && printed >= opts.count) done();
      },
      onError: (e) => process.stderr.write(JSON.stringify({ error: e.code ?? 'ws', message: e.message }) + '\n'),
    });
    for (const s of subs) ws.subscribe(s);
    ws.connect().catch((err) => {
      handleError(err);
      done();
    });
    if (opts.duration !== undefined) timer = setTimeout(done, opts.duration * 1000);
    process.once('SIGINT', done);
  });
}

function withStreamOpts(cmd: Command): Command {
  return cmd
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => parseInteger(v, 'duration'))
    .option('--auth-connection', 'authenticate the connection with an Authorization header (mainnet tier WebSocket limits; needs credentials)')
    .option('--readonly', 'connect with ?readonly=true (read-only connection for restricted regions)');
}

const noAuth = (opts: StreamOpts) => (opts.authConnection ? { token: () => readClient().getReadAuthToken() } : {});

function privateAuth(): { token: () => string; account: string } {
  const c = readClient();
  const token = c.getReadAuthToken();
  return { token: () => token, account: String(c.requireAccountIndex()) };
}

async function ids(symbols: string): Promise<number[]> {
  const c = publicClient();
  return Promise.all(parseList(symbols).map(async (s) => (await c.resolveMarket(s)).marketId));
}

export function registerStream(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams as NDJSON (public market data; account channels; private channels need auth)');

  withStreamOpts(
    stream
      .command('book <symbol>')
      .description('Order book: snapshot then deltas (raw), or a maintained top-N book with --depth')
      .option('--depth <n>', 'print the maintained book (top n levels) after every update', (v) => parseInteger(v, 'depth')),
  ).action(
    action(async (symbol: string, opts) => {
      const [id] = await ids(symbol);
      const channel = `order_book/${id}`;
      if (!opts.depth) return runStream([{ channel }], opts, noAuth(opts), (m) => (m.type === 'pong' ? undefined : m));
      const book = new LighterOrderBookState();
      return runStream([{ channel }], opts, noAuth(opts), (m, ws) => {
        if (!String(m.type ?? '').endsWith('order_book')) return m.error ? m : undefined;
        const r = book.apply(m);
        if (r === 'gap') {
          ws.resubscribe(channel);
          return undefined;
        }
        if (r !== 'ok') return undefined;
        return { market_id: id, timestamp: m.timestamp, ...book.snapshot(opts.depth) };
      });
    }),
  );

  const simple = (name: string, desc: string, channelOf: (id: number) => string) =>
    withStreamOpts(stream.command(`${name} <symbols>`).description(desc)).action(
      action(async (symbols: string, opts) => runStream((await ids(symbols)).map((id) => ({ channel: channelOf(id) })), opts, noAuth(opts))),
    );
  simple('ticker', 'Best bid/offer per market (comma-separated symbols)', (id) => `ticker/${id}`);
  simple('trades', 'Trades (and liquidation trades) per market', (id) => `trade/${id}`);

  for (const [name, prefix, desc] of [
    ['candles', 'candle', 'Live OHLCV candles'],
    ['mark-candles', 'mark_price_candle', 'Live mark-price candles'],
  ] as const) {
    withStreamOpts(
      stream
        .command(`${name} <symbol>`)
        .description(desc)
        .option('-i, --interval <res>', LIGHTER_RESOLUTIONS.join(' | '), oneOf(LIGHTER_RESOLUTIONS, 'interval'), '1m'),
    ).action(
      action(async (symbol: string, opts) => {
        const [id] = await ids(symbol);
        return runStream([{ channel: `${prefix}/${id}/${opts.interval}` }], opts, noAuth(opts));
      }),
    );
  }

  for (const [name, channel, desc] of [
    ['market-stats', 'market_stats', 'Perp stats: mark/index price, funding (current estimate + last), OI, 24h'],
    ['spot-stats', 'spot_market_stats', 'Spot stats: index/mid/last price, 24h'],
  ] as const) {
    withStreamOpts(
      stream
        .command(`${name} [symbols]`)
        .description(`${desc} (comma-separated symbols or "all")`)
        .option('--partial', 'only changed fields after the snapshot (all / multi-market)'),
    ).action(
      action(async (symbols: string | undefined, opts) => {
        const which = !symbols || symbols === 'all' ? 'all' : await ids(symbols);
        return runStream(statsSubscriptions(channel, which, !!opts.partial), opts, noAuth(opts));
      }),
    );
  }

  withStreamOpts(stream.command('height').description('Block height updates')).action(action(async (opts) => runStream([{ channel: 'height' }], opts, noAuth(opts))));

  // ── binary options (Lighter only) ──
  withStreamOpts(
    stream
      .command('bo-stats [marketIds]')
      .description('Binary options market stats: comma-separated market ids (from `bo events`) or "all"'),
  ).action(
    action(async (marketIds: string | undefined, opts) => {
      const which = !marketIds || marketIds === 'all' ? ['all'] : parseList(marketIds).map((m) => parseIndex(m, 'marketIds'));
      return runStream(which.map((m) => ({ channel: `bo_market_stats/${m}` })), opts, noAuth(opts));
    }),
  );

  withStreamOpts(
    stream
      .command('up-down-candles <symbol> <duration>')
      .description('Underlying price candles of an Up/Down series (symbol/duration from the event metadata, e.g. btc 15m)')
      .option('--resolution <r>', '1s | 30s', oneOf(['1s', '30s'] as const, 'resolution'), '1s'),
  ).action(
    action(async (symbol: string, duration: string, opts) => runStream([{ channel: `up_down_candle/${symbol}/${duration}/${opts.resolution}` }], opts, noAuth(opts))),
  );

  // ── account channels without auth ──
  for (const [name, prefix, desc] of [
    ['account', 'account_all', 'Account: positions, trades, funding, assets, pool shares (all markets)'],
    ['account-stats', 'user_stats', 'Collateral, portfolio value, leverage, margin usage, buying power'],
    ['account-trades', 'account_all_trades', 'Account trades, all markets'],
    ['account-positions', 'account_all_positions', 'Account positions and pool shares'],
  ] as const) {
    withStreamOpts(stream.command(name).description(desc).option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))).action(
      action(async (opts) => {
        const account = opts.account ?? String(publicClient().requireAccountIndex());
        return runStream([{ channel: `${prefix}/${account}` }], opts, noAuth(opts));
      }),
    );
  }

  // ── private channels (auth token in the subscribe message) ──
  for (const [name, prefix, desc] of [
    ['orders', 'account_all_orders', 'All orders of the account (auth)'],
    ['account-tx', 'account_tx', 'Account transactions: executions and rejections (auth)'],
    ['assets', 'account_all_assets', 'Spot asset balances (auth)'],
    ['notifications', 'notification', 'Liquidation / deleverage / announcement notifications (auth)'],
    ['spot-avg-entry', 'account_spot_avg_entry_prices', 'Spot average entry prices (auth)'],
  ] as const) {
    withStreamOpts(stream.command(name).description(desc)).action(
      action(async (opts) => {
        const a = privateAuth();
        return runStream([{ channel: `${prefix}/${a.account}`, auth: true }], opts, a);
      }),
    );
  }

  for (const [name, prefix, desc] of [
    ['account-orders', 'account_orders', 'Orders of the account in one market (auth)'],
    ['account-market', 'account_market', 'Position, orders, trades, funding of the account in one market (auth)'],
  ] as const) {
    withStreamOpts(stream.command(`${name} <symbol>`).description(desc)).action(
      action(async (symbol: string, opts) => {
        const a = privateAuth();
        const [id] = await ids(symbol);
        return runStream([{ channel: `${prefix}/${id}/${a.account}`, auth: true }], opts, a);
      }),
    );
  }

  for (const [name, prefix, desc] of [
    ['pool-data', 'pool_data', 'Pool activity: trades, orders, positions, shares, funding'],
    ['pool-info', 'pool_info', 'Pool info'],
  ] as const) {
    withStreamOpts(stream.command(`${name} <poolIndex>`).description(desc).option('--auth', 'add the auth token (own pools)')).action(
      action(async (pool: string, opts) => {
        const idx = parseIndex(pool, 'poolIndex');
        const a = opts.auth ? privateAuth() : noAuth(opts);
        return runStream([{ channel: `${prefix}/${idx}`, auth: !!opts.auth }], opts, a);
      }),
    );
  }

  withStreamOpts(stream.command('rfq').description('Open RFQs and live updates (auth)')).action(
    action(async (opts) => {
      const a = privateAuth();
      return runStream([{ channel: 'rfq', auth: true }], opts, a);
    }),
  );

  withStreamOpts(
    stream
      .command('sub <channels...>')
      .description('Any channel(s), slash form, e.g. sub order_book/0 trade/1 bo_market_stats/all')
      .option('--auth', 'add the auth token to every subscribe message')
      .option('--params <json>', 'extra subscribe fields, e.g. {"market_ids":[0,1]}', (v) => parseJson(v, 'params')),
  ).action(
    action(async (channels: string[], opts) => {
      const a = opts.auth ? privateAuth() : noAuth(opts);
      return runStream(
        channels.map((channel) => ({ channel, auth: !!opts.auth, params: opts.params as Record<string, unknown> | undefined })),
        opts,
        a,
      );
    }),
  );
}
