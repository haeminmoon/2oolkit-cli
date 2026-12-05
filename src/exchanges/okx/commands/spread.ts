import type { Command } from 'commander';
import { action, readCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import type { OkxSpreadAmendRequest, OkxSpreadOrderRequest } from '../types';
import { bookRows, candleRows } from './market';
import { endpoint, int, P, publicClient, writeEndpoint, type ParamDef } from './shared';

/**
 * Spread trading (/api/v5/sprd). Docs: https://www.okx.com/docs-v5/en/#spread-trading
 * A spread id joins two legs, e.g. BTC-USDT_BTC-USDT-SWAP. sz: USD for inverse spreads, base currency for linear and
 * hybrid spreads (docs, Place order → sz).
 */

const need = (cond: unknown, msg: string) => {
  if (!cond) throw new ActionableError(msg);
};

function drop<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

const SPRD_ORD_TYPES = ['market', 'limit', 'post_only', 'ioc'] as const;
const sprd = (required = true): ParamDef => ({ name: 'sprdId', flag: '-s, --symbol', desc: 'spread id, e.g. BTC-USDT_BTC-USDT-SWAP', required });
const range = (what: string): ParamDef[] => [
  { name: 'beginId', desc: `records newer than this ${what}` },
  { name: 'endId', desc: `records earlier than this ${what}` },
  P.limit(),
];

/** CLI params → POST /sprd/order body. */
export function buildOkxSpreadOrder(p: Record<string, any>): OkxSpreadOrderRequest {
  need(p.ordType === 'market' || p.px !== undefined, `-p/--price is required for -t ${p.ordType}`);
  if (p.clOrdId !== undefined) need(/^[A-Za-z0-9]{1,32}$/.test(p.clOrdId), '--client-id must be 1-32 alphanumerics');
  return drop({ sprdId: p.sprdId, side: p.side, ordType: p.ordType, sz: p.sz, px: p.ordType === 'market' ? undefined : p.px, clOrdId: p.clOrdId, tag: p.tag });
}

/** CLI params → POST /sprd/amend-order body. */
export function buildOkxSpreadAmend(p: Record<string, any>): OkxSpreadAmendRequest {
  need(p.ordId || p.clOrdId, 'pass --order-id or --client-id');
  need(p.newSz !== undefined || p.newPx !== undefined, 'pass --new-qty and/or --new-price');
  return drop({ ordId: p.ordId, clOrdId: p.clOrdId, reqId: p.reqId, newSz: p.newSz, newPx: p.newPx });
}

export function registerSpreadCommands(cmd: Command): void {
  const spread = cmd.command('spread').description('Spread trading (two-leg spreads, e.g. BTC-USDT_BTC-USDT-SWAP): orders, trades, public books/tickers/candles');

  writeEndpoint(spread, {
    cmd: 'place',
    desc: 'Place a spread order (sz: USD for inverse spreads, base currency for linear/hybrid)',
    action: 'spread.place',
    params: [
      sprd(),
      { name: 'side', desc: 'buy | sell', required: true, choices: ['buy', 'sell'] },
      { name: 'ordType', flag: '-t, --type', desc: SPRD_ORD_TYPES.join(' | '), required: true, choices: SPRD_ORD_TYPES },
      { name: 'sz', flag: '-q, --qty', desc: 'size (USD for inverse, base currency for linear/hybrid spreads)', kind: 'dec', required: true },
      { name: 'px', flag: '-p, --price', desc: 'spread price (limit, post_only, ioc)', kind: 'dec' },
      { name: 'clOrdId', flag: '--client-id', desc: 'client order id (1-32 alphanumerics)' },
      { name: 'tag', desc: 'order tag' },
    ],
    build: buildOkxSpreadOrder,
    run: (c, p) => c.placeSpreadOrder(p as OkxSpreadOrderRequest),
  });

  writeEndpoint(spread, {
    cmd: 'cancel',
    desc: 'Cancel a spread order',
    action: 'spread.cancel',
    params: [{ name: 'ordId', flag: '--order-id', desc: 'order id' }, { name: 'clOrdId', flag: '--client-id', desc: 'client order id' }],
    build: (p) => {
      need(p.ordId || p.clOrdId, 'pass --order-id or --client-id');
      return p;
    },
    run: (c, p) => c.cancelSpreadOrder(p as never),
  });

  writeEndpoint(spread, {
    cmd: 'cancel-all',
    desc: 'Cancel every pending spread order (optionally one spread)',
    action: 'spread.cancel-all',
    params: [sprd(false)],
    run: (c, p) => c.massCancelSpreadOrders(p as never),
  });

  writeEndpoint(spread, {
    cmd: 'amend',
    desc: 'Amend a spread order (new total size includes the filled part)',
    action: 'spread.amend',
    params: [
      { name: 'ordId', flag: '--order-id', desc: 'order id' },
      { name: 'clOrdId', flag: '--client-id', desc: 'client order id' },
      { name: 'reqId', desc: 'client request id' },
      { name: 'newSz', flag: '--new-qty', desc: 'new total size', kind: 'dec' },
      { name: 'newPx', flag: '--new-price', desc: 'new price', kind: 'dec' },
    ],
    build: buildOkxSpreadAmend,
    run: (c, p) => c.amendSpreadOrder(p as OkxSpreadAmendRequest),
  });

  writeEndpoint(spread, {
    cmd: 'cancel-all-after <timeOut>',
    desc: 'Spread dead-man switch: cancel all spread orders after N seconds (0 = off, else 10-120)',
    action: 'spread.cancel-all-after',
    build: (p) => {
      const v = Number(p.timeOut);
      need(Number.isInteger(v) && (v === 0 || (v >= 10 && v <= 120)), 'seconds must be 0 or 10-120');
      return { timeOut: String(v) };
    },
    run: (c, p) => c.spreadCancelAllAfter(p as never),
  });

  endpoint(spread, {
    cmd: 'get',
    desc: 'One spread order',
    auth: true,
    params: [{ name: 'ordId', flag: '--order-id', desc: 'order id' }, { name: 'clOrdId', flag: '--client-id', desc: 'client order id (latest match)' }],
    run: (c, p) => c.getSpreadOrder(p as never),
  });

  const orderFilter = (states: string): ParamDef[] => [
    sprd(false),
    { name: 'ordType', flag: '-t, --type', desc: SPRD_ORD_TYPES.join(' | '), choices: SPRD_ORD_TYPES },
    { name: 'state', desc: states },
  ];
  endpoint(spread, { cmd: 'open', desc: 'Pending spread orders', auth: true, params: [...orderFilter('live | partially_filled'), ...range('ordId')], run: (c, p) => c.getSpreadOrdersPending(p as never) });
  endpoint(spread, {
    cmd: 'history',
    desc: 'Finished spread orders: 21 days (--archive: 3 months)',
    auth: true,
    params: [
      ...orderFilter('canceled | filled'),
      P.instType(false, ['SPOT', 'FUTURES', 'SWAP']),
      P.instFamily(),
      ...range('ordId'),
      P.begin(),
      P.end(),
      { name: 'archive', desc: 'orders-history-archive (3 months; enables --inst-type/--inst-family)', kind: 'flag' },
    ],
    run: (c, p) => {
      const { archive, instType, instFamily, ...rest } = p;
      if (!archive && (instType || instFamily)) throw new ActionableError('--inst-type / --inst-family need --archive');
      return archive ? c.getSpreadOrdersHistoryArchive({ ...rest, instType, instFamily }) : c.getSpreadOrdersHistory(rest);
    },
  });
  endpoint(spread, {
    cmd: 'fills',
    desc: 'Your spread trades (7 days)',
    auth: true,
    params: [sprd(false), { name: 'tradeId', desc: 'trade id' }, { name: 'ordId', flag: '--order-id', desc: 'order id' }, ...range('tradeId'), P.begin(), P.end()],
    run: (c, p) => c.getSpreadTrades(p as never),
  });

  // public
  endpoint(spread, {
    cmd: 'list',
    desc: 'Spreads (public)',
    params: [{ name: 'baseCcy', desc: 'base currency, e.g. BTC' }, { name: 'instId', flag: '--leg', desc: 'spreads containing this instrument, e.g. BTC-USDT-SWAP' }, sprd(false), { name: 'state', desc: 'live | suspend | expired', choices: ['live', 'suspend', 'expired'] }],
    run: (c, p) => c.getSpreads(p as never),
  });

  readCommand(spread, 'orderbook <sprdId>', 'Spread order book (public)')
    .option('-d, --depth <n>', 'levels per side (max 400, default 5)', int('depth'))
    .action(
      action(async (sprdId: string, opts) => {
        const data = await publicClient().getSpreadOrderBook({ sprdId, sz: opts.depth });
        return isJson(opts) ? data : bookRows(data?.[0]);
      }),
    );

  endpoint(spread, { cmd: 'ticker <sprdId>', desc: 'Spread ticker (public)', run: (c, p) => c.getSpreadTicker(p as never) });
  endpoint(spread, { cmd: 'trades', desc: 'Public spread trades (public)', params: [sprd(false)], run: (c, p) => c.getSpreadPublicTrades(p as never) });

  readCommand(spread, 'candles <sprdId>', 'Spread candles, newest first (public; --history: older data)')
    .option('-i, --bar <bar>', 'bar: 1m 3m 5m 15m 30m 1H 2H 4H 6H 12H 1D 2D 3D 1W 1M 3M (+utc variants)', '1m')
    .option('--after <ts>', 'records earlier than this ts')
    .option('--before <ts>', 'records newer than this ts')
    .option('--limit <n>', 'rows (max 300; history max 100)', int('limit'))
    .option('--history', 'GET /market/sprd-history-candles')
    .action(
      action(async (sprdId: string, opts) => {
        const c = publicClient();
        const p = { sprdId, bar: opts.bar, after: opts.after, before: opts.before, limit: opts.limit };
        const rows = opts.history ? await c.getSpreadHistoryCandles(p) : await c.getSpreadCandles(p);
        return isJson(opts) ? rows : candleRows(rows);
      }),
    );
}
