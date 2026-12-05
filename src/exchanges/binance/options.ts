import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';
import type { BinanceEnv } from './constants';
import { normalizeStreamName, type StreamTarget } from './stream';

/**
 * Binance European Options REST API (`/eapi`).
 * https://developers.binance.com/docs/derivatives/option (inventory: developers.binance.com/en/docs/llms.txt
 * "Options REST API", 44 endpoints, checked 2026-12-05).
 *
 * - Option order ids exceed 2^53 (e.g. 4611875134427365377): responses are parsed losslessly (big integers come
 *   back as strings) and id parameters accept strings/bigints so they are sent digit for digit.
 * - Only LIMIT orders exist. Market maker protection (MMP), kill-switch countdown and block trades need the
 *   corresponding account permissions.
 */

/** REST and WebSocket roots per env. testnet: the REST host from the official SDK (`@binance/common`); the
 * documented demo-fapi host answers 403 for /eapi (live probe 2026-12-05). */
export const OPTIONS_HOSTS: Record<BinanceEnv, { rest: string; stream: string }> = {
  prod: { rest: 'https://eapi.binance.com', stream: 'wss://fstream.binance.com' },
  testnet: { rest: 'https://testnet.binancefuture.com', stream: 'wss://fstream.binancefuture.com' },
  demo: { rest: 'https://testnet.binancefuture.com', stream: 'wss://fstream.binancefuture.com' },
};

type Recv = { recvWindow?: number };

/** One leg of a block trade order. */
export type OptionsBlockLeg = { symbol: string; side: 'BUY' | 'SELL'; type: 'LIMIT'; quantity: string; price?: string };

/** One order of `newBatchOrders` (max 10). */
export type OptionsBatchOrder = {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT';
  quantity: string;
  price?: string;
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'GTX';
  reduceOnly?: boolean;
  postOnly?: boolean;
  newOrderRespType?: 'ACK' | 'RESULT';
  clientOrderId?: string;
  isMmp?: boolean;
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH';
};

/** `[id1,id2]` with the digits kept exact (JSON.stringify would round ids above 2^53). Exported for tests. */
export function idList(ids: ReadonlyArray<string | number | bigint>): string {
  for (const id of ids) if (!/^\d+$/.test(String(id))) throw new Error(`binance options: order id must be digits, got "${String(id)}"`);
  return `[${ids.map(String).join(',')}]`;
}

/** GET /eapi/v1/bill — Account Funding Flow (USER_DATA). */
export type OptionsBillParams = {
  /** Asset type, only support USDT as of now */
  currency: 'USDT';
  /** Return the recordId and subsequent data, the latest data is returned by default */
  recordId?: string | number | bigint;
  /** Start Time, e.g 1593511200000 */
  startTime?: number;
  /** End Time, e.g 1593512200000 */
  endTime?: number;
  /** Number of result sets returned */
  limit?: number;
  recvWindow?: number;
};

/** GET /eapi/v1/klines — Kline/Candlestick Data. */
export type OptionsKlinesParams = {
  /** Option trading pair */
  symbol: string;
  /** Time interval */
  interval: '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '6h' | '8h' | '12h' | '1d' | '3d' | '1w' | '1M';
  /** Start Time, e.g 1593511200000 */
  startTime?: number;
  /** End Time, e.g 1593512200000 */
  endTime?: number;
  /** Number of result sets returned */
  limit?: number;
};

/** POST /eapi/v1/mmpSet — Set Market Maker Protection Config (TRADE). */
export type OptionsSetMmpParams = {
  underlying: string;
  /** MMP Interval in milliseconds */
  windowTimeInMilliseconds: number;
  /** MMP frozen time in milliseconds, if set to 0 manual reset is required */
  frozenTimeInMilliseconds: number;
  /** quantity limit */
  qtyLimit: string;
  /** net delta limit */
  deltaLimit: string;
  recvWindow?: number;
};

/** GET /eapi/v1/userTrades — Account Trade List (USER_DATA). */
export type OptionsUserTradesParams = {
  /** Option trading pair. */
  symbol: string;
  /** Trade id to fetch from. Default gets most recent trades, e.g 4611875134427365376 */
  fromId?: string | number | bigint;
  /** Start Time, e.g 1593511200000 */
  startTime?: number;
  /** End Time, e.g 1593512200000 */
  endTime?: number;
  /** Number of result sets returned. */
  limit?: number;
  recvWindow?: number;
};

/** POST /eapi/v1/order — New Order (TRADE). */
export type OptionsNewOrderParams = {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT';
  /** Order Quantity */
  quantity: string;
  /** Order Price */
  price?: string;
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'GTX';
  reduceOnly?: boolean;
  postOnly?: boolean;
  newOrderRespType?: 'ACK' | 'RESULT';
  /** User-defined order ID cannot be repeated in pending orders */
  clientOrderId?: string;
  /** is market maker protection order */
  isMmp?: boolean;
  /** Self-trade prevention mode */
  selfTradePreventionMode?: 'NONE' | 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH';
  recvWindow?: number;
};

/** GET /eapi/v1/historyOrders — Query Option Order History (TRADE). */
export type OptionsHistoryOrdersParams = {
  /** Option trading pair. */
  symbol: string;
  /** Order ID. */
  orderId?: string | number | bigint;
  /** Start Time, e.g 1593511200000 */
  startTime?: number;
  /** End Time, e.g 1593512200000 */
  endTime?: number;
  /** Number of result sets returned */
  limit?: number;
  recvWindow?: number;
};

export class BinanceOptionsClient extends BinanceRestBase {
  protected override readonly losslessInts = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, () => OPTIONS_HOSTS[opts.env ?? 'prod'].rest, '/eapi/v1/time');
  }

  // ─── Account ───────────────────────────────────────────────────────────────

  /** GET /eapi/v1/bill — Account Funding Flow (USER_DATA). Weight(IP): 1 */
  bill(params: OptionsBillParams) {
    return this.signed('GET', '/eapi/v1/bill', params);
  }

  /** GET /eapi/v1/marginAccount — Option Margin Account Information (USER_DATA). Weight(IP): 3 */
  marginAccount(params: Recv = {}) {
    return this.signed('GET', '/eapi/v1/marginAccount', params);
  }

  // ─── Market data ───────────────────────────────────────────────────────────

  /** GET /eapi/v1/time — Check Server Time. Weight(IP): 1 */
  time() {
    return this.publicGet('/eapi/v1/time');
  }

  /** GET /eapi/v1/exchangeInfo — Exchange Information. Weight(IP): 1 */
  exchangeInfo() {
    return this.publicGet('/eapi/v1/exchangeInfo');
  }

  /** GET /eapi/v1/exerciseHistory — Historical Exercise Records. Weight(IP): 3 */
  exerciseHistory(params: { underlying?: string; startTime?: number; endTime?: number; limit?: number } = {}) {
    return this.publicGet('/eapi/v1/exerciseHistory', params);
  }

  /** GET /eapi/v1/index — Index Price. Weight(IP): 1 */
  indexPrice(params: { underlying: string }) {
    return this.publicGet('/eapi/v1/index', params);
  }

  /** GET /eapi/v1/klines — Kline/Candlestick Data. Weight(IP): 1 */
  klines(params: OptionsKlinesParams) {
    return this.publicGet('/eapi/v1/klines', params);
  }

  /** GET /eapi/v1/openInterest — Open Interest. Weight(IP): 0 */
  openInterest(params: { underlyingAsset: string; expiration: string }) {
    return this.publicGet('/eapi/v1/openInterest', params);
  }

  /** GET /eapi/v1/mark — Option Mark Price. Weight(IP): 5 */
  markPrice(params: { symbol?: string } = {}) {
    return this.publicGet('/eapi/v1/mark', params);
  }

  /** GET /eapi/v1/depth — Order Book. Weight: 1 (limit 5–50), 5 (100), 10 (500), 20 (1000) */
  depth(params: { symbol: string; limit?: number }) {
    return this.publicGet('/eapi/v1/depth', params);
  }

  /** GET /eapi/v1/blockTrades — Recent Block Trades List. Weight(IP): 5 */
  blockTrades(params: { symbol?: string; limit?: number } = {}) {
    return this.publicGet('/eapi/v1/blockTrades', params);
  }

  /** GET /eapi/v1/trades — Recent Trades List. Weight(IP): 5 */
  trades(params: { symbol: string; limit?: number }) {
    return this.publicGet('/eapi/v1/trades', params);
  }

  /** GET /eapi/v1/ping — Test Connectivity. Weight(IP): 1 */
  ping() {
    return this.publicGet('/eapi/v1/ping');
  }

  /** GET /eapi/v1/ticker — 24hr Ticker Price Change Statistics. Weight: 1 for a single symbol; 40 when the symbol parameter is omitted */
  ticker(params: { symbol?: string } = {}) {
    return this.publicGet('/eapi/v1/ticker', params);
  }

  // ─── Market maker block trade ──────────────────────────────────────────────

  /** POST /eapi/v1/block/order/execute — Accept Block Trade Order (TRADE). Weight(IP): 5 */
  acceptBlockOrder(params: { blockOrderMatchingKey: string } & Recv) {
    return this.signed('POST', '/eapi/v1/block/order/execute', params);
  }

  /** GET /eapi/v1/block/user-trades — Account Block Trade List (USER_DATA). Weight(IP): 5 */
  blockUserTrades(params: { endTime?: number; startTime?: number; underlying?: string } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/block/user-trades', params);
  }

  /** DELETE /eapi/v1/block/order/create — Cancel Block Trade Order (TRADE). Weight(IP): 5 */
  cancelBlockOrder(params: { blockOrderMatchingKey: string } & Recv) {
    return this.signed('DELETE', '/eapi/v1/block/order/create', params);
  }

  /** PUT /eapi/v1/block/order/create — Extend Block Trade Order (TRADE). Weight(IP): 5 */
  extendBlockOrder(params: { blockOrderMatchingKey: string } & Recv) {
    return this.signed('PUT', '/eapi/v1/block/order/create', params);
  }

  /** POST /eapi/v1/block/order/create — New Block Trade Order (TRADE). Weight(IP): 5 */
  newBlockOrder(params: { liquidity: 'MAKER' | 'TAKER'; legs: OptionsBlockLeg[] } & Recv) {
    return this.signed('POST', '/eapi/v1/block/order/create', params);
  }

  /** GET /eapi/v1/block/order/execute — Query Block Trade Details (USER_DATA). Weight(IP): 5 */
  blockOrderDetails(params: { blockOrderMatchingKey: string } & Recv) {
    return this.signed('GET', '/eapi/v1/block/order/execute', params);
  }

  /** GET /eapi/v1/block/order/orders — Query Block Trade Order (TRADE). Weight(IP): 5 */
  blockOrders(params: { blockOrderMatchingKey?: string; endTime?: number; startTime?: number; underlying?: string } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/block/order/orders', params);
  }

  // ─── Market maker endpoints ────────────────────────────────────────────────

  /** POST /eapi/v1/countdownCancelAllHeartBeat — Auto-Cancel All Open Orders (Kill-Switch) Heartbeat (TRADE). Weight(IP): 10 */
  countdownHeartbeat(params: { underlyings: string } & Recv) {
    return this.signed('POST', '/eapi/v1/countdownCancelAllHeartBeat', params);
  }

  /** GET /eapi/v1/countdownCancelAll — Get Auto-Cancel All Open Orders (Kill-Switch) Config (TRADE). Weight(IP): 1 */
  countdownConfig(params: { underlying?: string } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/countdownCancelAll', params);
  }

  /** GET /eapi/v1/mmp — Get Market Maker Protection Config (TRADE). Weight(IP): 1 */
  mmpConfig(params: { underlying: string } & Recv) {
    return this.signed('GET', '/eapi/v1/mmp', params);
  }

  /** POST /eapi/v1/mmpReset — Reset Market Maker Protection Config (TRADE). Weight(IP): 1 */
  resetMmp(params: { underlying: string } & Recv) {
    return this.signed('POST', '/eapi/v1/mmpReset', params);
  }

  /** POST /eapi/v1/countdownCancelAll — Set Auto-Cancel All Open Orders (Kill-Switch) Config (TRADE). Weight(IP): 1 */
  setCountdown(params: { underlying: string; countdownTime: number } & Recv) {
    return this.signed('POST', '/eapi/v1/countdownCancelAll', params);
  }

  /** POST /eapi/v1/mmpSet — Set Market Maker Protection Config (TRADE). Weight(IP): 1 */
  setMmp(params: OptionsSetMmpParams) {
    return this.signed('POST', '/eapi/v1/mmpSet', params);
  }

  // ─── Trade ─────────────────────────────────────────────────────────────────

  /** GET /eapi/v1/userTrades — Account Trade List (USER_DATA). Weight(IP): 5 */
  userTrades(params: OptionsUserTradesParams) {
    return this.signed('GET', '/eapi/v1/userTrades', params);
  }

  /** DELETE /eapi/v1/allOpenOrdersByUnderlying — Cancel All Option Orders By Underlying (TRADE). Weight(IP): 5 */
  cancelAllByUnderlying(params: { underlying: string } & Recv) {
    return this.signed('DELETE', '/eapi/v1/allOpenOrdersByUnderlying', params);
  }

  /** DELETE /eapi/v1/allOpenOrders — Cancel all Option orders on specific symbol (TRADE). Weight(IP): 1 */
  cancelAllOpenOrders(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/eapi/v1/allOpenOrders', params);
  }

  /** DELETE /eapi/v1/batchOrders — Cancel Multiple Option Orders (TRADE). Weight(IP): 5 */
  cancelBatchOrders(params: { symbol: string; orderIds?: Array<string | number | bigint>; clientOrderIds?: string[] } & Recv) {
    const { orderIds, ...rest } = params;
    return this.signed('DELETE', '/eapi/v1/batchOrders', { ...rest, orderIds: orderIds && idList(orderIds) });
  }

  /** DELETE /eapi/v1/order — Cancel Option Order (TRADE). Weight(IP): 1 */
  cancelOrder(params: { symbol: string; orderId?: string | number | bigint; clientOrderId?: string } & Recv) {
    return this.signed('DELETE', '/eapi/v1/order', params);
  }

  /** POST /eapi/v1/order — New Order (TRADE). Weight(IP): 0 */
  newOrder(params: OptionsNewOrderParams) {
    return this.signed('POST', '/eapi/v1/order', params);
  }

  /** GET /eapi/v1/position — Option Position Information (USER_DATA). Weight(IP): 5 */
  positions(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/position', params);
  }

  /** POST /eapi/v1/batchOrders — Place Multiple Orders (TRADE). Weight(IP): 5 */
  newBatchOrders(params: { orders: OptionsBatchOrder[] } & Recv) {
    return this.signed('POST', '/eapi/v1/batchOrders', params);
  }

  /** GET /eapi/v1/openOrders — Query Current Open Option Orders (USER_DATA). Weight: 1 for a single symbol; 40 when the symbol parameter is omitted */
  openOrders(params: { symbol?: string; orderId?: string | number | bigint; startTime?: number; endTime?: number } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/openOrders', params);
  }

  /** GET /eapi/v1/historyOrders — Query Option Order History (TRADE). Weight(IP): 3 */
  historyOrders(params: OptionsHistoryOrdersParams) {
    return this.signed('GET', '/eapi/v1/historyOrders', params);
  }

  /** GET /eapi/v1/order — Query Single Order (TRADE). Weight(IP): 1 */
  getOrder(params: { symbol: string; orderId?: string | number | bigint; clientOrderId?: string } & Recv) {
    return this.signed('GET', '/eapi/v1/order', params);
  }

  /** POST /eapi/v1/stock/contract — TradFi Options Contract (USER_DATA). Weight(IP): 50 */
  signTradfiContract(params: Recv = {}) {
    return this.signed('POST', '/eapi/v1/stock/contract', params);
  }

  /** GET /eapi/v1/commission — User Commission (USER_DATA). Weight(IP): 5 */
  commission(params: Recv = {}) {
    return this.signed('GET', '/eapi/v1/commission', params);
  }

  /** GET /eapi/v1/exerciseRecord — User Exercise Record (USER_DATA). Weight(IP): 5 */
  exerciseRecord(params: { symbol?: string; startTime?: number; endTime?: number; limit?: number } & Recv = {}) {
    return this.signed('GET', '/eapi/v1/exerciseRecord', params);
  }

  // ─── User data stream ──────────────────────────────────────────────────────

  /** DELETE /eapi/v1/listenKey — Close User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  closeListenKey() {
    return this.keyed('DELETE', '/eapi/v1/listenKey');
  }

  /** PUT /eapi/v1/listenKey — Keepalive User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  keepaliveListenKey() {
    return this.keyed('PUT', '/eapi/v1/listenKey');
  }

  /** POST /eapi/v1/listenKey — Start User Data Stream (USER_STREAM), API key. Weight(IP): 1 */
  createListenKey() {
    return this.keyed('POST', '/eapi/v1/listenKey');
  }
}

// ─── WebSocket ───────────────────────────────────────────────────────────────

/**
 * Options stream route (docs "WebSocket Market Streams"): order book, book ticker, 24h ticker and trades are
 * served on `/public`; index, kline, mark price, open interest and new-symbol streams on `/market`.
 */
export function optionsStreamRoute(name: string): 'public' | 'market' {
  const s = normalizeStreamName(name);
  const channel = s.includes('@') ? s.slice(s.indexOf('@') + 1) : s;
  return /^(depth|bookTicker|optionTicker|optionTrade)/.test(channel) ? 'public' : 'market';
}

/** Combined-stream URL(s) for option market streams (one connection per route). Max 200 streams per connection. */
export function optionsStreamTargets(streams: string[], env: BinanceEnv = 'prod'): StreamTarget[] {
  const names = streams.map(normalizeStreamName).filter(Boolean);
  if (names.length === 0) throw new Error('binance options: at least one stream name is required');
  const root = OPTIONS_HOSTS[env].stream;
  const groups: Record<'public' | 'market', string[]> = { public: [], market: [] };
  for (const n of names) groups[optionsStreamRoute(n)].push(n);
  return (['public', 'market'] as const).filter((r) => groups[r].length > 0).map((r) => ({ url: `${root}/${r}/stream?streams=${groups[r].join('/')}`, streams: groups[r] }));
}

/** User data stream URL for an options listenKey: `<root>/private/ws/<listenKey>`. */
export function optionsUserStreamUrl(listenKey: string, env: BinanceEnv = 'prod'): string {
  return `${OPTIONS_HOSTS[env].stream}/private/ws/${listenKey}`;
}
