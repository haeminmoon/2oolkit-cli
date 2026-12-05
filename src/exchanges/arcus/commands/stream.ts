import { type Command, InvalidArgumentError } from 'commander';
import { action, oneOf, parseInteger, parseJson, parseNumber, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { CANDLE_TIMEFRAMES, WS_ACCOUNT_CHANNELS, WS_GET_TYPES, WS_MARKET_CHANNELS, type WsChannel } from '../constants';
import { normalizeAddress } from '../signing';
import { ArcusWsClient, candlesChannelId, type ArcusWsSubscribeOptions } from '../ws';
import { envFromSettings, makeClient, parseAccountIndex, parseAddress } from './shared';

export interface StreamSub {
  channel: WsChannel;
  id?: string;
  options?: ArcusWsSubscribeOptions;
}

export interface StreamOptions {
  count?: number;
  duration?: number;
  compression?: boolean;
  /** Also print the server's `connected` greeting. */
  all?: boolean;
}

/** One frame as a single NDJSON line, keeping the raw text (int64 ns values stay exact). */
export function ndjsonLine(raw: string): string {
  const t = raw.trim();
  return t.includes('\n') ? JSON.stringify(JSON.parse(t)) : t;
}

/** Subscribes and prints every frame as NDJSON until --count frames or --duration seconds (or the socket closes). */
export async function runStream(subs: StreamSub[], o: StreamOptions): Promise<void> {
  const ws = new ArcusWsClient({ env: envFromSettings(), compression: o.compression });
  await ws.connect();
  let printed = 0;
  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const done = () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', done);
      ws.onClose = undefined;
      ws.close();
      resolve();
    };
    ws.onMessage = (msg, raw) => {
      if (stopped || (msg.type === 'connected' && !o.all)) return;
      console.log(ndjsonLine(raw));
      printed++;
      if (o.count !== undefined && printed >= o.count) done();
    };
    ws.onClose = (code, reason) => {
      if (code !== 1000) console.error(`WebSocket closed: ${code}${reason ? ` ${reason}` : ''}`);
      done();
    };
    ws.onError = (err) => console.error(`WebSocket error: ${err.message}`);
    if (o.duration !== undefined) timer = setTimeout(done, o.duration * 1000);
    process.once('SIGINT', done);
    for (const s of subs) ws.subscribe(s.channel, s.id, s.options);
  });
}

function withStreamOpts(cmd: Command): Command {
  return cmd
    .option('--count <n>', 'exit after n frames', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after this many seconds', (v) => parseNumber(v, 'duration'))
    .option('--compression', 'request permessage-deflate (?compression=1, mainnet)')
    .option('--all', 'also print the `connected` greeting');
}

function streamOpts(opts: Record<string, unknown>): StreamOptions {
  return { count: opts.count as number | undefined, duration: opts.duration as number | undefined, compression: !!opts.compression, all: !!opts.all };
}

const THROTTLES = ['100', '250', '500', '1000', '2000'] as const;
const throttleOption = (cmd: Command) => cmd.option('--throttle-ms <ms>', `at most one frame per window: ${THROTTLES.join(' | ')}`, (v) => Number(oneOf(THROTTLES, 'throttle-ms')(v)));

/** Market-data channels: [command, channel, description, takes a market id?] */
const MARKET_STREAMS: Array<[string, WsChannel, string, 'market' | 'optional' | 'none']> = [
  ['trades <market>', 'trades', 'Live public trades (no snapshot)', 'market'],
  ['markets', 'markets', 'Full MarketInfo snapshot on every update (~5 s)', 'none'],
  ['predicted-funding <market>', 'predictedFunding', 'Predicted next-hour funding rate', 'market'],
  ['exchange-attributes', 'exchangeAttributeUpdates', 'Fee-tier table updates', 'none'],
  ['market-attributes', 'marketAttributes', 'RTH / off-hours trading-band state per market', 'none'],
  ['market-updates', 'marketUpdates', 'Stock-split and market-halt notices', 'none'],
  ['lending-rates', 'lendingRates', 'Borrow rate and cumulative borrow index', 'none'],
];

/** Account channels: [command, channel, description]. Subscribing is public (any address). */
const ACCOUNT_STREAMS: Array<[string, WsChannel, string]> = [
  ['account', 'account', 'Account snapshot every 5 s + per-event updates'],
  ['positions', 'positions', 'Open positions (snapshot keyed by marketId, then one row per frame)'],
  ['spot-positions', 'spotPositions', 'Spot collateral holdings'],
  ['orders', 'orders', 'Open + recently closed orders, then one order event per frame'],
  ['fills', 'userFills', 'Own fills (snapshot then live)'],
  ['spot-fills', 'spotFills', 'Spot executions (seizure / loan settle)'],
  ['funding', 'funding', 'Funding payments'],
  ['account-attributes', 'accountAttributeUpdates', 'Leverage / margin mode / fee tier changes and leverage rejects'],
  ['transfers', 'accountTransferUpdates', 'Deposits, withdrawals, transfers (applied or rejected)'],
  ['settle-loan-results', 'settleLoanResults', 'Outcome of each settleLoan request (stream only)'],
];

export function registerStreamCommands(cmd: Command): void {
  const stream = cmd.command('stream').description('WebSocket streams as NDJSON (public; account channels need only an address)');

  withStreamOpts(
    readCommand(stream, 'orderbook <market>', 'L2 order book: full snapshot every ~200 ms')
      .option('--levels <n>', 'levels per side 1-100 (default 20)', (v) => parseInteger(v, 'levels'))
      .option('--sig-figs <n>', 'aggregate to 2-5 significant figures', (v) => parseInteger(v, 'sig-figs'))
      .option('--round-step <n>', '1 | 2 | 5 (with --sig-figs 5)', (v) => parseInteger(v, 'round-step')),
  ).action(
    action(async (market: string, opts) =>
      runStream([{ channel: 'l2Orderbook', id: market, options: { nLevels: opts.levels, sigFigs: opts.sigFigs, roundStep: opts.roundStep } }], streamOpts(opts)),
    ),
  );

  withStreamOpts(
    readCommand(stream, 'orderbook-updates <market>', 'L2 snapshot then incremental deltas (absolute sizes; "0" removes a level)')
      .option('--levels <n>', 'levels per side 1-100 (default 20)', (v) => parseInteger(v, 'levels'))
      .option('--no-snapshot', 'skip the initial snapshot'),
  ).action(
    action(async (market: string, opts) =>
      runStream([{ channel: 'l2OrderbookUpdates', id: market, options: { nLevels: opts.levels, snapshot: opts.snapshot === false ? false : undefined } }], streamOpts(opts)),
    ),
  );

  withStreamOpts(throttleOption(readCommand(stream, 'bbo <market>', 'Best bid / offer'))).action(
    action(async (market: string, opts) => runStream([{ channel: 'bbo', id: market, options: { throttleMs: opts.throttleMs } }], streamOpts(opts))),
  );

  withStreamOpts(throttleOption(readCommand(stream, 'oracle-prices [market]', 'Oracle + mark prices (all markets, or one)'))).action(
    action(async (market: string | undefined, opts) => runStream([{ channel: 'oraclePrices', id: market, options: { throttleMs: opts.throttleMs } }], streamOpts(opts))),
  );

  withStreamOpts(
    readCommand(stream, 'candles <market>', 'Candles: up to 200 closed + the open one, then updates')
      .option('-i, --interval <tf>', CANDLE_TIMEFRAMES.join(', '), oneOf(CANDLE_TIMEFRAMES, 'interval'), '1m')
      .option('--no-snapshot', 'skip the initial candles snapshot'),
  ).action(
    action(async (market: string, opts) =>
      runStream([{ channel: 'candles', id: candlesChannelId(market, opts.interval), options: { snapshot: opts.snapshot === false ? false : undefined } }], streamOpts(opts)),
    ),
  );

  for (const [spec, channel, desc, idKind] of MARKET_STREAMS) {
    const c = withStreamOpts(readCommand(stream, spec, desc));
    // `snapshot: false` is documented on exchangeAttributeUpdates and marketAttributes (AsyncAPI subscribe messages).
    const snapshotOpt = channel === 'exchangeAttributeUpdates' || channel === 'marketAttributes';
    if (snapshotOpt) c.option('--no-snapshot', 'skip the initial snapshot');
    c.action(
      action(async (...args: unknown[]) => {
        const id = idKind === 'none' ? undefined : (args[0] as string | undefined);
        const opts = args[idKind === 'none' ? 0 : 1] as Record<string, unknown>;
        const options = snapshotOpt && opts.snapshot === false ? { snapshot: false } : undefined;
        return runStream([{ channel, id, options }], streamOpts(opts));
      }),
    );
  }

  for (const [name, channel, desc] of ACCOUNT_STREAMS) {
    const c = withStreamOpts(readCommand(stream, name, desc))
      .option('--address <0x…>', 'account address (default: configured / derived)', parseAddress)
      .option('--account-index <n>', 'subaccount 0-9 (default: configured)', parseAccountIndex);
    if (channel === 'orders' || channel === 'positions' || channel === 'userFills') c.option('-s, --symbol <market>', 'only this market');
    if (channel === 'orders') c.option('--n-recent-closed <n>', 'closed orders in the snapshot (default 100)', (v) => parseInteger(v, 'n-recent-closed'));
    if (channel === 'userFills') c.option('--n-fills <n>', 'fills in the snapshot (≤ 500)', (v) => parseInteger(v, 'n-fills'));
    if (channel !== 'settleLoanResults') c.option('--no-snapshot', 'skip the initial snapshot');
    c.action(
      action(async (opts) => {
        const client = makeClient(opts);
        const address = opts.address ? normalizeAddress(opts.address) : client.getAddress();
        const options: ArcusWsSubscribeOptions = {
          accountIndex: opts.accountIndex ?? client.getAccountIndex(),
          market: opts.symbol,
          nRecentClosed: opts.nRecentClosed,
          nFills: opts.nFills,
          snapshot: opts.snapshot === false ? false : undefined,
        };
        return runStream([{ channel, id: address, options }], streamOpts(opts));
      }),
    );
  }

  withStreamOpts(
    readCommand(stream, 'subscribe <channel> [id]', `Any channel: ${[...WS_MARKET_CHANNELS, ...WS_ACCOUNT_CHANNELS].join(', ')}`).option(
      '--options <json>',
      'extra subscribe fields, e.g. {"nLevels":50} or {"accountIndex":1}',
      (v) => parseJson(v, '--options'),
    ),
  ).action(
    action(async (channel: string, id: string | undefined, opts) => {
      const all = [...WS_MARKET_CHANNELS, ...WS_ACCOUNT_CHANNELS] as readonly string[];
      if (!all.includes(channel)) throw new InvalidArgumentError(`channel must be one of: ${all.join(', ')}`);
      return runStream([{ channel: channel as WsChannel, id, options: opts.options as ArcusWsSubscribeOptions }], streamOpts(opts));
    }),
  );

  readCommand(stream, 'get <type>', `One WebSocket read RPC and its response: ${WS_GET_TYPES.join(', ')}`)
    .option('--payload <json>', 'request payload, e.g. {"market":"BTC-USD"}', (v) => parseJson(v, '--payload'))
    .option('--address <0x…>', 'fill payload.address for account RPCs (default: configured)', parseAddress)
    .option('--account-index <n>', 'fill payload.accountIndex', parseAccountIndex)
    .action(
      action(async (type: string, opts) => {
        if (!(WS_GET_TYPES as readonly string[]).includes(type)) throw new InvalidArgumentError(`type must be one of: ${WS_GET_TYPES.join(', ')}`);
        const payload: Record<string, unknown> = { ...((opts.payload as Record<string, unknown>) ?? {}) };
        const accountScoped = ['account', 'fills', 'interest', 'orders', 'positions', 'spotPositions', 'spotFills', 'leverages', 'ratelimit'].includes(type);
        if (accountScoped && payload.address === undefined) {
          const client = makeClient(opts);
          if (!opts.address && !client.hasAddress()) throw new ActionableError(`${type} needs an address`, 'pass --address or configure one');
          payload.address = opts.address ? normalizeAddress(opts.address) : client.getAddress();
          payload.accountIndex ??= opts.accountIndex ?? client.getAccountIndex();
        }
        const ws = new ArcusWsClient({ env: envFromSettings() });
        await ws.connect();
        try {
          return await ws.get(type, Object.keys(payload).length ? payload : undefined);
        } finally {
          ws.close();
        }
      }),
    );
}
