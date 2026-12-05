import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import { BinanceAlgoClient } from '../algo';
import { clientOptions, loadCredentials, needOne, O, type AuthLevel, type Params } from './shared';
import { pread, pwrite } from './product-shared';

const client = (level: AuthLevel = 'signed') => new BinanceAlgoClient(loadCredentials(level), clientOptions());

/** TWAP `duration` is 300–86400 seconds (docs: "cannot be less than 5 minutes or greater than 24 hours"). Exported for tests. */
export function checkTwap(p: Params): void {
  const d = Number(p.duration);
  if (!(d >= 300 && d <= 86400)) throw new ActionableError('--duration must be 300–86400 seconds (5 min – 24 h)');
}

export function registerAlgoCommands(root: Command): void {
  const g = root.command('algo').description('Algo orders: TWAP and volume participation (VP) for spot and USDⓈ-M futures (prod only)');
  const g_futures = g.command('futures').description('USDⓈ-M futures TWAP / VP algo orders');
  const g_spot = g.command('spot').description('Spot TWAP / VP algo orders');

  // ── Futures algo ──
  pwrite(g_futures, {
    name: 'cancel',
    desc: 'Cancel Futures Algo Order (DELETE /sapi/v1/algo/futures/order)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'eg. 14511' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'eg. "65ce1630101a480b85915d7e11fd5078"' }, O.recv],
    endpoint: 'DELETE /sapi/v1/algo/futures/order',
    action: 'algo.futures.cancel',
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().cancelFuturesAlgoOrder(p as never),
  });
  pread(g_futures, {
    name: 'open',
    desc: 'Query Current Futures Algo Open Orders (GET /sapi/v1/algo/futures/openOrders)',
    opts: [O.recv],
    run: (p) => client().futuresOpenOrders(p as never),
  });
  pread(g_futures, {
    name: 'history',
    desc: 'Query Historical Futures Algo Orders (GET /sapi/v1/algo/futures/historicalOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Trading symbol eg. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], d: 'BUY or SELL' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'in milliseconds eg.1641522717552' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'in milliseconds eg.1641522526562' }, { f: '--page <n>', k: 'int', d: 'Page number' }, { f: '--page-size <n>', k: 'int', d: 'Records per page' }, O.recv],
    run: (p) => client().futuresHistoricalOrders(p as never),
  });
  pread(g_futures, {
    name: 'sub-orders',
    desc: 'Query Futures Sub Orders (GET /sapi/v1/algo/futures/subOrders)',
    opts: [{ f: '--algo-id <id>', k: 'int', req: true, d: 'eg. 14511' }, { f: '--page <n>', k: 'int', d: 'Page number' }, { f: '--page-size <n>', k: 'int', d: 'Records per page' }, O.recv],
    run: (p) => client().futuresSubOrders(p as never),
  });
  pwrite(g_futures, {
    name: 'twap',
    desc: 'Time-Weighted Futures Average Price (Twap) New Order (POST /sapi/v1/algo/futures/newOrderTwap)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Trading symbol eg. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Trading side ( BUY or SELL )' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Quantity of base asset; The notional (quantity * mark price(base asset)) must be more than the equivalent of 1,000…' }, { f: '--duration <duration>', k: 'int', req: true, d: 'Duration for TWAP orders in seconds' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode.' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value' }, { f: '--reduce-only', k: 'flag', d: '"true" or "false". Default "false"; Cannot be sent in Hedge Mode; Cannot be sent when you open a position' }, { f: '--limit-price <price>', k: 'dec', d: 'Limit price of the order; If it is not sent, will place order by market price by default' }, O.recv],
    endpoint: 'POST /sapi/v1/algo/futures/newOrderTwap',
    action: 'algo.futures.twap',
    check: checkTwap,
    note: (p) => `TWAP ${p.side} ${p.quantity} ${p.symbol} over ${p.duration}s${p.limitPrice ? ` limit ${p.limitPrice}` : ' at market'}`,
    run: (p) => client().newFuturesTwap(p as never),
  });
  pwrite(g_futures, {
    name: 'vp',
    desc: 'Volume Participation (VP) New Order (POST /sapi/v1/algo/futures/newOrderVp)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Trading symbol eg. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Trading side ( BUY or SELL )' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Quantity of base asset; The notional (quantity * mark price(base asset)) must be more than the equivalent of 10,000…' }, { f: '--urgency <urgency>', k: 'enum', c: ['LOW', 'MEDIUM', 'HIGH'], req: true, d: 'Represent the relative speed of the current execution; ENUM: LOW, MEDIUM, HIGH' }, { f: '--position-side <side>', k: 'enum', c: ['BOTH', 'LONG', 'SHORT'], d: 'Default BOTH for One-way Mode ; LONG or SHORT for Hedge Mode. It must be sent in Hedge Mode.' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value' }, { f: '--reduce-only', k: 'flag', d: '"true" or "false". Default "false"; Cannot be sent in Hedge Mode; Cannot be sent when you open a position' }, { f: '--limit-price <price>', k: 'dec', d: 'Limit price of the order; If it is not sent, will place order by market price by default' }, O.recv],
    endpoint: 'POST /sapi/v1/algo/futures/newOrderVp',
    action: 'algo.futures.vp',
    note: (p) => `VP ${p.side} ${p.quantity} ${p.symbol} urgency ${p.urgency}${p.limitPrice ? ` limit ${p.limitPrice}` : ''}`,
    run: (p) => client().newFuturesVp(p as never),
  });
  // ── Spot algo ──
  pwrite(g_spot, {
    name: 'cancel',
    desc: 'Cancel Spot Algo Order (DELETE /sapi/v1/algo/spot/order)',
    opts: [{ f: '--algo-id <id>', k: 'int', d: 'algo order id' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'client algo id' }, O.recv],
    endpoint: 'DELETE /sapi/v1/algo/spot/order',
    action: 'algo.spot.cancel',
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    run: (p) => client().cancelSpotAlgoOrder(p as never),
  });
  pread(g_spot, {
    name: 'open',
    desc: 'Query Current Spot Algo Open Orders (GET /sapi/v1/algo/spot/openOrders)',
    opts: [O.recv],
    run: (p) => client().spotOpenOrders(p as never),
  });
  pread(g_spot, {
    name: 'history',
    desc: 'Query Historical Spot Algo Orders (GET /sapi/v1/algo/spot/historicalOrders)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'Trading symbol' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], d: 'order side' }, { f: '--start <time>', n: 'startTime', k: 'time', d: 'in milliseconds eg.1641522717552' }, { f: '--end <time>', n: 'endTime', k: 'time', d: 'in milliseconds eg.1641522526562' }, { f: '--page <n>', k: 'int', d: 'Page number' }, { f: '--page-size <n>', k: 'int', d: 'Records per page' }, O.recv],
    run: (p) => client().spotHistoricalOrders(p as never),
  });
  pread(g_spot, {
    name: 'sub-orders',
    desc: 'Query Spot Sub Orders (GET /sapi/v1/algo/spot/subOrders)',
    opts: [{ f: '--algo-id <id>', k: 'int', req: true, d: 'eg. 14511' }, { f: '--page <n>', k: 'int', d: 'Page number' }, { f: '--page-size <n>', k: 'int', d: 'Records per page' }, O.recv],
    run: (p) => client().spotSubOrders(p as never),
  });
  pwrite(g_spot, {
    name: 'twap',
    desc: 'Time-Weighted Spot Average Price(Twap) New Order (POST /sapi/v1/algo/spot/newOrderTwap)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Trading symbol eg. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Trading side ( BUY or SELL )' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Quantity of base asset; Maximum notional per order is 200k, 2mm or 10mm, depending on symbol. Please reduce your size…' }, { f: '--duration <duration>', k: 'int', req: true, d: 'Duration for TWAP orders in seconds' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'A unique id among Algo orders (length should be 32 characters)， If it is not sent, we will give default value' }, { f: '--limit-price <price>', k: 'dec', d: 'Limit price of the order; If it is not sent, will place order by market price by default' }],
    endpoint: 'POST /sapi/v1/algo/spot/newOrderTwap',
    action: 'algo.spot.twap',
    check: checkTwap,
    note: (p) => `TWAP ${p.side} ${p.quantity} ${p.symbol} over ${p.duration}s${p.limitPrice ? ` limit ${p.limitPrice}` : ' at market'}`,
    run: (p) => client().newSpotTwap(p as never),
  });
  pwrite(g_spot, {
    name: 'vp',
    desc: 'Volume Participation (VP) New Order (POST /sapi/v1/algo/spot/newOrderVp)',
    opts: [{ f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'Trading symbol eg. BTCUSDT' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'Trading side ( BUY or SELL )' }, { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'Total order quantity in base asset; The notional must be at least the equivalent of 1,000 USDT, and the maximum…' }, { f: '--urgency <urgency>', k: 'enum', c: ['LOW', 'MEDIUM', 'HIGH'], req: true, d: 'Represent the relative speed of the current execution; ENUM: LOW, MEDIUM, HIGH' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'A unique id among Algo orders (length should be 32 characters). If it is not sent, we will give default value. Must be…' }, { f: '--vp-time-limit <limit>', k: 'int', d: 'Max allowed duration in seconds (minimum 300, maximum 86400). If it is not sent, 86400 is used and the order runs…' }, O.recv],
    endpoint: 'POST /sapi/v1/algo/spot/newOrderVp',
    action: 'algo.spot.vp',
    check: (p) => { if (p.vpTimeLimit !== undefined && (Number(p.vpTimeLimit) < 300 || Number(p.vpTimeLimit) > 86400)) throw new ActionableError('--vp-time-limit must be 300–86400 seconds'); },
    note: (p) => `VP ${p.side} ${p.quantity} ${p.symbol} urgency ${p.urgency}`,
    run: (p) => client().newSpotVp(p as never),
  });
}
