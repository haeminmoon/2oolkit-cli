import { Command, InvalidArgumentError } from 'commander';
import { parseInteger, parseList, parseNumber } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { KLINE_INTERVALS } from '../constants';
import { BackpackStreams, BackpackWebSocket, isPrivateStream, type BackpackStreamMessage } from '../ws';
import { act, enumOf, privateCredentials } from './shared';

export interface StreamRunOptions {
  count?: number;
  duration?: number;
  includeVerifyingKey?: boolean;
  /** Where NDJSON lines go (default stdout). */
  write?: (line: string) => void;
}

/**
 * Subscribe and print one JSON object (`{stream, data}`) per line until `count` messages or `duration` seconds,
 * Ctrl-C, or a server error. Private (`account.*`) streams are signed with the configured key.
 */
export async function runStream(streams: string[], opts: StreamRunOptions = {}): Promise<void> {
  if (streams.length === 0) throw new ActionableError('no streams to subscribe to');
  const needsAuth = streams.some(isPrivateStream);
  const creds = needsAuth ? privateCredentials() : undefined;
  const ws = new BackpackWebSocket({
    credentials: creds,
    window: creds?.window,
    includeVerifyingKey: opts.includeVerifyingKey,
  });
  const write = opts.write ?? ((line: string) => process.stdout.write(line + '\n'));
  await ws.connect();
  await new Promise<void>((resolve, reject) => {
    let received = 0;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (err?: unknown) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', onSigint);
      ws.close();
      if (err) reject(err);
      else resolve();
    };
    const onSigint = () => finish();
    ws.on('message', (m: BackpackStreamMessage) => {
      if (done) return;
      write(JSON.stringify(m));
      received += 1;
      if (opts.count !== undefined && received >= opts.count) finish();
    });
    ws.on('error', (err) => finish(err));
    ws.on('close', (code: number, reason: string) => {
      if (!done) finish(new Error(`connection closed by server (${code}${reason ? `: ${reason}` : ''})`));
    });
    process.once('SIGINT', onSigint);
    if (opts.duration !== undefined) timer = setTimeout(() => finish(), opts.duration * 1000);
    try {
      ws.subscribe(streams);
    } catch (err) {
      finish(err);
    }
  });
}

/** `SOL_USDC,BTC_USDC` + builder → stream names. */
export function streamNames(symbols: string, build: (s: string) => string): string[] {
  const list = parseList(symbols);
  if (list.length === 0) throw new InvalidArgumentError('give at least one symbol');
  return list.map(build);
}

function streamCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return parent
    .command(nameAndArgs)
    .description(description)
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => parseNumber(v, 'duration'))
    .option('--verifying-key', 'connect with includeVerifyingKey=true (private messages carry the API key)');
}

const runOpts = (opts: { count?: number; duration?: number; verifyingKey?: boolean }): StreamRunOptions => ({
  count: opts.count,
  duration: opts.duration,
  includeVerifyingKey: opts.verifyingKey,
});

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd
    .command('stream')
    .description('WebSocket streams as NDJSON ({stream,data} per line). Symbols may be comma separated');

  streamCommand(stream, 'subscribe <streams...>', 'Any stream names, e.g. depth.200ms.SOL_USDC kline.1m.BTC_USDC account.orderUpdate').action(
    act((streams: string[], opts) => runStream(streams, runOpts(opts))),
  );

  // ── public ──
  const pub: Array<[string, string, (s: string) => string]> = [
    ['book-ticker <symbols>', 'Best bid/ask', BackpackStreams.bookTicker],
    ['trades <symbols>', 'Public trades (incl. liquidations)', BackpackStreams.trade],
    ['ticker <symbols>', '24h ticker, every second', BackpackStreams.ticker],
    ['external-ticker <symbols>', '24h ticker from the external provider (tokenized stocks)', BackpackStreams.externalTicker],
    ['mark-price <symbols>', 'Mark price, index price, funding rate', BackpackStreams.markPrice],
    ['liquidation <symbols>', 'Liquidation events', BackpackStreams.liquidation],
    ['open-interest <symbols>', 'Open interest, every 60 s', BackpackStreams.openInterest],
    ['stock-price <tickers>', 'Provider stock quotes; bare tickers like AAPL, BRK.B', BackpackStreams.stockPrice],
    ['stock-quote <tickers>', 'Indicative stock RFQ quotes, every second; bare tickers', BackpackStreams.stockIndicativeQuote],
  ];
  for (const [name, desc, build] of pub) {
    streamCommand(stream, name, desc).action(act((symbols: string, opts) => runStream(streamNames(symbols, build), runOpts(opts))));
  }

  streamCommand(stream, 'depth <symbols>', 'Order book updates (snapshot via `market depth`; check U = previous u + 1)')
    .option('--speed <speed>', 'realtime (default) | 200ms | 600ms | 1000ms', enumOf(['realtime', '200ms', '600ms', '1000ms'] as const, 'speed'))
    .action(
      act((symbols: string, opts) => {
        const speed = opts.speed && opts.speed !== 'realtime' ? (opts.speed as '200ms' | '600ms' | '1000ms') : undefined;
        return runStream(streamNames(symbols, (s) => BackpackStreams.depth(s, speed)), runOpts(opts));
      }),
    );

  streamCommand(stream, 'kline <symbols>', 'Candle updates (X=true when the candle closes)')
    .requiredOption('-i, --interval <interval>', KLINE_INTERVALS.join(', '), enumOf(KLINE_INTERVALS, 'interval'))
    .action(act((symbols: string, opts) => runStream(streamNames(symbols, (s) => BackpackStreams.kline(opts.interval, s)), runOpts(opts))));

  // ── private (signed with the configured key) ──
  const priv: Array<[string, string, (s?: string) => string]> = [
    ['orders [symbols]', 'Your order updates (accepted, fill, cancelled, expired, trigger…)', BackpackStreams.orderUpdate],
    ['positions [symbols]', 'Your position updates (snapshot on subscribe)', BackpackStreams.positionUpdate],
    ['funding [symbols]', 'Your funding payments', BackpackStreams.fundingPayment],
    ['rfq-updates [symbols]', 'Your RFQ / quote lifecycle events', BackpackStreams.rfqUpdate],
    ['rfq [symbols]', 'Quoter feed of open RFQs (needs RFQ quoting enabled)', BackpackStreams.rfq],
  ];
  for (const [name, desc, build] of priv) {
    streamCommand(stream, name, `${desc} (credentials required)`).action(
      act((symbols: string | undefined, opts) => runStream(symbols ? streamNames(symbols, build) : [build()], runOpts(opts))),
    );
  }
  streamCommand(stream, 'balances', 'Your balance changes (absolute values) (credentials required)').action(
    act((opts) => runStream([BackpackStreams.balanceUpdate()], runOpts(opts))),
  );
}
