import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseInteger, parseJson, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import type { BinanceClientOptions, BinanceCredentials, BinanceRestBase, BinanceSecurity } from '../base';
import { BinanceOptionsClient } from '../options';
import { BinancePortfolioMarginClient } from '../portfolio-margin';
import { BinanceCoinmClient } from '../coinm';
import { BinanceFuturesClient } from '../futures';
import { BinanceSpotClient } from '../spot';
import { openBinanceStream, openMarketStreams, openSpotUserDataStream, userStreamUrl, type BinanceStream, type BinanceStreamProduct } from '../stream';
import { clientOptions, ID, loadCredentials, loadSettings } from './shared';

const PRODUCTS = ['spot', 'futures', 'coinm'] as const;

interface StreamOpts {
  count?: number;
  duration?: number;
}

/** Run sockets until --count messages or --duration seconds; prints one JSON object per line. */
function runStreams(open: (emit: (msg: unknown) => void, fail: (err: Error) => void) => BinanceStream[], opts: StreamOpts, onStop?: () => void): Promise<void> {
  return new Promise((resolve) => {
    let seen = 0;
    let done = false;
    let sockets: BinanceStream[] = [];
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', stop);
      onStop?.();
      for (const s of sockets) s.close();
      Promise.all(sockets.map((s) => s.closed)).then(() => resolve());
      setTimeout(resolve, 2000).unref();
    };
    const emit = (msg: unknown) => {
      if (done) return;
      process.stdout.write(JSON.stringify(msg) + '\n');
      seen += 1;
      if (opts.count !== undefined && seen >= opts.count) stop();
    };
    const fail = (err: Error) => {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
      stop();
    };
    sockets = open(emit, fail);
    for (const s of sockets) s.closed.then(() => !done && sockets.every((x) => x.socket.readyState === x.socket.CLOSED) && stop());
    if (opts.duration !== undefined) timer = setTimeout(stop, opts.duration * 1000);
    process.on('SIGINT', stop);
  });
}

const countOpt = (v: string) => parseInteger(v, 'count');
const durationOpt = (v: string) => parseInteger(v, 'duration');

function derivClient(product: 'futures' | 'coinm') {
  const creds = loadCredentials('key', 'futures');
  return product === 'futures' ? new BinanceFuturesClient(creds, clientOptions()) : new BinanceCoinmClient(creds, clientOptions());
}

export function registerStreamCommands(root: Command): void {
  const g = root.command('stream').description('WebSocket streams (NDJSON): market streams and user data');

  for (const product of PRODUCTS) {
    const examples =
      product === 'spot'
        ? 'btcusdt@trade btcusdt@kline_1m btcusdt@depth20@100ms !miniTicker@arr'
        : product === 'futures'
          ? 'btcusdt@markPrice@1s btcusdt@aggTrade btcusdt@depth5@100ms !forceOrder@arr'
          : 'btcusd_perp@markPrice btcusd@indexPrice btcusd_perp@depth5 !bookTicker';
    const c = g
      .command(`${product} <streams...>`)
      .description(`${product === 'spot' ? 'Spot' : product === 'futures' ? 'USDⓈ-M (auto-routed to /public or /market)' : 'COIN-M'} market streams, e.g. ${examples}`)
      .option('--count <n>', 'exit after n messages', countOpt)
      .option('--duration <sec>', 'exit after n seconds', durationOpt);
    if (product === 'spot') c.option('--time-unit <unit>', 'MICROSECOND → time fields in µs', oneOf(['MILLISECOND', 'MICROSECOND'] as const, 'time-unit'));
    c.action(async (streams: string[], opts: StreamOpts & { timeUnit?: 'MILLISECOND' | 'MICROSECOND' }) => {
        try {
          const env = loadSettings().env;
          await runStreams(
            (emit, fail) => openMarketStreams(product as BinanceStreamProduct, streams, { onMessage: (m) => emit(m), onError: (e) => fail(e) }, env, { timeUnit: opts.timeUnit }),
            opts,
          );
        } catch (err) {
          console.error(`Error: ${(err as Error).message}`);
          process.exitCode = 1;
        }
      });
  }

  g.command('user <product>')
    .description('User data stream (spot via WebSocket API signature subscription; futures/coinm via listenKey, kept alive every 30 min)')
    .option('--events <list>', 'futures only: event types, e.g. ORDER_TRADE_UPDATE,ACCOUNT_UPDATE')
    .option('--filter <json>', 'spot only: event filter, e.g. {"e":["executionReport"],"s":["BTCUSDT"]}')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(async (product: string, opts: StreamOpts & { events?: string; filter?: string }) => {
      try {
        if (!(PRODUCTS as readonly string[]).includes(product)) throw new ActionableError(`product must be one of ${PRODUCTS.join(', ')}`);
        const settings = loadSettings();
        if (product === 'spot') {
          const creds = loadCredentials('signed');
          const filter = opts.filter ? (parseJson(opts.filter, '--filter') as Record<string, string[]>) : undefined;
          const spot = new BinanceSpotClient(creds, clientOptions(settings));
          if (settings.autoSyncTime) await spot.syncTime();
          await runStreams(
            (emit, fail) => [
              openSpotUserDataStream({
                signer: creds.signer!,
                apiKey: creds.apiKey!,
                env: settings.env,
                recvWindow: settings.recvWindow,
                filter,
                now: () => spot.timestamp(),
                onEvent: (event, subscriptionId) => emit({ subscriptionId, event }),
                onSubscribed: (id) => console.error(`subscribed (subscriptionId ${id})`),
                onError: fail,
              }),
            ],
            opts,
          );
          return;
        }
        const client = derivClient(product as 'futures' | 'coinm');
        const { listenKey } = await client.createListenKey();
        const keepalive = setInterval(() => client.keepaliveListenKey().catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        const events = opts.events ? parseList(opts.events) : undefined;
        const url = userStreamUrl(product as 'futures' | 'coinm', listenKey, settings.env, events);
        await runStreams((emit, fail) => [openBinanceStream(url, { onMessage: (m) => emit(m), onError: (e) => fail(e) })], opts, () => clearInterval(keepalive));
      } catch (err) {
        console.error(`Error: ${(err as Error).message}`);
        process.exitCode = 1;
      }
    });

  const lk = g.command('listen-key').description('Futures listenKey management (spot listenKeys were retired 2026-02-20)');
  const deriv = oneOf(['futures', 'coinm'] as const, 'product');
  writeCommand(lk, 'create <product>', 'Create (or return the active) listenKey, valid 60 min — futures | coinm').action(
    action(async (product: string, opts) => {
      const p = deriv(product);
      if (!confirmWrite(opts, { exchange: ID, action: 'stream.listenKey.create', request: { endpoint: `POST /${p === 'futures' ? 'fapi' : 'dapi'}/v1/listenKey` } })) return;
      return derivClient(p).createListenKey();
    }),
  );
  writeCommand(lk, 'keepalive <product>', 'Extend the listenKey by 60 min — futures | coinm').action(
    action(async (product: string, opts) => {
      const p = deriv(product);
      if (!confirmWrite(opts, { exchange: ID, action: 'stream.listenKey.keepalive', request: { endpoint: `PUT /${p === 'futures' ? 'fapi' : 'dapi'}/v1/listenKey` } })) return;
      return derivClient(p).keepaliveListenKey();
    }),
  );
  writeCommand(lk, 'close <product>', 'Close the listenKey — futures | coinm').action(
    action(async (product: string, opts) => {
      const p = deriv(product);
      if (!confirmWrite(opts, { exchange: ID, action: 'stream.listenKey.close', request: { endpoint: `DELETE /${p === 'futures' ? 'fapi' : 'dapi'}/v1/listenKey` } })) return;
      return derivClient(p).closeListenKey();
    }),
  );
}

// ─── raw ─────────────────────────────────────────────────────────────────────

export type RawProduct = 'spot' | 'futures' | 'coinm' | 'options' | 'pm';

/**
 * Pick the product client for a path: /api,/sapi → spot host, /fapi → USDⓈ-M, /dapi → COIN-M, /eapi → options,
 * /papi → portfolio margin, /futures/data → --product.
 */
export function productForPath(path: string, product?: string): RawProduct {
  if (/^\/(api|sapi|wapi)\//.test(path)) return 'spot';
  if (path.startsWith('/fapi/')) return 'futures';
  if (path.startsWith('/dapi/')) return 'coinm';
  if (path.startsWith('/eapi/')) return 'options';
  if (path.startsWith('/papi/')) return 'pm';
  if (path.startsWith('/futures/data/')) return product === 'coinm' ? 'coinm' : 'futures';
  throw new ActionableError(`cannot infer the host for ${path}`, 'paths start with /api, /sapi, /fapi, /dapi, /eapi, /papi or /futures/data');
}

function rawClient(product: RawProduct, creds: BinanceCredentials, o: BinanceClientOptions): BinanceRestBase {
  switch (product) {
    case 'spot':
      return new BinanceSpotClient(creds, o);
    case 'futures':
      return new BinanceFuturesClient(creds, o);
    case 'coinm':
      return new BinanceCoinmClient(creds, o);
    case 'options':
      return new BinanceOptionsClient(creds, o);
    case 'pm':
      return new BinancePortfolioMarginClient(creds, o);
  }
}

export function registerRawCommand(root: Command): void {
  const methods = oneOf(['GET', 'POST', 'PUT', 'DELETE'] as const, 'method');
  writeCommand(root, 'raw <method> <path>', 'Call any documented endpoint (host from the path prefix /api /sapi /fapi /dapi /eapi /papi; GET runs without --yes)')
    .option('--params <json>', 'parameters as a JSON object (arrays/objects are sent as JSON)')
    .option('--private', 'sign the request (TRADE / USER_DATA)')
    .option('--key', 'send the API key header only (USER_STREAM / MARKET_DATA)')
    .option('--product <product>', 'futures | coinm for /futures/data paths', 'futures')
    .action(
      action(async (method: string, path: string, opts: Record<string, unknown>) => {
        const m = methods(method.toUpperCase()) as HttpMethod;
        if (!path.startsWith('/')) throw new ActionableError('path must start with /, e.g. /api/v3/ticker/price');
        const params = opts.params ? (parseJson(String(opts.params), '--params') as Record<string, unknown>) : {};
        const security: BinanceSecurity = opts.private ? 'SIGNED' : opts.key ? 'KEY' : 'NONE';
        const product = productForPath(path, String(opts.product));
        if (m !== 'GET' && !confirmWrite(opts, { exchange: ID, action: 'raw', request: { method: m, path, security, params } })) return;
        const level = security === 'SIGNED' ? 'signed' : security === 'KEY' ? 'key' : 'none';
        // futures-scoped key (futuresApiKey, when set) for the derivatives hosts that share the futures testnet
        const creds = loadCredentials(level, product === 'futures' || product === 'coinm' || product === 'options' ? 'futures' : 'spot');
        return rawClient(product, creds, clientOptions()).request(m, path, params, security);
      }),
    );
}

