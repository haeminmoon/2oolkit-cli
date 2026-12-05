import { randomUUID } from 'crypto';
import type { Command } from 'commander';
import { action, readCommand, writeCommand } from '../../../core/cli';
import { requireCredentials } from '../../../core/config';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { BATCH_LIMIT, DCP_PRODUCTS, WS_BATCH_LIMIT } from '../constants';
import { BYBIT_CREDENTIALS } from '../credentials';
import type {
  AmendOrderRequest,
  BatchAmendOrderItem,
  BatchCancelOrderItem,
  BatchPlaceOrderItem,
  BatchRequest,
  BybitCategory,
  CancelAllOrdersRequest,
  CancelOrderRequest,
  OrderSide,
  PlaceOrderRequest,
  BybitWsTradeOp,
} from '../types';
import { BybitWebSocket } from '../ws';
import {
  CAT_POS,
  ID,
  clientOptions,
  resolveEnv,
  categoryOpt,
  dec,
  extraOpt,
  int,
  json,
  oneOfLower,
  pageOpts,
  parseBboSide,
  parseMarketUnit,
  parseOrderFilter,
  parseOrderKind,
  parseOrderType,
  parsePositionIdx,
  parseSide,
  parseSlippageType,
  parseSmp,
  parseTif,
  parseTpslMode,
  parseTriggerBy,
  parseTriggerDirection,
  privateClient,
  send,
  timeOpts,
  view,
  withExtra,
} from './shared';

/** CLI flags of `order create` / `order pre-check` (already parsed to native enum values). */
export interface OrderFlags {
  category: BybitCategory;
  symbol: string;
  side: OrderSide;
  type: 'Limit' | 'Market';
  qty: string;
  price?: string;
  tif?: PlaceOrderRequest['timeInForce'];
  postOnly?: boolean;
  reduceOnly?: boolean;
  closeOnTrigger?: boolean;
  clientId?: string;
  positionIdx?: PlaceOrderRequest['positionIdx'];
  triggerPrice?: string;
  triggerDirection?: 1 | 2;
  triggerBy?: PlaceOrderRequest['triggerBy'];
  tp?: string;
  sl?: string;
  tpTriggerBy?: PlaceOrderRequest['tpTriggerBy'];
  slTriggerBy?: PlaceOrderRequest['slTriggerBy'];
  tpslMode?: PlaceOrderRequest['tpslMode'];
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpOrderType?: 'Market' | 'Limit';
  slOrderType?: 'Market' | 'Limit';
  marketUnit?: PlaceOrderRequest['marketUnit'];
  spotMargin?: boolean;
  orderFilter?: PlaceOrderRequest['orderFilter'];
  slippageType?: PlaceOrderRequest['slippageToleranceType'];
  slippage?: string;
  smp?: PlaceOrderRequest['smpType'];
  bboSide?: PlaceOrderRequest['bboSideType'];
  bboLevel?: PlaceOrderRequest['bboLevel'];
  rpiTaker?: boolean;
  orderIv?: string;
  mmp?: boolean;
  params?: unknown;
}

/** `order create` flags → POST /v5/order/create body. */
export function buildOrderRequest(o: OrderFlags): PlaceOrderRequest {
  let tif = o.tif;
  if (o.postOnly) {
    if (tif && tif !== 'PostOnly') throw new ActionableError('--post-only conflicts with --tif ' + tif);
    tif = 'PostOnly';
  }
  const option = o.category === 'option';
  if (o.type === 'Limit' && !o.price && !(option && o.orderIv)) throw new ActionableError(option ? 'limit option orders require --price or --order-iv' : 'limit orders require --price');
  if (o.slippageType && !o.slippage) throw new ActionableError('--slippage-type requires --slippage');
  const spot = o.category === 'spot';
  if (spot && (o.reduceOnly || o.positionIdx !== undefined)) throw new ActionableError('--reduce-only / --position-idx are not valid for spot');
  if (!spot && (o.spotMargin || o.marketUnit || o.orderFilter)) throw new ActionableError('--spot-margin / --market-unit / --order-filter are spot only');
  if (!option && (o.orderIv || o.mmp)) throw new ActionableError('--order-iv / --mmp are option only');
  if (option && (o.triggerPrice || o.triggerDirection || o.triggerBy)) throw new ActionableError('conditional orders (--trigger-*) are not supported for option');
  return withExtra<PlaceOrderRequest>(
    {
      category: o.category,
      symbol: o.symbol.toUpperCase(),
      side: o.side,
      orderType: o.type,
      qty: o.qty,
      price: o.type === 'Limit' ? o.price : undefined,
      orderIv: o.orderIv,
      timeInForce: tif,
      isLeverage: o.spotMargin ? 1 : undefined,
      marketUnit: o.marketUnit,
      orderFilter: o.orderFilter,
      positionIdx: o.positionIdx,
      // docs: orderLinkId is a required, unique field for option orders
      orderLinkId: o.clientId ?? (option ? randomUUID() : undefined),
      reduceOnly: o.reduceOnly || undefined,
      closeOnTrigger: o.closeOnTrigger || undefined,
      triggerPrice: o.triggerPrice,
      triggerDirection: o.triggerDirection,
      triggerBy: o.triggerBy,
      takeProfit: o.tp,
      stopLoss: o.sl,
      tpTriggerBy: o.tpTriggerBy,
      slTriggerBy: o.slTriggerBy,
      tpslMode: o.tpslMode,
      tpLimitPrice: o.tpLimitPrice,
      slLimitPrice: o.slLimitPrice,
      tpOrderType: o.tpOrderType,
      slOrderType: o.slOrderType,
      slippageToleranceType: o.slippageType,
      slippageTolerance: o.slippage,
      smpType: o.smp,
      mmp: o.mmp || undefined,
      bboSideType: o.bboSide,
      bboLevel: o.bboLevel,
      rpiTakerAccess: o.rpiTaker || undefined,
    },
    o.params,
  );
}

/** Human note for the dry-run preview (spot market buy qty unit is the classic foot-gun). */
export function orderNote(req: PlaceOrderRequest): string | undefined {
  if (req.category === 'spot' && req.orderType === 'Market' && req.side === 'Buy' && req.marketUnit !== 'baseCoin') {
    return `spot market buy: qty ${req.qty} is in QUOTE coin (pass --market-unit base for base coin)`;
  }
  if (req.triggerPrice) return `conditional order: triggers at ${req.triggerPrice}`;
  return undefined;
}

export function buildAmendRequest(o: {
  category: BybitCategory;
  symbol: string;
  orderId?: string;
  clientId?: string;
  qty?: string;
  price?: string;
  orderIv?: string;
  triggerPrice?: string;
  triggerBy?: AmendOrderRequest['triggerBy'];
  tp?: string;
  sl?: string;
  tpTriggerBy?: AmendOrderRequest['tpTriggerBy'];
  slTriggerBy?: AmendOrderRequest['slTriggerBy'];
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpslMode?: AmendOrderRequest['tpslMode'];
  params?: unknown;
}): AmendOrderRequest {
  if (!o.orderId && !o.clientId) throw new ActionableError('pass --order-id or --client-id');
  if (o.orderIv && o.category !== 'option') throw new ActionableError('--order-iv is option only');
  return withExtra<AmendOrderRequest>(
    {
      category: o.category,
      symbol: o.symbol.toUpperCase(),
      orderId: o.orderId,
      orderLinkId: o.clientId,
      qty: o.qty,
      price: o.price,
      orderIv: o.orderIv,
      triggerPrice: o.triggerPrice,
      triggerBy: o.triggerBy,
      takeProfit: o.tp,
      stopLoss: o.sl,
      tpTriggerBy: o.tpTriggerBy,
      slTriggerBy: o.slTriggerBy,
      tpLimitPrice: o.tpLimitPrice,
      slLimitPrice: o.slLimitPrice,
      tpslMode: o.tpslMode,
    },
    o.params,
  );
}

/**
 * `--orders` JSON array → batch body; enforces the per-category batch size (REST: option 5, WebSocket:
 * option 20) and the per-item id rule (amend/cancel need orderId or orderLinkId, option create needs orderLinkId).
 */
export function buildBatchRequest<T extends Record<string, unknown>>(
  category: BybitCategory,
  orders: unknown,
  kind: 'batch-create' | 'batch-amend' | 'batch-cancel',
  transport: 'rest' | 'ws' = 'rest',
): BatchRequest<T> {
  if (!Array.isArray(orders) || orders.some((o) => !o || typeof o !== 'object' || Array.isArray(o))) throw new ActionableError('--orders must be a JSON array of objects');
  const max = (transport === 'ws' ? WS_BATCH_LIMIT : BATCH_LIMIT)[category] ?? 20;
  if (orders.length === 0 || orders.length > max) throw new ActionableError(`${kind} takes 1-${max} orders for ${category}`);
  orders.forEach((o: Record<string, unknown>, i) => {
    if (!o.symbol) throw new ActionableError(`order ${i}: symbol is required`);
    if (kind === 'batch-create') {
      if (o.side !== 'Buy' && o.side !== 'Sell') throw new ActionableError(`order ${i}: side must be Buy or Sell`);
      if (o.orderType !== 'Limit' && o.orderType !== 'Market') throw new ActionableError(`order ${i}: orderType must be Limit or Market`);
      if (!o.qty) throw new ActionableError(`order ${i}: qty is required`);
      if (category === 'option' && !o.orderLinkId) throw new ActionableError(`order ${i}: orderLinkId is required for option orders`);
    } else if (!o.orderId && !o.orderLinkId) {
      throw new ActionableError(`order ${i}: orderId or orderLinkId is required`);
    }
  });
  return { category, request: orders as T[] };
}

function addOrderFlags(cmd: Command): Command {
  return extraOpt(cmd)
    .requiredOption('-s, --symbol <symbol>', 'symbol, e.g. BTCUSDT')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .requiredOption('-t, --type <type>', 'limit | market', parseOrderType)
    .requiredOption('-q, --qty <qty>', 'quantity (spot market buy: quote coin unless --market-unit base)', dec('qty'))
    .option('-p, --price <price>', 'limit price', dec('price'))
    .option('--tif <tif>', 'gtc | ioc | fok | postonly | rpi', parseTif)
    .option('--post-only', 'shorthand for --tif postonly')
    .option('--reduce-only', 'only reduce a position (derivatives)')
    .option('--close-on-trigger', 'close-on-trigger order (derivatives)')
    .option('--client-id <id>', 'orderLinkId (≤36 chars [A-Za-z0-9_-])')
    .option('--position-idx <idx>', '0 one-way | 1 hedge long | 2 hedge short (required in hedge mode)', parsePositionIdx)
    .option('--trigger-price <price>', 'conditional order trigger price', dec('trigger-price'))
    .option('--trigger-direction <dir>', 'rise | fall (conditional, derivatives)', parseTriggerDirection)
    .option('--trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--tp <price>', 'take-profit price', dec('tp'))
    .option('--sl <price>', 'stop-loss price', dec('sl'))
    .option('--tp-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--sl-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--tpsl-mode <mode>', 'full | partial', parseTpslMode)
    .option('--tp-limit-price <price>', 'limit price when TP triggers', dec('tp-limit-price'))
    .option('--sl-limit-price <price>', 'limit price when SL triggers', dec('sl-limit-price'))
    .option('--tp-order-type <type>', 'market | limit', parseOrderKind)
    .option('--sl-order-type <type>', 'market | limit', parseOrderKind)
    .option('--market-unit <unit>', 'spot market qty unit: base | quote', parseMarketUnit)
    .option('--spot-margin', 'spot margin order (isLeverage=1)')
    .option('--order-filter <filter>', 'spot: order | tpsl | stop', parseOrderFilter)
    .option('--slippage-type <type>', 'market slippage protection: ticksize | percent', parseSlippageType)
    .option('--slippage <value>', 'ticksize: 1-10000 ticks, percent: 0.01-10', dec('slippage'))
    .option('--smp <type>', 'none | cancel-maker | cancel-taker | cancel-both', parseSmp)
    .option('--bbo-side <side>', 'BBO order: queue | counterparty', parseBboSide)
    .option('--bbo-level <n>', 'BBO level 1-5', oneOfLower(['1', '2', '3', '4', '5'] as const, 'bbo-level'))
    .option('--rpi-taker', 'allow matching against RPI quotes')
    .option('--order-iv <iv>', 'option: implied volatility as a fraction (0.1 = 10%), wins over --price', dec('order-iv'))
    .option('--mmp', 'option: market maker protection order');
}

/** Opens /v5/trade, authenticates, sends one op and returns `data` (retCode ≠ 0 → ExchangeError). */
async function wsTrade(op: BybitWsTradeOp, args: Record<string, unknown>[]): Promise<unknown> {
  const c = requireCredentials(ID, BYBIT_CREDENTIALS);
  const env = resolveEnv(c);
  if (env === 'demo') throw new ActionableError('WebSocket order entry is not available on demo trading (docs /v5/websocket/trade/guideline)');
  const ws = new BybitWebSocket({
    channel: 'trade',
    env,
    host: c.wsHost || undefined,
    apiKey: c.apiKey,
    secretKey: c.secretKey,
    recvWindow: clientOptions(c).recvWindow,
    reconnect: false,
  });
  await ws.connect();
  try {
    const reply = await ws.tradeRequest(op, args);
    if (reply?.retCode !== 0) throw new ExchangeError(ID, reply?.retCode, reply?.retMsg ?? 'WS trade request failed', reply);
    return op.endsWith('-batch') ? { data: reply.data, retExtInfo: reply.retExtInfo } : reply.data;
  } finally {
    ws.close();
  }
}

const CANCEL_ALL_FILTERS: Record<string, Record<string, CancelAllOrdersRequest['orderFilter']>> = {
  spot: { order: 'Order', tpsl: 'tpslOrder', tpslorder: 'tpslOrder', stop: 'StopOrder', stoporder: 'StopOrder', oco: 'OcoOrder', ocoorder: 'OcoOrder', bidirectional: 'BidirectionalTpslOrder', bidirectionaltpslorder: 'BidirectionalTpslOrder' },
  linear: { order: 'Order', stop: 'StopOrder', stoporder: 'StopOrder', open: 'OpenOrder', openorder: 'OpenOrder' },
  inverse: { order: 'Order', stop: 'StopOrder', stoporder: 'StopOrder', open: 'OpenOrder', openorder: 'OpenOrder' },
  option: {},
};

/** `order cancel-all` flags → POST /v5/order/cancel-all body (docs: per-category orderFilter values). */
export function buildCancelAllRequest(o: {
  category: BybitCategory;
  symbol?: string;
  baseCoin?: string;
  settleCoin?: string;
  orderFilter?: string;
  stopOnly?: boolean;
}): CancelAllOrdersRequest {
  let orderFilter: CancelAllOrdersRequest['orderFilter'];
  if (o.orderFilter) {
    const allowed = CANCEL_ALL_FILTERS[o.category];
    orderFilter = allowed[o.orderFilter.toLowerCase()];
    if (!orderFilter) {
      throw new ActionableError(Object.keys(allowed).length ? `order-filter for ${o.category} must be one of: ${[...new Set(Object.values(allowed))].join(', ')}` : `--order-filter is not supported for ${o.category}`);
    }
  }
  if (o.stopOnly && (o.category === 'spot' || o.category === 'option')) throw new ActionableError('--stop-only is for linear / inverse');
  if (o.settleCoin && o.category === 'spot') throw new ActionableError('--settle-coin is not supported for spot');
  const req = withExtra<CancelAllOrdersRequest>({
    category: o.category,
    symbol: o.symbol?.toUpperCase(),
    baseCoin: o.baseCoin?.toUpperCase(),
    settleCoin: o.settleCoin?.toUpperCase(),
    orderFilter: o.stopOnly ? 'StopOrder' : orderFilter,
    stopOrderType: o.stopOnly ? 'Stop' : undefined,
  });
  if ((o.category === 'linear' || o.category === 'inverse') && !req.symbol && !req.baseCoin && !req.settleCoin) {
    throw new ActionableError('linear / inverse cancel-all requires --symbol, --base-coin or --settle-coin');
  }
  return req;
}

function addAmendFlags(cmd: Command): Command {
  return cmd
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('-q, --qty <qty>', 'new quantity', dec('qty'))
    .option('-p, --price <price>', 'new price', dec('price'))
    .option('--order-iv <iv>', 'option: new implied volatility (0.1 = 10%)', dec('order-iv'))
    .option('--trigger-price <price>', 'new trigger price', dec('trigger-price'))
    .option('--trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--tp <price>', 'new take-profit ("0" cancels)', dec('tp'))
    .option('--sl <price>', 'new stop-loss ("0" cancels)', dec('sl'))
    .option('--tp-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--sl-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--tp-limit-price <price>', 'TP limit price', dec('tp-limit-price'))
    .option('--sl-limit-price <price>', 'SL limit price', dec('sl-limit-price'))
    .option('--tpsl-mode <mode>', 'full | partial', parseTpslMode);
}

function addCancelFlags(cmd: Command): Command {
  return cmd
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--order-filter <filter>', 'spot: order | tpsl | stop', parseOrderFilter);
}

/** `order cancel` flags → POST /v5/order/cancel body. */
export function buildCancelRequest(o: { category: BybitCategory; symbol: string; orderId?: string; clientId?: string; orderFilter?: CancelOrderRequest['orderFilter'] }): CancelOrderRequest {
  if (!o.orderId && !o.clientId) throw new ActionableError('pass --order-id or --client-id');
  if (o.orderFilter && o.category !== 'spot') throw new ActionableError('--order-filter is spot only');
  return withExtra<CancelOrderRequest>({
    category: o.category,
    symbol: o.symbol.toUpperCase(),
    orderId: o.orderId,
    orderLinkId: o.clientId,
    orderFilter: o.orderFilter,
  });
}

export function registerOrder(cmd: Command): void {
  const order = cmd.command('order').description('Place, amend, cancel and query orders (credentials required)');

  addOrderFlags(categoryOpt(writeCommand(order, 'create', 'Place an order'))).action(
    action(async (opts) => {
      const req = buildOrderRequest(opts);
      return send(opts, 'order.create', req, () => privateClient().placeOrder(req), orderNote(req));
    }),
  );

  // docs /v5/order/pre-check: only calculates IMR/MMR before and after the order — nothing is placed, so it is a read
  addOrderFlags(categoryOpt(readCommand(order, 'pre-check', 'Margin impact (IMR/MMR before/after) of a hypothetical order — no order is placed'), CAT_POS)).action(
    action(async (opts) => privateClient().preCheckOrder(buildOrderRequest(opts))),
  );

  addAmendFlags(extraOpt(categoryOpt(writeCommand(order, 'amend', 'Amend an open order (qty / price / IV / trigger / TP-SL)')))).action(
    action(async (opts) => {
      const req = buildAmendRequest(opts);
      return send(opts, 'order.amend', req, () => privateClient().amendOrder(req));
    }),
  );

  addCancelFlags(categoryOpt(writeCommand(order, 'cancel', 'Cancel one order'))).action(
    action(async (opts) => {
      const req = buildCancelRequest(opts);
      return send(opts, 'order.cancel', req, () => privateClient().cancelOrder(req));
    }),
  );

  // ── WebSocket order entry (/v5/trade): same payloads as REST, sent over an authenticated socket ──
  addOrderFlags(categoryOpt(writeCommand(order, 'ws-create', 'Place an order over WebSocket order entry (/v5/trade)'))).action(
    action(async (opts) => {
      const req = buildOrderRequest(opts);
      return send(opts, 'order.ws-create', { op: 'order.create', args: [req] }, () => wsTrade('order.create', [req]), orderNote(req));
    }),
  );

  addAmendFlags(extraOpt(categoryOpt(writeCommand(order, 'ws-amend', 'Amend an order over WebSocket order entry')))).action(
    action(async (opts) => {
      const req = buildAmendRequest(opts);
      return send(opts, 'order.ws-amend', { op: 'order.amend', args: [req] }, () => wsTrade('order.amend', [req]));
    }),
  );

  addCancelFlags(categoryOpt(writeCommand(order, 'ws-cancel', 'Cancel an order over WebSocket order entry'))).action(
    action(async (opts) => {
      const req = buildCancelRequest(opts);
      return send(opts, 'order.ws-cancel', { op: 'order.cancel', args: [req] }, () => wsTrade('order.cancel', [{ ...req }]));
    }),
  );

  for (const kind of ['batch-create', 'batch-amend', 'batch-cancel'] as const) {
    const op = `order.${kind.replace('batch-', '')}-batch` as BybitWsTradeOp;
    categoryOpt(writeCommand(order, `ws-${kind}`, `${kind.replace('batch-', 'Batch ')} over WebSocket order entry (option/linear/inverse 20, spot 10)`))
      .requiredOption('--orders <json>', 'JSON array of native order objects (same fields as the REST batch)', json('orders'))
      .action(
        action(async (opts) => {
          const req = buildBatchRequest<Record<string, unknown>>(opts.category, opts.orders, kind, 'ws');
          return send(opts, `order.ws-${kind}`, { op, args: [req] }, () => wsTrade(op, [req as unknown as Record<string, unknown>]));
        }),
      );
  }

  categoryOpt(writeCommand(order, 'cancel-all', 'Cancel all open orders (derivatives need --symbol, --base-coin or --settle-coin)'))
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--base-coin <coin>', 'base coin')
    .option('--settle-coin <coin>', 'settle coin (derivatives)')
    .option('--order-filter <filter>', 'spot: order|tpsl|stop|oco|bidirectional; linear/inverse: order|stop|open')
    .option('--stop-only', 'linear/inverse: cancel conditional orders except TP/SL & trailing (orderFilter=StopOrder, stopOrderType=Stop)')
    .action(
      action(async (opts) => {
        const req = buildCancelAllRequest(opts);
        return send(opts, 'order.cancel-all', req, () => privateClient().cancelAllOrders(req));
      }),
    );

  categoryOpt(writeCommand(order, 'batch-create', 'Place up to 20 orders (spot 10) in one request'))
    .requiredOption('--orders <json>', 'JSON array of native order objects, e.g. [{"symbol":"BTCUSDT","side":"Buy","orderType":"Limit","qty":"0.001","price":"50000"}]', json('orders'))
    .action(
      action(async (opts) => {
        const req = buildBatchRequest<BatchPlaceOrderItem>(opts.category, opts.orders, 'batch-create');
        return send(opts, 'order.batch-create', req, () => privateClient().batchPlaceOrders(req));
      }),
    );

  categoryOpt(writeCommand(order, 'batch-amend', 'Amend up to 20 orders (spot 10) in one request'))
    .requiredOption('--orders <json>', 'JSON array: [{"symbol":"BTCUSDT","orderId":"…","price":"…"}]', json('orders'))
    .action(
      action(async (opts) => {
        const req = buildBatchRequest<BatchAmendOrderItem>(opts.category, opts.orders, 'batch-amend');
        return send(opts, 'order.batch-amend', req, () => privateClient().batchAmendOrders(req));
      }),
    );

  categoryOpt(writeCommand(order, 'batch-cancel', 'Cancel up to 20 orders (spot 10) in one request'))
    .requiredOption('--orders <json>', 'JSON array: [{"symbol":"BTCUSDT","orderId":"…"}]', json('orders'))
    .action(
      action(async (opts) => {
        const req = buildBatchRequest<BatchCancelOrderItem>(opts.category, opts.orders, 'batch-cancel');
        return send(opts, 'order.batch-cancel', req, () => privateClient().batchCancelOrders(req));
      }),
    );

  pageOpts(categoryOpt(readCommand(order, 'open', 'Open orders (--closed: up to 500 recently closed)')), 50)
    .option('-s, --symbol <symbol>', 'symbol (linear: symbol, base coin or settle coin required)')
    .option('--base-coin <coin>', 'base coin')
    .option('--settle-coin <coin>', 'settle coin')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--closed', 'recently closed orders instead (openOnly=1)')
    .option('--order-filter <filter>', 'order | stop | tpsl | oco | bidirectional', parseOrderFilter)
    .action(
      action(async (opts) => {
        const settleCoin = opts.category === 'linear' && !opts.symbol && !opts.baseCoin && !opts.settleCoin ? 'USDT' : opts.settleCoin;
        return view(
          opts,
          await privateClient().getOpenOrders({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            baseCoin: opts.baseCoin?.toUpperCase(),
            settleCoin: settleCoin?.toUpperCase(),
            orderId: opts.orderId,
            orderLinkId: opts.clientId,
            openOnly: opts.closed ? 1 : undefined,
            orderFilter: opts.orderFilter,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        );
      }),
    );

  pageOpts(timeOpts(categoryOpt(readCommand(order, 'history', 'Order history (default last 7 days)'))), 50)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--base-coin <coin>', 'base coin')
    .option('--settle-coin <coin>', 'settle coin')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--status <statuses>', 'order status(es), comma separated, e.g. Filled,Cancelled')
    .option('--order-filter <filter>', 'order | stop | tpsl | oco | bidirectional', parseOrderFilter)
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getOrderHistory({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            baseCoin: opts.baseCoin?.toUpperCase(),
            settleCoin: opts.settleCoin?.toUpperCase(),
            orderId: opts.orderId,
            orderLinkId: opts.clientId,
            orderStatus: opts.status,
            orderFilter: opts.orderFilter,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  categoryOpt(readCommand(order, 'get', 'One order by orderId (open list, then history)'))
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--order-id <id>', 'orderId')
    .action(action(async (opts) => (await privateClient().getOrder(opts.category, opts.symbol.toUpperCase(), opts.orderId)) ?? { found: false }));

  pageOpts(timeOpts(categoryOpt(readCommand(order, 'executions', 'Your fills / trade history (default last 7 days)'))), 100)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .option('--base-coin <coin>', 'base coin')
    .option('--settle-coin <coin>', 'settle coin')
    .option('--exec-type <type>', 'Trade | AdlTrade | Funding | BustTrade | Delivery | Settle | BlockTrade | MovePosition')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getExecutions({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            orderId: opts.orderId,
            orderLinkId: opts.clientId,
            baseCoin: opts.baseCoin?.toUpperCase(),
            settleCoin: opts.settleCoin?.toUpperCase(),
            execType: opts.execType,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  readCommand(order, 'borrow-quota', 'Spot max buy/sell qty incl. borrowable amount')
    .requiredOption('-s, --symbol <symbol>', 'spot symbol')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .action(action(async (opts) => privateClient().getSpotBorrowQuota({ symbol: opts.symbol.toUpperCase(), side: opts.side })));

  writeCommand(order, 'dcp <seconds>', 'Disconnect-cancel-all window 3-300 s (institutional; needs a private WS subscribed to dcp)')
    .option('--product <product>', DCP_PRODUCTS.join(' | '), (v) => oneOfLower(DCP_PRODUCTS, 'product')(v.toUpperCase()), 'DERIVATIVES')
    .action(
      action(async (seconds: string, opts) => {
        const req = { product: opts.product, timeWindow: int('seconds')(seconds) };
        return send(opts, 'order.dcp', req, () => privateClient().setDisconnectCancelAll(req));
      }),
    );

}
