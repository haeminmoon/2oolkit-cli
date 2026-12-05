import { InvalidArgumentError, type Command } from 'commander';
import { parseInteger, parseJson, withOutput } from '../../../core/cli';
import { ActionableError, ExchangeError } from '../../../core/errors';
import type { TossClient } from '../client';
import { STREAM_TYPES } from '../constants';
import { buildDeclaration, handshakeStatus, marketSubscriptions, STREAM_DECLARATION_ERRORS } from '../stream';
import type { TossStreamAck, TossStreamErrorFrame, TossStreamMessage, TossStreamSubscription } from '../types';
import { addAccountOption, parseSymbols, run, tossClient } from './shared';

interface StreamOpts {
  count?: number;
  duration?: number;
  account?: string;
  market?: 'kr' | 'us';
}

function streamOptions(c: Command): Command {
  return c
    .option('--count <n>', 'exit after n data messages', (v) => positive(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => positive(v, 'duration'));
}

function positive(v: string, name: string): number {
  const n = parseInteger(v, name);
  if (n <= 0) throw new InvalidArgumentError(`${name} must be positive`);
  return n;
}

function marketOpt(v: string): 'kr' | 'us' {
  const s = v.toLowerCase();
  if (s !== 'kr' && s !== 'us') throw new InvalidArgumentError('market must be kr or us');
  return s;
}

/** Parse a user declaration: an array of `{type, codes}` (optionally with an `{id}` element). Exported for tests. */
export function parseDeclarationArg(v: string): TossStreamSubscription[] {
  const parsed = parseJson(v, 'declaration');
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  const subs = arr.filter((x) => x && typeof x === 'object' && 'type' in x) as TossStreamSubscription[];
  if (subs.length === 0) throw new InvalidArgumentError(`declaration needs at least one {"type": "${STREAM_TYPES[0]}", "codes": [...]}`);
  buildDeclaration(subs);
  return subs;
}

/** Connect, declare, print each `message` frame as one JSON line on stdout (acks/notices go to stderr). */
async function runStream(build: (client: TossClient) => Promise<TossStreamSubscription[]>, opts: StreamOpts): Promise<undefined> {
  const client = tossClient();
  const subs = await build(client);
  const declaration = buildDeclaration(subs, 'cli');
  const stream = client.createStream();
  let received = 0;

  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', onSigint);
      stream.close();
      if (err) reject(err);
      else resolve();
    };
    const onSigint = () => finish();
    process.on('SIGINT', onSigint);

    stream.on('message', (frame: TossStreamMessage) => {
      process.stdout.write(JSON.stringify(frame) + '\n');
      if (opts.count && ++received >= opts.count) finish();
    });
    stream.on('ack', (ack: TossStreamAck) => {
      process.stderr.write(`subscribed: ${ack.subscribed.join(', ') || '(none)'}\n`);
      for (const r of ack.rejected) process.stderr.write(`rejected ${r.target}: ${r.code} ${r.message}\n`);
      if (ack.subscribed.length === 0) finish(new ActionableError('every subscription was rejected', 'check the symbols / market (kr|us) / accountSeq'));
    });
    stream.on('serverError', (f: TossStreamErrorFrame) => {
      process.stderr.write(`server error: ${f.error.code} ${f.error.message}\n`);
      if (STREAM_DECLARATION_ERRORS.has(f.error.code)) finish(new ExchangeError('toss', f.error.code, f.error.message));
    });
    stream.on('reconnecting', (r: { attempt: number; delayMs: number }) =>
      process.stderr.write(`reconnecting (attempt ${r.attempt}) in ${r.delayMs}ms\n`),
    );
    stream.on('error', (e: Error) => process.stderr.write(`stream error: ${e.message}\n`));

    if (opts.duration) timer = setTimeout(() => finish(), opts.duration * 1000);
    stream.declare(declaration);
    stream.connect().catch((e: Error) => {
      const status = handshakeStatus(e);
      if (status === 403) finish(new ActionableError('WebSocket handshake refused (403)', 'register this machine’s public IP in WTS → 설정 → Open API → 허용 IP 관리'));
      else if (status === 401) finish(new ActionableError('WebSocket handshake refused (401): token invalid', '2oolkit toss auth clear, then retry'));
      else finish(e);
    });
  });
  return undefined;
}

export function registerStream(cmd: Command): void {
  const stream = cmd.command('stream').description('Realtime WebSocket (NDJSON on stdout): trades, orderbook, your orders and conditional orders');

  streamOptions(withOutput(stream.command('trades <symbols>').description('Live trade ticks (no snapshot; next fill onward)')))
    .option('-m, --market <market>', 'kr | us (default: by symbol shape — 6-char code = kr)', marketOpt)
    .action(run(async (symbols: string, opts) => runStream(async () => marketSubscriptions('trade', parseSymbols(symbols), opts.market), opts)));

  streamOptions(withOutput(stream.command('orderbook <symbols>').description('Live full order book snapshots')))
    .option('-m, --market <market>', 'kr | us (default: by symbol shape)', marketOpt)
    .action(run(async (symbols: string, opts) => runStream(async () => marketSubscriptions('orderbook', parseSymbols(symbols), opts.market), opts)));

  addAccountOption(streamOptions(withOutput(stream.command('orders').description('Your order events (personal:order; lossless within one connection)'))))
    .action(
      run(async (opts) =>
        runStream(async (c) => [{ type: 'personal:order', codes: [String(await c.resolveAccountSeq(opts.account))] }], opts),
      ),
    );

  addAccountOption(
    streamOptions(withOutput(stream.command('conditional-orders').description('Your conditional order events (personal:conditional-order)'))),
  ).action(
    run(async (opts) =>
      runStream(async (c) => [{ type: 'personal:conditional-order', codes: [String(await c.resolveAccountSeq(opts.account))] }], opts),
    ),
  );

  streamOptions(
    withOutput(
      stream
        .command('subscribe <declaration>')
        .description(`Raw declaration, e.g. '[{"type":"trade:us","codes":["AAPL"]},{"type":"orderbook:kr","codes":["005930"]}]' (${STREAM_TYPES.join(', ')})`),
    ),
  ).action(run(async (declaration: string, opts) => runStream(async () => parseDeclarationArg(declaration), opts)));
}
