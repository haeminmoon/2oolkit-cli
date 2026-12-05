import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import {
  SIDES, SPOT_CANCEL_REPLACE_MODES, SPOT_CANCEL_RESTRICTIONS, SPOT_KLINE_INTERVALS, SPOT_OCO_ABOVE_TYPES, SPOT_OCO_BELOW_TYPES,
  SPOT_ORDER_TYPES, SPOT_PEG_OFFSET_TYPES, SPOT_PEG_PRICE_TYPES, SPOT_RATE_LIMIT_EXCEEDED_MODES, SPOT_RESP_TYPES, SPOT_STP_MODES,
  SPOT_SYMBOL_STATUS, SPOT_TICKER_TYPES, SPOT_TIF, SPOT_WORKING_TYPES,
} from '../constants';
import { BinanceSpotClient, type SpotNewOrderParams, type SpotSorOrderParams } from '../spot';
import { clientOptions, loadCredentials, need, needOne, O, range, read, write, type AuthLevel, type P, type Params } from './shared';

const spot = (level: AuthLevel = 'signed') => new BinanceSpotClient(loadCredentials(level), clientOptions());

const symbolsOpt: P = { f: '--symbols <list>', k: 'list', d: 'comma-separated symbols (sent as a JSON array)' };
const statusOpt: P = { f: '--symbol-status <status>', n: 'symbolStatus', k: 'enum', c: SPOT_SYMBOL_STATUS, d: 'only symbols with this trading status' };
const tickerType: P = { f: '--type <type>', k: 'enum', c: SPOT_TICKER_TYPES, d: 'FULL or MINI response' };
const tz: P = { f: '--time-zone <tz>', n: 'timeZone', d: 'interval time zone, e.g. 8, -1:00, 05:45 (default 0 = UTC)' };
const interval: P = { f: '-i, --interval <interval>', k: 'choice', c: SPOT_KLINE_INTERVALS, def: '1h', d: 'kline interval' };

/** Shared fields of new order / test order / cancel-replace. */
export const SPOT_ORDER_OPTS: P[] = [
  O.symbolReq,
  { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
  { f: '-t, --type <type>', k: 'enum', c: SPOT_ORDER_TYPES, req: true, d: 'order type (lowercase/dashes accepted, e.g. stop-loss-limit)' },
  { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: SPOT_TIF, d: 'time in force' },
  { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'base quantity' },
  { f: '--quote-qty <amount>', n: 'quoteOrderQty', k: 'dec', d: 'MARKET: quote amount to spend/receive' },
  { f: '-p, --price <price>', k: 'dec', d: 'limit price' },
  { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', d: 'stop price (STOP_LOSS*, TAKE_PROFIT*)' },
  { f: '--trailing-delta <bips>', n: 'trailingDelta', k: 'int', d: 'trailing stop delta in BIPS' },
  { f: '--client-id <id>', n: 'newClientOrderId', d: 'client order id' },
  { f: '--iceberg-qty <qty>', n: 'icebergQty', k: 'dec', d: 'iceberg visible quantity' },
  { f: '--strategy-id <id>', n: 'strategyId', k: 'int', d: 'strategy id label' },
  { f: '--strategy-type <n>', n: 'strategyType', k: 'int', d: 'strategy type label (>= 1000000)' },
  { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: SPOT_RESP_TYPES, d: 'response detail' },
  { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: SPOT_STP_MODES, d: 'self-trade prevention mode' },
  { f: '--peg-price-type <type>', n: 'pegPriceType', k: 'enum', c: SPOT_PEG_PRICE_TYPES, d: 'pegged order type' },
  { f: '--peg-offset-value <n>', n: 'pegOffsetValue', k: 'int', d: 'peg price level offset (max 100)' },
  { f: '--peg-offset-type <type>', n: 'pegOffsetType', k: 'enum', c: SPOT_PEG_OFFSET_TYPES, d: 'peg offset type' },
  { f: '--quote-notional-limit <amount>', n: 'quoteNotionalLimit', k: 'dec', d: 'BUY only: max quote notional to consume' },
  O.recv,
];

/** Mandatory params by order type (REST "New order" table). Exported for tests. */
export function checkSpotOrder(p: Params): void {
  const type = p.type as string;
  const pegged = p.pegPriceType !== undefined;
  const trigger = () => needOne(p, 'stopPrice', 'trailingDelta');
  switch (type) {
    case 'LIMIT':
      need(p, 'timeInForce', 'quantity');
      if (!pegged) need(p, 'price');
      break;
    case 'MARKET':
      needOne(p, 'quantity', 'quoteOrderQty');
      break;
    case 'STOP_LOSS':
    case 'TAKE_PROFIT':
      need(p, 'quantity');
      trigger();
      break;
    case 'STOP_LOSS_LIMIT':
    case 'TAKE_PROFIT_LIMIT':
      need(p, 'timeInForce', 'quantity');
      if (!pegged) need(p, 'price');
      trigger();
      break;
    case 'LIMIT_MAKER':
      need(p, 'quantity');
      if (!pegged) need(p, 'price');
      break;
  }
}

/** Leg option specs for order lists: `--above-price` → `abovePrice`, `--pending-above-trigger-price` → `pendingAboveStopPrice`, … */
export function legOpts(prefix: string, flagPrefix: string, fields: string[], typeChoices?: readonly string[], required: string[] = []): P[] {
  const all: Record<string, Omit<P, 'f' | 'n'> & { flag: string }> = {
    Type: { flag: 'type <type>', k: 'enum', c: typeChoices ?? SPOT_ORDER_TYPES, d: 'order type' },
    Side: { flag: 'side <side>', k: 'enum', c: SIDES, d: 'buy | sell' },
    Price: { flag: 'price <price>', k: 'dec', d: 'limit price' },
    StopPrice: { flag: 'trigger-price <price>', k: 'dec', d: 'stop price' },
    TrailingDelta: { flag: 'trailing-delta <bips>', k: 'int', d: 'trailing delta (BIPS)' },
    Quantity: { flag: 'qty <qty>', k: 'dec', d: 'quantity' },
    TimeInForce: { flag: 'tif <tif>', k: 'enum', c: SPOT_TIF, d: 'time in force' },
    ClientOrderId: { flag: 'client-id <id>', d: 'client order id' },
    IcebergQty: { flag: 'iceberg-qty <qty>', k: 'dec', d: 'iceberg quantity' },
    StrategyId: { flag: 'strategy-id <id>', k: 'int', d: 'strategy id' },
    StrategyType: { flag: 'strategy-type <n>', k: 'int', d: 'strategy type (>= 1000000)' },
    PegPriceType: { flag: 'peg-price-type <type>', k: 'enum', c: SPOT_PEG_PRICE_TYPES, d: 'peg price type' },
    PegOffsetType: { flag: 'peg-offset-type <type>', k: 'enum', c: SPOT_PEG_OFFSET_TYPES, d: 'peg offset type' },
    PegOffsetValue: { flag: 'peg-offset-value <n>', k: 'int', d: 'peg offset value' },
    QuoteNotionalLimit: { flag: 'quote-notional-limit <amount>', k: 'dec', d: 'BUY only: quote notional limit' },
  };
  return fields.map((field) => {
    const { flag, ...rest } = all[field];
    return { ...rest, f: `--${flagPrefix}-${flag}`, n: `${prefix}${field}`, d: `${flagPrefix} leg: ${rest.d}`, req: required.includes(field) };
  });
}

const LEG_ALL = ['Type', 'Price', 'StopPrice', 'TrailingDelta', 'TimeInForce', 'ClientOrderId', 'IcebergQty', 'StrategyId', 'StrategyType', 'PegPriceType', 'PegOffsetType', 'PegOffsetValue', 'QuoteNotionalLimit'];
const WORKING = ['Type', 'Side', 'Price', 'Quantity', 'TimeInForce', 'ClientOrderId', 'IcebergQty', 'StrategyId', 'StrategyType', 'PegPriceType', 'PegOffsetType', 'PegOffsetValue', 'QuoteNotionalLimit'];
const PENDING_SINGLE = ['Type', 'Side', 'Price', 'StopPrice', 'TrailingDelta', 'Quantity', 'TimeInForce', 'ClientOrderId', 'IcebergQty', 'StrategyId', 'StrategyType', 'PegPriceType', 'PegOffsetType', 'PegOffsetValue', 'QuoteNotionalLimit'];

const listCommon: P[] = [
  O.symbolReq,
  { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'client id for the whole order list' },
  { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: SPOT_RESP_TYPES, d: 'response detail' },
  { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: SPOT_STP_MODES, d: 'self-trade prevention mode' },
  O.recv,
];

export function registerSpotCommands(root: Command): void {
  const g = root.command('spot').description('Spot: market data, account, orders, order lists (OCO/OTO/OTOCO/OPO/OPOCO), SOR');

  // ── market ──
  const market = g.command('market').description('Spot market data (public)');
  read(market, { name: 'ping', desc: 'Test connectivity (GET /api/v3/ping)', run: () => spot('none').ping() });
  read(market, { name: 'time', desc: 'Server time (GET /api/v3/time)', run: () => spot('none').time() });
  read(market, {
    name: 'exchange-info',
    desc: 'Trading rules and symbol info (GET /api/v3/exchangeInfo)',
    opts: [O.symbol, symbolsOpt, { f: '--permissions <list>', k: 'list', d: 'e.g. SPOT or MARGIN,LEVERAGED' }, { f: '--show-permission-sets <bool>', n: 'showPermissionSets', k: 'bool', d: 'populate permissionSets (default true)' }, statusOpt],
    run: (p) => spot('none').exchangeInfo(p as never),
  });
  read(market, { name: 'execution-rules', desc: 'Price range execution rules (GET /api/v3/executionRules)', opts: [O.symbol, symbolsOpt, statusOpt], run: (p) => spot('none').executionRules(p as never) });
  read(market, {
    name: 'depth <symbol>',
    desc: 'Order book (GET /api/v3/depth)',
    pos: ['symbol'],
    opts: [{ f: '--limit <n>', k: 'int', d: 'levels, default 100, max 7500 (weight 5–500)' }, statusOpt],
    run: (p) => spot('none').depth(p as never),
  });
  read(market, { name: 'trades <symbol>', desc: 'Recent trades (GET /api/v3/trades)', pos: ['symbol'], opts: [O.limit], run: (p) => spot('none').trades(p as never) });
  read(market, { name: 'historical-trades <symbol>', desc: 'Older trades (GET /api/v3/historicalTrades)', pos: ['symbol'], opts: [O.limit, O.fromId], run: (p) => spot('none').historicalTrades(p as never) });
  read(market, {
    name: 'block-trades <symbol>',
    desc: 'Historical block trades (GET /api/v3/historicalBlockTrades)',
    pos: ['symbol'],
    opts: [{ ...O.fromId, req: true }, O.limit],
    run: (p) => spot('none').historicalBlockTrades(p as never),
  });
  read(market, { name: 'agg-trades <symbol>', desc: 'Aggregate trades (GET /api/v3/aggTrades)', pos: ['symbol'], opts: [O.fromId, ...range()], run: (p) => spot('none').aggTrades(p as never) });
  read(market, { name: 'klines <symbol>', desc: 'Klines (GET /api/v3/klines)', pos: ['symbol'], opts: [interval, ...range(), tz], run: (p) => spot('none').klines(p as never) });
  read(market, { name: 'ui-klines <symbol>', desc: 'Klines optimised for charts (GET /api/v3/uiKlines)', pos: ['symbol'], opts: [interval, ...range(), tz], run: (p) => spot('none').uiKlines(p as never) });
  read(market, { name: 'avg-price <symbol>', desc: 'Current average price (GET /api/v3/avgPrice)', pos: ['symbol'], run: (p) => spot('none').avgPrice(p as never) });
  read(market, { name: 'ticker-24h', desc: '24h statistics (GET /api/v3/ticker/24hr); no symbol = all (weight 80)', opts: [O.symbol, symbolsOpt, tickerType, statusOpt], run: (p) => spot('none').ticker24hr(p as never) });
  read(market, {
    name: 'trading-day',
    desc: 'Trading day ticker (GET /api/v3/ticker/tradingDay)',
    opts: [O.symbol, symbolsOpt, tz, tickerType, statusOpt],
    check: (p) => needOne(p, 'symbol', 'symbols'),
    run: (p) => spot('none').tickerTradingDay(p as never),
  });
  read(market, { name: 'price', desc: 'Latest price (GET /api/v3/ticker/price); no symbol = all', opts: [O.symbol, symbolsOpt, statusOpt], run: (p) => spot('none').tickerPrice(p as never) });
  read(market, { name: 'book-ticker', desc: 'Best bid/ask (GET /api/v3/ticker/bookTicker); no symbol = all', opts: [O.symbol, symbolsOpt, statusOpt], run: (p) => spot('none').tickerBookTicker(p as never) });
  read(market, {
    name: 'ticker',
    desc: 'Rolling window statistics (GET /api/v3/ticker)',
    opts: [O.symbol, symbolsOpt, { f: '--window <size>', n: 'windowSize', d: '1m…59m, 1h…23h, 1d…7d (default 1d)' }, tickerType, statusOpt],
    check: (p) => needOne(p, 'symbol', 'symbols'),
    run: (p) => spot('none').ticker(p as never),
  });
  read(market, { name: 'reference-price <symbol>', desc: 'Reference price (GET /api/v3/referencePrice)', pos: ['symbol'], run: (p) => spot('none').referencePrice(p as never) });
  read(market, {
    name: 'reference-price-calc <symbol>',
    desc: 'Reference price calculation (GET /api/v3/referencePrice/calculation)',
    pos: ['symbol'],
    opts: [statusOpt],
    run: (p) => spot('none').referencePriceCalculation(p as never),
  });

  // ── account ──
  const account = g.command('account').description('Spot account (signed)');
  read(account, { name: 'info', desc: 'Balances, permissions, commissions (GET /api/v3/account)', opts: [{ f: '--omit-zero', n: 'omitZeroBalances', k: 'flag', d: 'only non-zero balances' }, O.recv], run: (p) => spot().account(p as never) });
  read(account, { name: 'commission <symbol>', desc: 'Commission rates (GET /api/v3/account/commission)', pos: ['symbol'], opts: [O.recv], run: (p) => spot().commission(p as never) });
  read(account, { name: 'rate-limit', desc: 'Unfilled order count (GET /api/v3/rateLimit/order)', opts: [O.recv], run: (p) => spot().rateLimitOrder(p) });
  read(account, { name: 'trades', desc: 'Account trade list (GET /api/v3/myTrades)', opts: [O.symbolReq, O.orderId, O.fromId, ...range(), O.recv], run: (p) => spot().myTrades(p as never) });
  read(account, {
    name: 'prevented-matches',
    desc: 'Orders expired by STP (GET /api/v3/myPreventedMatches)',
    opts: [O.symbolReq, { f: '--prevented-match-id <id>', n: 'preventedMatchId', k: 'int', d: 'prevented match id' }, O.orderId, { f: '--from-prevented-match-id <id>', n: 'fromPreventedMatchId', k: 'int', d: 'start id' }, O.limit, O.recv],
    check: (p) => needOne(p, 'preventedMatchId', 'orderId', 'fromPreventedMatchId'),
    run: (p) => spot().myPreventedMatches(p as never),
  });
  read(account, {
    name: 'allocations',
    desc: 'SOR allocations (GET /api/v3/myAllocations)',
    opts: [O.symbolReq, O.start, O.end, { f: '--from-allocation-id <id>', n: 'fromAllocationId', k: 'int', d: 'start id' }, O.limit, O.orderId, O.recv],
    run: (p) => spot().myAllocations(p as never),
  });
  read(account, { name: 'filters <symbol>', desc: 'Filters relevant to the account (GET /api/v3/myFilters)', pos: ['symbol'], opts: [O.recv], run: (p) => spot().myFilters(p as never) });

  // ── order ──
  const order = g.command('order').description('Spot orders (signed)');
  write(order, {
    name: 'create',
    desc: 'Place an order (POST /api/v3/order; --test → /api/v3/order/test)',
    opts: [...SPOT_ORDER_OPTS, { f: '--test', k: 'flag', n: '_test', d: 'validate only (POST /api/v3/order/test)' }, { f: '--compute-commission', n: 'computeCommissionRates', k: 'flag', d: 'with --test: return commission rates' }],
    check: (p) => {
      checkSpotOrder(p);
      if (p.computeCommissionRates && !p._test) throw new ActionableError('--compute-commission requires --test');
    },
    endpoint: (p) => (p._test ? 'POST /api/v3/order/test' : 'POST /api/v3/order'),
    action: 'spot.order.create',
    run: (p) => {
      const { _test, ...params } = p;
      return _test ? spot().testNewOrder(params as never) : spot().newOrder(params as unknown as SpotNewOrderParams);
    },
  });
  write(order, {
    name: 'cancel',
    desc: 'Cancel an order (DELETE /api/v3/order)',
    opts: [O.symbolReq, O.orderId, O.origClientId, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'id for this cancel' }, { f: '--cancel-restrictions <r>', n: 'cancelRestrictions', k: 'enum', c: SPOT_CANCEL_RESTRICTIONS, d: 'only cancel in this status' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    endpoint: 'DELETE /api/v3/order',
    action: 'spot.order.cancel',
    run: (p) => spot().cancelOrder(p as never),
  });
  write(order, {
    name: 'cancel-all',
    desc: 'Cancel all open orders on a symbol (DELETE /api/v3/openOrders)',
    opts: [O.symbolReq, O.recv],
    endpoint: 'DELETE /api/v3/openOrders',
    action: 'spot.order.cancelAll',
    run: (p) => spot().cancelAllOpenOrders(p as never),
  });
  write(order, {
    name: 'cancel-replace',
    desc: 'Cancel an order and place a new one (POST /api/v3/order/cancelReplace)',
    opts: [
      ...SPOT_ORDER_OPTS,
      { f: '--mode <mode>', n: 'cancelReplaceMode', k: 'enum', c: SPOT_CANCEL_REPLACE_MODES, req: true, d: 'behaviour when the cancel fails' },
      { f: '--cancel-order-id <id>', n: 'cancelOrderId', k: 'int', d: 'order id to cancel' },
      { f: '--cancel-client-id <id>', n: 'cancelOrigClientOrderId', d: 'client id of the order to cancel' },
      { f: '--cancel-new-client-id <id>', n: 'cancelNewClientOrderId', d: 'id for the cancel' },
      { f: '--cancel-restrictions <r>', n: 'cancelRestrictions', k: 'enum', c: SPOT_CANCEL_RESTRICTIONS, d: 'only cancel in this status' },
      { f: '--rate-limit-mode <mode>', n: 'orderRateLimitExceededMode', k: 'enum', c: SPOT_RATE_LIMIT_EXCEEDED_MODES, d: 'when the unfilled order count is exceeded' },
    ],
    check: (p) => {
      needOne(p, 'cancelOrderId', 'cancelOrigClientOrderId');
      checkSpotOrder(p);
    },
    endpoint: 'POST /api/v3/order/cancelReplace',
    action: 'spot.order.cancelReplace',
    run: (p) => spot().cancelReplace(p as never),
  });
  write(order, {
    name: 'amend',
    desc: 'Reduce quantity keeping priority (PUT /api/v3/order/amend/keepPriority)',
    opts: [O.symbolReq, O.orderId, O.origClientId, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'client id after amend' }, { f: '-q, --qty <qty>', n: 'newQty', k: 'dec', req: true, d: 'new quantity (> 0, < current)' }, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    endpoint: 'PUT /api/v3/order/amend/keepPriority',
    action: 'spot.order.amend',
    run: (p) => spot().amendKeepPriority(p as never),
  });
  write(order, {
    name: 'sor',
    desc: 'Place an order using Smart Order Routing (POST /api/v3/sor/order; --test → /api/v3/sor/order/test)',
    opts: [
      O.symbolReq,
      { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
      { f: '-t, --type <type>', k: 'enum', c: ['LIMIT', 'MARKET'], req: true, d: 'order type' },
      { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: SPOT_TIF, d: 'time in force' },
      { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'quantity' },
      { f: '-p, --price <price>', k: 'dec', d: 'limit price' },
      { f: '--client-id <id>', n: 'newClientOrderId', d: 'client order id' },
      { f: '--strategy-id <id>', n: 'strategyId', k: 'int', d: 'strategy id' },
      { f: '--strategy-type <n>', n: 'strategyType', k: 'int', d: 'strategy type' },
      { f: '--iceberg-qty <qty>', n: 'icebergQty', k: 'dec', d: 'iceberg quantity' },
      { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: SPOT_RESP_TYPES, d: 'response detail' },
      { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: SPOT_STP_MODES, d: 'self-trade prevention' },
      { f: '--test', k: 'flag', n: '_test', d: 'validate only' },
      { f: '--compute-commission', n: 'computeCommissionRates', k: 'flag', d: 'with --test: return commission rates' },
      O.recv,
    ],
    check: (p) => {
      if (p.type === 'LIMIT') need(p, 'timeInForce', 'price');
    },
    endpoint: (p) => (p._test ? 'POST /api/v3/sor/order/test' : 'POST /api/v3/sor/order'),
    action: 'spot.order.sor',
    run: (p) => {
      const { _test, ...params } = p;
      return _test ? spot().testNewSorOrder(params as never) : spot().newSorOrder(params as unknown as SpotSorOrderParams);
    },
  });
  read(order, { name: 'get', desc: 'Query an order (GET /api/v3/order)', opts: [O.symbolReq, O.orderId, O.origClientId, O.recv], check: (p) => needOne(p, 'orderId', 'origClientOrderId'), run: (p) => spot().getOrder(p as never) });
  read(order, { name: 'open', desc: 'Open orders (GET /api/v3/openOrders); no symbol = all (weight 80)', opts: [O.symbol, O.recv], run: (p) => spot().openOrders(p) });
  read(order, { name: 'all', desc: 'All orders (GET /api/v3/allOrders)', opts: [O.symbolReq, O.orderId, ...range(), O.recv], run: (p) => spot().allOrders(p as never) });
  read(order, {
    name: 'amendments',
    desc: 'Amendment history of an order (GET /api/v3/order/amendments)',
    opts: [O.symbolReq, { ...O.orderId, req: true }, { f: '--from-execution-id <id>', n: 'fromExecutionId', k: 'int', d: 'start execution id' }, O.limit, O.recv],
    run: (p) => spot().orderAmendments(p as never),
  });

  // ── orderlist ──
  const ol = g.command('orderlist').description('Order lists: OCO, OTO, OTOCO, OPO, OPOCO (signed)');
  write(ol, {
    name: 'oco',
    desc: 'New OCO (POST /api/v3/orderList/oco)',
    opts: [
      ...listCommon,
      { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
      { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'quantity of both legs' },
      ...legOpts('above', 'above', LEG_ALL, SPOT_OCO_ABOVE_TYPES, ['Type']),
      ...legOpts('below', 'below', LEG_ALL, SPOT_OCO_BELOW_TYPES, ['Type']),
    ],
    endpoint: 'POST /api/v3/orderList/oco',
    action: 'spot.orderlist.oco',
    run: (p) => spot().orderListOco(p as never),
  });
  write(ol, {
    name: 'oto',
    desc: 'New OTO: working order triggers a pending order (POST /api/v3/orderList/oto)',
    opts: [...listCommon, ...legOpts('working', 'working', WORKING, SPOT_WORKING_TYPES, ['Type', 'Side', 'Price', 'Quantity']), ...legOpts('pending', 'pending', PENDING_SINGLE, SPOT_ORDER_TYPES, ['Type', 'Side', 'Quantity'])],
    endpoint: 'POST /api/v3/orderList/oto',
    action: 'spot.orderlist.oto',
    run: (p) => spot().orderListOto(p as never),
  });
  // OTOCO documents pendingAbove/BelowQuoteNotionalLimit; OPOCO does not (rest-api.md "New Order List - OPOCO").
  const pendingPair = (otoco: boolean): P[] => {
    const legs = otoco ? LEG_ALL : LEG_ALL.filter((f) => f !== 'QuoteNotionalLimit');
    return [
      { f: '--pending-side <side>', n: 'pendingSide', k: 'enum', c: SIDES, req: true, d: 'pending legs side' },
      ...(otoco ? [{ f: '--pending-qty <qty>', n: 'pendingQuantity', k: 'dec', req: true, d: 'pending legs quantity' } as P] : []),
      ...legOpts('pendingAbove', 'pending-above', legs, SPOT_OCO_ABOVE_TYPES, ['Type']),
      ...legOpts('pendingBelow', 'pending-below', legs, SPOT_OCO_BELOW_TYPES),
    ];
  };
  write(ol, {
    name: 'otoco',
    desc: 'New OTOCO: working order triggers an OCO (POST /api/v3/orderList/otoco)',
    opts: [...listCommon, ...legOpts('working', 'working', WORKING, SPOT_WORKING_TYPES, ['Type', 'Side', 'Price', 'Quantity']), ...pendingPair(true)],
    endpoint: 'POST /api/v3/orderList/otoco',
    action: 'spot.orderlist.otoco',
    run: (p) => spot().orderListOtoco(p as never),
  });
  write(ol, {
    name: 'opo',
    desc: 'New OPO: pending quantity follows the working fill (POST /api/v3/orderList/opo)',
    opts: [...listCommon, ...legOpts('working', 'working', WORKING, SPOT_WORKING_TYPES, ['Type', 'Side', 'Price', 'Quantity']), ...legOpts('pending', 'pending', PENDING_SINGLE.filter((f) => f !== 'Quantity' && f !== 'QuoteNotionalLimit'), SPOT_ORDER_TYPES, ['Type', 'Side'])],
    endpoint: 'POST /api/v3/orderList/opo',
    action: 'spot.orderlist.opo',
    run: (p) => spot().orderListOpo(p as never),
  });
  write(ol, {
    name: 'opoco',
    desc: 'New OPOCO: working order + OCO sized by the fill (POST /api/v3/orderList/opoco)',
    opts: [...listCommon, ...legOpts('working', 'working', WORKING, SPOT_WORKING_TYPES, ['Type', 'Side', 'Price', 'Quantity']), ...pendingPair(false)],
    endpoint: 'POST /api/v3/orderList/opoco',
    action: 'spot.orderlist.opoco',
    run: (p) => spot().orderListOpoco(p as never),
  });
  write(ol, {
    name: 'oco-legacy',
    desc: 'New OCO, deprecated endpoint — prefer `orderlist oco` (POST /api/v3/order/oco)',
    opts: [
      O.symbolReq,
      { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'client id for the whole order list' },
      { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
      { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'quantity of both legs' },
      { f: '--limit-client-id <id>', n: 'limitClientOrderId', d: 'limit leg client order id' },
      { f: '-p, --price <price>', k: 'dec', req: true, d: 'limit leg price' },
      { f: '--limit-iceberg-qty <qty>', n: 'limitIcebergQty', k: 'dec', d: 'limit leg iceberg quantity' },
      { f: '--limit-strategy-id <id>', n: 'limitStrategyId', k: 'int', d: 'limit leg strategy id' },
      { f: '--limit-strategy-type <n>', n: 'limitStrategyType', k: 'int', d: 'limit leg strategy type (>= 1000000)' },
      { f: '--stop-client-id <id>', n: 'stopClientOrderId', d: 'stop leg client order id' },
      { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', req: true, d: 'stop leg trigger price' },
      { f: '--trailing-delta <bips>', n: 'trailingDelta', k: 'int', d: 'trailing delta (BIPS)' },
      { f: '--stop-limit-price <price>', n: 'stopLimitPrice', k: 'dec', d: 'stop leg limit price (STOP_LOSS_LIMIT)' },
      { f: '--stop-iceberg-qty <qty>', n: 'stopIcebergQty', k: 'dec', d: 'stop leg iceberg quantity' },
      { f: '--stop-limit-tif <tif>', n: 'stopLimitTimeInForce', k: 'enum', c: SPOT_TIF, d: 'stop leg time in force (with --stop-limit-price)' },
      { f: '--stop-strategy-id <id>', n: 'stopStrategyId', k: 'int', d: 'stop leg strategy id' },
      { f: '--stop-strategy-type <n>', n: 'stopStrategyType', k: 'int', d: 'stop leg strategy type (>= 1000000)' },
      { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: SPOT_RESP_TYPES, d: 'response detail' },
      { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: SPOT_STP_MODES, d: 'self-trade prevention mode' },
      O.recv,
    ],
    check: (p) => {
      if (p.stopLimitPrice !== undefined) need(p, 'stopLimitTimeInForce');
    },
    endpoint: 'POST /api/v3/order/oco',
    action: 'spot.orderlist.ocoLegacy',
    run: (p) => spot().newOcoLegacy(p as never),
  });
  write(ol, {
    name: 'cancel',
    desc: 'Cancel an order list (DELETE /api/v3/orderList)',
    opts: [O.symbolReq, { f: '--list-id <id>', n: 'orderListId', k: 'int', d: 'order list id' }, { f: '--list-client-id <id>', n: 'listClientOrderId', d: 'list client id' }, { f: '--new-client-id <id>', n: 'newClientOrderId', d: 'id for the cancel' }, O.recv],
    check: (p) => needOne(p, 'orderListId', 'listClientOrderId'),
    endpoint: 'DELETE /api/v3/orderList',
    action: 'spot.orderlist.cancel',
    run: (p) => spot().cancelOrderList(p as never),
  });
  read(ol, {
    name: 'get',
    desc: 'Query an order list (GET /api/v3/orderList)',
    opts: [{ f: '--list-id <id>', n: 'orderListId', k: 'int', d: 'order list id' }, { f: '--list-client-id <id>', n: 'origClientOrderId', d: 'list client id' }, O.recv],
    check: (p) => needOne(p, 'orderListId', 'origClientOrderId'),
    run: (p) => spot().getOrderList(p as never),
  });
  read(ol, { name: 'all', desc: 'All order lists (GET /api/v3/allOrderList)', opts: [O.fromId, ...range(), O.recv], run: (p) => spot().allOrderLists(p as never) });
  read(ol, { name: 'open', desc: 'Open order lists (GET /api/v3/openOrderList)', opts: [O.recv], run: (p) => spot().openOrderLists(p) });
}
