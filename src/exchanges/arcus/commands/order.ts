import { type Command, InvalidArgumentError } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseJson, parseList, parseTime, readCommand, readInputFile, writeCommand } from '../../../core/cli';
import { ActionableError, ExchangeError } from '../../../core/errors';
import type { ArcusClient } from '../client';
import {
  BATCH_GROUPINGS,
  FILL_ROLES,
  ORDER_STATUS_FILTERS,
  TIME_IN_FORCES,
  TPSL_TYPES,
  type BatchGrouping,
  type OrderSide,
  type OrderType,
  type TimeInForce,
  type TpslType,
  type WsPostType,
} from '../constants';
import { triggerProtectivePrice } from '../margin';
import { validateClientId } from '../signing';
import type { ArcusMarketInfo, ArcusOrder, BatchPlaceOrdersParams, CancelOrderParams, ModifyOrderParams, PlaceOrderParams } from '../types';
import { ArcusWsClient } from '../ws';
import { ID, makeClient, publicClient, readSel, toUs, withReadAccount, withWindow, withWriteAccount } from './shared';

// ─── Flag parsing / pure builders (exported for tests) ───────────────────────

export const CLI_TIFS = ['gtt', 'gtc', 'ioc', 'fok', 'alo', 'post-only'] as const;
export const CLI_TPSL = ['stop-loss', 'take-profit', 'sl', 'tp'] as const;

export function toSide(side: string): OrderSide {
  const s = side.toUpperCase();
  if (s !== 'BUY' && s !== 'SELL') throw new ActionableError(`side must be buy or sell, got "${side}"`);
  return s;
}

/** gtt|gtc → GTT, ioc, fok, alo|post-only → ALO. */
export function toTif(tif: string | undefined): TimeInForce | undefined {
  if (tif === undefined) return undefined;
  const t = tif.toUpperCase();
  if (t === 'GTC') return 'GTT';
  if (t === 'POST-ONLY' || t === 'POST_ONLY') return 'ALO';
  if ((TIME_IN_FORCES as readonly string[]).includes(t)) return t as TimeInForce;
  throw new ActionableError(`tif must be one of ${CLI_TIFS.join(', ')}, got "${tif}"`);
}

export function toTpslType(v: string | undefined): TpslType | undefined {
  if (v === undefined) return undefined;
  const t = v.toUpperCase().replace(/-/g, '_');
  if (t === 'SL') return 'STOP_LOSS';
  if (t === 'TP') return 'TAKE_PROFIT';
  if ((TPSL_TYPES as readonly string[]).includes(t)) return t as TpslType;
  throw new ActionableError(`tpsl type must be stop-loss or take-profit, got "${v}"`);
}

/** Epoch ms → goodTilTime (epoch µs string). */
export function goodTilUs(ms: number | undefined): string | undefined {
  return ms === undefined ? undefined : `${Math.trunc(ms)}000`;
}

export interface OrderFlags {
  symbol: string;
  side: string;
  type: string;
  qty: string;
  price?: string;
  tif?: string;
  reduceOnly?: boolean;
  clientId?: string;
  goodTil?: number;
  minSize?: string;
  tpslType?: string;
  triggerPrice?: string;
  positionTpsl?: boolean;
  parentOrderId?: string;
  accountIndex?: number;
}

/** CLI flags → client PlaceOrderParams. `price` must already be resolved for MARKET orders. */
export function buildPlaceOrder(f: OrderFlags): PlaceOrderParams {
  const type = f.type.toUpperCase() as OrderType;
  if (type !== 'LIMIT' && type !== 'MARKET') throw new ActionableError(`type must be limit or market, got "${f.type}"`);
  const tpslType = toTpslType(f.tpslType);
  if (tpslType && !f.triggerPrice) throw new ActionableError('--tpsl-type needs --trigger-price');
  if (!tpslType && f.triggerPrice) throw new ActionableError('--trigger-price needs --tpsl-type (stop-loss | take-profit)');
  if (!f.price) throw new ActionableError(type === 'LIMIT' ? 'limit orders need --price' : 'market orders need a protective --price (or let the CLI compute it)');
  return clean({
    market: f.symbol,
    side: toSide(f.side),
    type,
    quantity: f.qty,
    price: f.price,
    timeInForce: toTif(f.tif),
    reduceOnly: f.reduceOnly,
    clientId: f.clientId !== undefined ? validateClientId(f.clientId) : undefined,
    goodTilTimeUs: goodTilUs(f.goodTil),
    minSize: f.minSize,
    tpslType,
    stopPrice: f.triggerPrice,
    isPositionTPSL: f.positionTpsl,
    parentOrderId: f.parentOrderId,
    accountIndex: f.accountIndex,
  }) as PlaceOrderParams;
}

export interface TpslFlags {
  symbol: string;
  /** Closing side of the legs (sell protects a long). */
  side: OrderSide;
  /** Leg size; "0" = full position (positionTpsl). */
  qty: string;
  tp?: string;
  sl?: string;
  tpLimit?: string;
  slLimit?: string;
  slippage?: string;
  goodTil?: number;
  accountIndex?: number;
}

/** TP/SL legs: MARKET (IOC, protective price within 9% of the trigger) or LIMIT (GTT) with --tp-limit / --sl-limit. */
export function buildTpslLegs(f: TpslFlags, market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>): PlaceOrderParams[] {
  if (!f.tp && !f.sl) throw new ActionableError('pass --tp and/or --sl');
  const leg = (tpslType: TpslType, stop: string, limit?: string): PlaceOrderParams =>
    clean({
      market: f.symbol,
      side: f.side,
      type: limit ? 'LIMIT' : 'MARKET',
      quantity: f.qty,
      price: limit ?? triggerProtectivePrice({ market, side: f.side, stopPrice: stop, slippagePct: f.slippage }),
      timeInForce: limit ? 'GTT' : 'IOC',
      reduceOnly: true,
      tpslType,
      stopPrice: stop,
      goodTilTimeUs: goodTilUs(f.goodTil),
      accountIndex: f.accountIndex,
    }) as PlaceOrderParams;
  const legs: PlaceOrderParams[] = [];
  if (f.tp) legs.push(leg('TAKE_PROFIT', f.tp, f.tpLimit));
  if (f.sl) legs.push(leg('STOP_LOSS', f.sl, f.slLimit));
  return legs;
}

/** Entry order + bound TP/SL children → entryTpsl batch. */
export function buildEntryTpsl(entry: PlaceOrderParams, f: Omit<TpslFlags, 'side' | 'qty' | 'symbol'>, market: Pick<ArcusMarketInfo, 'tickSize' | 'tickTiers'>): BatchPlaceOrdersParams {
  const closing: OrderSide = entry.side === 'BUY' ? 'SELL' : 'BUY';
  const legs = buildTpslLegs({ ...f, symbol: String(entry.market), side: closing, qty: entry.quantity, accountIndex: entry.accountIndex }, market);
  return { grouping: 'entryTpsl', orders: [entry, ...legs] };
}

/** Accepts client-native order objects plus CLI-style aliases (symbol, qty, tif, triggerPrice, lowercase enums). */
export function normalizeOrderJson(item: Record<string, unknown>, defaults: { accountIndex?: number } = {}): PlaceOrderParams {
  const s = (k: string) => (item[k] === undefined || item[k] === null ? undefined : String(item[k]));
  const market = s('market') ?? s('symbol') ?? s('marketId');
  if (!market) throw new ActionableError('each order needs "market" (or "symbol")');
  const type = (s('type') ?? s('orderType') ?? 'LIMIT').toUpperCase() as OrderType;
  const p: PlaceOrderParams = {
    market,
    side: toSide(s('side') ?? s('orderSide') ?? ''),
    type,
    quantity: s('quantity') ?? s('qty') ?? '',
    price: s('price') ?? '',
    timeInForce: toTif(s('timeInForce') ?? s('tif')),
    reduceOnly: item.reduceOnly === undefined ? undefined : item.reduceOnly === true || item.reduceOnly === 'true',
    clientId: s('clientId'),
    goodTilTimeUs: s('goodTilTimeUs') ?? s('goodTilTime'),
    minSize: s('minSize'),
    tpslType: toTpslType(s('tpslType')),
    stopPrice: s('stopPrice') ?? s('triggerPrice'),
    isPositionTPSL: item.isPositionTPSL === undefined && item.isPositionTpsl === undefined ? undefined : Boolean(item.isPositionTPSL ?? item.isPositionTpsl),
    parentOrderId: s('parentOrderId'),
    accountIndex: item.accountIndex !== undefined ? Number(item.accountIndex) : defaults.accountIndex,
  };
  if (!p.quantity) throw new ActionableError(`order on ${market}: "quantity" is required`);
  if (!p.price) throw new ActionableError(`order on ${market}: "price" is required (MARKET orders too — protective bound)`);
  return clean(p);
}

export interface ModifyFlags {
  symbol?: string;
  orderId?: string;
  clientId?: string;
  price?: string;
  qty?: string;
  side?: string;
  tif?: string;
  reduceOnly?: boolean;
  /** New expiry, epoch ms. */
  goodTil?: number;
  /** New expiry, epoch µs string (exact; wins over goodTil). */
  goodTilTimeUs?: string;
  accountIndex?: number;
}

/** Fills the immutable echo fields (side, tif, reduceOnly, goodTilTime) from the resting order when not given. */
export function buildModifyParams(f: ModifyFlags, order?: Pick<ArcusOrder, 'marketDisplayName' | 'price' | 'originalSize' | 'side' | 'timeInForce' | 'reduceOnly' | 'goodTilTime'>): ModifyOrderParams {
  if (!f.orderId === !f.clientId) throw new ActionableError('pass exactly one of <orderId> or --client-id');
  if (f.price === undefined && f.qty === undefined && f.goodTil === undefined && f.goodTilTimeUs === undefined) throw new ActionableError('nothing to modify: pass --price and/or --qty (or --good-til)');
  const market = f.symbol ?? order?.marketDisplayName;
  const price = f.price ?? order?.price;
  const quantity = f.qty ?? order?.originalSize;
  const side = f.side ? toSide(f.side) : order?.side;
  const tifRaw = f.tif ?? order?.timeInForce;
  const timeInForce = tifRaw ? toTif(String(tifRaw)) : undefined;
  const reduceOnly = f.reduceOnly ?? (order ? order.reduceOnly === true : undefined);
  const goodTilTimeUs = f.goodTilTimeUs ?? goodTilUs(f.goodTil) ?? order?.goodTilTime;
  const missing = Object.entries({ market, price, quantity, side, timeInForce, reduceOnly, goodTilTimeUs })
    .filter(([, v]) => v === undefined)
    .map(([k]) => k);
  if (missing.length) throw new ActionableError(`modify needs ${missing.join(', ')} (could not read them from the resting order)`);
  return clean({
    market,
    orderId: f.orderId,
    clientId: f.clientId,
    quantity,
    price,
    side,
    timeInForce,
    reduceOnly,
    goodTilTimeUs,
    accountIndex: f.accountIndex,
  }) as ModifyOrderParams;
}

/** `--in <seconds>` / `--at <time>` / `--disarm` → scheduleCancel deadline in epoch µs (undefined = disarm). */
export function scheduleDeadlineUs(o: { in?: number; at?: number; disarm?: boolean }, nowMs = Date.now()): number | undefined {
  const set = [o.in !== undefined, o.at !== undefined, !!o.disarm].filter(Boolean).length;
  if (set !== 1) throw new ActionableError('pass exactly one of --in <seconds>, --at <time> or --disarm');
  if (o.disarm) return undefined;
  const ms = o.at ?? nowMs + (o.in as number) * 1000;
  const lead = ms - nowMs;
  if (lead < 5_000 || lead > 300_000) throw new ActionableError('the deadline must be 5 s – 5 min ahead');
  return ms * 1000;
}

function clean<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

function readJsonArray(inline: unknown, file: string | undefined, what: string): Record<string, unknown>[] {
  let data: unknown = inline;
  const opts = { file };
  if (opts.file) data = parseJson(readInputFile(opts.file, '--file'), '--file');
  if (data && typeof data === 'object' && !Array.isArray(data) && Array.isArray((data as Record<string, unknown>)[what])) {
    data = (data as Record<string, unknown>)[what];
  }
  if (!Array.isArray(data) || data.length === 0) throw new ActionableError(`pass --${what} '[…]' or --file <path> with a non-empty array of ${what}`);
  return data as Record<string, unknown>[];
}

/** Sends a signed request over a one-shot WebSocket connection and returns the RPC response. */
export async function postViaWs(client: ArcusClient, type: WsPostType, params: unknown) {
  const request = await (client.buildWsRequest as (t: WsPostType, p: unknown) => ReturnType<ArcusClient['buildWsRequest']>)(type, params);
  const ws = new ArcusWsClient({ env: client.env });
  await ws.connect();
  try {
    return wsOutcome(await ws.post(request));
  } finally {
    ws.close();
  }
}

/**
 * The reply of the WebSocket order API as a command result. The reply carries its own status: 200 done, 202
 * accepted, 4xx / 5xx refused. A refusal is an error like the same refusal over REST — printed as one, with a
 * non-zero exit code — and never a result that reads as if the order were placed.
 */
export function wsOutcome<T extends { status: number; error?: { type?: string; message?: string } }>(reply: T): T {
  if (typeof reply?.status === 'number' && reply.status >= 400) {
    throw new ExchangeError(ID, reply.error?.type ?? reply.status, reply.error?.message ?? `the WebSocket order API answered ${reply.status}`, reply, reply.status);
  }
  return reply;
}

const wsOption = (cmd: Command) => cmd.option('--ws', 'send over the WebSocket order API instead of REST');

// ─── Commands ────────────────────────────────────────────────────────────────

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, modify and cancel orders; order and fill history');

  wsOption(
    withWriteAccount(
      writeCommand(order, 'create', 'Place an order (LIMIT / MARKET, standalone TP/SL trigger, or entry + TP/SL bundle)')
        .requiredOption('-s, --symbol <market>', 'market, e.g. BTC-USD')
        .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
        .requiredOption('-q, --qty <qty>', 'base quantity (multiple of stepSize)', (v) => parseDecimal(v, 'qty'))
        .option('-t, --type <type>', 'limit | market', oneOf(['limit', 'market'] as const, 'type'), 'limit')
        .option('-p, --price <price>', 'limit price; for market: protective bound (default: computed from BBO/mark)', (v) => parseDecimal(v, 'price'))
        .option('--slippage <pct>', 'market protective price slippage % (default 1, max 9); TP/SL market legs default 5', (v) => parseDecimal(v, 'slippage'))
        .option('--tif <tif>', 'gtt (default limit) | ioc (market) | fok | alo (post-only)', oneOf(CLI_TIFS, 'tif'))
        .option('--reduce-only', 'only reduce a position')
        .option('--client-id <id>', 'client order id, 1-36 of [A-Za-z0-9_-]')
        .option('--good-til <time>', 'expiry (≥ 1 month ahead; default now + 40 days)', (v) => parseTime(v, 'good-til'))
        .option('--min-size <qty>', 'minimum fill size', (v) => parseDecimal(v, 'min-size'))
        .option('--tpsl-type <type>', 'standalone trigger order: stop-loss | take-profit (stop-loss without --reduce-only = stop entry)', oneOf(CLI_TPSL, 'tpsl-type'))
        .option('--trigger-price <price>', 'trigger (mark price) for --tpsl-type', (v) => parseDecimal(v, 'trigger-price'))
        .option('--position-tpsl', 'trigger closes the whole position at fire time (with --tpsl-type)')
        .option('--parent-order-id <id>', 'bind the trigger to this entry order: canceled with it (with --tpsl-type)')
        .option('--tp <price>', 'attach a take-profit trigger (entryTpsl bundle)', (v) => parseDecimal(v, 'tp'))
        .option('--sl <price>', 'attach a stop-loss trigger (entryTpsl bundle)', (v) => parseDecimal(v, 'sl'))
        .option('--tp-limit <price>', 'TP executes as LIMIT at this price (default MARKET)', (v) => parseDecimal(v, 'tp-limit'))
        .option('--sl-limit <price>', 'SL executes as LIMIT at this price (default MARKET)', (v) => parseDecimal(v, 'sl-limit')),
    ),
  ).action(
    action(async (opts) => {
      const pub = publicClient();
      const side = toSide(opts.side);
      const isMarket = opts.type === 'market';
      let price: string | undefined = opts.price;
      let marketInfo: ArcusMarketInfo | undefined;
      const needInfo = async () => (marketInfo ??= await pub.getMarket(opts.symbol));
      if (!price && isMarket) {
        if (opts.tpslType) {
          if (!opts.triggerPrice) throw new ActionableError('--tpsl-type needs --trigger-price');
          price = triggerProtectivePrice({ market: await needInfo(), side, stopPrice: opts.triggerPrice, slippagePct: opts.slippage });
        } else {
          price = await pub.marketOrderPrice(opts.symbol, side, opts.slippage);
        }
      }
      const entry = buildPlaceOrder({ ...opts, price });
      if (opts.tp || opts.sl) {
        if (opts.tpslType) throw new ActionableError('--tp/--sl attach legs to a plain entry; do not combine with --tpsl-type');
        const batch = buildEntryTpsl(entry, { tp: opts.tp, sl: opts.sl, tpLimit: opts.tpLimit, slLimit: opts.slLimit, slippage: opts.slippage, goodTil: opts.goodTil }, await needInfo());
        if (!confirmWrite(opts, { exchange: ID, action: 'order.batchPlace(entryTpsl)', request: batch })) return;
        const client = makeClient(opts);
        return opts.ws ? postViaWs(client, 'batchPlaceOrders', batch) : client.batchPlaceOrders(batch);
      }
      if (!confirmWrite(opts, { exchange: ID, action: 'order.place', request: entry, note: isMarket && !opts.price ? `protective price ${price} computed from BBO/mark` : undefined })) return;
      const client = makeClient(opts);
      return opts.ws ? postViaWs(client, 'placeOrder', entry) : client.placeOrder(entry);
    }),
  );

  withWriteAccount(
    writeCommand(order, 'tpsl', 'Attach take-profit / stop-loss to an open position (positionTpsl, or partialTpsl with --qty)')
      .requiredOption('-s, --symbol <market>', 'market')
      .option('--side <side>', 'closing side (default: opposite of the open position)', oneOf(['buy', 'sell'] as const, 'side'))
      .option('--tp <price>', 'take-profit trigger price', (v) => parseDecimal(v, 'tp'))
      .option('--sl <price>', 'stop-loss trigger price', (v) => parseDecimal(v, 'sl'))
      .option('-q, --qty <qty>', 'size the legs (partialTpsl); default: whole position, resized at fire time', (v) => parseDecimal(v, 'qty'))
      .option('--tp-limit <price>', 'TP executes as LIMIT at this price', (v) => parseDecimal(v, 'tp-limit'))
      .option('--sl-limit <price>', 'SL executes as LIMIT at this price', (v) => parseDecimal(v, 'sl-limit'))
      .option('--slippage <pct>', 'market legs: protective price % from the trigger (default 5, max 9)', (v) => parseDecimal(v, 'slippage'))
      .option('--good-til <time>', 'expiry (default now + 40 days)', (v) => parseTime(v, 'good-til')),
  ).action(
    action(async (opts) => {
      const client = makeClient(opts);
      let side: OrderSide | undefined = opts.side ? toSide(opts.side) : undefined;
      if (!side) {
        const info = await client.resolveMarket(opts.symbol);
        const pos = (await client.getPositions({ market: opts.symbol })).positions?.[String(info.marketId)];
        if (!pos || pos.side === 'FLAT' || Number(pos.size) === 0) throw new ActionableError(`no open position on ${opts.symbol}`, 'pass --side to place TP/SL anyway');
        side = pos.side === 'LONG' ? 'SELL' : 'BUY';
      }
      const legs = buildTpslLegs(
        { symbol: opts.symbol, side, qty: opts.qty ?? '0', tp: opts.tp, sl: opts.sl, tpLimit: opts.tpLimit, slLimit: opts.slLimit, slippage: opts.slippage, goodTil: opts.goodTil, accountIndex: opts.accountIndex },
        await client.getMarket(opts.symbol),
      );
      const batch: BatchPlaceOrdersParams = { grouping: opts.qty ? 'partialTpsl' : 'positionTpsl', orders: legs };
      if (!confirmWrite(opts, { exchange: ID, action: `order.batchPlace(${batch.grouping})`, request: batch })) return;
      return client.batchPlaceOrders(batch);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'batch', 'Place up to 100 orders (one subaccount); --grouping for TP/SL bundles')
        .option('--orders <json>', 'JSON array of orders: {market, side, type, quantity, price, timeInForce?, reduceOnly?, clientId?, tpslType?, stopPrice?, …}', (v) => parseJson(v, '--orders'))
        .option('--file <path>', 'read the JSON array (or {orders:[…], grouping}) from a file')
        .option('--grouping <g>', BATCH_GROUPINGS.join(' | '), oneOf(BATCH_GROUPINGS, 'grouping')),
    ),
  ).action(
    action(async (opts) => {
      const orders = readJsonArray(opts.orders, opts.file, 'orders').map((o) => normalizeOrderJson(o, { accountIndex: opts.accountIndex }));
      const fileGrouping = opts.file ? (parseJson(readInputFile(opts.file, '--file')) as { grouping?: BatchGrouping }).grouping : undefined;
      const batch: BatchPlaceOrdersParams = { orders, grouping: opts.grouping ?? fileGrouping };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.batchPlace', request: batch })) return;
      const client = makeClient(opts);
      return opts.ws ? postViaWs(client, 'batchPlaceOrders', batch) : client.batchPlaceOrders(batch);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'cancel [orderId]', 'Cancel one order by order id or --client-id')
        .option('-s, --symbol <market>', 'market (looked up from the order when omitted with an order id)')
        .option('--client-id <id>', 'cancel by client order id (needs -s)'),
    ),
  ).action(
    action(async (orderId: string | undefined, opts) => {
      if (!orderId === !opts.clientId) throw new ActionableError('pass exactly one of <orderId> or --client-id');
      const client = makeClient(opts);
      let market: string | undefined = opts.symbol;
      if (!market) {
        if (!orderId) throw new ActionableError('cancel by --client-id needs -s <market>');
        market = ((await client.getOrder(orderId)) as ArcusOrder).marketDisplayName;
      }
      const params: CancelOrderParams = clean({ market, orderId, clientId: opts.clientId, accountIndex: opts.accountIndex }) as CancelOrderParams;
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: params })) return;
      return opts.ws ? postViaWs(client, 'cancelOrder', params) : client.cancelOrder(params);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'batch-cancel', 'Cancel up to 100 orders')
        .option('-s, --symbol <market>', 'market for --order-ids / --client-ids')
        .option('--order-ids <ids>', 'comma-separated order ids', parseList)
        .option('--client-ids <ids>', 'comma-separated client ids', parseList)
        .option('--cancels <json>', 'JSON array of {market, orderId | clientId}', (v) => parseJson(v, '--cancels'))
        .option('--file <path>', 'read the JSON array from a file'),
    ),
  ).action(
    action(async (opts) => {
      let cancels: CancelOrderParams[];
      if (opts.cancels || opts.file) {
        cancels = readJsonArray(opts.cancels, opts.file, 'cancels').map((c) => {
          const market = String(c.market ?? c.symbol ?? '');
          if (!market) throw new ActionableError('each cancel needs "market"');
          return clean({ market, orderId: c.orderId as string | undefined, clientId: c.clientId as string | undefined, accountIndex: opts.accountIndex }) as CancelOrderParams;
        });
      } else {
        if (!opts.symbol) throw new ActionableError('pass -s <market> with --order-ids / --client-ids, or --cancels');
        cancels = [
          ...(opts.orderIds ?? []).map((orderId: string) => ({ market: opts.symbol, orderId, accountIndex: opts.accountIndex })),
          ...(opts.clientIds ?? []).map((clientId: string) => ({ market: opts.symbol, clientId, accountIndex: opts.accountIndex })),
        ].map((c) => clean(c) as CancelOrderParams);
        if (!cancels.length) throw new ActionableError('pass --order-ids and/or --client-ids');
      }
      const params = { cancels };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.batchCancel', request: params })) return;
      const client = makeClient(opts);
      return opts.ws ? postViaWs(client, 'batchCancelOrders', params) : client.batchCancelOrders(params);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'cancel-all', 'Cancel every open order of the subaccount (or one market), incl. untriggered TP/SL').option(
        '-s, --symbol <market>',
        'only this market',
      ),
    ),
  ).action(
    action(async (opts) => {
      const params = clean({ market: opts.symbol, accountIndex: opts.accountIndex });
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancelAll', request: params })) return;
      const client = makeClient(opts);
      return opts.ws ? postViaWs(client, 'cancelAllOrders', params) : client.cancelAllOrders(params);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'modify [orderId]', 'Change price and/or total size of a resting order (keeps orderId)')
        .option('--client-id <id>', 'identify the order by client id instead of order id')
        .option('-s, --symbol <market>', 'market (read from the order when omitted)')
        .option('-p, --price <price>', 'new price', (v) => parseDecimal(v, 'price'))
        .option('-q, --qty <qty>', 'new TOTAL size, including any filled amount', (v) => parseDecimal(v, 'qty'))
        .option('--side <side>', 'echo of the resting side (default: read from the order)', oneOf(['buy', 'sell'] as const, 'side'))
        .option('--tif <tif>', 'echo of the resting time-in-force (default: read from the order)', oneOf(CLI_TIFS, 'tif'))
        .option('--reduce-only <bool>', 'echo of the resting reduceOnly (default: read from the order)', (v) => parseBool(v, 'reduce-only'))
        .option('--good-til <time>', 'new expiry (default: keep the resting goodTilTime)', (v) => parseTime(v, 'good-til')),
    ),
  ).action(
    action(async (orderId: string | undefined, opts) => {
      const client = makeClient(opts);
      const flags: ModifyFlags = { ...opts, orderId, clientId: opts.clientId };
      const complete = flags.symbol && flags.price && flags.qty && flags.side && flags.tif && flags.reduceOnly !== undefined && flags.goodTil !== undefined;
      let resting: ArcusOrder | undefined;
      if (!complete) resting = await findOrder(client, { orderId, clientId: opts.clientId, market: opts.symbol });
      const params = buildModifyParams(flags, resting);
      if (!confirmWrite(opts, { exchange: ID, action: 'order.modify', request: params })) return;
      return opts.ws ? postViaWs(client, 'modifyOrder', params) : client.modifyOrder(params);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'batch-modify', 'Modify up to 100 resting orders (missing echo fields are read from each order)')
        .option('--modifies <json>', 'JSON array of {orderId | clientId, market?, price?, quantity?, side?, timeInForce?, reduceOnly?, goodTilTime?}', (v) => parseJson(v, '--modifies'))
        .option('--file <path>', 'read the JSON array from a file'),
    ),
  ).action(
    action(async (opts) => {
      const client = makeClient(opts);
      const modifies: ModifyOrderParams[] = [];
      for (const m of readJsonArray(opts.modifies, opts.file, 'modifies')) {
        const f: ModifyFlags = {
          orderId: m.orderId as string | undefined,
          clientId: m.clientId as string | undefined,
          symbol: (m.market ?? m.symbol) as string | undefined,
          price: m.price as string | undefined,
          qty: (m.quantity ?? m.qty) as string | undefined,
          side: (m.side as string | undefined) ?? undefined,
          tif: (m.timeInForce ?? m.tif) as string | undefined,
          reduceOnly: m.reduceOnly as boolean | undefined,
          goodTilTimeUs: m.goodTilTime !== undefined ? String(m.goodTilTime) : undefined,
          accountIndex: opts.accountIndex,
        };
        const complete = f.symbol && f.price && f.qty && f.side && f.tif && f.reduceOnly !== undefined && f.goodTilTimeUs !== undefined;
        const resting = complete ? undefined : await findOrder(client, { orderId: f.orderId, clientId: f.clientId, market: f.symbol });
        modifies.push(buildModifyParams(f, resting));
      }
      const params = { modifies };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.batchModify', request: params })) return;
      return opts.ws ? postViaWs(client, 'batchModifyOrders', params) : client.batchModifyOrders(params);
    }),
  );

  wsOption(
    withWriteAccount(
      writeCommand(order, 'schedule-cancel', "Dead man's switch: cancel-all at a deadline unless refreshed (5 s – 5 min)")
        .option('--in <seconds>', 'arm/refresh: fire this many seconds from now', (v) => parseInteger(v, 'in'))
        .option('--at <time>', 'arm/refresh: absolute deadline', (v) => parseTime(v, 'at'))
        .option('--disarm', 'disarm the switch')
        .option('-s, --symbol <market>', 'per-market switch (independent of the account-wide one)'),
    ),
  ).action(
    action(async (opts) => {
      const timeUs = scheduleDeadlineUs({ in: opts.in, at: opts.at, disarm: opts.disarm });
      const params = clean({ timeUs, market: opts.symbol, accountIndex: opts.accountIndex });
      if (!confirmWrite(opts, { exchange: ID, action: timeUs === undefined ? 'order.scheduleCancel(disarm)' : 'order.scheduleCancel', request: params })) return;
      const client = makeClient(opts);
      return opts.ws ? postViaWs(client, 'scheduleCancel', params) : client.scheduleCancel(params);
    }),
  );

  // ── reads ──
  withReadAccount(readCommand(order, 'get <orderId>', 'One order by id')).action(action(async (id: string, opts) => makeClient(opts).getOrder(id, readSel(opts))));

  withWindow(withReadAccount(readCommand(order, 'open', 'Resting orders and untriggered TP/SL')))
    .option('-s, --symbol <market>', 'one market')
    .option('--status <list>', 'OPEN,UNTRIGGERED', statusList)
    .action(
      action(async (opts) =>
        makeClient(opts).getOpenOrders({ ...readSel(opts), market: opts.symbol, status: opts.status, limit: opts.limit, from: toUs(opts.start), to: toUs(opts.end) }),
      ),
    );

  withWindow(withReadAccount(readCommand(order, 'history', 'Order history (window on updatedAt; default last 30 days)')))
    .option('-s, --symbol <market>', 'one market')
    .option('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('--status <list>', ORDER_STATUS_FILTERS.join(','), statusList)
    .action(
      action(async (opts) =>
        makeClient(opts).getOrderHistory({
          ...readSel(opts),
          market: opts.symbol,
          side: opts.side ? toSide(opts.side) : undefined,
          status: opts.status,
          limit: opts.limit,
          from: toUs(opts.start),
          to: toUs(opts.end),
        }),
      ),
    );

  withWindow(withReadAccount(readCommand(order, 'fills', 'Fill history, newest first (default last 30 days)')))
    .option('-s, --symbol <market>', 'one market')
    .option('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('--role <role>', 'maker | taker', roleOption)
    .action(
      action(async (opts) =>
        makeClient(opts).getFills({
          ...readSel(opts),
          market: opts.symbol,
          side: opts.side ? toSide(opts.side) : undefined,
          role: opts.role,
          limit: opts.limit,
          from: toUs(opts.start),
          to: toUs(opts.end),
        }),
      ),
    );

  withReadAccount(readCommand(order, 'fill <tradeId>', "One fill (the account's leg) by trade id")).action(
    action(async (id: string, opts) => makeClient(opts).getFill(id, readSel(opts))),
  );
}

function statusList(value: string) {
  const items = parseList(value).map((s) => s.toUpperCase());
  for (const s of items) if (!(ORDER_STATUS_FILTERS as readonly string[]).includes(s)) throw new InvalidArgumentError(`status must be a comma list of: ${ORDER_STATUS_FILTERS.join(', ')}`);
  return items;
}

function roleOption(value: string): (typeof FILL_ROLES)[number] {
  const r = value.toUpperCase();
  if (!(FILL_ROLES as readonly string[]).includes(r)) throw new InvalidArgumentError('role must be maker or taker');
  return r as (typeof FILL_ROLES)[number];
}

function parseBool(value: string, name: string): boolean {
  if (/^(true|1|yes)$/i.test(value)) return true;
  if (/^(false|0|no)$/i.test(value)) return false;
  throw new InvalidArgumentError(`${name} must be true or false`);
}

/** Resting order by id (GET /v1/order) or by client id (scan of open orders). */
async function findOrder(client: ArcusClient, o: { orderId?: string; clientId?: string; market?: string }): Promise<ArcusOrder> {
  if (o.orderId) return (await client.getOrder(o.orderId)) as ArcusOrder;
  const res = (await client.getOpenOrders({ market: o.market })) as { orders?: ArcusOrder[] };
  const found = res.orders?.find((x) => x.clientId === o.clientId);
  if (!found) throw new ActionableError(`no open order with clientId ${o.clientId}${o.market ? ` on ${o.market}` : ''}`);
  return found;
}
