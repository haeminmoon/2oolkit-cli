import * as fs from 'fs';
import type { Command } from 'commander';
import { action, oneOf, parseDecimal, parseInteger, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { LighterClient } from '../client';
import {
  buildOcoGroup,
  buildOrderParams,
  buildTpSlGroup,
  describeOrder,
  LIGHTER_ORDER_KINDS,
  LIGHTER_TIFS,
  toScaledInt,
  type LighterMarketMeta,
  type LighterOrderInput,
  type LighterOrderKind,
  type LighterTif,
} from '../orders';
import { LIGHTER_GROUPING_TYPE, type LighterOrderParams, type LighterSignedTx, type LighterTxOptions } from '../types';
import {
  clean,
  confirm,
  expiryFrom,
  orderAttributes,
  parseDuration,
  parseIndex,
  publicClient,
  readClient,
  sendAndWait,
  timeOpt,
  txOptions,
  withOrderAttributes,
  withTxOptions,
} from './shared';

const GROUPING = { oto: LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_THE_OTHER, oco: LIGHTER_GROUPING_TYPE.ONE_CANCELS_THE_OTHER, otoco: LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_A_ONE_CANCELS_THE_OTHER };

/** CLI flags → order input (pure; exported for tests). */
export function orderInputFromFlags(o: {
  side: 'buy' | 'sell';
  type: LighterOrderKind;
  qty: string;
  price?: string;
  triggerPrice?: string;
  tif?: LighterTif;
  reduceOnly?: boolean;
  clientId?: string;
  expiry?: number;
  expireIn?: number;
  slippage?: string;
  round?: boolean;
  refPrice?: string;
}, now = Date.now()): LighterOrderInput {
  return {
    side: o.side,
    type: o.type,
    size: o.qty,
    price: o.price,
    triggerPrice: o.triggerPrice,
    tif: o.tif,
    reduceOnly: o.reduceOnly,
    clientOrderIndex: o.clientId,
    expiry: expiryFrom({ expiry: o.expiry, expireIn: o.expireIn }, now),
    slippage: o.slippage,
    refPrice: o.refPrice,
    rounding: o.round ? 'round' : 'strict',
  };
}

/** Best opposite quote for market entries without an explicit worst price. */
async function refPriceFor(c: LighterClient, market: LighterMarketMeta, side: 'buy' | 'sell'): Promise<string> {
  const best = await c.getBestPrices(market.marketId);
  const ref = side === 'buy' ? best.ask : best.bid;
  if (!ref) throw new ActionableError(`${market.symbol}: the ${side === 'buy' ? 'ask' : 'bid'} side is empty`, 'pass --price (worst acceptable price)');
  return ref;
}

/** Batch file entry → signer callback (exported for tests). */
export interface BatchEntry {
  op: 'create' | 'cancel' | 'modify';
  symbol: string;
  side?: 'buy' | 'sell';
  type?: LighterOrderKind;
  qty?: string;
  price?: string;
  triggerPrice?: string;
  tif?: LighterTif;
  reduceOnly?: boolean;
  clientId?: string;
  expireIn?: string;
  id?: string;
}

export function registerOrder(cmd: Command): void {
  const order = cmd.command('order').description('Place, modify and cancel orders; TP/SL groups, batches, dead man\'s switch; order history');

  // ── create ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'create', 'Place an order: limit | market | stop-loss | stop-loss-limit | take-profit | take-profit-limit | twap')
        .requiredOption('-s, --symbol <symbol>', 'market symbol ("ETH", spot "ETH/USDC") or market id')
        .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
        .option('-t, --type <type>', LIGHTER_ORDER_KINDS.join(' | '), oneOf(LIGHTER_ORDER_KINDS, 'type'), 'limit')
        .requiredOption('-q, --qty <qty>', 'base size ("0" + --reduce-only = whole position, TP/SL only)', (v) => parseDecimal(v, 'qty'))
        .option('-p, --price <price>', 'limit price; worst fill price for market / TP / SL / TWAP', (v) => parseDecimal(v, 'price'))
        .option('--trigger-price <price>', 'trigger (mark price) for stop-loss / take-profit', (v) => parseDecimal(v, 'trigger-price'))
        .option('--tif <tif>', 'gtt | ioc | post-only (limit orders)', oneOf(LIGHTER_TIFS, 'tif'))
        .option('--reduce-only', 'only reduce the position')
        .option('--client-id <n>', 'client order index 1-2^48-1, unique across markets (default: generated)', (v) => parseIndex(v, 'client-id'))
        .option('--expiry <time>', 'order expiry (resting/trigger orders: 5 min-30 days; TWAP: end time ≤ 24 h)', timeOpt)
        .option('--expire-in <dur>', 'expiry relative to now, e.g. 7d, 2h (default 28d; TWAP run time)', (v) => parseDuration(v, 'expire-in'))
        .option('--slippage <pct>', 'worst-price slippage when --price is omitted (market 1%, TP/SL 3%)', (v) => parseDecimal(v, 'slippage'))
        .option('--round', 'round size/price to the market decimals instead of rejecting')
        .option('--no-price-protection', 'skip the server fat-finger check (price_protection=false)'),
    ),
  ).action(
    action(async (opts) => {
      const c = publicClient();
      const market = await c.resolveMarket(opts.symbol);
      const input = orderInputFromFlags(opts);
      if (input.type === 'market' && input.price === undefined) input.refPrice = await refPriceFor(c, market, input.side);
      input.clientOrderIndex ??= c.nextClientOrderIndex();
      const params = buildOrderParams(market, input);
      const txo: LighterTxOptions = { ...orderAttributes(opts), ...txOptions(opts) };
      const note = input.refPrice ? `worst price from best ${input.side === 'buy' ? 'ask' : 'bid'} ${input.refPrice} ± slippage` : undefined;
      if (!confirm(opts, 'order.create', { order: describeOrder(market, params), options: clean({ ...txo, priceProtection: opts.priceProtection }) }, note)) return;
      return sendAndWait(opts, (c) => c.createOrder(params, txo, opts.priceProtection === false ? false : undefined));
    }),
  );

  // ── tpsl (OTO / OTOCO) ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'tpsl', 'Entry order with attached take-profit and/or stop-loss in one transaction (OTOCO / OTO)')
        .requiredOption('-s, --symbol <symbol>', 'market')
        .requiredOption('--side <side>', 'entry side: buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
        .requiredOption('-q, --qty <qty>', 'entry size', (v) => parseDecimal(v, 'qty'))
        .option('-p, --price <price>', 'limit entry price (omit for a market entry)', (v) => parseDecimal(v, 'price'))
        .option('--tp <price>', 'take-profit trigger price', (v) => parseDecimal(v, 'tp'))
        .option('--sl <price>', 'stop-loss trigger price', (v) => parseDecimal(v, 'sl'))
        .option('--tp-limit <price>', 'make the TP a limit order at this price', (v) => parseDecimal(v, 'tp-limit'))
        .option('--sl-limit <price>', 'make the SL a limit order at this price', (v) => parseDecimal(v, 'sl-limit'))
        .option('--slippage <pct>', 'market entry slippage (default 1%)', (v) => parseDecimal(v, 'slippage'))
        .option('--trigger-slippage <pct>', 'TP/SL market fill slippage after trigger (default 3%)', (v) => parseDecimal(v, 'trigger-slippage'))
        .option('--expiry <time>', 'TP/SL expiry (default 28 days)', timeOpt)
        .option('--expire-in <dur>', 'TP/SL expiry relative to now', (v) => parseDuration(v, 'expire-in'))
        .option('--round', 'round to the market decimals instead of rejecting'),
    ),
  ).action(
    action(async (opts) => {
      const c = publicClient();
      const market = await c.resolveMarket(opts.symbol);
      const refPrice = opts.price === undefined ? await refPriceFor(c, market, opts.side) : undefined;
      const group = buildTpSlGroup(market, {
        side: opts.side,
        size: opts.qty,
        price: opts.price,
        refPrice,
        slippage: opts.slippage,
        takeProfit: opts.tp,
        stopLoss: opts.sl,
        takeProfitLimit: opts.tpLimit,
        stopLossLimit: opts.slLimit,
        triggerSlippage: opts.triggerSlippage,
        expiry: expiryFrom(opts),
        clientOrderIndexes: [c.nextClientOrderIndex(), c.nextClientOrderIndex(), c.nextClientOrderIndex()],
        rounding: opts.round ? 'round' : 'strict',
      });
      const txo = { ...orderAttributes(opts), ...txOptions(opts) };
      const preview = { grouping: group.groupingType === 3 ? 'OTOCO' : 'OTO', orders: group.orders.map((o) => describeOrder(market, o)), options: clean(txo) };
      if (!confirm(opts, 'order.tpsl', preview)) return;
      return sendAndWait(opts, (c) => c.createGroupedOrders(group.groupingType, group.orders, txo));
    }),
  );

  // ── oco ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'oco', 'Take-profit + stop-loss on an existing position, one cancels the other (both reduce-only)')
        .requiredOption('-s, --symbol <symbol>', 'market')
        .requiredOption('--side <side>', 'closing side: sell closes a long, buy closes a short', oneOf(['buy', 'sell'] as const, 'side'))
        .requiredOption('-q, --qty <qty>', 'size ("0" = whole position)', (v) => parseDecimal(v, 'qty'))
        .requiredOption('--tp <price>', 'take-profit trigger', (v) => parseDecimal(v, 'tp'))
        .requiredOption('--sl <price>', 'stop-loss trigger', (v) => parseDecimal(v, 'sl'))
        .option('--tp-limit <price>', 'TP limit price', (v) => parseDecimal(v, 'tp-limit'))
        .option('--sl-limit <price>', 'SL limit price', (v) => parseDecimal(v, 'sl-limit'))
        .option('--trigger-slippage <pct>', 'market fill slippage after trigger (default 3%)', (v) => parseDecimal(v, 'trigger-slippage'))
        .option('--expiry <time>', 'expiry (default 28 days)', timeOpt)
        .option('--expire-in <dur>', 'expiry relative to now', (v) => parseDuration(v, 'expire-in'))
        .option('--round', 'round to the market decimals instead of rejecting'),
    ),
  ).action(
    action(async (opts) => {
      const c = publicClient();
      const market = await c.resolveMarket(opts.symbol);
      const group = buildOcoGroup(market, {
        side: opts.side,
        size: opts.qty,
        takeProfit: opts.tp,
        stopLoss: opts.sl,
        takeProfitLimit: opts.tpLimit,
        stopLossLimit: opts.slLimit,
        triggerSlippage: opts.triggerSlippage,
        expiry: expiryFrom(opts),
        clientOrderIndexes: [c.nextClientOrderIndex(), c.nextClientOrderIndex()],
        rounding: opts.round ? 'round' : 'strict',
      });
      const txo = { ...orderAttributes(opts), ...txOptions(opts) };
      if (!confirm(opts, 'order.oco', { grouping: 'OCO', orders: group.orders.map((o) => describeOrder(market, o)), options: clean(txo) })) return;
      return sendAndWait(opts, (c) => c.createGroupedOrders(group.groupingType, group.orders, txo));
    }),
  );

  // ── grouped (raw integers) ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'grouped', 'Raw CreateGroupedOrders with signed integers (escape hatch)')
        .requiredOption('--grouping <g>', 'oto | oco | otoco', oneOf(['oto', 'oco', 'otoco'] as const, 'grouping'))
        .requiredOption(
          '--orders <json>',
          'JSON array of {marketIndex, clientOrderIndex, baseAmount, price, isAsk, type, timeInForce, reduceOnly, triggerPrice, orderExpiry}',
          (v) => parseJson(v, 'orders'),
        ),
    ),
  ).action(
    action(async (opts) => {
      if (!Array.isArray(opts.orders)) throw new ActionableError('--orders must be a JSON array');
      const txo = { ...orderAttributes(opts), ...txOptions(opts) };
      const grouping = GROUPING[opts.grouping as keyof typeof GROUPING];
      if (!confirm(opts, 'order.grouped', { groupingType: grouping, orders: opts.orders, options: clean(txo) })) return;
      return sendAndWait(opts, (c) => c.createGroupedOrders(grouping, opts.orders as LighterOrderParams[], txo));
    }),
  );

  // ── modify ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'modify', 'Modify an order\'s size, price and trigger price')
        .requiredOption('-s, --symbol <symbol>', 'market')
        .requiredOption('--id <index>', 'client order index or order index (order_id)', (v) => parseIndex(v, 'id'))
        .requiredOption('-q, --qty <qty>', 'new size', (v) => parseDecimal(v, 'qty'))
        .requiredOption('-p, --price <price>', 'new price', (v) => parseDecimal(v, 'price'))
        .option('--trigger-price <price>', 'new trigger price (TP/SL)', (v) => parseDecimal(v, 'trigger-price'))
        .option('--order-version <n>', 'reject unless greater than the stored version', (v) => parseIndex(v, 'order-version'))
        .option('--round', 'round to the market decimals instead of rejecting'),
    ),
  ).action(
    action(async (opts) => {
      const market = await publicClient().resolveMarket(opts.symbol);
      const params = buildModifyParams(market, opts);
      const txo = { ...orderAttributes(opts), ...txOptions(opts), orderVersion: opts.orderVersion };
      if (!confirm(opts, 'order.modify', { market: `${market.symbol} (${market.marketId})`, ...params, options: clean(txo) })) return;
      return sendAndWait(opts, (c) => c.modifyOrder(params, txo));
    }),
  );

  // ── cancel ──
  withTxOptions(
    writeCommand(order, 'cancel', 'Cancel one order by client order index or order index')
      .requiredOption('-s, --symbol <symbol>', 'market')
      .requiredOption('--id <index>', 'client order index or order index (order_id; front-end orders only have the latter)', (v) => parseIndex(v, 'id')),
  ).action(
    action(async (opts) => {
      const market = await publicClient().resolveMarket(opts.symbol);
      const params = { marketIndex: market.marketId, index: opts.id };
      if (!confirm(opts, 'order.cancel', { market: `${market.symbol} (${market.marketId})`, ...params, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.cancelOrder(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(order, 'cancel-all', 'Cancel all open orders now (every market, or one with --symbol)').option('-s, --symbol <symbol>', 'only this market'),
  ).action(
    action(async (opts) => {
      const market = opts.symbol ? await publicClient().resolveMarket(opts.symbol) : undefined;
      const req = { market: market ? `${market.symbol} (${market.marketId})` : 'all', timeInForce: 'immediate', options: clean(txOptions(opts)) };
      if (!confirm(opts, 'order.cancel-all', req)) return;
      return sendAndWait(opts, (c) => c.cancelAllOrders({ marketIndex: market?.marketId }, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(order, 'schedule-cancel', 'Dead man\'s switch: cancel all orders at a time 5 min-15 days ahead, or --abort it')
      .option('--in <dur>', 'cancel after this duration, e.g. 10m', (v) => parseDuration(v, 'in'))
      .option('--at <time>', 'cancel at this time', timeOpt)
      .option('--abort', 'abort the scheduled cancel-all'),
  ).action(
    action(async (opts) => {
      const n = [opts.in !== undefined, opts.at !== undefined, !!opts.abort].filter(Boolean).length;
      if (n !== 1) throw new ActionableError('pass exactly one of --in, --at, --abort');
      const at: number | null = opts.abort ? null : opts.at ?? Date.now() + (opts.in as number);
      const req = at === null ? { timeInForce: 'abort' } : { timeInForce: 'scheduled', time: at, at: new Date(at).toISOString() };
      if (!confirm(opts, 'order.schedule-cancel', { ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.scheduleCancelAll(at, txOptions(opts)));
    }),
  );

  // ── batch ──
  withTxOptions(
    withOrderAttributes(
      writeCommand(order, 'batch', 'Send up to 50 create/cancel/modify ops in one sendTxBatch (consecutive nonces; REST safe up to ~15)')
        .option('--orders <json>', 'JSON array of {op: create|cancel|modify, symbol, side, type, qty, price, triggerPrice, tif, reduceOnly, clientId, expireIn, id}', (v) => parseJson(v, 'orders'))
        .option('--file <path>', 'read the JSON array from a file')
        .option('--round', 'round to the market decimals instead of rejecting'),
    ),
  ).action(
    action(async (opts) => {
      const raw = opts.file ? parseJson(fs.readFileSync(opts.file, 'utf-8'), 'file') : opts.orders;
      if (!Array.isArray(raw) || raw.length === 0) throw new ActionableError('pass --orders or --file with a non-empty JSON array');
      const c = publicClient();
      const built = await buildBatch(c, raw as BatchEntry[], !!opts.round);
      // STP / partner attributes apply to the create and modify ops (cancels carry only the nonce options)
      const attrs = orderAttributes(opts);
      if (!confirm(opts, 'order.batch', { count: built.length, ops: built.map((b) => b.preview), options: clean({ ...attrs, ...txOptions(opts) }) })) return;
      return sendAndWait(opts, (s) => {
        const signer = s.requireSigner();
        const orderTxo = s.orderOpts({ ...attrs, ...txOptions(opts) });
        const signers = built.map((b) => (nonce: bigint) => b.sign(signer, { ...(b.orderLike ? orderTxo : txOptions(opts)), nonce }));
        return s.sendBatch(signers, txOptions(opts));
      });
    }),
  );

  // ── reads ──
  readCommand(order, 'open', 'Open orders (auth)')
    .option('-s, --symbol <symbol>', 'one market')
    .option('--type <type>', 'all | perp | spot', oneOf(['all', 'perp', 'spot'] as const, 'type'))
    .option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = readClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return (await c.getActiveOrders({ accountIndex: opts.account, marketId: m?.marketId, marketType: opts.type }) as { orders?: unknown }).orders;
      }),
    );

  readCommand(order, 'history', 'Filled / cancelled orders, newest first (auth)')
    .option('-s, --symbol <symbol>', 'one market')
    .option('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('--start <time>', 'from (inclusive)', timeOpt)
    .option('--end <time>', 'to (inclusive)', timeOpt)
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 50)
    .option('--cursor <cursor>', 'next_cursor from the previous page')
    .option('--type <type>', 'all | perp | spot', oneOf(['all', 'perp', 'spot'] as const, 'type'))
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = readClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return c.getInactiveOrders({
          accountIndex: opts.account,
          marketId: m?.marketId,
          askFilter: opts.side === undefined ? undefined : opts.side === 'sell' ? 1 : 0,
          betweenTimestamps: betweenSeconds(opts.start, opts.end),
          cursor: opts.cursor,
          limit: opts.limit,
          marketType: opts.type,
        });
      }),
    );

  readCommand(order, 'get', 'Orders by client order index (≤ 20, comma separated; auth)')
    .requiredOption('--client-id <ids>', 'client order indexes')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) =>
        (await readClient().getAccountOrders({ accountIndex: opts.account, clientOrderIndexes: String(opts.clientId).split(',').map((s) => parseIndex(s, 'client-id')) }) as { orders?: unknown }).orders,
      ),
    );

  readCommand(order, 'fills', 'Account fills (trades endpoint; public for any account)')
    .option('-s, --symbol <symbol>', 'one market')
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 50)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('--role <role>', 'all | maker | taker', oneOf(['all', 'maker', 'taker'] as const, 'role'))
    .option('--trade-type <t>', 'all | trade | liquidation | deleverage | market-settlement')
    .option('--order-id <id>', 'fills of one order (order index)', (v) => parseIndex(v, 'order-id'))
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return c.getTrades({
          accountIndex: opts.account ?? c.requireAccountIndex(),
          marketId: m?.marketId,
          limit: opts.limit,
          cursor: opts.cursor,
          askFilter: opts.side === undefined ? undefined : opts.side === 'sell' ? 1 : 0,
          role: opts.role,
          type: opts.tradeType,
          orderIndex: opts.orderId,
        });
      }),
    );

  readCommand(order, 'aggregated', 'Fills grouped by order: size, notional, avg price, fees, realized PnL (public)')
    .option('-s, --symbol <symbol>', 'one market')
    .option('--order-id <id>', 'one order', (v) => parseIndex(v, 'order-id'))
    .option('--role <role>', 'maker | taker', oneOf(['maker', 'taker'] as const, 'role'))
    .option('--start <time>', 'last fill ≥ start', timeOpt)
    .option('--end <time>', 'last fill < end', timeOpt)
    .option('--limit <n>', '1-1000', (v) => parseInteger(v, 'limit'), 100)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return c.getAggregatedTrades({
          accountIndex: opts.account,
          marketId: m?.marketId,
          orderIndex: opts.orderId,
          role: opts.role,
          startTimestamp: opts.start,
          endTimestamp: opts.end,
          limit: opts.limit,
          cursor: opts.cursor,
        });
      }),
    );

  readCommand(order, 'order-fills <symbol>', 'Filled orders + deleverage/settlement fills in one market and time range (auth)')
    .requiredOption('--start <time>', 'range start', timeOpt)
    .option('--end <time>', 'range end (default now)', timeOpt)
    .option('--limit <n>', '1-1000', (v) => parseInteger(v, 'limit'), 100)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (symbol: string, opts) => {
        const c = readClient();
        const m = await c.resolveMarket(symbol);
        return c.getAccountOrderFills({
          accountIndex: opts.account,
          marketId: m.marketId,
          betweenTimestamps: betweenSeconds(opts.start, opts.end ?? Date.now()) as string,
          limit: opts.limit,
          cursor: opts.cursor,
        });
      }),
    );
}

/** "startSec-endSec" for between_timestamps (undefined when neither bound is given). */
export function betweenSeconds(startMs?: number, endMs?: number): string | undefined {
  if (startMs === undefined && endMs === undefined) return undefined;
  const s = Math.floor((startMs ?? 0) / 1000);
  const e = Math.floor((endMs ?? Date.now()) / 1000);
  return `${s}-${e}`;
}

export function buildModifyParams(
  market: LighterMarketMeta,
  o: { id: string; qty: string; price: string; triggerPrice?: string; round?: boolean },
) {
  const strict = o.round ? undefined : 'strict';
  return {
    marketIndex: market.marketId,
    index: o.id,
    baseAmount: toScaledInt(o.qty, market.sizeDecimals, strict ?? 'floor', 'size'),
    price: toScaledInt(o.price, market.priceDecimals, strict ?? 'round', 'price'),
    triggerPrice: o.triggerPrice === undefined ? 0n : toScaledInt(o.triggerPrice, market.priceDecimals, strict ?? 'round', 'trigger price'),
  };
}

type BatchOp = {
  preview: Record<string, unknown>;
  /** create / modify: takes STP and partner attributes */
  orderLike: boolean;
  sign: (signer: ReturnType<LighterClient['requireSigner']>, opts: LighterTxOptions & { nonce: bigint }) => LighterSignedTx;
};

export async function buildBatch(c: LighterClient, entries: BatchEntry[], round: boolean, now = Date.now()): Promise<BatchOp[]> {
  if (entries.length > 50) throw new ActionableError('a batch holds at most 50 transactions');
  const out: BatchOp[] = [];
  for (const [i, e] of entries.entries()) {
    if (!e || typeof e !== 'object' || !e.symbol) throw new ActionableError(`batch entry ${i}: symbol is required`);
    const market = await c.resolveMarket(e.symbol);
    if (e.op === 'create') {
      const input = orderInputFromFlags(
        {
          side: e.side as 'buy' | 'sell',
          type: e.type ?? 'limit',
          qty: String(e.qty ?? ''),
          price: e.price,
          triggerPrice: e.triggerPrice,
          tif: e.tif,
          reduceOnly: e.reduceOnly,
          clientId: e.clientId ?? String(c.nextClientOrderIndex()),
          expireIn: e.expireIn ? parseDuration(e.expireIn) : undefined,
          round,
        },
        now,
      );
      if (input.side !== 'buy' && input.side !== 'sell') throw new ActionableError(`batch entry ${i}: side must be buy or sell`);
      if (input.type === 'market' && input.price === undefined) throw new ActionableError(`batch entry ${i}: market orders in a batch need price (worst price)`);
      const params = buildOrderParams(market, input, now);
      out.push({ preview: { op: 'create', ...describeOrder(market, params) }, orderLike: true, sign: (s, o) => s.signCreateOrder(params, o) });
    } else if (e.op === 'cancel') {
      if (!e.id) throw new ActionableError(`batch entry ${i}: cancel needs id`);
      const p = { marketIndex: market.marketId, index: parseIndex(String(e.id), 'id') };
      out.push({ preview: { op: 'cancel', market: market.symbol, index: p.index }, orderLike: false, sign: (s, o) => s.signCancelOrder(p, o) });
    } else if (e.op === 'modify') {
      if (!e.id || !e.qty || !e.price) throw new ActionableError(`batch entry ${i}: modify needs id, qty and price`);
      const p = buildModifyParams(market, { id: parseIndex(String(e.id), 'id'), qty: e.qty, price: e.price, triggerPrice: e.triggerPrice, round });
      out.push({
        preview: { op: 'modify', market: market.symbol, index: p.index, baseAmount: String(p.baseAmount), price: String(p.price), triggerPrice: String(p.triggerPrice) },
        orderLike: true,
        sign: (s, o) => s.signModifyOrder(p, o),
      });
    } else {
      throw new ActionableError(`batch entry ${i}: op must be create, cancel or modify`);
    }
  }
  return out;
}
