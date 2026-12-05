import { InvalidArgumentError, type Command } from 'commander';
import { parseInteger, parseList, parseNumber } from '../../../core/cli';
import { requireCredentials, resolveCredentials } from '../../../core/config';
import { handleError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { BYBIT_CREDENTIALS } from '../credentials';
import {
  FullOrderbookSync,
  adlAlertTopic,
  allLiquidationTopic,
  applyOrderbookPush,
  getOrderbookLevels,
  insuranceTopic,
  klineTopic,
  mergeTickerPush,
  orderbookFullTopic,
  orderbookRpiTopic,
  orderbookTopic,
  priceLimitTopic,
  publicTradeTopic,
  tickerTopic,
} from '../helpers';
import type { BybitLocalOrderbook, BybitWsOrderbookPush, BybitWsTickerPush, RawTicker } from '../types';
import { BybitWebSocket, isWsSubscribeAck, type BybitWsChannel } from '../ws';
import { registerEventStreams } from './event';
import { registerRfqStreams } from './rfq';
import { WS_ORDERBOOK_DEPTHS } from '../constants';
import { CAT_ALL, CAT_DERIV, CAT_SLI, ID, categoryOpt, oneOfLower, parseKlineInterval, publicClient, resolveEnv } from './shared';

/** Turns a push into printed objects via `emit` (may emit zero, one or many, sync or async). */
type Handler = (msg: any, emit: (out: unknown) => void) => void;
const passThrough: Handler = (msg, emit) => emit(msg);

interface StreamOpts {
  count?: number;
  duration?: number;
  output?: string;
  json?: boolean;
}

/**
 * Connect, subscribe, print one JSON object per line until --count objects or --duration seconds
 * (or Ctrl-C).
 */
export async function runStream(
  opts: StreamOpts,
  channel: BybitWsChannel,
  topics: string[],
  handler: Handler = passThrough,
  auth?: { apiKey: string; secretKey: string },
): Promise<void> {
  const creds = resolveCredentials(ID, BYBIT_CREDENTIALS);
  const ws = new BybitWebSocket({
    channel,
    env: resolveEnv(creds),
    host: creds.wsHost || undefined,
    apiKey: auth?.apiKey,
    secretKey: auth?.secretKey,
    reconnect: false,
  });
  let printed = 0;
  let done = false;
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', onSigint);
      ws.removeAllListeners();
      ws.close();
      if (err) reject(err);
      else resolve();
    };
    const onSigint = () => finish();
    if (opts.duration) timer = setTimeout(() => finish(), opts.duration * 1000);
    process.once('SIGINT', onSigint);
    const emit = (out: unknown) => {
      if (done) return;
      process.stdout.write(JSON.stringify(out) + '\n');
      printed++;
      if (opts.count && printed >= opts.count) finish();
    };
    ws.on('message', (msg: any) => {
      if (isWsSubscribeAck(msg) === false) finish(new Error(`subscribe failed: ${msg.ret_msg ?? JSON.stringify(msg)}`));
    });
    ws.on('data', (msg: any) => {
      if (done) return;
      try {
        handler(msg, emit);
      } catch (e) {
        finish(e as Error);
      }
    });
    ws.on('close', (code: number) => finish(new Error(`connection closed (${code})`)));
    ws.connect()
      .then(() => ws.subscribe(topics))
      .catch((e) => finish(e));
  });
}

function streamAction(fn: (...args: any[]) => Promise<void>) {
  return async (...args: any[]) => {
    const opts = (args.length >= 2 ? args[args.length - 2] : {}) as StreamOpts;
    try {
      await fn(...args);
    } catch (err) {
      handleError(err, { json: isJson(opts) });
    }
  };
}

function streamCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return parent
    .command(nameAndArgs)
    .description(`${description} (NDJSON)`)
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after n seconds', (v) => parseNumber(v, 'duration'))
    .option('-o, --output <format>', 'json (output is always NDJSON; also makes errors JSON)')
    .option('--json', 'shorthand for -o json');
}

/** Local book view: replays snapshot/delta pushes and prints top levels per update. */
export function bookHandler(levels: number): Handler {
  let book: BybitLocalOrderbook | undefined;
  return (msg: BybitWsOrderbookPush, emit) => {
    book = applyOrderbookPush(book, msg);
    if (book) emit({ topic: msg.topic, ts: book.ts, u: book.u, seq: book.seq, ...getOrderbookLevels(book, levels) });
  };
}

/**
 * orderbook.full sync (docs procedure): buffer deltas, fetch the REST snapshot, apply; refetch on
 * gaps / u = 1. Prints top levels after each applied delta.
 */
export function fullBookHandler(levels: number, fetchSnapshot: () => Promise<{ b: [string, string][]; a: [string, string][]; u: number; seq: number; ts?: number }>): Handler {
  const sync = new FullOrderbookSync();
  let fetching = false;
  const resync = (emit: (o: unknown) => void, attempt = 0): void => {
    if (fetching) return;
    fetching = true;
    fetchSnapshot()
      .then((snap) => {
        fetching = false;
        if (sync.onSnapshot(snap)) emitBook(emit);
        else if (attempt < 20) setTimeout(() => resync(emit, attempt + 1), 300);
      })
      .catch(() => {
        fetching = false;
        if (attempt < 20) setTimeout(() => resync(emit, attempt + 1), 1000);
      });
  };
  const emitBook = (emit: (o: unknown) => void) => {
    const b = sync.book!;
    emit({ ts: b.ts, u: b.u, seq: b.seq, ...getOrderbookLevels(b, levels) });
  };
  return (msg: BybitWsOrderbookPush, emit) => {
    const r = sync.onDelta(msg);
    if (r === 'applied') emitBook(emit);
    else if (r === 'buffered' || r === 'resync') resync(emit);
  };
}

export function registerStream(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams, one JSON object per line');

  categoryOpt(streamCommand(stream, 'orderbook <symbol>', 'Order book snapshot/delta pushes'), CAT_ALL)
    .option('--depth <n>', 'spot/linear/inverse: 1 | 50 | 200 | 1000; option: 25 | 100 (default 50 / 25)', (v) => parseInteger(v, 'depth'))
    .option('--book', 'maintain a local book and print top levels per update')
    .option('--levels <n>', 'levels per side with --book', (v) => parseInteger(v, 'levels'), 10)
    .action(
      streamAction(async (symbol: string, opts) => {
        const allowed = WS_ORDERBOOK_DEPTHS[opts.category];
        const depth = opts.depth ?? (opts.category === 'option' ? 25 : 50);
        if (!allowed.includes(depth)) throw new InvalidArgumentError(`depth for ${opts.category} must be one of: ${allowed.join(', ')}`);
        return runStream(opts, opts.category, [orderbookTopic(symbol, depth)], opts.book ? bookHandler(opts.levels) : undefined);
      }),
    );

  categoryOpt(streamCommand(stream, 'orderbook-rpi <symbol>', 'Order book incl. RPI quotes (level 50)'), CAT_SLI).action(
    streamAction(async (symbol: string, opts) => runStream(opts, opts.category, [orderbookRpiTopic(symbol)])),
  );

  categoryOpt(streamCommand(stream, 'orderbook-full <symbol>', 'Full-depth deltas (no snapshot; --book seeds from REST)'), CAT_SLI)
    .option('--book', 'seed from REST full_orderbook, apply deltas, print top levels')
    .option('--levels <n>', 'levels per side with --book', (v) => parseInteger(v, 'levels'), 10)
    .action(
      streamAction(async (symbol: string, opts) => {
        const c = publicClient();
        const handler = opts.book ? fullBookHandler(opts.levels, () => c.getFullOrderbook({ category: opts.category, symbol: symbol.toUpperCase() })) : undefined;
        return runStream(opts, opts.category, [orderbookFullTopic(symbol)], handler);
      }),
    );

  categoryOpt(streamCommand(stream, 'trades <symbol>', 'Public trades (option: pass the base coin, e.g. BTC)'), CAT_ALL).action(
    streamAction(async (symbol: string, opts) => runStream(opts, opts.category, [publicTradeTopic(symbol)])),
  );

  categoryOpt(streamCommand(stream, 'ticker <symbol>', 'Ticker pushes (linear/inverse deltas carry only changed fields; spot/option snapshots)'), CAT_ALL)
    .option('--merge', 'print the merged full ticker state instead of raw deltas')
    .action(
      streamAction(async (symbol: string, opts) => {
        let state: Partial<RawTicker> | undefined;
        const handler: Handler | undefined = opts.merge
          ? (msg: BybitWsTickerPush, emit) => {
              state = mergeTickerPush(state, msg);
              emit({ topic: msg.topic, ts: msg.ts, data: state });
            }
          : undefined;
        return runStream(opts, opts.category, [tickerTopic(symbol)], handler);
      }),
    );

  categoryOpt(streamCommand(stream, 'kline <symbol>', 'Kline pushes (confirm=true when the candle closes)'), CAT_SLI)
    .option('-i, --interval <interval>', '1,3,5,15,30,60,120,240,360,720,D,W,M or 1m…1M', parseKlineInterval, '1')
    .action(streamAction(async (symbol: string, opts) => runStream(opts, opts.category, [klineTopic(symbol, opts.interval)])));

  categoryOpt(streamCommand(stream, 'liquidation <symbol>', 'All liquidations of a symbol'), CAT_DERIV).action(
    streamAction(async (symbol: string, opts) => runStream(opts, opts.category, [allLiquidationTopic(symbol)])),
  );

  categoryOpt(streamCommand(stream, 'price-limit <symbol>', 'Order price limit pushes'), CAT_SLI).action(
    streamAction(async (symbol: string, opts) => runStream(opts, opts.category, [priceLimitTopic(symbol)])),
  );

  for (const [name, topic, desc] of [
    ['adl-alert', adlAlertTopic, 'ADL alert / insurance pool pushes'],
    ['insurance', insuranceTopic, 'Insurance pool balance pushes'],
  ] as const) {
    streamCommand(stream, `${name} <coin>`, `${desc}: USDT | USDC | inverse`).action(
      streamAction(async (coin: string, opts) => {
        const c = oneOfLower(['USDT', 'USDC', 'inverse'] as const, 'coin')(coin.toLowerCase() === 'inverse' ? 'inverse' : coin.toUpperCase());
        return runStream(opts, c === 'inverse' ? 'inverse' : 'linear', [topic(c)]);
      }),
    );
  }

  streamCommand(stream, 'status', 'Platform maintenance status (system.status)').action(streamAction(async (opts) => runStream(opts, 'status', ['system.status'])));

  categoryOpt(streamCommand(stream, 'topics <topics>', 'Any public topics, comma separated (e.g. tickers.BTCUSDT,publicTrade.ETHUSDT)'), CAT_ALL).action(
    streamAction(async (topics: string, opts) => runStream(opts, opts.category, parseList(topics))),
  );

  streamCommand(stream, 'private <topics>', 'Private topics, comma separated: order, execution, execution.fast, position, wallet, dcp.future … (credentials)')
    .action(
      streamAction(async (topics: string, opts) => {
        const c = requireCredentials(ID, BYBIT_CREDENTIALS);
        return runStream(opts, 'private', parseList(topics), undefined, { apiKey: c.apiKey, secretKey: c.secretKey });
      }),
    );

  registerRfqStreams(stream);
  registerEventStreams(stream);
}
