import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseJson, parseList, parseNumber, withOutput } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  UPBIT_ANNOUNCEMENT_CATEGORIES,
  UPBIT_INDICATOR_TIMEFRAMES,
  UPBIT_WS_CANDLE_INTERVALS,
  UPBIT_WS_FORMATS,
  type UpbitWsEndpoint,
} from '../constants';
import type { UpbitClient } from '../client';
import { buildUpbitSubscription, type UpbitStream, type UpbitStreamHandlers, type UpbitWsFormat, type UpbitWsTypeRequest } from '../ws';
import { privateClient, publicClient } from './shared';

interface StreamOpts {
  count?: number;
  duration?: number;
  format?: UpbitWsFormat;
  snapshotOnly?: boolean;
  realtimeOnly?: boolean;
}

/**
 * Print every message as one JSON line until `--count` messages, `--duration` seconds or Ctrl-C.
 * Server error frames are printed to stderr and end the stream with exit code 1.
 */
export async function runStream(open: (h: UpbitStreamHandlers) => UpbitStream, opts: StreamOpts): Promise<void> {
  let received = 0;
  let done = false;
  let stream: UpbitStream | undefined;
  const stop = () => {
    done = true;
    stream?.close();
  };
  stream = open({
    onMessage: (msg) => {
      if (done) return; // frames already in flight after --count was reached
      process.stdout.write(JSON.stringify(msg) + '\n');
      received += 1;
      if (opts.count && received >= opts.count) stop();
    },
    onError: (err) => {
      if (done) return;
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
      stop();
    },
  });
  const timer = opts.duration ? setTimeout(stop, opts.duration * 1000) : undefined;
  process.once('SIGINT', stop);
  await stream.closed;
  if (timer) clearTimeout(timer);
  process.off('SIGINT', stop);
}

function streamCommand(parent: Command, nameAndArgs: string, description: string, snapshots: boolean): Command {
  const cmd = withOutput(parent.command(nameAndArgs).description(description))
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => parseNumber(v, 'duration'))
    .option('--format <format>', 'DEFAULT | SIMPLE | JSON_LIST | SIMPLE_LIST', oneOf(UPBIT_WS_FORMATS, 'format'));
  if (snapshots) {
    cmd.option('--snapshot-only', 'only the initial snapshot').option('--realtime-only', 'skip the initial snapshot');
  }
  return cmd;
}

function snapshotFlags(opts: StreamOpts): Pick<UpbitWsTypeRequest, 'is_only_snapshot' | 'is_only_realtime'> {
  if (opts.snapshotOnly && opts.realtimeOnly) throw new ActionableError('pass --snapshot-only or --realtime-only, not both');
  return { is_only_snapshot: opts.snapshotOnly || undefined, is_only_realtime: opts.realtimeOnly || undefined };
}

function start(client: UpbitClient, endpoint: UpbitWsEndpoint, types: UpbitWsTypeRequest[], opts: StreamOpts) {
  const request = buildUpbitSubscription(types, { format: opts.format });
  return runStream((h) => client.stream(endpoint, request, h), opts);
}

/** `KRW-BTC,KRW-ETH` + depth 5 → `['KRW-BTC.5','KRW-ETH.5']` (orderbook units per pair). Exported for tests. */
export function withDepth(codes: string[], depth?: number): string[] {
  return depth ? codes.map((c) => (c.includes('.') ? c : `${c}.${depth}`)) : codes;
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams, one JSON object per line');

  streamCommand(stream, 'ticker <markets>', 'Ticker updates, e.g. KRW-BTC,KRW-ETH', true).action(
    action(async (markets: string, opts) => start(publicClient(), 'public', [{ type: 'ticker', codes: parseList(markets), ...snapshotFlags(opts) }], opts)),
  );

  streamCommand(stream, 'trade <markets>', 'Trades', true).action(
    action(async (markets: string, opts) => start(publicClient(), 'public', [{ type: 'trade', codes: parseList(markets), ...snapshotFlags(opts) }], opts)),
  );

  streamCommand(stream, 'orderbook <markets>', 'Order book (pair.N limits levels, e.g. KRW-BTC.5)', true)
    .option('--depth <n>', 'price levels per pair: 1 | 5 | 15 | 30 (appended as .N; default 30)', (v) =>
      Number(oneOf(['1', '5', '15', '30'] as const, 'depth')(v)),
    )
    .option('--level <unit>', 'price grouping unit (KRW pairs; see `market instruments`)', (v) => parseNumber(v, 'level'))
    .action(
      action(async (markets: string, opts) =>
        start(
          publicClient(),
          'public',
          [{ type: 'orderbook', codes: withDepth(parseList(markets), opts.depth), level: opts.level, ...snapshotFlags(opts) }],
          opts,
        ),
      ),
    );

  streamCommand(stream, 'candle <markets>', 'Candles (sent every second while trades occur)', true)
    .option('-i, --interval <interval>', UPBIT_WS_CANDLE_INTERVALS.join(', '), oneOf(UPBIT_WS_CANDLE_INTERVALS, 'interval'), '1m')
    .action(
      action(async (markets: string, opts) =>
        start(publicClient(), 'public', [{ type: `candle.${opts.interval}`, codes: parseList(markets), ...snapshotFlags(opts) }], opts),
      ),
    );

  streamCommand(stream, 'my-order [markets]', 'My orders and fills (credentials; all pairs when omitted)', false).action(
    action(async (markets: string | undefined, opts) =>
      start(privateClient(), 'private', [{ type: 'myOrder', codes: markets ? parseList(markets) : undefined }], opts),
    ),
  );

  streamCommand(stream, 'my-asset', 'My balance changes (credentials)', false).action(
    action(async (opts) => start(privateClient(), 'private', [{ type: 'myAsset' }], opts)),
  );

  streamCommand(stream, 'announcement', 'Upbit notices as they are posted/updated (credentials)', false)
    .option('--categories <list>', UPBIT_ANNOUNCEMENT_CATEGORIES.join(','), parseList)
    .option('--include-body', 'include the notice body')
    .action(
      action(async (opts) => {
        const bad = (opts.categories as string[] | undefined)?.filter((c) => !(UPBIT_ANNOUNCEMENT_CATEGORIES as readonly string[]).includes(c));
        if (bad?.length) throw new ActionableError(`unknown categories: ${bad.join(', ')}`);
        return start(privateClient(), 'private', [{ type: 'announcement', categories: opts.categories, include_body: opts.includeBody || undefined }], opts);
      }),
    );

  for (const [name, type, what] of [
    ['indicator', 'indicator', 'Indicator values at each candle close'],
    ['indicator-signal', 'indicator_signal', 'Events when indicator conditions are met'],
  ] as const) {
    streamCommand(stream, `${name} <markets>`, `${what} (credentials; KRW pairs)`, false)
      .requiredOption('--timeframe <tf>', UPBIT_INDICATOR_TIMEFRAMES.join(' | '), oneOf(UPBIT_INDICATOR_TIMEFRAMES, 'timeframe'))
      .requiredOption('--indicators <json>', 'indicator list, e.g. \'[{"type":"rsi","params":{"period":14}}]\'', (v) => parseJson(v, 'indicators'))
      .action(
        action(async (markets: string, opts) => {
          if (!Array.isArray(opts.indicators)) throw new ActionableError('--indicators must be a JSON array');
          return start(privateClient(), 'info', [{ type, codes: parseList(markets), timeframe: opts.timeframe, indicators: opts.indicators }], opts);
        }),
      );
  }
}
