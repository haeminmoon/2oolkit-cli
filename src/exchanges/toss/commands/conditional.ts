import type { Command } from 'commander';
import { confirmWrite, readCommand, writeCommand } from '../../../core/cli';
import { buildTossConditionalOrder, buildTossConditionalOrderModify, type TossConditionalOrderInput } from '../builders';
import { CONDITIONAL_ORDER_KINDS, MAX_PAGE_LIMIT, ORDER_SIDES, ORDER_STATUS_FILTERS, ORDER_TYPES, TOSS_ACCOUNT_HEADER } from '../constants';
import type { TossConditionalOrderDetailResponse } from '../types';
import { addAccountOption, collectPages, enumArg, ID, intArg, parseDate, parseSymbol, previewAccount, run, tossClient, view } from './shared';

/** Shared create/modify flags: group fields + first leg (--side/--trigger-price/--price) + second leg (--second-*). */
function legOptions(c: Command): Command {
  return c
    .requiredOption('--kind <kind>', 'single | oco (two SELL legs, first trigger > price > second trigger) | oto (BUY then SELL)', enumArg(CONDITIONAL_ORDER_KINDS, 'kind'))
    .requiredOption('-t, --type <type>', 'limit | market (oco/oto: limit only)', enumArg(ORDER_TYPES, 'type'))
    .requiredOption('-q, --qty <qty>', 'shares (shared by both legs)')
    .requiredOption('--expire <date>', 'expiry date YYYY-MM-DD (at most one year ahead)', (v) => parseDate(v, 'expire'))
    .option('--side <side>', 'first leg side: buy | sell (default: oco sell, oto buy)', enumArg(ORDER_SIDES, 'side'))
    .option('--trigger-price <price>', 'first leg trigger price')
    .option('-p, --price <price>', 'first leg order price (limit)')
    .option('--second-side <side>', 'second leg side (default sell)', enumArg(ORDER_SIDES, 'second-side'))
    .option('--second-trigger-price <price>', 'second leg trigger price (oco/oto)')
    .option('--second-price <price>', 'second leg order price (limit)')
    .option('--confirm-high-value', 'confirm an order of 100,000,000 KRW or more');
}

export function conditionalInput(opts: Record<string, any>): TossConditionalOrderInput {
  return {
    kind: opts.kind,
    type: opts.type,
    qty: opts.qty,
    expireDate: opts.expire,
    first: { side: opts.side, triggerPrice: opts.triggerPrice, price: opts.price },
    second: { side: opts.secondSide, triggerPrice: opts.secondTriggerPrice, price: opts.secondPrice },
    confirmHighValue: opts.confirmHighValue,
  };
}

export function conditionalRows(list: TossConditionalOrderDetailResponse[]) {
  return list.map((c) => ({
    id: c.conditionalOrderId,
    kind: c.type,
    status: c.status,
    symbol: c.symbol,
    qty: c.quantity,
    type: c.orderType,
    first: `${c.first.orderSide} @${c.first.triggerPrice ?? c.first.targetProfitRate + '%'}→${c.first.orderPrice ?? 'MKT'} (${c.first.status})`,
    second: c.second ? `${c.second.orderSide} @${c.second.triggerPrice ?? c.second.targetProfitRate + '%'}→${c.second.orderPrice ?? 'MKT'} (${c.second.status})` : '',
    expireDate: c.expireDate ?? '',
    createdAt: c.createdAt,
  }));
}

export function registerConditional(cmd: Command): void {
  const cond = cmd
    .command('conditional')
    .alias('cond')
    .description('Conditional (stop / OCO / OTO) orders: trigger a buy/sell when the price touches a level');

  addAccountOption(legOptions(writeCommand(cond, 'create', 'Register a conditional order')))
    .requiredOption('-s, --symbol <symbol>', 'KR 6-char code or US ticker', parseSymbol)
    .option('--client-id <id>', 'clientOrderId idempotency key (≤36 chars [A-Za-z0-9_-])')
    .action(
      run(async (opts) => {
        const body = buildTossConditionalOrder({ ...conditionalInput(opts), symbol: opts.symbol, clientOrderId: opts.clientId });
        const request = { method: 'POST', path: '/api/v1/conditional-orders', headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) }, body };
        if (!confirmWrite(opts, { exchange: ID, action: 'conditional.create', request })) return;
        return tossClient().createConditionalOrder(body, { accountSeq: opts.account });
      }),
    );

  addAccountOption(legOptions(writeCommand(cond, 'modify <conditionalOrderId>', 'Replace a WATCHING/PAUSED conditional order (returns a NEW id)')))
    .option('-s, --symbol <symbol>', 'the order’s symbol, to check KR price rules locally', parseSymbol)
    .action(
      run(async (id: string, opts) => {
        const body = buildTossConditionalOrderModify({ ...conditionalInput(opts), symbol: opts.symbol });
        const path = `/api/v1/conditional-orders/${encodeURIComponent(id)}/modify`;
        const request = { method: 'POST', path, headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) }, body };
        if (!confirmWrite(opts, { exchange: ID, action: 'conditional.modify', request })) return;
        return tossClient().modifyConditionalOrder(id, body, { accountSeq: opts.account });
      }),
    );

  addAccountOption(writeCommand(cond, 'cancel <conditionalOrderId>', 'Cancel a conditional order (orders it already placed stay alive)'))
    .action(
      run(async (id: string, opts) => {
        const path = `/api/v1/conditional-orders/${encodeURIComponent(id)}`;
        const request = { method: 'DELETE', path, headers: { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) } };
        if (!confirmWrite(opts, { exchange: ID, action: 'conditional.cancel', request })) return;
        await tossClient().cancelConditionalOrder(id, { accountSeq: opts.account });
        return { conditionalOrderId: id, canceled: true };
      }),
    );

  addAccountOption(readCommand(cond, 'list', 'Conditional orders from every channel: OPEN or CLOSED'))
    .option('--status <status>', 'open | closed', enumArg(ORDER_STATUS_FILTERS, 'status'), 'OPEN')
    .option('-s, --symbol <symbol>', 'only this symbol', parseSymbol)
    .option('--cursor <cursor>', 'nextCursor from the previous page')
    .option('--limit <n>', `rows per page (1-${MAX_PAGE_LIMIT}, default 20)`, intArg('limit', 1, MAX_PAGE_LIMIT))
    .option('--all', 'follow nextCursor through every page')
    .option('--max-pages <n>', 'page cap with --all (default 50)', intArg('max-pages', 1, 10_000), 50)
    .action(
      run(async (opts) => {
        const client = tossClient();
        const fetchPage = (cursor: string | undefined) =>
          client.getConditionalOrders({ status: opts.status, symbol: opts.symbol, cursor, limit: opts.limit, accountSeq: opts.account });
        if (opts.all) {
          const all = await collectPages(fetchPage, (p) => p.conditionalOrders, opts.maxPages, opts.cursor);
          return view(
            opts,
            { conditionalOrders: all.rows, nextCursor: all.nextCursor, hasNext: all.hasNext },
            (r) => conditionalRows(r.conditionalOrders),
            (r) => r.nextCursor,
          );
        }
        return view(opts, await fetchPage(opts.cursor), (r) => conditionalRows(r.conditionalOrders), (r) => r.nextCursor);
      }),
    );

  addAccountOption(readCommand(cond, 'get <conditionalOrderId>', 'One conditional order (open or closed)'))
    .action(run(async (id: string, opts) => tossClient().getConditionalOrder(id, { accountSeq: opts.account })));
}
