import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import { BinanceOptionsClient, optionsStreamTargets, optionsUserStreamUrl } from '../options';
import { openBinanceStream } from '../stream';
import { clientOptions, loadCredentials, loadSettings, need, needOne, O, type AuthLevel, type Params } from './shared';
import { countOpt, digits, durationOpt, jsonArray, pread, pwrite, registerProductRaw, runNdjson, streamAction, type StreamOpts } from './product-shared';

/** Options share the futures key set (`futuresApiKey` when configured): the options testnet is a futures testnet host. */
const client = (level: AuthLevel = 'signed') => new BinanceOptionsClient(loadCredentials(level, 'futures'), clientOptions());

/** LIMIT is the only type; it needs quantity and price (timeInForce defaults to GTC) — docs "New Order". Exported for tests. */
export function checkOptionsOrder(p: Params): void {
  if (p.type !== undefined && p.type !== 'LIMIT') throw new ActionableError('options orders are LIMIT only');
  need(p, 'quantity', 'price');
}

export function registerOptionsCommands(root: Command): void {
  const g = root.command('options').description('European options (eapi): market data, orders, positions, block trades, MMP, user data stream');
  const g_account = g.command('account').description('Options account: margin account, funding flow, commission, exercise records, TradFi agreement');
  const g_market = g.command('market').description('Options market data (public)');
  const g_block = g.command('block').description('Block trades (market makers): create, extend, cancel, accept, query');
  const g_mm = g.command('mm').description('Market maker protection (MMP) and kill-switch countdown');
  const g_order = g.command('order').description('Option orders (LIMIT only); order ids are kept exact (they exceed 2^53)');
  const g_position = g.command('position').description('Option positions');
  const g_listen_key = g.command('listen-key').description('Options user data stream listenKey');

  // ── Account ──
  pread(g_account, {
    name: 'bill',
    desc: 'Account Funding Flow (GET /eapi/v1/bill)',
    opts: [{ f: '--currency <currency>', k: 'enum', c: ['USDT'], req: true, d: 'Asset type, only support USDT as of now' }, { f: '--record-id <id>', d: 'Return the recordId and subsequent data, the latest data is returned by default' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned' }, O.recv],
    check: (p) => digits(p, 'recordId'),
    run: (p) => client().bill(p as never),
  });
  pread(g_account, {
    name: 'info',
    desc: 'Option Margin Account Information (GET /eapi/v1/marginAccount)',
    opts: [O.recv],
    run: (p) => client().marginAccount(p as never),
  });
  // ── Market data ──
  pread(g_market, {
    name: 'time',
    desc: 'Check Server Time (GET /eapi/v1/time)',
    run: () => client('none').time(),
  });
  pread(g_market, {
    name: 'exchange-info',
    desc: 'Exchange Information (GET /eapi/v1/exchangeInfo)',
    run: () => client('none').exchangeInfo(),
  });
  pread(g_market, {
    name: 'exercise-history',
    desc: 'Historical Exercise Records (GET /eapi/v1/exerciseHistory)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', d: 'Underlying asset.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned' }],
    run: (p) => client('none').exerciseHistory(p as never),
  });
  pread(g_market, {
    name: 'index',
    desc: 'Index Price (GET /eapi/v1/index)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'Underlying asset.' }],
    run: (p) => client('none').indexPrice(p as never),
  });
  pread(g_market, {
    name: 'klines',
    desc: 'Kline/Candlestick Data (GET /eapi/v1/klines)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair' }, { f: '--interval <interval>', k: 'choice', c: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'], req: true, d: 'Time interval' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned' }],
    run: (p) => client('none').klines(p as never),
  });
  pread(g_market, {
    name: 'open-interest',
    desc: 'Open Interest (GET /eapi/v1/openInterest)',
    opts: [{ f: '--underlying-asset <asset>', k: 'sym', req: true, d: 'Underlying asset.' }, { f: '--expiration <expiration>', req: true, d: 'expiration date' }],
    run: (p) => client('none').openInterest(p as never),
  });
  pread(g_market, {
    name: 'mark',
    desc: 'Option Mark Price (GET /eapi/v1/mark)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair' }],
    run: (p) => client('none').markPrice(p as never),
  });
  pread(g_market, {
    name: 'depth',
    desc: 'Order Book (GET /eapi/v1/depth)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair' }, { f: '--limit <n>', k: 'int', d: 'Default:100 Max:1000.Optional value:[10, 20, 50, 100, 500, 1000]' }],
    run: (p) => client('none').depth(p as never),
  });
  pread(g_market, {
    name: 'block-trades',
    desc: 'Recent Block Trades List (GET /eapi/v1/blockTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair' }, { f: '--limit <n>', k: 'int', d: 'Number of records' }],
    run: (p) => client('none').blockTrades(p as never),
  });
  pread(g_market, {
    name: 'trades',
    desc: 'Recent Trades List (GET /eapi/v1/trades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned' }],
    run: (p) => client('none').trades(p as never),
  });
  pread(g_market, {
    name: 'ping',
    desc: 'Test Connectivity (GET /eapi/v1/ping)',
    run: () => client('none').ping(),
  });
  pread(g_market, {
    name: 'ticker',
    desc: '24hr Ticker Price Change Statistics (GET /eapi/v1/ticker)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair' }],
    run: (p) => client('none').ticker(p as never),
  });
  // ── Market maker block trade ──
  pwrite(g_block, {
    name: 'accept',
    desc: 'Accept Block Trade Order (POST /eapi/v1/block/order/execute)',
    opts: [{ f: '--block-order-matching-key <key>', req: true, d: 'block order matching key' }, O.recv],
    endpoint: 'POST /eapi/v1/block/order/execute',
    action: 'options.block.accept',
    run: (p) => client().acceptBlockOrder(p as never),
  });
  pread(g_block, {
    name: 'trades',
    desc: 'Account Block Trade List (GET /eapi/v1/block/user-trades)',
    opts: [{ f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--underlying <underlying>', k: 'sym', d: 'Underlying asset.' }, O.recv],
    run: (p) => client().blockUserTrades(p as never),
  });
  pwrite(g_block, {
    name: 'cancel',
    desc: 'Cancel Block Trade Order (DELETE /eapi/v1/block/order/create)',
    opts: [{ f: '--block-order-matching-key <key>', req: true, d: 'Block trade matching key.' }, O.recv],
    endpoint: 'DELETE /eapi/v1/block/order/create',
    action: 'options.block.cancel',
    run: (p) => client().cancelBlockOrder(p as never),
  });
  pwrite(g_block, {
    name: 'extend',
    desc: 'Extend Block Trade Order (PUT /eapi/v1/block/order/create)',
    opts: [{ f: '--block-order-matching-key <key>', req: true, d: 'block order matching key' }, O.recv],
    endpoint: 'PUT /eapi/v1/block/order/create',
    action: 'options.block.extend',
    run: (p) => client().extendBlockOrder(p as never),
  });
  pwrite(g_block, {
    name: 'create',
    desc: 'New Block Trade Order (POST /eapi/v1/block/order/create)',
    opts: [{ f: '--liquidity <liquidity>', k: 'enum', c: ['MAKER', 'TAKER'], req: true, d: 'liquidity' }, { f: '--legs <json>', k: 'json', req: true, d: 'Max 1 (only single leg supported), list of legs parameters in JSON; example:…' }, O.recv],
    endpoint: 'POST /eapi/v1/block/order/create',
    action: 'options.block.create',
    check: (p) => jsonArray(p, 'legs', '--legs', 1),
    run: (p) => client().newBlockOrder(p as never),
  });
  pread(g_block, {
    name: 'details',
    desc: 'Query Block Trade Details (GET /eapi/v1/block/order/execute)',
    opts: [{ f: '--block-order-matching-key <key>', req: true, d: 'Block trade matching key.' }, O.recv],
    run: (p) => client().blockOrderDetails(p as never),
  });
  pread(g_block, {
    name: 'orders',
    desc: 'Query Block Trade Order (GET /eapi/v1/block/order/orders)',
    opts: [{ f: '--block-order-matching-key <key>', d: 'If specified, returns the specific block trade associated with the blockOrderMatchingKey' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--underlying <underlying>', k: 'sym', d: 'Underlying asset.' }, O.recv],
    run: (p) => client().blockOrders(p as never),
  });
  // ── Market maker endpoints ──
  pwrite(g_mm, {
    name: 'heartbeat',
    desc: 'Auto-Cancel All Open Orders (Kill-Switch) Heartbeat (POST /eapi/v1/countdownCancelAllHeartBeat)',
    opts: [{ f: '--underlyings <underlyings>', k: 'sym', req: true, d: 'underlyings' }, O.recv],
    endpoint: 'POST /eapi/v1/countdownCancelAllHeartBeat',
    action: 'options.mm.heartbeat',
    run: (p) => client().countdownHeartbeat(p as never),
  });
  pread(g_mm, {
    name: 'countdown',
    desc: 'Get Auto-Cancel All Open Orders (Kill-Switch) Config (GET /eapi/v1/countdownCancelAll)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', d: 'Underlying asset.' }, O.recv],
    run: (p) => client().countdownConfig(p as never),
  });
  pread(g_mm, {
    name: 'mmp',
    desc: 'Get Market Maker Protection Config (GET /eapi/v1/mmp)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'Underlying asset.' }, O.recv],
    run: (p) => client().mmpConfig(p as never),
  });
  pwrite(g_mm, {
    name: 'mmp-reset',
    desc: 'Reset Market Maker Protection Config (POST /eapi/v1/mmpReset)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'underlying, e.g. BTCUSDT' }, O.recv],
    endpoint: 'POST /eapi/v1/mmpReset',
    action: 'options.mm.mmp-reset',
    run: (p) => client().resetMmp(p as never),
  });
  pwrite(g_mm, {
    name: 'countdown-set',
    desc: 'Set Auto-Cancel All Open Orders (Kill-Switch) Config (POST /eapi/v1/countdownCancelAll)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'underlying, e.g. BTCUSDT' }, { f: '--countdown-time <time>', k: 'int', req: true, d: 'Countdown time in milliseconds (ex. 1,000 for 1 second). 0 to disable the timer. Negative values (ex. -10000) are not…' }, O.recv],
    endpoint: 'POST /eapi/v1/countdownCancelAll',
    action: 'options.mm.countdown-set',
    check: (p) => { if (p.countdownTime !== 0 && Number(p.countdownTime) < 5000) throw new ActionableError('--countdown-time must be 0 (off) or ≥ 5000 ms'); },
    run: (p) => client().setCountdown(p as never),
  });
  pwrite(g_mm, {
    name: 'mmp-set',
    desc: 'Set Market Maker Protection Config (POST /eapi/v1/mmpSet)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'underlying, e.g. BTCUSDT' }, { f: '--window-time-in-milliseconds <milliseconds>', k: 'int', req: true, d: 'MMP Interval in milliseconds' }, { f: '--frozen-time-in-milliseconds <milliseconds>', k: 'int', req: true, d: 'MMP frozen time in milliseconds, if set to 0 manual reset is required' }, { f: '--qty-limit <limit>', k: 'dec', req: true, d: 'quantity limit' }, { f: '--delta-limit <limit>', k: 'dec', req: true, d: 'net delta limit' }, O.recv],
    endpoint: 'POST /eapi/v1/mmpSet',
    action: 'options.mm.mmp-set',
    run: (p) => client().setMmp(p as never),
  });
  // ── Trade ──
  pread(g_order, {
    name: 'trades',
    desc: 'Account Trade List (GET /eapi/v1/userTrades)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, { f: '--from-id <id>', d: 'Trade id to fetch from. Default gets most recent trades, e.g 4611875134427365376' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned.' }, O.recv],
    check: (p) => digits(p, 'fromId'),
    run: (p) => client().userTrades(p as never),
  });
  pwrite(g_order, {
    name: 'cancel-underlying',
    desc: 'Cancel All Option Orders By Underlying (DELETE /eapi/v1/allOpenOrdersByUnderlying)',
    opts: [{ f: '--underlying <underlying>', k: 'sym', req: true, d: 'Underlying asset.' }, O.recv],
    endpoint: 'DELETE /eapi/v1/allOpenOrdersByUnderlying',
    action: 'options.order.cancel-underlying',
    run: (p) => client().cancelAllByUnderlying(p as never),
  });
  pwrite(g_order, {
    name: 'cancel-all',
    desc: 'Cancel all Option orders on specific symbol (DELETE /eapi/v1/allOpenOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, O.recv],
    endpoint: 'DELETE /eapi/v1/allOpenOrders',
    action: 'options.order.cancel-all',
    run: (p) => client().cancelAllOpenOrders(p as never),
  });
  pwrite(g_order, {
    name: 'batch-cancel',
    desc: 'Cancel Multiple Option Orders (DELETE /eapi/v1/batchOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, { f: '--order-ids <list>', k: 'list', d: 'Order ID list.' }, { f: '--client-order-ids <list>', k: 'list', d: 'Client order ID list.' }, O.recv],
    endpoint: 'DELETE /eapi/v1/batchOrders',
    action: 'options.order.batch-cancel',
    check: (p) => { needOne(p, 'orderIds', 'clientOrderIds'); for (const id of (p.orderIds as string[] | undefined) ?? []) digits({ id }, 'id'); },
    run: (p) => client().cancelBatchOrders(p as never),
  });
  pwrite(g_order, {
    name: 'cancel',
    desc: 'Cancel Option Order (DELETE /eapi/v1/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, { f: '--order-id <id>', d: 'Order ID.' }, { f: '--client-id <id>', n: 'clientOrderId', d: 'clientOrderId' }, O.recv],
    endpoint: 'DELETE /eapi/v1/order',
    action: 'options.order.cancel',
    check: (p) => { needOne(p, 'orderId', 'clientOrderId'); digits(p, 'orderId'); },
    run: (p) => client().cancelOrder(p as never),
  });
  pwrite(g_order, {
    name: 'create',
    desc: 'New Order (POST /eapi/v1/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'option symbol, e.g. BTC-251226-100000-C' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'order side' }, { f: '-t, --type <type>', k: 'enum', c: ['LIMIT'], def: 'LIMIT', d: 'order type' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Order Quantity' }, { f: '-p, --price <price>', k: 'dec', d: 'Order Price' }, { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: ['GTC', 'IOC', 'FOK', 'GTX'], d: 'time in force' }, { f: '--reduce-only', k: 'flag', d: 'reduce only' }, { f: '--post-only', k: 'flag', d: 'post only' }, { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: ['ACK', 'RESULT'], d: 'response type' }, { f: '--client-id <id>', n: 'clientOrderId', d: 'User-defined order ID cannot be repeated in pending orders' }, { f: '--is-mmp', k: 'flag', d: 'is market maker protection order' }, { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: ['NONE', 'EXPIRE_TAKER', 'EXPIRE_MAKER', 'EXPIRE_BOTH'], d: 'Self-trade prevention mode' }, O.recv],
    endpoint: 'POST /eapi/v1/order',
    action: 'options.order.create',
    check: checkOptionsOrder,
    run: (p) => client().newOrder(p as never),
  });
  pread(g_position, {
    name: 'list',
    desc: 'Option Position Information (GET /eapi/v1/position)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair.' }, O.recv],
    run: (p) => client().positions(p as never),
  });
  pwrite(g_order, {
    name: 'batch-create',
    desc: 'Place Multiple Orders (POST /eapi/v1/batchOrders)',
    opts: [{ f: '--orders <json>', k: 'json', req: true, d: 'order list. Max 10 orders' }, O.recv],
    endpoint: 'POST /eapi/v1/batchOrders',
    action: 'options.order.batch-create',
    check: (p) => { jsonArray(p, 'orders', '--orders', 10); (p.orders as Params[]).forEach(checkOptionsOrder); },
    run: (p) => client().newBatchOrders(p as never),
  });
  pread(g_order, {
    name: 'open',
    desc: 'Query Current Open Option Orders (GET /eapi/v1/openOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair.' }, { f: '--order-id <id>', d: 'Order ID.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, O.recv],
    check: (p) => digits(p, 'orderId'),
    run: (p) => client().openOrders(p as never),
  });
  pread(g_order, {
    name: 'history',
    desc: 'Query Option Order History (GET /eapi/v1/historyOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, { f: '--order-id <id>', d: 'Order ID.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned' }, O.recv],
    check: (p) => digits(p, 'orderId'),
    run: (p) => client().historyOrders(p as never),
  });
  pread(g_order, {
    name: 'get',
    desc: 'Query Single Order (GET /eapi/v1/order)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Option trading pair.' }, { f: '--order-id <id>', d: 'Order ID.' }, { f: '--client-id <id>', n: 'clientOrderId', d: 'User-defined order ID; cannot be duplicated among open orders.' }, O.recv],
    check: (p) => { needOne(p, 'orderId', 'clientOrderId'); digits(p, 'orderId'); },
    run: (p) => client().getOrder(p as never),
  });
  pwrite(g_account, {
    name: 'tradfi-contract',
    desc: 'TradFi Options Contract (POST /eapi/v1/stock/contract)',
    opts: [O.recv],
    endpoint: 'POST /eapi/v1/stock/contract',
    action: 'options.account.tradfi-contract',
    run: (p) => client().signTradfiContract(p as never),
  });
  pread(g_account, {
    name: 'commission',
    desc: 'User Commission (GET /eapi/v1/commission)',
    opts: [O.recv],
    run: (p) => client().commission(p as never),
  });
  pread(g_account, {
    name: 'exercise-record',
    desc: 'User Exercise Record (GET /eapi/v1/exerciseRecord)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Option trading pair.' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'Start Time, e.g 1593511200000' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'End Time, e.g 1593512200000' }, { f: '--limit <n>', k: 'int', d: 'Number of result sets returned.' }, O.recv],
    run: (p) => client().exerciseRecord(p as never),
  });
  // ── User data stream ──
  pwrite(g_listen_key, {
    name: 'close',
    desc: 'Close User Data Stream (DELETE /eapi/v1/listenKey)',
    endpoint: 'DELETE /eapi/v1/listenKey',
    action: 'options.listen-key.close',
    run: () => client('key').closeListenKey(),
  });
  pwrite(g_listen_key, {
    name: 'keepalive',
    desc: 'Keepalive User Data Stream (PUT /eapi/v1/listenKey)',
    endpoint: 'PUT /eapi/v1/listenKey',
    action: 'options.listen-key.keepalive',
    run: () => client('key').keepaliveListenKey(),
  });
  pwrite(g_listen_key, {
    name: 'create',
    desc: 'Start User Data Stream (POST /eapi/v1/listenKey)',
    endpoint: 'POST /eapi/v1/listenKey',
    action: 'options.listen-key.create',
    run: () => client('key').createListenKey(),
  });

  // ── stream ──
  const s = g.command('stream').description('Options WebSocket streams (NDJSON)');
  s.command('market <streams...>')
    .description('Market streams, auto-routed to /public or /market, e.g. btc-251226-100000-c@optionTrade btcusdt@optionMarkPrice !index@arr btc-251226-100000-c@depth10@100ms')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (streams: string[], opts: StreamOpts) => {
        const env = loadSettings().env;
        await runNdjson((emit, fail) => optionsStreamTargets(streams, env).map((t) => openBinanceStream(t.url, { onMessage: emit, onError: fail })), opts);
      }),
    );
  s.command('user')
    .description('User data stream (listenKey on /private, kept alive every 30 min)')
    .option('--count <n>', 'exit after n messages', countOpt)
    .option('--duration <sec>', 'exit after n seconds', durationOpt)
    .action(
      streamAction(async (opts: StreamOpts) => {
        const env = loadSettings().env;
        const c = client('key');
        const { listenKey } = (await c.createListenKey()) as { listenKey: string };
        const keepalive = setInterval(() => c.keepaliveListenKey().catch((e) => console.error(`keepalive failed: ${(e as Error).message}`)), 30 * 60_000);
        await runNdjson((emit, fail) => [openBinanceStream(optionsUserStreamUrl(listenKey, env), { onMessage: emit, onError: fail })], opts, () => clearInterval(keepalive));
      }),
    );

  registerProductRaw(g, '/eapi/', (level) => client(level));
}
