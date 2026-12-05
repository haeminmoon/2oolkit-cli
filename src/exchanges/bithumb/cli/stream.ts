import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseList, parseNumber, withOutput } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { BithumbClient } from '../client';
import { BITHUMB_WS_FORMATS, type BithumbWsEndpoint } from '../constants';
import { buildBithumbSubscription, type BithumbStream, type BithumbStreamHandlers, type BithumbWsFormat, type BithumbWsTypeRequest } from '../ws';
import { privateClient, publicClient } from './shared';

/** Docs: `codes` must be upper case (`KRW-BTC`; orderbook also takes `KRW-BTC.5`-style unit counts). */
export const streamCodes = (list: string) => parseList(list).map((c) => c.toUpperCase());

interface StreamOpts {
  count?: number;
  duration?: number;
  format?: BithumbWsFormat;
  snapshotOnly?: boolean;
  realtimeOnly?: boolean;
}

/** One JSON line per message until --count, --duration or Ctrl-C; server error frames → stderr, exit 1. */
export async function runStream(open: (h: BithumbStreamHandlers) => BithumbStream, opts: StreamOpts): Promise<void> {
  let received = 0;
  let done = false;
  let stream: BithumbStream | undefined;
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
    .option('--format <format>', 'DEFAULT | SIMPLE', oneOf(BITHUMB_WS_FORMATS, 'format'));
  if (snapshots) cmd.option('--snapshot-only', 'only the initial snapshot').option('--realtime-only', 'skip the initial snapshot');
  return cmd;
}

function snapshotFlags(opts: StreamOpts): Pick<BithumbWsTypeRequest, 'isOnlySnapshot' | 'isOnlyRealtime'> {
  if (opts.snapshotOnly && opts.realtimeOnly) throw new ActionableError('pass --snapshot-only or --realtime-only, not both');
  return { isOnlySnapshot: opts.snapshotOnly || undefined, isOnlyRealtime: opts.realtimeOnly || undefined };
}

function start(client: BithumbClient, endpoint: BithumbWsEndpoint, types: BithumbWsTypeRequest[], opts: StreamOpts) {
  const request = buildBithumbSubscription(types, { format: opts.format });
  return runStream((h) => client.stream(endpoint, request, h), opts);
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams, one JSON object per line');

  for (const type of ['ticker', 'trade'] as const) {
    streamCommand(stream, `${type} <markets>`, `${type === 'ticker' ? 'Ticker updates' : 'Trades'}, e.g. KRW-BTC,KRW-ETH`, true).action(
      action(async (markets: string, opts) => start(publicClient(), 'public', [{ type, codes: streamCodes(markets), ...snapshotFlags(opts) }], opts)),
    );
  }

  streamCommand(stream, 'orderbook <markets>', 'Order book updates', true)
    .option('--level <unit>', 'price grouping unit (default 1, e.g. 10/100/1000; unsupported values → WRONG_FORMAT)', (v) => parseNumber(v, 'level'))
    .action(
      action(async (markets: string, opts) =>
        start(publicClient(), 'public', [{ type: 'orderbook', codes: streamCodes(markets), level: opts.level, ...snapshotFlags(opts) }], opts),
      ),
    );

  streamCommand(stream, 'my-order [markets]', 'My orders and fills, v2 spec (credentials; all pairs when omitted)', false).action(
    action(async (markets: string | undefined, opts) =>
      start(privateClient(), 'private', [{ type: 'myOrder', codes: markets ? streamCodes(markets) : undefined }], opts),
    ),
  );

  streamCommand(stream, 'my-asset', 'My balance changes (credentials)', false).action(
    action(async (opts) => start(privateClient(), 'private', [{ type: 'myAsset' }], opts)),
  );
}
