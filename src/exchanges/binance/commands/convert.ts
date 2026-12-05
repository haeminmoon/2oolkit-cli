import type { Command } from 'commander';
import { BinanceConvertClient } from '../convert';
import { clientOptions, loadCredentials, needOne, O, type AuthLevel } from './shared';
import { exactlyOne, pread, pwrite } from './product-shared';

const client = (level: AuthLevel = 'signed') => new BinanceConvertClient(loadCredentials(level), clientOptions());

export function registerConvertCommands(root: Command): void {
  const g = root.command('convert').description('Convert: RFQ quotes (quote → accept), limit convert orders, history (prod only)');
  // ── Market data ──
  pread(g, {
    name: 'pairs',
    desc: 'List All Convert Pairs (GET /sapi/v1/convert/exchangeInfo)',
    opts: [{ f: '--from-asset <asset>', k: 'sym', d: 'User spends coin' }, { f: '--to-asset <asset>', k: 'sym', d: 'User receives coin' }],
    run: (p) => client('none').exchangeInfo(p as never),
  });
  pread(g, {
    name: 'asset-info',
    desc: 'Query order quantity precision per asset (GET /sapi/v1/convert/assetInfo)',
    opts: [O.recv],
    run: (p) => client().assetInfo(p as never),
  });
  // ── Trade ──
  pwrite(g, {
    name: 'accept',
    desc: 'Accept Quote (POST /sapi/v1/convert/acceptQuote)',
    opts: [{ f: '--quote-id <id>', req: true, d: 'quote id' }, O.recv],
    endpoint: 'POST /sapi/v1/convert/acceptQuote',
    action: 'convert.accept',
    note: () => 'executes the quoted conversion',
    run: (p) => client().acceptQuote(p as never),
  });
  pwrite(g, {
    name: 'limit-cancel',
    desc: 'Cancel limit order (POST /sapi/v1/convert/limit/cancelOrder)',
    opts: [{ f: '--order-id <id>', k: 'int', req: true, d: 'The orderId from placeOrder api' }, O.recv],
    endpoint: 'POST /sapi/v1/convert/limit/cancelOrder',
    action: 'convert.limit-cancel',
    run: (p) => client().cancelLimitOrder(p as never),
  });
  pread(g, {
    name: 'history',
    desc: 'Get Convert Trade History (GET /sapi/v1/convert/tradeFlow)',
    opts: [{ f: '--start <time>', n: 'startTime', k: 'time', req: true, d: 'start time (epoch ms/s or ISO date)' }, { f: '--end <time>', n: 'endTime', k: 'time', req: true, d: 'end time (epoch ms/s or ISO date)' }, { f: '--limit <n>', k: 'int', d: 'Number of records to return' }, O.recv],
    run: (p) => client().tradeFlow(p as never),
  });
  pread(g, {
    name: 'status',
    desc: 'Order status (GET /sapi/v1/convert/orderStatus)',
    opts: [{ f: '--order-id <id>', d: 'Either orderId or quoteId is required' }, { f: '--quote-id <id>', d: 'Either orderId or quoteId is required' }],
    check: (p) => needOne(p, 'orderId', 'quoteId'),
    run: (p) => client().orderStatus(p as never),
  });
  pwrite(g, {
    name: 'limit-place',
    desc: 'Place limit order (POST /sapi/v1/convert/limit/placeOrder)',
    opts: [{ f: '--base-asset <asset>', k: 'sym', req: true, d: 'base asset (use the response fromIsBase from GET /sapi/v1/convert/exchangeInfo api to check which one is baseAsset )' }, { f: '--quote-asset <asset>', k: 'sym', req: true, d: 'quote asset' }, { f: '--limit-price <price>', k: 'dec', req: true, d: 'Symbol limit price (from baseAsset to quoteAsset)' }, { f: '--side <side>', k: 'enum', c: ['BUY', 'SELL'], req: true, d: 'BUY or SELL' }, { f: '--expired-type <type>', k: 'enum', c: ['1_D', '3_D', '7_D', '30_D'], req: true, d: 'Order expiry duration. 1_D, 3_D, 7_D, 30_D (D means day)' }, { f: '--base-amount <amount>', k: 'dec', d: 'Base asset amount. (One of baseAmount or quoteAmount is required)' }, { f: '--quote-amount <amount>', k: 'dec', d: 'Quote asset amount. (One of baseAmount or quoteAmount is required)' }, { f: '--wallet-type <type>', k: 'enum', c: ['SPOT', 'FUNDING', 'EARN', 'SPOT_FUNDING', 'FUNDING_EARN', 'SPOT_FUNDING_EARN', 'SPOT_EARN'], d: 'Wallet to use for payment. Supported values: SPOT, FUNDING, EARN. Combined wallets also supported: SPOT_FUNDING,…' }, O.recv],
    endpoint: 'POST /sapi/v1/convert/limit/placeOrder',
    action: 'convert.limit-place',
    check: (p) => exactlyOne(p, 'baseAmount', 'quoteAmount'),
    run: (p) => client().placeLimitOrder(p as never),
  });
  pread(g, {
    name: 'limit-open',
    desc: 'Query limit open orders (GET /sapi/v1/convert/limit/queryOpenOrders)',
    opts: [O.recv],
    run: (p) => client().limitOpenOrders(p as never),
  });
  pwrite(g, {
    name: 'quote',
    desc: 'Send Quote Request (POST /sapi/v1/convert/getQuote)',
    opts: [{ f: '--from-asset <asset>', k: 'sym', req: true, d: 'from asset' }, { f: '--to-asset <asset>', k: 'sym', req: true, d: 'to asset' }, { f: '--from-amount <amount>', k: 'dec', d: 'When specified, it is the amount you will be debited after the conversion' }, { f: '--to-amount <amount>', k: 'dec', d: 'When specified, it is the amount you will be credited after the conversion' }, { f: '--wallet-type <type>', k: 'enum', c: ['SPOT', 'FUNDING', 'EARN', 'SPOT_FUNDING', 'FUNDING_EARN', 'SPOT_FUNDING_EARN', 'SPOT_EARN'], d: 'Wallet to use for payment. Supported values: SPOT, FUNDING, EARN. Combined wallets also supported: SPOT_FUNDING,…' }, { f: '--valid-time <time>', k: 'choice', c: ['10s', '30s', '1m'], d: 'Quote valid duration. Supported values: 10s, 30s, 1m. Default is 10s.' }, O.recv],
    endpoint: 'POST /sapi/v1/convert/getQuote',
    action: 'convert.quote',
    check: (p) => exactlyOne(p, 'fromAmount', 'toAmount'),
    note: (p) => `quote ${p.fromAsset} → ${p.toAsset} (${p.fromAmount ? `pay ${p.fromAmount} ${p.fromAsset}` : `receive ${p.toAmount} ${p.toAsset}`}); nothing converts until "convert accept"`,
    run: (p) => client().getQuote(p as never),
  });
}
