import { Command, InvalidArgumentError } from 'commander';
import { action, confirmWrite, oneOf, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BATCH_ACTION_TYPES, isSpotSymbol, STRATEGY_TYPES, type PacificaBatchActionType, type PacificaStrategyType } from '../constants';
import * as R from '../requests';
import { PacificaWsClient } from '../ws';
import {
  ABOUT_A_BUILDER_CODE,
  accountRead,
  addBuilderOptions,
  addLegOptions,
  builderUses,
  configuredClient,
  ID,
  int,
  legFromOpts,
  mainKeyClient,
  paged,
  parseSide,
  parseTif,
  parseTriggerType,
  parseUuid,
  positiveDecimal,
  readAccount,
  readJsonArg,
  resolveBuilder,
  rows,
  settings,
  signingClient,
  time,
  withBuilderHint,
} from './context';

export interface CliOrderOpts {
  symbol: string;
  side: R.PacificaSide;
  type: 'market' | 'limit';
  qty: string;
  price?: string;
  tif?: R.PacificaLimitOrderParams['tif'];
  slippage?: string;
  reduceOnly?: boolean;
  clientId?: string;
  expiry?: number;
  takeProfit?: R.PacificaStopLeg;
  stopLoss?: R.PacificaStopLeg;
  builderCode?: string | null;
  feeRate?: string;
}

/** CLI order flags → create_order / create_market_order spec. */
export function orderCreateSpec(o: CliOrderOpts): R.PacificaRequestSpec {
  const common = {
    symbol: o.symbol,
    side: o.side,
    amount: o.qty,
    reduceOnly: o.reduceOnly,
    clientOrderId: o.clientId,
    takeProfit: o.takeProfit,
    stopLoss: o.stopLoss,
    builderCode: o.builderCode,
    feeRate: o.feeRate,
  };
  if (o.type === 'limit') {
    if (!o.price) throw new ActionableError('limit orders need --price');
    if (o.slippage) throw new ActionableError('--slippage applies to market orders only');
    return R.limitOrderRequest({ ...common, price: o.price, tif: o.tif, orderExpiry: o.expiry });
  }
  if (o.price || o.tif || o.expiry) throw new ActionableError('market orders take no --price/--tif/--expiry (use --slippage)');
  return R.marketOrderRequest({ ...common, slippagePercent: o.slippage });
}

/**
 * Send a spec over REST, or over WebSocket when `ws` (create/edit/cancel/cancel-all only). A rejection of a
 * request carrying a builder code becomes an ActionableError when the code isn't approved (see withBuilderHint).
 */
export async function sendSpec(spec: R.PacificaRequestSpec, ws?: boolean): Promise<unknown> {
  const client = signingClient();
  // a rejected approval, revocation or owner's rate change is not an order that needs its code approved
  const uses = ABOUT_A_BUILDER_CODE.has(spec.type) ? [] : builderUses([spec.data]);
  if (!ws) return withBuilderHint(() => client.execute(spec), uses, client.account);
  const s = settings();
  const socket = new PacificaWsClient({ env: s.env, apiKey: s.apiKey, client, reconnect: false });
  try {
    return await withBuilderHint(() => socket.execute(spec), uses, client.account);
  } finally {
    socket.close();
  }
}

/** Send a spec that the account key must sign (agent management, 2FA): needs privateKey even with an agent key set. */
export async function sendMainKeySpec(spec: R.PacificaRequestSpec): Promise<unknown> {
  return mainKeyClient().execute(spec, { mainKey: true });
}

function orderRefOpts(cmd: Command): Command {
  return cmd
    .requiredOption('-s, --symbol <symbol>', 'market symbol')
    .option('--order-id <id>', 'exchange order id', int('order-id'))
    .option('--client-id <uuid>', 'client order id', parseUuid('client-id'));
}

function orderRef(o: { symbol: string; orderId?: number; clientId?: string }): R.PacificaOrderRef {
  if (o.orderId === undefined && !o.clientId) throw new ActionableError('pass --order-id or --client-id');
  return { symbol: o.symbol, orderId: o.orderId, clientOrderId: o.clientId };
}

/**
 * Attach the builder code to batch Create / CreateMarket / SetPositionTpsl actions whose data has none
 * (`--builder-code` wins, `--no-builder-code` skips, spot symbols are skipped), as the single-order commands do.
 */
export function batchWithBuilder(
  actions: R.PacificaBatchActionInput[],
  o: { builderCode?: string | boolean; feeRate?: string },
): R.PacificaBatchActionInput[] {
  return actions.map((a) => {
    if (!('data' in a) || (a.type !== 'Create' && a.type !== 'CreateMarket' && a.type !== 'SetPositionTpsl')) return a;
    if ('builder_code' in a.data || typeof a.data.symbol !== 'string' || isSpotSymbol(a.data.symbol)) return a;
    const b = resolveBuilder(o, a.data.symbol);
    if (!b.builderCode) return a;
    const extra: Record<string, unknown> = { builder_code: b.builderCode };
    if (b.feeRate !== undefined && a.data.fee_rate === undefined) extra.fee_rate = b.feeRate;
    return { type: a.type, data: { ...a.data, ...extra } };
  });
}

/** `[{type, data}]` (native, unsigned) or `[{type, params}]` from JSON → batch inputs. */
export function parseBatchActions(json: unknown): R.PacificaBatchActionInput[] {
  if (!Array.isArray(json)) throw new InvalidArgumentError('actions must be a JSON array of {type, data}');
  return json.map((a, i) => {
    const t = (a as { type?: string }).type;
    if (!t || !BATCH_ACTION_TYPES.includes(t as never)) {
      throw new InvalidArgumentError(`actions[${i}].type must be one of ${BATCH_ACTION_TYPES.join(', ')}`);
    }
    const data = (a as { data?: unknown }).data;
    if (!data || typeof data !== 'object') throw new InvalidArgumentError(`actions[${i}].data must be an object`);
    return { type: t as PacificaBatchActionType, data: data as Record<string, unknown> } as R.PacificaBatchActionInput;
  });
}

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, edit, cancel and query orders (writes need a wallet or agent key)');

  // ── create ──
  const create = writeCommand(order, 'create', 'Place a market or limit order (optional TP/SL)')
    .requiredOption('-s, --symbol <symbol>', 'market symbol, e.g. BTC')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .requiredOption('-t, --type <type>', 'market | limit', oneOf(['market', 'limit'] as const, 'type'))
    .requiredOption('-q, --qty <qty>', 'amount in base units (multiple of lot size)', positiveDecimal('qty'))
    .option('-p, --price <price>', 'limit price (multiple of tick size)', positiveDecimal('price'))
    .option('--tif <tif>', 'limit time in force: GTC | IOC | ALO (post-only) | TOB', parseTif)
    .option('--slippage <percent>', 'market max slippage in percent (default 0.5)', positiveDecimal('slippage'))
    .option('--reduce-only', 'reduce-only order')
    .option('--client-id <uuid>', 'client order id (UUID)', parseUuid('client-id'))
    .option('--expiry <time>', 'limit order expiry (5 min … 30 days ahead; GTC/ALO/TOB)', time('expiry'));
  addLegOptions(create, 'tp');
  addLegOptions(create, 'sl');
  addBuilderOptions(create)
    .option('--ws', 'send over the WebSocket trading API instead of REST')
    .action(
      action(async (o) => {
        const spec = orderCreateSpec({
          ...o,
          takeProfit: legFromOpts(o, 'tp'),
          stopLoss: legFromOpts(o, 'sl'),
          ...resolveBuilder(o, o.symbol),
        });
        if (!confirmWrite(o, { exchange: ID, action: `order.create${o.ws ? ' (ws)' : ''}`, request: spec })) return;
        return sendSpec(spec, o.ws);
      }),
    );

  // ── stop ──
  addBuilderOptions(
    writeCommand(order, 'stop', 'Standalone stop order (stop-market or stop-limit)')
      .requiredOption('-s, --symbol <symbol>', 'market symbol')
      .requiredOption('--side <side>', 'buy | sell', parseSide)
      .requiredOption('--trigger-price <price>', 'stop trigger price', positiveDecimal('trigger-price'))
      .option('-p, --price <price>', 'limit price after trigger (omit: market)', positiveDecimal('price'))
      .option('-q, --qty <qty>', 'amount (omit: whole position)', positiveDecimal('qty'))
      .option('--trigger-type <type>', 'mark | last | mid (default last)', parseTriggerType)
      .option('--reduce-only', 'reduce-only')
      .option('--client-id <uuid>', 'client order id', parseUuid('client-id')),
  ).action(
    action(async (o) => {
      const spec = R.stopOrderRequest({
        symbol: o.symbol,
        side: o.side,
        reduceOnly: o.reduceOnly,
        stopOrder: { stopPrice: o.triggerPrice, limitPrice: o.price, amount: o.qty, triggerPriceType: o.triggerType, clientOrderId: o.clientId },
        ...resolveBuilder(o, o.symbol),
      });
      if (!confirmWrite(o, { exchange: ID, action: 'order.stop', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  // ── edit ──
  orderRefOpts(writeCommand(order, 'edit', 'Edit price/amount (cancel-replace as post-only with a new order id)'))
    .requiredOption('-p, --price <price>', 'new price', positiveDecimal('price'))
    .option('-q, --qty <qty>', 'new amount (omit: keep remaining)', positiveDecimal('qty'))
    .option('--expiry <time>', 'new expiry, or "none" to remove it', (v) => (v === 'none' ? null : time('expiry')(v)))
    .option('--ws', 'send over the WebSocket trading API')
    .action(
      action(async (o) => {
        const ref = orderRef(o);
        if (ref.orderId !== undefined && ref.clientOrderId) throw new ActionableError('pass --order-id or --client-id, not both');
        const spec = R.editOrderRequest({ ...ref, price: o.price, amount: o.qty, orderExpiry: o.expiry });
        if (!confirmWrite(o, { exchange: ID, action: 'order.edit', request: spec })) return;
        return sendSpec(spec, o.ws);
      }),
    );

  // ── cancel ──
  orderRefOpts(writeCommand(order, 'cancel', 'Cancel an order'))
    .option('--ws', 'send over the WebSocket trading API')
    .action(
      action(async (o) => {
        const spec = R.cancelOrderRequest(orderRef(o));
        if (!confirmWrite(o, { exchange: ID, action: 'order.cancel', request: spec })) return;
        return sendSpec(spec, o.ws);
      }),
    );

  orderRefOpts(writeCommand(order, 'cancel-stop', 'Cancel a stop / TP / SL order')).action(
    action(async (o) => {
      const spec = R.cancelStopOrderRequest(orderRef(o));
      if (!confirmWrite(o, { exchange: ID, action: 'order.cancel-stop', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(order, 'cancel-all', 'Cancel all open orders (every market unless --symbol; includes TWAP orders)')
    .option('-s, --symbol <symbol>', 'only this market')
    .option('--exclude-reduce-only', 'keep reduce-only orders')
    .option('--ws', 'send over the WebSocket trading API')
    .action(
      action(async (o) => {
        const spec = R.cancelAllOrdersRequest({ symbol: o.symbol, excludeReduceOnly: o.excludeReduceOnly });
        if (!confirmWrite(o, { exchange: ID, action: 'order.cancel-all', request: spec })) return;
        return sendSpec(spec, o.ws);
      }),
    );

  // ── batch ──
  addBuilderOptions(
    writeCommand(order, 'batch', `Up to 10 actions in one request, each signed (types: ${BATCH_ACTION_TYPES.join(', ')})`).requiredOption(
      '--actions <json>',
      'JSON array [{"type":"Create","data":{symbol,price,amount,side,tif,reduce_only,...}}], @file or -',
    ),
  )
    .option('--ws', 'send over the WebSocket trading API')
    .action(
      action(async (o) => {
        const specs = R.batchSpecs(batchWithBuilder(parseBatchActions(readJsonArg(o.actions, 'actions')), o));
        if (!confirmWrite(o, { exchange: ID, action: `order.batch${o.ws ? ' (ws)' : ''}`, request: { path: '/orders/batch', actions: specs } })) return;
        const client = signingClient();
        const uses = builderUses(specs.map((x) => x.data));
        if (!o.ws) {
          return withBuilderHint(async () => client.post('/orders/batch', { actions: await client.signBatch(specs) }), uses, client.account);
        }
        const s = settings();
        const socket = new PacificaWsClient({ env: s.env, apiKey: s.apiKey, client, reconnect: false });
        try {
          return await withBuilderHint(async () => socket.request('batch_orders', { actions: await client.signBatch(specs) }), uses, client.account);
        } finally {
          socket.close();
        }
      }),
    );

  // ── reads ──
  accountRead(order, 'open', 'Open orders (incl. stop/TP/SL)').action(
    action(async (o) => paged(await configuredClient().getOpenOrders(readAccount(o)), o)),
  );

  accountRead(order, 'history', 'Order history (summarized, newest first)', { page: true }).action(
    action(async (o) => paged(await configuredClient().getOrderHistory({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o)),
  );

  readCommand(order, 'get <orderId>', 'Every event of one order').action(
    action(async (id: string) => configuredClient().getOrderHistoryById(int('orderId')(id))),
  );

  accountRead(order, 'records', 'Orders + finished strategies in one list (max 100 per page)', { page: true, max: 100 }).action(
    action(async (o) =>
      paged(await configuredClient().getOrderHistoryRecords({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o),
    ),
  );

  registerTwapCommands(cmd);
  registerStrategyCommands(cmd);
}

function registerTwapCommands(cmd: Command): void {
  const twap = cmd.command('twap').description('TWAP orders run by the matching engine (one market sub-order every 30s)');

  addBuilderOptions(
    writeCommand(twap, 'create', 'Create a TWAP order')
      .requiredOption('-s, --symbol <symbol>', 'market symbol')
      .requiredOption('--side <side>', 'buy | sell', parseSide)
      .requiredOption('-q, --qty <qty>', 'total amount', positiveDecimal('qty'))
      .requiredOption('--duration <seconds>', 'duration in seconds (≥ 30)', int('duration'))
      .option('--slippage <percent>', 'max slippage per sub-order in percent (≤ 2 decimals)', positiveDecimal('slippage'), '0.5')
      .option('--reduce-only', 'reduce-only sub-orders')
      .option('--client-id <uuid>', 'client order id', parseUuid('client-id')),
  ).action(
    action(async (o) => {
      const spec = R.twapOrderRequest({
        symbol: o.symbol,
        side: o.side,
        amount: o.qty,
        durationInSeconds: o.duration,
        slippagePercent: o.slippage,
        reduceOnly: o.reduceOnly,
        clientOrderId: o.clientId,
        ...resolveBuilder(o, o.symbol),
      });
      if (!confirmWrite(o, { exchange: ID, action: 'twap.create', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  orderRefOpts(writeCommand(twap, 'cancel', 'Cancel a TWAP order')).action(
    action(async (o) => {
      const spec = R.cancelTwapOrderRequest(orderRef(o));
      if (!confirmWrite(o, { exchange: ID, action: 'twap.cancel', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  accountRead(twap, 'open', 'Open TWAP orders').action(action(async (o) => configuredClient().getOpenTwapOrders(readAccount(o))));
  accountRead(twap, 'history', 'TWAP order history', { page: true, max: 4000 }).action(
    action(async (o) => paged(await configuredClient().getTwapOrderHistory({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o)),
  );
  readCommand(twap, 'get <orderId>', 'Every event of one TWAP order').action(
    action(async (id: string) => configuredClient().getTwapOrderHistoryById(int('orderId')(id))),
  );
  accountRead(twap, 'records', 'Running TWAPs (TWAP orders and TWAP strategies)', { page: true, max: 500 }).action(
    action(async (o) => rows(await configuredClient().getTwapRecords({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o, 'records')),
  );
  accountRead(twap, 'record-history', 'Finished TWAPs (orders and strategies)', { page: true, max: 500 }).action(
    action(async (o) =>
      rows(await configuredClient().getTwapRecordHistory({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o, 'records'),
    ),
  );
}

export function strategyParamsFromOpts(o: {
  type: PacificaStrategyType;
  params: string;
  start?: number;
  end?: number;
  expires?: number;
}): R.PacificaStrategyParams {
  const params = readJsonArg(o.params, 'params');
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new InvalidArgumentError('--params must be a JSON object');
  return { strategyType: o.type, params: params as Record<string, unknown>, scheduledStartAt: o.start, scheduledEndAt: o.end, expiresAt: o.expires };
}

function registerStrategyCommands(cmd: Command): void {
  const strategy = cmd
    .command('strategy')
    .description(`Server-side order strategies: ${STRATEGY_TYPES.join(', ')} (params: docs "Strategy parameters")`);

  const schedule = (c: Command) =>
    c
      .requiredOption('-t, --type <type>', STRATEGY_TYPES.join(' | '), oneOf(STRATEGY_TYPES, 'type'))
      .requiredOption('--params <json>', 'strategy params JSON object (inline, @file or -)')
      .option('--start <time>', 'scheduled start (strategy stays pending until then)', time('start'))
      .option('--end <time>', 'scheduled end (expires then)', time('end'))
      .option('--expires <time>', 'expiry time', time('expires'));

  schedule(writeCommand(strategy, 'create', 'Create an order strategy')).action(
    action(async (o) => {
      const spec = R.createOrderStrategyRequest(strategyParamsFromOpts(o));
      if (!confirmWrite(o, { exchange: ID, action: 'strategy.create', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  schedule(writeCommand(strategy, 'edit <strategyId>', 'Replace a strategy definition (send the full params)'))
    .requiredOption('--revision <n>', 'current revision (expected_revision)', int('revision'))
    .action(
      action(async (strategyId: string, o) => {
        const spec = R.editOrderStrategyRequest({ ...strategyParamsFromOpts(o), strategyId, expectedRevision: o.revision });
        if (!confirmWrite(o, { exchange: ID, action: 'strategy.edit', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(strategy, 'cancel <strategyId>', 'Cancel a strategy and its open orders').action(
    action(async (strategyId: string, o) => {
      const spec = R.cancelOrderStrategyRequest(strategyId);
      if (!confirmWrite(o, { exchange: ID, action: 'strategy.cancel', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  const list = (name: string, desc: string, history: boolean) =>
    accountRead(strategy, name, desc)
      .option('-t, --type <type>', 'filter by strategy type', oneOf(STRATEGY_TYPES, 'type'))
      .option('--limit <n>', '1-500 (default 100)', int('limit'))
      .option('--offset <n>', 'skip n', int('offset'))
      .action(
        action(async (o) => {
          const q = { account: readAccount(o), type: o.type, limit: o.limit, offset: o.offset };
          return rows(history ? await configuredClient().getOrderStrategyHistory(q) : await configuredClient().getOpenOrderStrategies(q), o, 'strategies');
        }),
      );
  list('open', 'Pending / open / paused strategies', false);
  list('history', 'Finished strategies', true);

  accountRead(strategy, 'get <strategyId>', 'One strategy (definition, state, owned orders)').action(
    action(async (id: string, o) => configuredClient().getOrderStrategy(id, readAccount(o))),
  );
  accountRead(strategy, 'timeline <strategyId>', 'Lifecycle, order and trade events of a strategy').action(
    action(async (id: string, o) => configuredClient().getOrderStrategyTimeline(id, readAccount(o))),
  );
}

