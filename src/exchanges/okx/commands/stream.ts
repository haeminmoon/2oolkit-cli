import type { Command } from 'commander';
import { handleError } from '../../../core/errors';
import { int, jsonArray, okxClientOptions, wsCredentials } from './shared';
import { OkxClient } from '../client';
import type { OkxWsArg } from '../types';
import { OkxWebSocket, okxWsRoute } from '../ws';

export interface StreamOptions {
  count?: number;
  duration?: number;
  endpoint?: 'public' | 'private' | 'business';
  login?: boolean;
}

/** Endpoint + login for a set of args (all args must share an endpoint). */
export function planStream(args: OkxWsArg[], opts: Pick<StreamOptions, 'endpoint' | 'login'> = {}): { endpoint: 'public' | 'private' | 'business'; login: boolean } {
  if (args.length === 0) throw new Error('nothing to subscribe');
  const routes = args.map((a) => okxWsRoute(a.channel));
  const endpoint = opts.endpoint ?? routes[0].endpoint;
  if (!opts.endpoint && routes.some((r) => r.endpoint !== endpoint)) {
    throw new Error(`channels live on different endpoints (${Array.from(new Set(routes.map((r) => r.endpoint))).join(', ')}); run one stream per endpoint or pass --endpoint`);
  }
  return { endpoint, login: opts.login || routes.some((r) => r.login) };
}

/**
 * Subscribe and print every data push as one JSON line (NDJSON). Stops after --count pushes or --duration seconds.
 * Subscription errors (event "error") end the stream with exit code 1.
 */
export async function runStream(args: OkxWsArg[], opts: StreamOptions & { json?: boolean }): Promise<void> {
  const plan = planStream(args, opts);
  const settings = okxClientOptions();
  const client = new OkxClient({}, settings);
  const url = client.wsUrl(plan.endpoint);
  const ws = new OkxWebSocket({ url, credentials: plan.login ? wsCredentials() : undefined });
  let received = 0;
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      ws.removeAllListeners();
      ws.on('error', () => undefined);
      ws.close();
      if (err) reject(err);
      else resolve();
    };
    ws.on('push', (msg) => {
      if (done) return;
      console.log(JSON.stringify(msg));
      received++;
      if (opts.count && received >= opts.count) finish();
    });
    ws.on('event', (msg: Record<string, unknown>) => {
      if (msg.event === 'error') finish(new Error(`OKX WebSocket error ${String(msg.code ?? '')}: ${String(msg.msg ?? '')}`));
      else if (msg.event === 'notice' || msg.event === 'channel-conn-count-error') console.error(JSON.stringify(msg));
    });
    ws.on('error', (err: Error) => finish(err));
    ws.on('close', (code: number, reason: string) => finish(new Error(`OKX WebSocket closed (${code}${reason ? ` ${reason}` : ''})`)));
    if (opts.duration) timer = setTimeout(() => finish(), opts.duration * 1000);
    (async () => {
      await ws.connect();
      if (plan.login) await ws.login();
      await ws.subscribe(args);
    })().catch((e: Error) => finish(e));
  });
}

function streamAction(build: (...a: any[]) => OkxWsArg[]) {
  return async (...a: any[]) => {
    const opts = a[a.length - 2] as StreamOptions & { json?: boolean };
    try {
      await runStream(build(...a), opts);
    } catch (err) {
      handleError(err, { json: !!opts.json });
    }
  };
}

function withStreamOptions(c: Command): Command {
  return c
    .option('--count <n>', 'exit after n data messages', int('count'))
    .option('--duration <sec>', 'exit after n seconds', int('duration'))
    .option('--json', 'errors as JSON');
}

/** Private/business channels whose args require instType (docs: "instType Yes"); ANY when not given. */
export const PRIVATE_NEEDS_INST_TYPE = ['positions', 'orders', 'liquidation-warning', 'orders-algo', 'algo-advance', 'grid-orders-spot', 'grid-orders-contract', 'algo-recurring-buy'];

const CANDLE_BARS = '1s 1m 3m 5m 15m 30m 1H 2H 4H 6H 12H 1D 2D 3D 5D 1W 1M 3M, or …utc variants';

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd
    .command('stream')
    .description('WebSocket channels → NDJSON (one push per line). Public channels need no credentials; private ones log in');

  withStreamOptions(stream.command('subscribe <channel>').description('Any channel: public, business or private (endpoint and login chosen automatically)'))
    .option('-s, --symbol <instId>', 'instId')
    .option('--inst-type <type>', 'instType (SPOT, MARGIN, SWAP, FUTURES, OPTION, ANY)')
    .option('--inst-family <family>', 'instFamily')
    .option('--ccy <ccy>', 'ccy (account, deposit-info, withdrawal-info, account-greeks)')
    .option('--algo-id <id>', 'algoId (algo-advance, grid-*, algo-recurring-buy)')
    .option('--sprd-id <id>', 'sprdId (sprd-* channels)')
    .option('--extra-params <json>', 'extraParams string, e.g. {"updateInterval":"0"}')
    .option('--args <json>', 'raw args array (overrides the flags), e.g. [{"channel":"tickers","instId":"BTC-USDT"}]', jsonArray('args'))
    .option('--endpoint <kind>', 'force public | private | business')
    .option('--login', 'log in even on a public channel (e.g. VIP order book channels)')
    .action(
      streamAction((channel: string, opts) => {
        if (opts.args) return opts.args as OkxWsArg[];
        const arg: OkxWsArg = { channel };
        if (opts.symbol) arg.instId = opts.symbol;
        if (opts.instType) arg.instType = opts.instType;
        if (opts.instFamily) arg.instFamily = opts.instFamily;
        if (opts.ccy) arg.ccy = opts.ccy;
        if (opts.algoId) arg.algoId = opts.algoId;
        if (opts.sprdId) arg.sprdId = opts.sprdId;
        if (opts.extraParams) arg.extraParams = opts.extraParams;
        return [arg];
      }),
    );

  withStreamOptions(stream.command('tickers <instIds>').description('Tickers (comma-separated instIds)')).action(
    streamAction((ids: string) => ids.split(',').map((instId) => ({ channel: 'tickers', instId: instId.trim() }))),
  );

  withStreamOptions(stream.command('books <instId>').description('Order book: books (400, incremental), books5, bbo-tbt, books-rpi, bbo-rpi-tbt, books50-l2-tbt / books-l2-tbt (VIP4+, login)'))
    .option('--channel <name>', 'books | books5 | bbo-tbt | books-rpi | bbo-rpi-tbt | books50-l2-tbt | books-l2-tbt', 'books5')
    .action(streamAction((instId: string, opts) => [{ channel: opts.channel, instId }]));

  withStreamOptions(stream.command('trades <instId>').description('Public trades (aggregated; --all for every fill on the business endpoint)'))
    .option('--all', 'trades-all channel')
    .action(streamAction((instId: string, opts) => [{ channel: opts.all ? 'trades-all' : 'trades', instId }]));

  withStreamOptions(stream.command('candles <instId>').description('Candles (business endpoint)'))
    .option('-i, --bar <bar>', CANDLE_BARS, '1m')
    .option('--kind <kind>', 'trade (default) | mark | index', 'trade')
    .action(
      streamAction((instId: string, opts) => {
        const prefix = opts.kind === 'mark' ? 'mark-price-candle' : opts.kind === 'index' ? 'index-candle' : 'candle';
        return [{ channel: `${prefix}${opts.bar}`, instId }];
      }),
    );

  for (const [name, channel, desc] of [
    ['mark-price', 'mark-price', 'Mark price'],
    ['funding-rate', 'funding-rate', 'Funding rate (perpetuals)'],
    ['open-interest', 'open-interest', 'Open interest'],
    ['price-limit', 'price-limit', 'Price limits'],
    ['index-tickers', 'index-tickers', 'Index tickers (instId = index, e.g. BTC-USDT)'],
  ] as const) {
    withStreamOptions(stream.command(`${name} <instIds>`).description(`${desc} (comma-separated)`)).action(
      streamAction((ids: string) => ids.split(',').map((instId) => ({ channel, instId: instId.trim() }))),
    );
  }

  withStreamOptions(stream.command('liquidations <instType>').description('Liquidation orders (SWAP | FUTURES | MARGIN | OPTION)')).action(
    streamAction((instType: string) => [{ channel: 'liquidation-orders', instType }]),
  );

  withStreamOptions(stream.command('instruments <instType>').description('Instrument changes (SPOT | MARGIN | SWAP | FUTURES | OPTION)')).action(
    streamAction((instType: string) => [{ channel: 'instruments', instType }]),
  );

  withStreamOptions(stream.command('status').description('System maintenance status')).action(streamAction(() => [{ channel: 'status' }]));

  withStreamOptions(stream.command('adl-warning <instType>').description('ADL warnings (SWAP | FUTURES | OPTION)'))
    .option('--inst-family <family>', 'instFamily')
    .action(streamAction((instType: string, opts) => [{ channel: 'adl-warning', instType, ...(opts.instFamily ? { instFamily: opts.instFamily } : {}) }]));

  withStreamOptions(stream.command('option-trades <instFamily>').description('Public option trades of an instrument family')).action(
    streamAction((instFamily: string) => [{ channel: 'option-trades', instType: 'OPTION', instFamily }]),
  );

  withStreamOptions(stream.command('event-markets').description('Event contract market changes (EVENTS)')).action(
    streamAction(() => [{ channel: 'event-contract-markets', instType: 'EVENTS' }]),
  );

  withStreamOptions(stream.command('block-tickers <instIds>').description('Block-trade tickers (business endpoint; comma-separated instIds)')).action(
    streamAction((ids: string) => ids.split(',').map((instId) => ({ channel: 'block-tickers', instId: instId.trim() }))),
  );

  withStreamOptions(stream.command('block-trades [instId]').description('Public block trades: single-leg for an instId, else multi-leg structure trades (business endpoint)')).action(
    streamAction((instId: string | undefined) => (instId ? [{ channel: 'public-block-trades', instId }] : [{ channel: 'public-struc-block-trades' }])),
  );

  withStreamOptions(stream.command('spread <sprdIds>').description('Spread market data (business endpoint): sprd-books5 (default), sprd-bbo-tbt, sprd-books-l2-tbt, sprd-public-trades, sprd-tickers, sprd-candle<bar>'))
    .option('--channel <name>', 'sprd-books5 | sprd-bbo-tbt | sprd-books-l2-tbt | sprd-public-trades | sprd-tickers | sprd-candle1m …', 'sprd-books5')
    .action(streamAction((ids: string, opts) => ids.split(',').map((sprdId) => ({ channel: opts.channel, sprdId: sprdId.trim() }))));

  withStreamOptions(
    stream
      .command('private <channel>')
      .description(
        'Private channel (login): account, positions, balance_and_position, orders, fills, liquidation-warning, account-greeks, orders-algo, algo-advance, ' +
          'grid-orders-spot, grid-orders-contract, grid-positions, grid-sub-orders, algo-recurring-buy, rfqs, quotes, struc-block-trades, sprd-orders, sprd-trades, ' +
          'deposit-info, withdrawal-info, economic-calendar',
      ),
  )
    .option('--inst-type <type>', 'instType (orders, positions, orders-algo, grid-orders-*, algo-recurring-buy …; default ANY where required)')
    .option('-s, --symbol <instId>', 'instId')
    .option('--inst-family <family>', 'instFamily')
    .option('--ccy <ccy>', 'ccy (account, deposit-info, withdrawal-info)')
    .option('--algo-id <id>', 'algoId (algo-advance, grid-positions, grid-sub-orders …)')
    .option('--sprd-id <id>', 'sprdId (sprd-orders, sprd-trades)')
    .action(
      streamAction((channel: string, opts) => {
        const arg: OkxWsArg = { channel };
        if ((channel === 'grid-positions' || channel === 'grid-sub-orders') && !opts.algoId) throw new Error(`${channel} needs --algo-id`);
        if (opts.instType || PRIVATE_NEEDS_INST_TYPE.includes(channel)) arg.instType = opts.instType ?? 'ANY';
        if (opts.symbol) arg.instId = opts.symbol;
        if (opts.instFamily) arg.instFamily = opts.instFamily;
        if (opts.ccy) arg.ccy = opts.ccy;
        if (opts.algoId) arg.algoId = opts.algoId;
        if (opts.sprdId) arg.sprdId = opts.sprdId;
        return [arg];
      }),
    );

}
