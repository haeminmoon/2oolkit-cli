import type { Command } from 'commander';
import { action, oneOf, parseNumber, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { accountSelector, candleSelector, marketSelector } from '../builders';
import { CANDLE_TYPES, PRIVATE_STREAMS, PUBLIC_STREAMS } from '../constants';
import type { GrvtWsClient } from '../ws';
import { int, privateClient, publicClient, subAccount, withSub } from './shared';

interface StreamOpts {
  count?: number;
  duration?: number;
  /** false with --no-global-seq. */
  globalSeq?: boolean;
}

/** Subscribe and print each feed message as one JSON line until --count / --duration / Ctrl-C. */
export function runStream(ws: GrvtWsClient, stream: string, selectors: string[], opts: StreamOpts): Promise<void> {
  return new Promise((resolve, reject) => {
    let n = 0;
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    const done = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', done);
      ws.close();
      resolve();
    };
    process.once('SIGINT', done);
    ws.onMessage((msg) => {
      if (finished) return;
      console.log(JSON.stringify(msg));
      n++;
      if (opts.count && n >= opts.count) done();
    });
    ws.onClose(() => done());
    if (opts.duration) timer = setTimeout(done, opts.duration * 1000);
    ws.subscribe(stream, selectors, { useGlobalSequenceNumber: opts.globalSeq !== false })
      .then((ack) => console.error(`subscribed ${stream} ${JSON.stringify(ack?.subs ?? selectors)}`))
      .catch((err) => {
        if (timer) clearTimeout(timer);
        process.off('SIGINT', done);
        ws.close();
        reject(err);
      });
  });
}

function streamCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return readCommand(parent, nameAndArgs, `${description} (NDJSON)`)
    .option('--count <n>', 'exit after n messages', int('count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => parseNumber(v, 'duration'))
    .option('--no-global-seq', 'per-stream sequence numbers (default: use_global_sequence_number, as the docs recommend)');
}

async function publicStream(stream: string, selectors: string[], opts: StreamOpts) {
  const ws = await publicClient().openStream('market-data');
  await runStream(ws, stream, selectors, opts);
}

async function privateStream(stream: string, selectors: string[], opts: StreamOpts) {
  const ws = await privateClient().openStream('trades');
  await runStream(ws, stream, selectors, opts);
}

export function registerStream(cmd: Command): void {
  const s = cmd.command('stream').description('WebSocket streams, one JSON object per line');

  streamCommand(s, 'ticker <symbol>', 'Ticker (v1.ticker.s snapshots, --delta for v1.ticker.d)')
    .option('--delta', 'delta feed (higher rate)')
    .option('--rate <ms>', 'publish rate: snapshot 500|1000|5000, delta 100|200|500|1000|5000 (stable-funding perps: ≥ 5000)', '500')
    .action(action(async (symbol: string, opts) => publicStream(opts.delta ? 'v1.ticker.d' : 'v1.ticker.s', [marketSelector(symbol, opts.rate)], opts)));

  streamCommand(s, 'mini <symbol>', 'Mini ticker (v1.mini.s, --delta for v1.mini.d)')
    .option('--delta', 'delta feed')
    .option('--rate <ms>', 'publish rate: snapshot 200|500|1000|5000, delta 0|50|100|200|500|1000|5000', '500')
    .action(action(async (symbol: string, opts) => publicStream(opts.delta ? 'v1.mini.d' : 'v1.mini.s', [marketSelector(symbol, opts.rate)], opts)));

  streamCommand(s, 'orderbook <symbol>', 'Order book (v1.book.s snapshots, --delta for v1.book.d)')
    .option('--delta', 'delta feed (full book, then changed levels; a size of 0 removes a level)')
    .option('--rate <ms>', 'publish rate: snapshot 500|1000, delta 50|100|500|1000', '500')
    .option('--depth <n>', 'snapshot depth 10|50|100|500 (delta streams take no depth)', '10')
    .action(
      action(async (symbol: string, opts) =>
        publicStream(opts.delta ? 'v1.book.d' : 'v1.book.s', [opts.delta ? marketSelector(symbol, opts.rate) : marketSelector(symbol, opts.rate, opts.depth)], opts),
      ),
    );

  streamCommand(s, 'trades <symbol>', 'Public trades (v1.trade)')
    .option('--limit <n>', 'snapshot size 50|200|500|1000', '50')
    .action(action(async (symbol: string, opts) => publicStream('v1.trade', [marketSelector(symbol, opts.limit)], opts)));

  streamCommand(s, 'candles <symbol>', 'Candles (v1.candle; the 5 latest first)')
    .option('-i, --interval <interval>', '1m … 4w', '1m')
    .option('--type <type>', CANDLE_TYPES.join(' | '), (v) => oneOf(CANDLE_TYPES, 'type')(v.toUpperCase()), 'TRADE')
    .action(action(async (symbol: string, opts) => publicStream('v1.candle', [candleSelector(symbol, opts.interval, opts.type)], opts)));

  // Private (trading gateway; session cookie on the upgrade request).
  const subStreams: [string, string, string][] = [
    ['orders', 'v1.order', 'Order updates'],
    ['order-state', 'v1.state', 'Order state updates (lighter than orders)'],
    ['fills', 'v1.fill', 'Private fills'],
    ['positions', 'v1.position', 'Position updates'],
    ['quotes', 'v1.quote', 'Private RFQ quote book (taker)'],
    ['algo', 'v1.algo.order', 'Algo order updates'],
  ];
  for (const [name, stream, desc] of subStreams) {
    withSub(streamCommand(s, name, `${desc} (${stream}, credentials required)`))
      .option('-s, --symbol <instrument>', 'one instrument (default all)')
      .action(action(async (opts) => privateStream(stream, [accountSelector(subAccount(opts), opts.symbol)], opts)));
  }
  withSub(streamCommand(s, 'cancels', 'Cancel TTL-expiry events (v1.cancel, credentials required)')).action(
    action(async (opts) => privateStream('v1.cancel', [subAccount(opts)], opts)),
  );

  const mainStreams: [string, string, string][] = [
    ['deposits', 'v1.deposit', 'Deposits'],
    ['transfers', 'v1.transfer', 'Transfers'],
    ['withdrawals', 'v1.withdrawal', 'Withdrawals'],
  ];
  for (const [name, stream, desc] of mainStreams) {
    streamCommand(s, name, `${desc} (${stream}, credentials required)`)
      .option('--main-account <address>', 'main account (default: from the session)')
      .option('--sub-account <id>', 'transfers only: one sub account')
      .action(
        action(async (opts) => {
          const client = privateClient();
          const main = opts.mainAccount ?? (await client.getMainAccountId());
          const selector = stream === 'v1.transfer' ? accountSelector(main, opts.subAccount) : main;
          const ws = await client.openStream('trades');
          await runStream(ws, stream, [selector], opts);
        }),
      );
  }

  streamCommand(s, 'subscribe <stream> <selectors...>', `Any stream: ${[...PUBLIC_STREAMS, ...PRIVATE_STREAMS].join(', ')}`)
    .option('--private', 'trading gateway with session (default for private streams)')
    .action(
      action(async (stream: string, selectors: string[], opts) => {
        if (!stream.startsWith('v1.')) throw new ActionableError('stream names look like v1.ticker.s, v1.book.d, v1.order …');
        const isPrivate = opts.private || (PRIVATE_STREAMS as readonly string[]).includes(stream);
        return isPrivate ? privateStream(stream, selectors, opts) : publicStream(stream, selectors, opts);
      }),
    );
}
