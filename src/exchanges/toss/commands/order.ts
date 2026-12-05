import Decimal from 'decimal.js';
import type { Command } from 'commander';
import { confirmWrite, readCommand, writeCommand } from '../../../core/cli';
import { buildTossOrder, buildTossOrderModify } from '../builders';
import { MAX_PAGE_LIMIT, ORDER_SIDES, ORDER_STATUS_FILTERS, ORDER_TYPES, TIME_IN_FORCE, TOSS_ACCOUNT_HEADER } from '../constants';
import type { TossOrder, TossOrderCreateRequest } from '../types';
import { isKrSymbol } from '../util';
import { addAccountOption, collectPages, enumArg, ID, intArg, parseDate, parseSymbol, previewAccount, run, tossClient, view } from './shared';

export function orderRows(orders: TossOrder[]) {
  return orders.map((o) => ({
    orderId: o.orderId,
    symbol: o.symbol,
    side: o.side,
    type: o.orderType,
    tif: o.timeInForce,
    status: o.status,
    price: o.price ?? '',
    qty: o.quantity,
    amount: o.orderAmount ?? '',
    filled: o.execution?.filledQuantity,
    avgPrice: o.execution?.averageFilledPrice ?? '',
    orderedAt: o.orderedAt,
  }));
}

/** Human note for the dry-run preview. */
export function orderNote(body: TossOrderCreateRequest): string | undefined {
  if ('orderAmount' in body) return `US market ${body.side.toLowerCase()} for ${body.orderAmount} USD (regular session, until 1h before the close)`;
  if (body.price === undefined) return `${isKrSymbol(body.symbol) ? 'KR' : 'US'} market ${body.side.toLowerCase()} ${body.quantity} shares`;
  const ccy = isKrSymbol(body.symbol) ? 'KRW' : 'USD';
  return `notional ${new Decimal(body.quantity).mul(body.price).toFixed()} ${ccy}`;
}

export function registerOrder(cmd: Command): void {
  const order = cmd.command('order').description('Place, modify, cancel and query KR/US stock orders');

  addAccountOption(writeCommand(order, 'create', 'Place an order (quantity-based KR/US, or --amount for US market)'))
    .requiredOption('-s, --symbol <symbol>', 'KR 6-char code (005930) or US ticker (AAPL)', parseSymbol)
    .requiredOption('--side <side>', 'buy | sell', enumArg(ORDER_SIDES, 'side'))
    .requiredOption('-t, --type <type>', 'limit | market', enumArg(ORDER_TYPES, 'type'))
    .option('-q, --qty <qty>', 'shares (integer; up to 6 decimals for US market sell)')
    .option('-p, --price <price>', 'limit price (KR: integer KRW on the tick grid; US: ≥$1 2dp, <$1 4dp)')
    .option('--amount <usd>', 'USD amount instead of --qty (US market orders only)')
    .option('--tif <tif>', 'day (default) | cls (US limit at the close) | opg (KR at the open)', enumArg(TIME_IN_FORCE, 'tif'))
    .option('--client-id <id>', 'clientOrderId idempotency key (≤36 chars [A-Za-z0-9_-], valid 10 minutes)')
    .option('--confirm-high-value', 'confirm an order of 100,000,000 KRW or more')
    .action(
      run(async (opts) => {
        const body = buildTossOrder({
          symbol: opts.symbol,
          side: opts.side,
          type: opts.type,
          qty: opts.qty,
          price: opts.price,
          amount: opts.amount,
          tif: opts.tif,
          clientOrderId: opts.clientId,
          confirmHighValue: opts.confirmHighValue,
        });
        const request = { method: 'POST', path: '/api/v1/orders', headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) }, body };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request, note: orderNote(body) })) return;
        return tossClient().createOrder(body, { accountSeq: opts.account });
      }),
    );

  addAccountOption(writeCommand(order, 'modify <orderId>', 'Modify price/quantity (returns a NEW orderId)'))
    .requiredOption('-t, --type <type>', 'limit | market — required so a limit order is never silently turned into market', enumArg(ORDER_TYPES, 'type'))
    .option('-p, --price <price>', 'new price (required for limit)')
    .option('-q, --qty <qty>', 'quantity to modify (변경할 수량; KR: required positive integer; US: not allowed)')
    .option('-s, --symbol <symbol>', 'the order’s symbol, to check the KR/US rules locally', parseSymbol)
    .option('--confirm-high-value', 'confirm an order of 100,000,000 KRW or more')
    .action(
      run(async (orderId: string, opts) => {
        const body = buildTossOrderModify({ type: opts.type, price: opts.price, qty: opts.qty, symbol: opts.symbol, confirmHighValue: opts.confirmHighValue });
        const path = `/api/v1/orders/${encodeURIComponent(orderId)}/modify`;
        const request = { method: 'POST', path, headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) }, body };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.modify', request })) return;
        return tossClient().modifyOrder(orderId, body, { accountSeq: opts.account });
      }),
    );

  addAccountOption(writeCommand(order, 'cancel <orderId>', 'Cancel an order'))
    .action(
      run(async (orderId: string, opts) => {
        const path = `/api/v1/orders/${encodeURIComponent(orderId)}/cancel`;
        const request = { method: 'POST', path, headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) }, body: {} };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request })) return;
        return tossClient().cancelOrder(orderId, { accountSeq: opts.account });
      }),
    );

  addAccountOption(readCommand(order, 'list', 'Orders: OPEN = every working order, CLOSED = finished (paginated)'))
    .option('--status <status>', 'open | closed', enumArg(ORDER_STATUS_FILTERS, 'status'), 'OPEN')
    .option('-s, --symbol <symbol>', 'only this symbol', parseSymbol)
    .option('--start <date>', 'orderedAt from (inclusive, KST)', (v) => parseDate(v, 'start'))
    .option('--end <date>', 'orderedAt to (inclusive, KST)', (v) => parseDate(v, 'end'))
    .option('--cursor <cursor>', 'CLOSED: nextCursor from the previous page')
    .option('--limit <n>', `CLOSED: rows per page (1-${MAX_PAGE_LIMIT}, default 20)`, intArg('limit', 1, MAX_PAGE_LIMIT))
    .option('--all', 'CLOSED: follow nextCursor through every page')
    .option('--max-pages <n>', 'page cap with --all (default 50)', intArg('max-pages', 1, 10_000), 50)
    .action(
      run(async (opts) => {
        const client = tossClient();
        const fetchPage = (cursor: string | undefined) =>
          client.getOrders({
            status: opts.status,
            symbol: opts.symbol,
            from: opts.start,
            to: opts.end,
            cursor,
            limit: opts.limit,
            accountSeq: opts.account,
          });
        if (opts.all && opts.status === 'CLOSED') {
          const all = await collectPages(fetchPage, (p) => p.orders, opts.maxPages, opts.cursor);
          return view(opts, { orders: all.rows, nextCursor: all.nextCursor, hasNext: all.hasNext }, (r) => orderRows(r.orders), (r) => r.nextCursor);
        }
        return view(opts, await fetchPage(opts.cursor), (r) => orderRows(r.orders), (r) => r.nextCursor);
      }),
    );

  addAccountOption(readCommand(order, 'get <orderId>', 'One order in any status, with aggregated execution'))
    .action(run(async (orderId: string, opts) => tossClient().getOrder(orderId, { accountSeq: opts.account })));
}
