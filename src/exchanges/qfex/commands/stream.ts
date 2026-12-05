import { InvalidArgumentError, type Command } from 'commander';
import { parseInteger, parseList, withOutput } from '../../../core/cli';
import { handleError } from '../../../core/errors';
import { QFEX_TRADE_CHANNELS, type QfexMdsChannel, type QfexTradeChannel } from '../constants';
import type { QfexMdsSubscription } from '../market-stream';
import { parseResolution, parseSymbols, publicClient, withSession } from './shared';

interface StreamLimits {
  count?: number;
  duration?: number;
}

/** Print one JSON object per line until --count messages or --duration seconds (Ctrl-C also stops cleanly). */
function makeLimiter(limits: StreamLimits, stop: () => void): (msg: unknown) => void {
  let n = 0;
  if (limits.duration) setTimeout(stop, limits.duration * 1000).unref?.();
  return (msg: unknown) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
    n++;
    if (limits.count && n >= limits.count) stop();
  };
}

async function runMarketStream(sub: QfexMdsSubscription, limits: StreamLimits): Promise<void> {
  const stream = publicClient().createMarketStream({ autoReconnect: true });
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const stop = (err?: Error) => {
      if (done) return;
      done = true;
      process.off('SIGINT', onSigint);
      void stream.close().then(() => (err ? reject(err) : resolve()));
    };
    const onSigint = () => stop();
    process.on('SIGINT', onSigint);
    const print = makeLimiter(limits, () => stop());
    stream.on('message', (m) => !done && print(m));
    stream.on('errorFrame', (e) => stop(new Error(`QFEX market data error: ${JSON.stringify(e)}`)));
    stream
      .connect()
      .then(() => stream.subscribe(sub))
      .catch((e) => stop(e as Error));
  });
}

function parseSigFigs(v: string): number {
  const n = parseInteger(v, 'sig-figs');
  if (![0, 1, 2].includes(n)) throw new InvalidArgumentError('sig-figs must be 0, 1 or 2');
  return n;
}

function addLimitOptions(c: Command): Command {
  return withOutput(c)
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after n seconds', (v) => parseInteger(v, 'duration'));
}

function streamAction(build: (symbols: string[], opts: any) => QfexMdsSubscription) {
  return async (symbols: string | undefined, opts: any) => {
    try {
      const list = symbols ? parseSymbols(symbols) : ['*'];
      await runMarketStream(build(list, opts), { count: opts.count, duration: opts.duration });
    } catch (err) {
      handleError(err);
    }
  };
}

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams as NDJSON (market data public; `account` needs credentials)');

  const simple: [string, QfexMdsChannel, string][] = [
    ['bbo', 'bbo', 'Best bid/offer (500 ms pulses)'],
    ['trades', 'trade', 'Public trade prints (side = aggressor)'],
    ['mark-price', 'mark_price', 'Mark price'],
    ['funding', 'funding', 'Live implied funding rate (decimal fraction) and seconds remaining'],
    ['open-interest', 'open_interest', 'Open interest'],
    ['price-band', 'minmax_price', 'Live min/max order price band'],
    ['underlier', 'underlier', 'Underlier (reference market) price; source external|internal'],
  ];
  for (const [name, channel, description] of simple) {
    addLimitOptions(stream.command(`${name} [symbols]`).description(`${description}. symbols: comma-separated or * (default *)`)).action(
      streamAction((symbols) => ({ channels: [channel], symbols })),
    );
  }

  addLimitOptions(stream.command('orderbook [symbols]').description('Order book, up to 20 levels per side (500 ms pulses)'))
    .option('--sig-figs <n>', 'aggregate levels: 0 (none), 1 or 2', parseSigFigs)
    .action(streamAction((symbols, opts) => ({ channels: ['level2'], symbols, sigFigs: opts.sigFigs !== undefined ? [opts.sigFigs] : undefined })));

  addLimitOptions(stream.command('candles [symbols]').description('Live candles'))
    .option('-i, --interval <intervals>', 'comma-separated: 1m,5m,15m,30m,1h,4h,1d', '1m')
    .action(streamAction((symbols, opts) => ({ channels: ['candle'], symbols, intervals: parseList(opts.interval).map(parseResolution) })));

  addLimitOptions(stream.command('market-stats [symbols]').description('Consolidated BBO, mark, OI, funding and 24h volume snapshots (1 s; 10 s for *)')).action(
    streamAction((symbols) => ({ channels: ['market_stats'], symbols })),
  );

  addLimitOptions(stream.command('raw <channels> [symbols]').description('Any market-data channels, e.g. "bbo,trade" (see docs)'))
    .option('-i, --interval <intervals>', 'candle intervals')
    .option('--sig-figs <n>', 'level2 aggregation: 0, 1 or 2', parseSigFigs)
    .action(async (channels: string, symbols: string | undefined, opts: any) => {
      try {
        const list = symbols ? parseSymbols(symbols) : ['*'];
        const sub: QfexMdsSubscription = {
          channels: parseList(channels) as QfexMdsChannel[],
          symbols: list,
          intervals: opts.interval ? parseList(opts.interval).map(parseResolution) : undefined,
          sigFigs: opts.sigFigs !== undefined ? [opts.sigFigs] : undefined,
        };
        await runMarketStream(sub, { count: opts.count, duration: opts.duration });
      } catch (err) {
        handleError(err);
      }
    });

  addLimitOptions(
    stream
      .command('account')
      .description(`Private account stream over the trade WebSocket (${QFEX_TRADE_CHANNELS.join(', ')}); read-only, credentials required`),
  )
    .option('-c, --channels <list>', 'comma-separated channels', 'order_responses,fills,positions,balances')
    .action(async (opts: any) => {
      try {
        const channels = parseList(opts.channels) as QfexTradeChannel[];
        const bad = channels.filter((c) => !QFEX_TRADE_CHANNELS.includes(c));
        if (bad.length) throw new InvalidArgumentError(`unknown channel(s): ${bad.join(', ')}`);
        await withSession(
          (session) =>
            new Promise<void>((resolve) => {
              let done = false;
              const stop = () => {
                if (done) return;
                done = true;
                process.off('SIGINT', stop);
                session.off('message', onMessage);
                resolve();
              };
              const print = makeLimiter({ count: opts.count, duration: opts.duration }, stop);
              const onMessage = (m: Record<string, unknown>) => {
                if (done || 'subscribed' in m || 'authenticated' in m) return;
                print(m);
              };
              session.on('message', onMessage);
              session.on('disconnect', stop);
              process.on('SIGINT', stop);
            }),
          channels,
        );
      } catch (err) {
        handleError(err);
      }
    });
}
