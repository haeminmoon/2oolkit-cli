import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  batchModifyAction,
  cancelAction,
  cancelByCloidAction,
  modifyAction,
  modifyIssue,
  noopAction,
  scheduleCancelAction,
  trailingStopAction,
} from '../actions';
import type { HyperliquidClient } from '../client';
import { isCloid } from '../signing';
import type { AssetInfo, OrderSpec } from '../types';
import { buildOrderRequest, buildOrderSpec, CLI_TIFS, needsMid, ORDER_TYPES, priorityGrouping, type CliOrderFlags } from './order-builder';
import {
  actionOptions,
  sendOrder,
  ID,
  integer,
  positiveDecimal,
  preview,
  publicClient,
  readUser,
  sendL1,
  side,
  slippage,
  time,
  tradeClient,
  withUser,
  withVault,
} from './shared';

/** Common order flags shared by create / modify. */
function withOrderFlags(cmd: Command, requireAll = true): Command {
  const o = requireAll ? cmd.requiredOption.bind(cmd) : cmd.option.bind(cmd);
  o('-s, --symbol <coin>', 'coin: BTC, xyz:CL, PURR/USDC, @107, #10');
  o('--side <side>', 'buy | sell', side);
  o('-q, --qty <size>', 'size in base units', positiveDecimal('qty'));
  return cmd
    .option('-t, --type <type>', ORDER_TYPES.join(' | '), oneOf(ORDER_TYPES, 'type'), 'limit')
    .option('-p, --price <price>', 'limit price (market: worst price override)', positiveDecimal('price'))
    .option('--trigger-price <price>', 'trigger price for stop/take-profit types', positiveDecimal('trigger-price'))
    .option('--tif <tif>', 'gtc | alo (post-only) | ioc — limit orders', oneOf(CLI_TIFS, 'tif'))
    .option('--reduce-only', 'only reduce a position')
    .option('--client-id <cloid>', 'client order id: 0x + 32 hex chars')
    .option('--slippage <ratio>', 'market / trigger-market slippage (default 0.05)', slippage)
    .option('--round', 'round price/size to the tick/lot size instead of rejecting');
}

function validateCloid(v?: string): string | undefined {
  if (v !== undefined && !isCloid(v)) throw new ActionableError(`--client-id must be 0x + 32 hex chars, got "${v}"`);
  return v;
}

async function midIfNeeded(client: HyperliquidClient, f: Pick<CliOrderFlags, 'type' | 'price'>, info: AssetInfo) {
  return needsMid(f) ? client.midPrice(info) : undefined;
}

/** JSON order items for batch commands: {symbol, side, qty, type?, price?, triggerPrice?, tif?, reduceOnly?, clientId?, slippage?}. */
export async function resolveOrderItems(client: HyperliquidClient, items: unknown, round?: boolean): Promise<OrderSpec[]> {
  if (!Array.isArray(items) || items.length === 0) throw new ActionableError('expected a non-empty JSON array of orders');
  const mids = new Map<string, Record<string, string>>();
  const out: OrderSpec[] = [];
  for (const raw of items) {
    const it = raw as Record<string, unknown>;
    const symbol = String(it.symbol ?? it.coin ?? '');
    if (!symbol) throw new ActionableError('each order needs "symbol"');
    const info = await client.resolveAsset(symbol);
    const f: CliOrderFlags = {
      side: String(it.side) as 'buy' | 'sell',
      type: (it.type ?? 'limit') as CliOrderFlags['type'],
      qty: String(it.qty ?? it.size ?? ''),
      price: it.price !== undefined ? String(it.price) : undefined,
      triggerPrice: it.triggerPrice !== undefined ? String(it.triggerPrice) : undefined,
      tif: it.tif as CliOrderFlags['tif'],
      reduceOnly: Boolean(it.reduceOnly),
      clientId: validateCloid(it.clientId as string | undefined),
      slippage: it.slippage !== undefined ? String(it.slippage) : undefined,
      round,
    };
    if (f.side !== 'buy' && f.side !== 'sell') throw new ActionableError(`order ${symbol}: side must be buy or sell`);
    if (!f.qty) throw new ActionableError(`order ${symbol}: qty is required`);
    let mid: string | undefined;
    if (needsMid(f)) {
      if (!mids.has(info.dex)) mids.set(info.dex, await client.allMids(info.dex));
      mid = mids.get(info.dex)![info.coin];
      if (!mid) throw new ActionableError(`no mid price for ${info.coin}; pass "price"`);
    }
    out.push(buildOrderSpec(f, info, mid));
  }
  return out;
}

export function registerOrderCommands(cmd: Command): void {
  const order = cmd.command('order').description('Place, modify, cancel and query orders (perps, spot, HIP-3, outcomes)');

  // ── create ──
  withVault(
    withOrderFlags(writeCommand(order, 'create', 'Place an order, optionally with TP/SL (bracket)'))
      .option('--tp <price>', 'attach a take-profit trigger (grouping normalTpsl)', positiveDecimal('tp'))
      .option('--sl <price>', 'attach a stop-loss trigger (grouping normalTpsl)', positiveDecimal('sl'))
      .option('--tp-limit <price>', 'limit price for the TP child (default market trigger)', positiveDecimal('tp-limit'))
      .option('--sl-limit <price>', 'limit price for the SL child (default market trigger)', positiveDecimal('sl-limit'))
      .option('--grouping <grouping>', 'na | normalTpsl | positionTpsl', oneOf(['na', 'normalTpsl', 'positionTpsl'] as const, 'grouping'))
      .option('--priority <p>', 'order priority fee rate p/1e8 (IOC or ALO only, grouping {p})', integer('priority'))
      .option('--no-builder', 'do not attach the builder fee to this order'),
  ).action(
    action(async (opts) => {
      validateCloid(opts.clientId);
      const client = publicClient();
      const info = await client.resolveAsset(opts.symbol);
      const mid = await midIfNeeded(client, opts, info);
      const { orders, grouping } = buildOrderRequest(opts, info, mid);
      return sendOrder(opts, orders, grouping, actionOptions(opts));
    }),
  );

  // ── batch ──
  withVault(
    writeCommand(order, 'batch', 'Place several orders in one action')
      .requiredOption('--orders <json>', 'JSON array: [{"symbol":"BTC","side":"buy","qty":"0.001","type":"limit","price":"60000","tif":"alo"}, …]', (v) =>
        parseJson(v, 'orders'),
      )
      .option('--grouping <grouping>', 'na | normalTpsl | positionTpsl', oneOf(['na', 'normalTpsl', 'positionTpsl'] as const, 'grouping'), 'na')
      .option('--priority <p>', 'order priority fee rate p/1e8 (all IOC or all non-reduce-only ALO; grouping {p})', integer('priority'))
      .option('--round', 'round prices/sizes to tick/lot size')
      .option('--no-builder', 'do not attach the builder fee'),
  ).action(
    action(async (opts) => {
      const orders = await resolveOrderItems(publicClient(), opts.orders, opts.round);
      if (opts.priority !== undefined && opts.grouping !== 'na') throw new ActionableError('--priority cannot be combined with TP/SL grouping');
      const grouping = opts.priority !== undefined ? priorityGrouping(orders, opts.priority) : opts.grouping;
      return sendOrder(opts, orders, grouping, actionOptions(opts));
    }),
  );

  // ── modify ──
  withVault(
    withOrderFlags(writeCommand(order, 'modify', 'Replace an order (by oid or cloid) with new parameters'))
      .requiredOption('--oid <oid>', 'order id or cloid to modify')
      .option('--always-place', 'place the new order even if the cancel fails'),
  ).action(
    action(async (opts) => {
      validateCloid(opts.clientId);
      const client = publicClient();
      const info = await client.resolveAsset(opts.symbol);
      const spec = buildOrderSpec(opts, info, await midIfNeeded(client, opts, info));
      const issue = modifyIssue(spec, !!opts.alwaysPlace);
      if (issue) throw new ActionableError(issue);
      return sendL1(opts, 'order.modify', modifyAction(opts.oid, spec, opts.alwaysPlace), actionOptions(opts));
    }),
  );

  withVault(
    writeCommand(order, 'batch-modify', 'Modify several orders in one action')
      .requiredOption('--modifies <json>', 'JSON array: [{"oid":123,"symbol":"BTC","side":"buy","qty":"0.001","price":"60000"}, …]', (v) =>
        parseJson(v, 'modifies'),
      )
      .option('--always-place', 'place new orders even if cancels fail')
      .option('--round', 'round prices/sizes to tick/lot size'),
  ).action(
    action(async (opts) => {
      const items = opts.modifies as Array<Record<string, unknown>>;
      if (!Array.isArray(items)) throw new ActionableError('--modifies must be a JSON array');
      const specs = await resolveOrderItems(publicClient(), items, opts.round);
      const modifies = items.map((m, i) => {
        if (m.oid === undefined) throw new ActionableError(`modify #${i + 1} needs "oid"`);
        const issue = modifyIssue(specs[i], !!opts.alwaysPlace);
        if (issue) throw new ActionableError(`modify #${i + 1}: ${issue}`);
        return { oid: m.oid as number | string, order: specs[i] };
      });
      return sendL1(opts, 'order.batch-modify', batchModifyAction(modifies, opts.alwaysPlace), actionOptions(opts));
    }),
  );

  // ── cancel ──
  withVault(
    writeCommand(order, 'cancel', 'Cancel orders by oid or client id')
      .requiredOption('-s, --symbol <coin>', 'coin of the orders')
      .option('--oid <oids>', 'order id(s), comma separated', parseList)
      .option('--client-id <cloids>', 'client order id(s), comma separated', parseList)
      .option('--fast', 'fast cancel (rejected for trigger orders)'),
  ).action(
    action(async (opts) => {
      if (!opts.oid && !opts.clientId) throw new ActionableError('pass --oid or --client-id');
      const info = await publicClient().resolveAsset(opts.symbol);
      const act = opts.oid
        ? cancelAction(
            (opts.oid as string[]).map((o) => {
              if (!/^\d+$/.test(o)) throw new ActionableError(`invalid oid "${o}"`);
              return { asset: info.asset, oid: Number(o) };
            }),
            opts.fast,
          )
        : cancelByCloidAction(
            (opts.clientId as string[]).map((c) => ({ asset: info.asset, cloid: validateCloid(c)! })),
            opts.fast,
          );
      return sendL1(opts, opts.oid ? 'order.cancel' : 'order.cancel-by-cloid', act, actionOptions(opts));
    }),
  );

  withVault(
    writeCommand(order, 'cancel-all', 'Cancel every open order (optionally one coin / dex)')
      .option('-s, --symbol <coin>', 'only this coin')
      .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex + spot)')
      .option('--all-dexes', 'every perp dex'),
  ).action(
    action(async (opts) => {
      const client = publicClient();
      const ao = actionOptions(opts);
      const user = ao.vaultAddress ?? readUser(client, {}, true);
      let dexes: string[] = [opts.dex ?? ''];
      if (opts.allDexes) dexes = (await client.perpDexs()).map((d) => d?.name ?? '');
      const wanted = opts.symbol ? (await client.resolveAsset(opts.symbol)).coin : undefined;
      const cancels: Array<{ asset: number; oid: number }> = [];
      for (const dex of dexes) {
        for (const o of await client.frontendOpenOrders(user, dex)) {
          if (wanted && o.coin !== wanted) continue;
          cancels.push({ asset: (await client.resolveAsset(o.coin)).asset, oid: o.oid });
        }
      }
      if (cancels.length === 0) return { message: 'no open orders', user, dexes };
      return sendL1(opts, 'order.cancel-all', cancelAction(cancels), ao, `${cancels.length} open order(s) of ${user}`);
    }),
  );

  withVault(
    writeCommand(order, 'schedule-cancel', "Dead man's switch: cancel all orders at a future time (max 10 triggers/day)")
      .option('--in <seconds>', 'seconds from now (≥ 5)', integer('in'))
      .option('--at <time>', 'absolute time (epoch ms/s or date)', time('at'))
      .option('--clear', 'remove the scheduled cancel'),
  ).action(
    action(async (opts) => {
      const n = [opts.in !== undefined, opts.at !== undefined, !!opts.clear].filter(Boolean).length;
      if (n !== 1) throw new ActionableError('pass exactly one of --in, --at, --clear');
      let t: number | undefined;
      if (opts.in !== undefined) {
        if (opts.in < 5) throw new ActionableError('--in must be at least 5 seconds');
        t = Date.now() + opts.in * 1000;
      } else if (opts.at !== undefined) {
        t = opts.at;
        if (t! < Date.now() + 5000) throw new ActionableError('--at must be at least 5 seconds in the future');
      }
      return sendL1(opts, 'order.schedule-cancel', scheduleCancelAction(t), actionOptions(opts), t ? `cancel all at ${new Date(t).toISOString()}` : 'clear');
    }),
  );

  withVault(
    writeCommand(order, 'trailing-stop', 'Place a trailing stop order')
      .requiredOption('-s, --symbol <coin>', 'coin')
      .requiredOption('--side <side>', 'buy | sell', side)
      .requiredOption('-q, --qty <size>', 'size', positiveDecimal('qty'))
      .option('--retracement-pct <pct>', 'trail distance in percent, e.g. 1.5', positiveDecimal('retracement-pct'))
      .option('--retracement-px <px>', 'trail distance in price units', positiveDecimal('retracement-px'))
      .option('--activation-price <price>', 'start trailing once this price trades', positiveDecimal('activation-price'))
      .option('--reduce-only', 'only reduce a position'),
  ).action(
    action(async (opts) => {
      if (!!opts.retracementPct === !!opts.retracementPx) throw new ActionableError('pass exactly one of --retracement-pct, --retracement-px');
      const info = await publicClient().resolveAsset(opts.symbol);
      const act = trailingStopAction({
        asset: info.asset,
        isBuy: opts.side === 'buy',
        size: opts.qty,
        reduceOnly: opts.reduceOnly,
        retracement: opts.retracementPct ? { pct: opts.retracementPct } : { px: opts.retracementPx },
        activationPx: opts.activationPrice ?? null,
      });
      return sendL1(opts, 'order.trailing-stop', act, actionOptions(opts));
    }),
  );

  withVault(
    writeCommand(order, 'invalidate-nonce', 'noop action: mark a nonce as used to kill in-flight actions signed with it').option(
      '--nonce <n>',
      'nonce to burn (default: now)',
      integer('nonce'),
    ),
  ).action(
    action(async (opts) => {
      const ao = { ...actionOptions(opts), nonce: opts.nonce };
      const act = noopAction();
      if (!confirmWrite(opts, { exchange: ID, action: 'order.invalidate-nonce', request: { ...preview(act, ao), nonce: opts.nonce ?? '(now)' } })) return;
      return tradeClient().postL1(act, ao);
    }),
  );

  // ── reads ──
  withUser(readCommand(order, 'open', 'Open orders (with trigger / TP-SL details)'))
    .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex + spot)')
    .option('--basic', 'use openOrders (no frontend details)')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const user = readUser(c, opts);
        return opts.basic ? c.openOrders(user, opts.dex) : c.frontendOpenOrders(user, opts.dex);
      }),
    );

  withUser(readCommand(order, 'status <oid>', 'Order status by oid or client id (cloid)')).action(
    action(async (oid: string, opts) => {
      if (!/^\d+$/.test(oid) && !isCloid(oid)) throw new ActionableError('pass a numeric oid or a 0x… cloid');
      const c = publicClient();
      return c.orderStatus(oid, readUser(c, opts));
    }),
  );

  withUser(readCommand(order, 'history', 'Historical orders (≤ 2000 most recent)')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.historicalOrders(readUser(c, opts));
    }),
  );

  withUser(readCommand(order, 'fills', 'Trade fills (recent 2000, or a time range with --start)'))
    .option('--start <time>', 'start time (epoch ms/s or date)', time('start'))
    .option('--end <time>', 'end time (default now)', time('end'))
    .option('--aggregate', 'aggregate partial fills of the same crossing order')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const user = readUser(c, opts);
        if (opts.start !== undefined) return c.userFillsByTime({ startTime: opts.start, endTime: opts.end, aggregateByTime: opts.aggregate }, user);
        return c.userFills({ aggregateByTime: opts.aggregate }, user);
      }),
    );
}

