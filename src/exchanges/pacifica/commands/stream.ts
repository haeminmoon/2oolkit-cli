import { Command, InvalidArgumentError } from 'commander';
import { action, oneOf } from '../../../core/cli';
import { withOutput } from '../../../core/cli';
import { BOOK_AGG_LEVELS, CANDLE_INTERVALS, type PacificaCandleInterval } from '../constants';
import { pacificaChannels, PacificaWsClient, type PacificaSubscription } from '../ws';
import { int, readAccount, readJsonArg, settings } from './context';

export interface StreamOpts {
  count?: number;
  duration?: number;
  compress?: boolean;
}

/**
 * Subscribe and print each data frame as one JSON line (`{"channel":…,"data":…}`). Subscribe acks and
 * pongs are skipped; an error frame (`{"code":…,"err":…}`) is printed to stderr and ends the stream.
 */
export function runStream(subs: PacificaSubscription[], o: StreamOpts, write: (line: string) => void = (l) => process.stdout.write(l + '\n')): Promise<void> {
  const s = settings();
  const ws = new PacificaWsClient({ env: s.env, apiKey: s.apiKey, compress: o.compress, reconnect: true });
  let printed = 0;
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', onSigint);
      ws.close();
      if (err) reject(err);
      else resolve();
    };
    const onSigint = () => finish();
    process.on('SIGINT', onSigint);
    const timer = o.duration ? setTimeout(() => finish(), o.duration * 1000) : undefined;
    ws.on('message', (msg: Record<string, unknown>) => {
      if (done) return;
      if (msg.channel === 'subscribe' || msg.channel === 'pong' || msg.channel === 'unsubscribe') return;
      if (isErrorFrame(msg)) {
        finish(new Error(`subscription failed: ${JSON.stringify(msg)}`));
        return;
      }
      write(JSON.stringify(msg));
      printed++;
      if (o.count && printed >= o.count) finish();
    });
    ws.on('error', (e: Error) => finish(e));
    ws.on('reconnect', () => process.stderr.write('pacifica stream: reconnecting…\n'));
    for (const sub of subs) ws.subscribe(sub);
    ws.connect().catch((e) => finish(e));
  });
}

/** `{"code":400,"err":"…"}` or `{"error":"Symbol not found"}` (frames without a channel). */
export function isErrorFrame(msg: Record<string, unknown>): boolean {
  if (msg.channel !== undefined) return false;
  return msg.err !== undefined || msg.error !== undefined || (typeof msg.code === 'number' && msg.code !== 200);
}

function streamCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return withOutput(parent.command(nameAndArgs).description(description))
    .option('--count <n>', 'exit after n messages', int('count'))
    .option('--duration <sec>', 'exit after n seconds', int('duration'))
    .option('--compress', 'request DEFLATE-compressed frames (?compress=deflate)');
}

function accountStream(parent: Command, name: string, description: string, sub: (account: string, o: Record<string, unknown>) => PacificaSubscription) {
  return streamCommand(parent, name, description)
    .option('--account <address>', 'account (default: configured account)')
    .action(action(async (o) => runStream([sub(readAccount(o), o)], o)));
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams as NDJSON (Ctrl-C, --count or --duration to stop)');
  const ch = pacificaChannels;

  streamCommand(stream, 'prices', 'All markets: mark/mid/oracle, funding, OI, volume').action(action(async (o) => runStream([ch.prices()], o)));

  streamCommand(stream, 'book <symbol>', 'Order book snapshots (every ~250 ms)')
    .option('--agg-level <n>', `aggregation: ${BOOK_AGG_LEVELS.join(', ')}`, (v) => Number(oneOf(BOOK_AGG_LEVELS.map(String), 'agg-level')(v)), 1)
    .action(action(async (symbol: string, o) => runStream([ch.book(symbol, o.aggLevel)], o)));

  streamCommand(stream, 'bbo <symbol>', 'Best bid/offer on every top-of-book change').action(
    action(async (symbol: string, o) => runStream([ch.bbo(symbol)], o)),
  );

  streamCommand(stream, 'trades <symbol>', 'Public trades').action(action(async (symbol: string, o) => runStream([ch.trades(symbol)], o)));

  for (const [name, mark] of [
    ['candle', false],
    ['mark-candle', true],
  ] as const) {
    streamCommand(stream, `${name} <symbol>`, mark ? 'Mark-price candles' : 'Candles')
      .option('-i, --interval <interval>', CANDLE_INTERVALS.join(', '), oneOf(CANDLE_INTERVALS, 'interval'), '1m')
      .action(
        action(async (symbol: string, o) =>
          runStream([mark ? ch.markPriceCandle(symbol, o.interval as PacificaCandleInterval) : ch.candle(symbol, o.interval as PacificaCandleInterval)], o),
        ),
      );
  }

  streamCommand(stream, 'account-info', 'Account equity, balance, margin, counts')
    .option('--account <address>', 'account (default: configured account)')
    .option('--full', 'add cross/print/total equity fields')
    .action(action(async (o) => runStream([ch.accountInfo(readAccount(o), o.full)], o)));
  accountStream(stream, 'account-positions', 'Position snapshots (each replaces the whole set)', (a) => ch.accountPositions(a));
  accountStream(stream, 'account-orders', 'Order updates (account_order_updates)', (a) => ch.accountOrderUpdates(a));
  accountStream(stream, 'account-trades', 'Own fills', (a) => ch.accountTrades(a));
  accountStream(stream, 'account-margin', 'Margin mode changes', (a) => ch.accountMargin(a));
  accountStream(stream, 'account-leverage', 'Leverage changes', (a) => ch.accountLeverage(a));
  accountStream(stream, 'account-strategies', 'Order strategy lifecycle changes', (a) => ch.accountOrderStrategyUpdates(a));
  accountStream(stream, 'account-twap-orders', 'Open TWAP order snapshots', (a) => ch.accountTwapOrders(a));
  accountStream(stream, 'account-twap-updates', 'TWAP order events', (a) => ch.accountTwapOrderUpdates(a));
  accountStream(stream, 'account-transfers', 'Deposits, withdrawals and transfers', (a) => ch.accountTransfers(a));
  accountStream(stream, 'account-liquidations', 'Liquidation/ADL closes (needs the account’s apiKey)', (a) => ch.accountLiquidations(a));

  streamCommand(stream, 'subscribe', 'Any channel: --params \'{"source":"bbo","symbol":"ETH"}\' (object or array)')
    .requiredOption('--params <json>', 'subscription params (inline, @file or -)')
    .action(
      action(async (o) => {
        const p = readJsonArg(o.params, 'params');
        const subs = (Array.isArray(p) ? p : [p]) as PacificaSubscription[];
        for (const s of subs) {
          if (!s || typeof s !== 'object' || typeof s.source !== 'string') throw new InvalidArgumentError('each subscription needs a "source"');
        }
        return runStream(subs, o);
      }),
    );
}
