import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseJson, parseList, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { namedCode } from '../../../core/codes';
import { ActionableError } from '../../../core/errors';
import {
  buildBracketOrders,
  buildGrvtOrder,
  buildTpslOrders,
  isUint64,
  kindParams,
  resolveTimeInForce,
  resolveTriggerBy,
  resolveTriggerType,
  toNanos,
  validateBulkCreate,
} from '../builders';
import { ALGO_TRIGGER_FILTERS, MAX_CANCEL_TTL_MS } from '../constants';
import { generateClientOrderId } from '../signing';
import type { GrvtAlgoOrder, GrvtOrder } from '../types';
import {
  ID,
  int,
  kindFrom,
  orderContext,
  orderInputFromFlags,
  page,
  preflightOrders,
  privateClient,
  rangeFrom,
  subAccount,
  withKind,
  withOrderFlags,
  withRange,
  withSub,
} from './shared';

function orderNote(order: GrvtOrder): string {
  const leg = order.legs[0];
  const kind = order.is_market ? 'market' : `limit @ ${leg.limit_price}`;
  const trig = order.metadata.trigger ? ` ${order.metadata.trigger.trigger_type} @ ${order.metadata.trigger.tpsl.trigger_price}` : '';
  return `${leg.is_buying_asset ? 'buy' : 'sell'} ${leg.size} ${leg.instrument} ${kind} ${order.time_in_force}${trig}; signed with EIP-712 on send`;
}

const ttlStr = (ms: number | undefined) => (ms === undefined ? undefined : String(ms));

function cancelTtl(v: string): number {
  const n = parseInteger(v, 'ttl');
  if (n < 0 || n > MAX_CANCEL_TTL_MS) throw new InvalidArgumentError(`ttl must be 0-${MAX_CANCEL_TTL_MS} ms (error 2301 above)`);
  return n;
}

function needId(opts: { orderId?: string; clientId?: string }): void {
  if (!opts.orderId && !opts.clientId) throw new ActionableError('pass --order-id or --client-id');
}

function sideOf(v: unknown): 'buy' | 'sell' {
  const side = String(v).toLowerCase();
  if (side !== 'buy' && side !== 'sell') throw new ActionableError('--side must be buy or sell');
  return side;
}

/** `--tp`/`--sl` flags of bracket / tpsl → leg specs. */
function exitLegs(opts: { tp?: string; tpLimit?: string; sl?: string; slLimit?: string; triggerBy?: string }) {
  const by = opts.triggerBy ? resolveTriggerBy(opts.triggerBy) : undefined;
  if (opts.tpLimit && !opts.tp) throw new ActionableError('--tp-limit needs --tp');
  if (opts.slLimit && !opts.sl) throw new ActionableError('--sl-limit needs --sl');
  if (!opts.tp && !opts.sl) throw new ActionableError('pass --tp <trigger price> and/or --sl <trigger price>');
  return {
    takeProfit: opts.tp ? { triggerPrice: opts.tp, limitPrice: opts.tpLimit, triggerBy: by } : undefined,
    stopLoss: opts.sl ? { triggerPrice: opts.sl, limitPrice: opts.slLimit, triggerBy: by } : undefined,
  };
}

function withExitFlags(cmd: Command): Command {
  return cmd
    .option('--tp <price>', 'take-profit trigger price', (v) => parseDecimal(v, 'tp'))
    .option('--tp-limit <price>', 'take-profit limit price (market when omitted)', (v) => parseDecimal(v, 'tp-limit'))
    .option('--sl <price>', 'stop-loss trigger price', (v) => parseDecimal(v, 'sl'))
    .option('--sl-limit <price>', 'stop-loss limit price (market when omitted)', (v) => parseDecimal(v, 'sl-limit'))
    .option('--trigger-by <src>', 'last | mark | index | mid (default last; stable-funding perps: index or mid)')
    .option('--no-check', 'skip the pre-send min-size / tick / min-notional checks');
}

export function registerOrder(cmd: Command): void {
  const order = cmd.command('order').description('Create, amend, cancel and query orders (credentials required)');

  withSub(withOrderFlags(writeCommand(order, 'create', 'Place an order (limit, market, TP/SL trigger)'))).action(
    action(async (opts) => {
      const wire = buildGrvtOrder(orderInputFromFlags(opts), orderContext(opts));
      await preflightOrders([wire], opts);
      if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: { order: wire }, note: orderNote(wire) })) return;
      return privateClient({ checkOrders: false }).createOrderRaw(wire);
    }),
  );

  withSub(
    writeCommand(order, 'cancel', 'Cancel one order by order id or client order id')
      .option('--order-id <id>', 'order id (0x…)')
      .option('--client-id <id>', 'client order id')
      .option('--ttl <ms>', `keep a cancel-by-client-id alive for an order still in flight (0-${MAX_CANCEL_TTL_MS}, rounded to 100 ms; server default 100)`, cancelTtl),
  ).action(
    action(async (opts) => {
      needId(opts);
      const req = { sub_account_id: subAccount(opts), order_id: opts.orderId, client_order_id: opts.clientId, time_to_live_ms: ttlStr(opts.ttl) };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: req })) return;
      return privateClient().cancelOrder({ orderId: opts.orderId, clientOrderId: opts.clientId, timeToLiveMs: opts.ttl, subAccountId: req.sub_account_id });
    }),
  );

  withSub(withKind(writeCommand(order, 'cancel-all', 'Cancel all open orders (optionally by kind/base/quote)'))).action(
    action(async (opts) => {
      const req = { sub_account_id: subAccount(opts), ...kindParams(kindFrom(opts)) };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all', request: req })) return;
      return privateClient().cancelAllOrders({ ...kindFrom(opts), subAccountId: req.sub_account_id });
    }),
  );

  withSub(
    writeCommand(order, 'cancel-batch', 'Cancel up to 100 orders in one request (bulk_orders; naming one order of a TP/SL group cancels the group)')
      .option('--order-ids <ids>', 'order ids, comma separated', parseList)
      .option('--client-ids <ids>', 'client order ids, comma separated', parseList)
      .option('--ttl <ms>', 'how long a cancel by client id waits for an order still in flight (ms; no limit on bulk_orders)', int('ttl')),
  ).action(
    action(async (opts) => {
      if (!opts.orderIds?.length && !opts.clientIds?.length) throw new ActionableError('pass --order-ids or --client-ids');
      if (opts.orderIds?.length && opts.clientIds?.length) throw new ActionableError('pass --order-ids or --client-ids, not both (rejected by the server)');
      if ((opts.orderIds ?? opts.clientIds).length > 100) throw new ActionableError('at most 100 ids per request');
      const req = { sub_account_id: subAccount(opts), orders: [], order_i_ds: opts.orderIds ?? [], client_order_i_ds: opts.clientIds ?? [], time_to_live_ms: ttlStr(opts.ttl) };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-batch', request: req })) return;
      return privateClient().bulkOrders({ orderIds: opts.orderIds, clientOrderIds: opts.clientIds, timeToLiveMs: opts.ttl, subAccountId: req.sub_account_id });
    }),
  );

  withSub(
    withOrderFlags(writeCommand(order, 'replace', 'Amend: cancel-replace an order (the replacement gets a new order id)'))
      .option('--order-id <id>', 'order id to replace (0x…)')
      .option('--orig-client-id <id>', 'client order id of the order to replace'),
  ).action(
    action(async (opts) => {
      if (!opts.orderId && !opts.origClientId) throw new ActionableError('pass --order-id or --orig-client-id');
      if (opts.orderId && opts.origClientId) throw new ActionableError('pass --order-id or --orig-client-id, not both');
      // --client-id (from the order flags) is the replacement's client id; generated when omitted.
      const wire = buildGrvtOrder(orderInputFromFlags(opts), orderContext(opts));
      await preflightOrders([wire], opts);
      const req = {
        sub_account_id: wire.sub_account_id,
        orders: [wire],
        order_i_ds: opts.orderId ? [opts.orderId] : [],
        client_order_i_ds: opts.origClientId ? [opts.origClientId] : [],
      };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.replace', request: req, note: orderNote(wire) })) return;
      return privateClient({ checkOrders: false }).replaceOrder({ orderId: opts.orderId, clientOrderId: opts.origClientId, order: wire, subAccountId: wire.sub_account_id });
    }),
  );

  withSub(
    writeCommand(order, 'batch', 'Create up to 100 orders on one instrument (bulk_orders: ordinary orders, or one TP/SL shape)')
      .requiredOption(
        '--orders <json>',
        'JSON array of {symbol, side, qty, price?, type?, tif?, postOnly?, reduceOnly?, clientId?, triggerType?, triggerPrice?, triggerBy?, closePosition?}',
        (v) => parseJson(v, 'orders'),
      )
      .option('--no-check', 'skip the pre-send min-size / tick / min-notional checks'),
  ).action(
    action(async (opts) => {
      if (!Array.isArray(opts.orders) || opts.orders.length === 0) throw new ActionableError('--orders must be a non-empty JSON array');
      const ctx = orderContext(opts);
      const orders = (opts.orders as Record<string, unknown>[]).map((o) => buildGrvtOrder(orderInputFromFlags(o), ctx));
      let shape: string;
      try {
        shape = validateBulkCreate(orders);
      } catch (err) {
        throw new ActionableError((err as Error).message);
      }
      await preflightOrders(orders, opts);
      const req = { sub_account_id: orders[0].sub_account_id, orders, order_i_ds: [], client_order_i_ds: [] };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.batch', request: req, note: `${orders.length} orders (${shape})` })) return;
      return privateClient({ checkOrders: false }).bulkOrders({ orders, subAccountId: req.sub_account_id });
    }),
  );

  withSub(
    withExitFlags(
      writeCommand(order, 'bracket', 'Entry order with attached take-profit and/or stop-loss (OTO / OTOCO; TP/SL activate once the entry fills)')
        .requiredOption('-s, --symbol <instrument>', 'instrument')
        .requiredOption('--side <side>', 'entry side: buy | sell')
        .requiredOption('-q, --qty <size>', 'size (same for entry, TP and SL)', (v) => parseDecimal(v, 'qty'))
        .option('-p, --price <price>', 'entry limit price (market entry when omitted)', (v) => parseDecimal(v, 'price'))
        .option('--tif <tif>', 'entry time in force (default gtt)')
        .option('--post-only', 'maker-only entry'),
    ),
  ).action(
    action(async (opts) => {
      const orders = buildBracketOrders(
        {
          instrument: opts.symbol,
          side: sideOf(opts.side),
          size: opts.qty,
          price: opts.price,
          timeInForce: opts.tif ? resolveTimeInForce(opts.tif) : undefined,
          postOnly: !!opts.postOnly,
          ...exitLegs(opts),
        },
        orderContext(opts),
      );
      const shape = validateBulkCreate(orders);
      await preflightOrders(orders, opts);
      const req = { sub_account_id: orders[0].sub_account_id, orders, order_i_ds: [], client_order_i_ds: [] };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.bracket', request: req, note: `${shape} group` })) return;
      return privateClient({ checkOrders: false }).bulkOrders({ orders, subAccountId: req.sub_account_id });
    }),
  );

  withSub(
    withExitFlags(
      writeCommand(order, 'tpsl', 'Take-profit and/or stop-loss on an open position (standalone TP/SL or OCO pair)')
        .requiredOption('-s, --symbol <instrument>', 'instrument')
        .requiredOption('--side <side>', 'side of the exit orders (sell closes a long)')
        .requiredOption('-q, --qty <size>', 'size', (v) => parseDecimal(v, 'qty'))
        .option('--close-position', 'position-linked TP/SL that closes the whole position (docs: error 2117, web/mobile only)')
        .option('--no-reduce-only', 'do not mark the exit orders reduce-only'),
    ),
  ).action(
    action(async (opts) => {
      const orders = buildTpslOrders(
        {
          instrument: opts.symbol,
          side: sideOf(opts.side),
          size: opts.qty,
          ...exitLegs(opts),
          closePosition: !!opts.closePosition,
          reduceOnly: opts.reduceOnly,
        },
        orderContext(opts),
      );
      const shape = validateBulkCreate(orders);
      await preflightOrders(orders, opts);
      const req = { sub_account_id: orders[0].sub_account_id, orders, order_i_ds: [], client_order_i_ds: [] };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.tpsl', request: req, note: shape })) return;
      return privateClient({ checkOrders: false }).bulkOrders({ orders, subAccountId: req.sub_account_id });
    }),
  );

  withSub(
    writeCommand(
      order,
      'cancel-on-disconnect <countdownMs>',
      'Dead-man switch: cancel all orders unless refreshed within countdown (1000-300999 ms, rounded down to seconds; < 1000 stops)',
    ).alias('dead-man'),
  ).action(
    action(async (countdown: string, opts) => {
      const ms = parseInteger(countdown, 'countdownMs');
      if (ms < 0 || ms > 300_999) throw new ActionableError('countdown must be 0-300999 ms (0 or < 1000 stops the timer; ≥ 301000 is error 6000)');
      const req = { sub_account_id: subAccount(opts), countdown_time: String(ms) };
      if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-on-disconnect', request: req, note: ms < 1000 ? 'stops the countdown' : `refresh at least every ${Math.floor(ms / 1000)} s` })) return;
      return privateClient().cancelOnDisconnect({ countdownTimeMs: ms, subAccountId: req.sub_account_id });
    }),
  );

  withSub(readCommand(order, 'get', 'One order by order id or client order id').option('--order-id <id>', 'order id (0x…)').option('--client-id <id>', 'client order id')).action(
    action(async (opts) => {
      needId(opts);
      return privateClient().getOrder({ orderId: opts.orderId, clientOrderId: opts.clientId, subAccountId: opts.subAccount });
    }),
  );

  withSub(withKind(readCommand(order, 'open', 'Open orders'))).action(
    action(async (opts) => privateClient().getOpenOrders({ ...kindFrom(opts), subAccountId: opts.subAccount })),
  );

  withSub(withRange(withKind(readCommand(order, 'history', 'Order history (paginated, newest first)')))).action(
    action(async (opts) => page(await privateClient().getOrderHistory({ ...kindFrom(opts), ...rangeFrom(opts), subAccountId: opts.subAccount }), opts)),
  );

  withSub(withRange(withKind(readCommand(order, 'fills', 'Fill (trade) history (paginated, newest first)')))).action(
    action(async (opts) => page(await privateClient().getFillHistory({ ...kindFrom(opts), ...rangeFrom(opts), subAccountId: opts.subAccount }), opts)),
  );

  registerAlgo(cmd);
  registerRfq(cmd);
}

/** `algo chase` flags → create_algo_order body (pure; exported for tests). */
export function chaseOrderFromFlags(opts: Record<string, unknown>, ctx: { subAccountId: string; broker?: string; builder?: string; builderFee?: string }): GrvtAlgoOrder {
  const side = sideOf(opts.side);
  const str = (k: string) => (opts[k] === undefined ? undefined : String(opts[k]));
  if (!!opts.triggerType !== !!opts.triggerPrice) throw new ActionableError('--trigger-type and --trigger-price go together');
  if (opts.maxDistanceBps !== undefined && !opts.maxDistance) {
    throw new ActionableError('--max-distance-bps is informational only; pass the enforced absolute --max-distance too');
  }
  const clientId = str('clientId') ?? generateClientOrderId();
  if (!isUint64(clientId) || clientId === '0') throw new ActionableError('--client-id must be a non-zero uint64');
  // the builder setting, held to what an order holds it to: an address, or none
  const builder = namedCode(ctx.builder);
  if (builder && !/^0x[0-9a-fA-F]{40}$/.test(builder)) {
    throw new ActionableError(`builder must be an address, got "${builder}"`, `2oolkit config set ${ID} builder   (or: 2oolkit config unset ${ID} builder)`);
  }
  return {
    sub_account_id: ctx.subAccountId,
    type: 'CHASE',
    post_only: true,
    reduce_only: !!opts.reduceOnly,
    leg: { instrument: String(opts.symbol), size: String(opts.qty), is_buying_asset: side === 'buy' },
    metadata: {
      client_order_id: clientId,
      expiry: opts.expiry !== undefined ? toNanos(opts.expiry as number) : undefined,
      broker: namedCode(ctx.broker),
      chase: opts.maxDistance
        ? {
            chase_price_mode: 'BEST_BID_ASK',
            max_distance: String(opts.maxDistance),
            ...(opts.maxDistanceBps !== undefined ? { max_distance_bps: Number(opts.maxDistanceBps) } : {}),
          }
        : undefined,
      trigger: opts.triggerType
        ? {
            trigger_type: resolveTriggerType(String(opts.triggerType)),
            tpsl: {
              trigger_by: opts.triggerBy ? resolveTriggerBy(String(opts.triggerBy)) : 'LAST',
              trigger_price: String(opts.triggerPrice),
              close_position: false,
              is_split_position: false,
            },
          }
        : undefined,
    },
    ...(builder ? { builder: builder.toLowerCase(), builder_fee: ctx.builderFee ?? '0' } : {}),
  };
}

function registerAlgo(cmd: Command): void {
  const algo = cmd.command('algo').description('Algo orders: CHASE (post-only order re-priced to the best bid/ask; GRVT signs the sub-orders)');

  withSub(
    writeCommand(algo, 'chase', 'Create a chase algo order (algo trading must be enabled on the sub account)')
      .requiredOption('-s, --symbol <instrument>', 'instrument')
      .requiredOption('--side <side>', 'buy | sell')
      .requiredOption('-q, --qty <size>', 'total size across sub-orders', (v) => parseDecimal(v, 'qty'))
      .option('--max-distance <price>', 'max absolute distance from the reference price (quote units; enforced)', (v) => parseDecimal(v, 'max-distance'))
      .option('--max-distance-bps <bps>', 'the same distance in bps, as entered (informational only)', int('max-distance-bps'))
      .option('--expiry <time>', 'expiry (default and max 90 days)', (v) => parseTime(v, 'expiry'))
      .option('--reduce-only', 'every sub-order reduces the position')
      .option('--client-id <id>', 'client order id (uint64)')
      .option('--trigger-type <tp|sl>', 'stay pending until a trigger price is crossed')
      .option('--trigger-price <price>', 'trigger price', (v) => parseDecimal(v, 'trigger-price'))
      .option('--trigger-by <src>', 'last | mark | index | mid (default last)'),
  ).action(
    action(async (opts) => {
      const ctx = orderContext(opts);
      const req = chaseOrderFromFlags(opts, { subAccountId: subAccount(opts), broker: ctx.broker, builder: ctx.builder, builderFee: ctx.builderFee });
      if (!confirmWrite(opts, { exchange: ID, action: 'algo.chase', request: { order: req }, note: 'unsigned; GRVT signs the sub-orders' })) return;
      return privateClient().createAlgoOrder(req);
    }),
  );

  withSub(
    writeCommand(algo, 'cancel', 'Cancel an algo order (and its resting sub-order)')
      .option('--algo-id <id>', 'algo order id')
      .option('--client-id <id>', 'client order id'),
  ).action(
    action(async (opts) => {
      if (!opts.algoId && !opts.clientId) throw new ActionableError('pass --algo-id or --client-id');
      const req = { sub_account_id: subAccount(opts), algo_order_id: opts.algoId, client_order_id: opts.clientId };
      if (!confirmWrite(opts, { exchange: ID, action: 'algo.cancel', request: req })) return;
      return privateClient().cancelAlgoOrder({ algoOrderId: opts.algoId, clientOrderId: opts.clientId, subAccountId: req.sub_account_id });
    }),
  );

  withSub(readCommand(algo, 'get', 'One algo order').option('--algo-id <id>', 'algo order id').option('--client-id <id>', 'client order id')).action(
    action(async (opts) => {
      if (!opts.algoId && !opts.clientId) throw new ActionableError('pass --algo-id or --client-id');
      return privateClient().getAlgoOrder({ algoOrderId: opts.algoId, clientOrderId: opts.clientId, subAccountId: opts.subAccount });
    }),
  );

  withSub(withKind(readCommand(algo, 'open', 'Open algo orders (including ones waiting for their trigger)')))
    .option('--trigger-filter <f>', ALGO_TRIGGER_FILTERS.join(' | '), (v) => oneOf(ALGO_TRIGGER_FILTERS, 'trigger-filter')(v.toUpperCase()))
    .option('--types <types>', 'algo order types, e.g. CHASE', parseList)
    .action(
      action(async (opts) =>
        privateClient().getOpenAlgoOrders({
          ...kindFrom(opts),
          type: opts.types?.map((t: string) => t.toUpperCase()),
          triggerFilter: opts.triggerFilter,
          subAccountId: opts.subAccount,
        }),
      ),
    );

  withSub(withRange(readCommand(algo, 'history', 'Finished algo orders (paginated, newest first)')))
    .option('--types <types>', 'algo order types, e.g. CHASE', parseList)
    .action(
      action(async (opts) =>
        page(await privateClient().getAlgoOrderHistory({ ...rangeFrom(opts), type: opts.types?.map((t: string) => t.toUpperCase()), subAccountId: opts.subAccount }), opts),
      ),
    );

  withSub(readCommand(algo, 'sub-orders <algoOrderId>', 'Finished sub-orders of one algo order')).action(
    action(async (algoOrderId: string, opts) => privateClient().getAlgoSubOrderHistory({ algoOrderId, subAccountId: opts.subAccount })),
  );
}

function registerRfq(cmd: Command): void {
  const rfq = cmd.command('rfq').description('Request for quote on stable-funding perps (accept with `order create --tif ioc --rfq-id`)');

  withSub(
    writeCommand(rfq, 'create', 'Create an RFQ (STABLE_PERP instruments; one open RFQ per instrument)')
      .requiredOption('-s, --symbol <instrument>', 'instrument, e.g. XAU_USDC_SFP')
      .requiredOption('-q, --qty <size>', 'requested size', (v) => parseDecimal(v, 'qty'))
      .option('--side <side>', 'buy | sell (omit for a two-way request)')
      .option('--expiry <time>', 'expiry (server default 60 s, max 300 s)', (v) => parseTime(v, 'expiry')),
  ).action(
    action(async (opts) => {
      const side = opts.side ? String(opts.side).toUpperCase() : undefined;
      if (side && side !== 'BUY' && side !== 'SELL') throw new ActionableError('--side must be buy or sell');
      const req = { sub_account_id: subAccount(opts), instrument: opts.symbol, size: opts.qty, side: side as 'BUY' | 'SELL' | undefined, expiry: opts.expiry ? toNanos(opts.expiry) : undefined };
      if (!confirmWrite(opts, { exchange: ID, action: 'rfq.create', request: { rfq: req } })) return;
      return privateClient().createRfq(req);
    }),
  );

  withSub(writeCommand(rfq, 'cancel <rfqId>', 'Cancel an open RFQ')).action(
    action(async (rfqId: string, opts) => {
      const req = { sub_account_id: subAccount(opts), rfq_id: rfqId };
      if (!confirmWrite(opts, { exchange: ID, action: 'rfq.cancel', request: req })) return;
      return privateClient().cancelRfq({ rfqId, subAccountId: req.sub_account_id });
    }),
  );
}
