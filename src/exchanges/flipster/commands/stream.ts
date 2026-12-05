import { InvalidArgumentError, type Command } from 'commander';
import { action, oneOf, parseList, parseNumber, readCommand } from '../../../core/cli';
import { requireCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { FLIPSTER_CREDENTIALS } from '../credentials';
import { FlipsterStream, isDocumentedTopic, topics } from '../ws';
import { ID, parseIntervalOpt } from './shared';

interface StreamOpts {
  count?: number;
  duration?: number;
}

/**
 * Connect, subscribe and print one JSON object per line. Data messages (with a `topic`) count toward
 * --count; other frames (acks) are printed but not counted. Resolves on --count, --duration or Ctrl-C.
 */
export async function runStream(
  topicList: string[],
  opts: StreamOpts,
  deps: { stream?: FlipsterStream; write?: (line: string) => void } = {},
): Promise<void> {
  const write = deps.write ?? ((l: string) => console.log(l));
  const stream = deps.stream ?? defaultStream();
  await new Promise<void>((resolve, reject) => {
    let received = 0;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = () => {
      done = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', finish);
      stream.close();
      resolve();
    };
    stream.on('message', (msg: unknown) => {
      if (done) return; // frames already in flight after --count/--duration
      write(JSON.stringify(msg));
      if (msg && typeof msg === 'object' && 'topic' in msg) {
        received += 1;
        if (opts.count !== undefined && received >= opts.count) finish();
      }
    });
    stream.on('error', (err: Error) => {
      if (timer) clearTimeout(timer);
      process.off('SIGINT', finish);
      stream.close();
      reject(err);
    });
    stream.on('close', (code: number, reason: string) => {
      if (timer) clearTimeout(timer);
      process.off('SIGINT', finish);
      if (done || code === 1000) resolve();
      else reject(new Error(`stream closed by server: ${code}${reason ? ` ${reason}` : ''}`));
    });
    process.on('SIGINT', finish);
    stream
      .connect()
      .then(() => {
        stream.subscribe(topicList);
        if (opts.duration !== undefined) timer = setTimeout(finish, opts.duration * 1000);
      })
      .catch((err) => {
        process.off('SIGINT', finish);
        reject(err);
      });
  });
}

function defaultStream(): FlipsterStream {
  const c = requireCredentials(ID, FLIPSTER_CREDENTIALS);
  return new FlipsterStream({ apiKey: c.apiKey, secretKey: c.secretKey });
}

function withStreamOpts(cmd: Command): Command {
  return cmd
    .option('--count <n>', 'exit after n data messages', (v) => positive(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => positive(v, 'duration'));
}

function positive(v: string, name: string): number {
  const n = parseNumber(v, name);
  if (n <= 0) throw new InvalidArgumentError(`${name} must be > 0`);
  return n;
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd
    .command('stream')
    .description('WebSocket streams as NDJSON. Flipster authenticates the handshake, so every topic needs credentials');

  withStreamOpts(readCommand(stream, 'ticker <symbols>', 'ticker.{symbol} — comma-separated symbols, e.g. BTCUSDT.PERP,ETHUSDT.PERP'))
    .action(action(async (symbols: string, opts) => runStream(parseList(symbols).map(topics.ticker), opts)));

  withStreamOpts(readCommand(stream, 'kline <symbols>', 'kline.{interval}.{symbol}'))
    .option('-i, --interval <interval>', '1,3,5,15,30,60,120,180,240,360,720,1D,1W,1M (or 1m,1h,1d…)', parseIntervalOpt, '1')
    .action(action(async (symbols: string, opts) => runStream(parseList(symbols).map((s) => topics.kline(opts.interval, s)), opts)));

  withStreamOpts(readCommand(stream, 'orderbook <symbols>', 'orderbook.{symbol} depth snapshots'))
    .action(action(async (symbols: string, opts) => runStream(parseList(symbols).map(topics.orderbook), opts)));

  withStreamOpts(readCommand(stream, 'account', 'Private account topics: account, account.margin, account.balance, account.position'))
    .option(
      '--channels <list>',
      'comma-separated subset of: account, margin, balance, position (default: all)',
      (v) => parseList(v).map((x) => oneOf(['account', 'margin', 'balance', 'position'] as const, 'channel')(x)),
    )
    .action(
      action(async (opts) => {
        const chans: string[] = opts.channels ?? ['account', 'margin', 'balance', 'position'];
        return runStream(chans.map((c) => (c === 'account' ? 'account' : `account.${c}`)), opts);
      }),
    );

  withStreamOpts(readCommand(stream, 'topics <topics>', 'Any topic(s), comma-separated, e.g. ticker.BTCUSDT.PERP,account.position'))
    .option('--strict', 'reject topics that do not match a documented pattern')
    .action(
      action(async (list: string, opts) => {
        const t = parseList(list);
        const unknown = t.filter((x) => !isDocumentedTopic(x));
        if (opts.strict && unknown.length) throw new ActionableError(`undocumented topic(s): ${unknown.join(', ')}`);
        return runStream(t, opts);
      }),
    );
}
