import type { Command } from 'commander';
import { confirmWrite, oneOf, parseDecimal, writeCommand } from '../../../core/cli';
import {
  buildCancelOrder,
  buildGoldCancel,
  buildGoldModify,
  buildGoldOrder,
  buildModifyOrder,
  buildStockOrder,
  goldCode,
  todayKst,
  type BuiltRequest,
  type Tif,
} from '../builders';
import { GOLD_ORDER_TYPES, ORDER_STYLE_CODES, ORDER_TYPES } from '../constants';
import { getEndpoint } from '../endpoints';
import { choice, client, envNote, ID, kaction, parseYmd, trCommand } from './shared';

const TIF = oneOf(['ioc', 'fok'] as const, 'tif');
const STOCK_TIF = oneOf(['ioc', 'fok', 'gtp'] as const, 'tif');

/** Preview payload: the api-id, path and exact body that would be POSTed. */
export function preview(req: BuiltRequest): { apiId: string; path: string; body: Record<string, string> } {
  return { apiId: req.apiId, path: getEndpoint(req.apiId).path, body: req.params };
}

export async function submit(opts: { yes?: boolean; json?: boolean; output?: string }, action: string, req: BuiltRequest, note?: string) {
  if (!confirmWrite(opts, { exchange: ID, action, request: preview(req), note: envNote(note) })) return undefined;
  return client().call(req.apiId, req.params);
}

export function registerOrderCommands(root: Command): void {
  const order = root.command('order').description('Place, modify and cancel stock orders incl. credit (주문 · 신용주문)');

  for (const side of ['buy', 'sell'] as const) {
    const cmd = writeCommand(order, side, `${side === 'buy' ? 'Buy' : 'Sell'} a stock [${side === 'buy' ? 'kt10000, credit kt10006' : 'kt10001, credit kt10007'}]`)
      .requiredOption('-s, --symbol <symbol>', 'stock code, e.g. 005930')
      .requiredOption('-q, --qty <shares>', 'quantity (whole shares)', (v) => parseDecimal(v, 'qty'))
      .option('-p, --price <won>', 'limit price in KRW (omit for market orders)', (v) => parseDecimal(v, 'price'))
      .option('-t, --type <type>', `${Object.keys(ORDER_STYLE_CODES).join(' | ')} or a trde_tp code (default: limit with --price, else market)`)
      .option('--tif <tif>', 'ioc | fok (limit, market, best, mid) · gtp (limit, best, priority)', STOCK_TIF)
      .option('--trigger-price <won>', 'stop-limit trigger price (cond_uv)', (v) => parseDecimal(v, 'trigger-price'))
      .option('--exchange <venue>', 'KRX (default) | NXT | SOR — mock trading supports KRX only')
      .option('--credit', 'credit (margin) order');
    if (side === 'sell') {
      cmd
        .option('--credit-deal <type>', 'credit sell: 33 융자 (default) | 99 융자합', oneOf(['33', '99'] as const, 'credit-deal'))
        .option('--loan-date <yyyymmdd>', 'credit sell: loan date (required for 33 융자)', parseYmd('loan-date'));
    }
    cmd.action(
      kaction(async (opts) => {
        const req = buildStockOrder({
          side,
          symbol: opts.symbol,
          qty: opts.qty,
          price: opts.price,
          type: opts.type,
          tif: opts.tif,
          triggerPrice: opts.triggerPrice,
          exchange: opts.exchange,
          credit: opts.credit,
          creditDealType: opts.creditDeal,
          loanDate: opts.loanDate,
        });
        return submit(opts, `order.${side}${opts.credit ? '.credit' : ''}`, req, `trde_tp ${req.params.trde_tp} = ${ORDER_TYPES[req.params.trde_tp]}`);
      }),
    );
  }

  writeCommand(order, 'modify', 'Change price/quantity of an open order [kt10002, credit kt10008]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .requiredOption('-s, --symbol <symbol>', 'stock code of the order')
    .requiredOption('-p, --price <won>', 'new price in KRW', (v) => parseDecimal(v, 'price'))
    .option('-q, --qty <shares>', 'quantity to modify; 0 = all remaining', (v) => parseDecimal(v, 'qty'), '0')
    .option('--trigger-price <won>', 'new stop-limit trigger (mdfy_cond_uv)', (v) => parseDecimal(v, 'trigger-price'))
    .option('--exchange <venue>', 'KRX (default) | NXT | SOR — must match the original order')
    .option('--credit', 'the order is a credit order')
    .action(
      kaction(async (opts) =>
        submit(
          opts,
          `order.modify${opts.credit ? '.credit' : ''}`,
          buildModifyOrder({ symbol: opts.symbol, orderId: opts.orderId, qty: opts.qty, price: opts.price, triggerPrice: opts.triggerPrice, exchange: opts.exchange, credit: opts.credit }),
        ),
      ),
    );

  writeCommand(order, 'cancel', 'Cancel an open order [kt10003, credit kt10009]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .requiredOption('-s, --symbol <symbol>', 'stock code of the order')
    .option('-q, --qty <shares>', 'quantity to cancel; 0 = all remaining', (v) => parseDecimal(v, 'qty'), '0')
    .option('--exchange <venue>', 'KRX (default) | NXT | SOR — must match the original order')
    .option('--credit', 'the order is a credit order')
    .action(
      kaction(async (opts) =>
        submit(
          opts,
          `order.cancel${opts.credit ? '.credit' : ''}`,
          buildCancelOrder({ symbol: opts.symbol, orderId: opts.orderId, qty: opts.qty, exchange: opts.exchange, credit: opts.credit }),
        ),
      ),
    );

  registerGoldCommands(root);
}

/** 금현물 (KRX gold spot): M04020000 금 99.99_1kg, M04020100 미니금 99.99_100g. */
function registerGoldCommands(root: Command): void {
  const gold = root.command('gold').description('KRX gold spot: quotes, balance and orders (금현물)');
  const DEFAULT = 'M04020000';
  const g = (s?: string) => goldCode(s ?? DEFAULT);

  trCommand(gold, { apiId: 'ka50100', usage: 'quote [symbol]', description: 'Gold spot quote (금현물 시세정보), default M04020000', build: ([s]) => ({ stk_cd: g(s) }) });
  trCommand(gold, {
    apiId: 'ka50101',
    usage: 'orderbook [symbol]',
    description: 'Gold spot order book (금현물 호가)',
    options: (c) => c.option('--scope <ticks>', 'tick range 1,3,5,10,30', '1'),
    build: ([s], o) => ({ stk_cd: g(s), tic_scope: o.scope }),
    paged: true,
  });
  trCommand(gold, { apiId: 'ka50010', usage: 'trades [symbol]', description: 'Gold spot trades (금현물체결추이)', build: ([s]) => ({ stk_cd: g(s) }), paged: true });
  trCommand(gold, { apiId: 'kt50020', usage: 'balance', description: 'Gold spot holdings (금현물 잔고확인)', build: () => ({}), paged: true });
  trCommand(gold, { apiId: 'kt50021', usage: 'deposit', description: 'Gold spot cash (금현물 예수금)', build: () => ({}) });
  trCommand(gold, {
    apiId: 'kt50075',
    usage: 'orders',
    description: 'Open gold spot orders (금현물 미체결조회)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--side <side>', 'all | buy | sell', choice({ all: '0', sell: '1', buy: '2' }, 'side'), '0')
        .option('-s, --symbol <symbol>', 'gold code'),
    // kt50075 documents dmst_stex_tp as "KRX" (gold spot trades on KRX only) and mrkt_deal_tp as fixed 5
    build: (_a, o) => ({ ord_dt: o.date ?? todayKst(), qry_tp: '1', mrkt_deal_tp: '5', stk_bond_tp: '0', sell_tp: o.side, stk_cd: o.symbol ? g(o.symbol) : '', fr_ord_no: '', dmst_stex_tp: 'KRX' }),
    paged: true,
  });
  trCommand(gold, {
    apiId: 'kt50031',
    usage: 'fills',
    description: 'Gold spot order fills (금현물 주문체결조회)',
    options: (c) =>
      c
        .option('--date <yyyymmdd>', 'order date (default today)', parseYmd('date'))
        .option('--view <view>', 'order | reverse | open | filled', choice({ order: '1', reverse: '2', open: '3', filled: '4' }, 'view'), '1')
        .option('--side <side>', 'all | buy | sell', choice({ all: '0', sell: '1', buy: '2' }, 'side'), '0')
        .option('-s, --symbol <symbol>', 'gold code'),
    build: (_a, o) => ({ ord_dt: o.date ?? '', qry_tp: o.view, stk_bond_tp: '0', sell_tp: o.side, stk_cd: o.symbol ? g(o.symbol) : '', fr_ord_no: '', dmst_stex_tp: '%' }),
    paged: true,
  });

  for (const side of ['buy', 'sell'] as const) {
    writeCommand(gold, side, `${side === 'buy' ? 'Buy' : 'Sell'} gold spot [${side === 'buy' ? 'kt50000' : 'kt50001'}]`)
      .requiredOption('-q, --qty <n>', 'quantity', (v) => parseDecimal(v, 'qty'))
      .requiredOption('-p, --price <won>', 'limit price in KRW', (v) => parseDecimal(v, 'price'))
      .option('-s, --symbol <code>', 'M04020000 (1kg, default) | M04020100 (mini 100g)', DEFAULT)
      .option('--tif <tif>', 'ioc | fok', TIF)
      .action(
        kaction(async (opts) => {
          const req = buildGoldOrder({ side, symbol: opts.symbol, qty: opts.qty, price: opts.price, tif: opts.tif as Tif | undefined });
          return submit(opts, `gold.${side}`, req, `trde_tp ${req.params.trde_tp} = ${GOLD_ORDER_TYPES[req.params.trde_tp]}`);
        }),
      );
  }

  writeCommand(gold, 'modify', 'Modify a gold spot order [kt50002]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .requiredOption('-p, --price <won>', 'new price', (v) => parseDecimal(v, 'price'))
    .option('-q, --qty <n>', 'quantity; 0 = all remaining', (v) => parseDecimal(v, 'qty'), '0')
    .option('-s, --symbol <code>', 'gold code', DEFAULT)
    .action(kaction(async (opts) => submit(opts, 'gold.modify', buildGoldModify({ symbol: opts.symbol, orderId: opts.orderId, qty: opts.qty, price: opts.price }))));

  writeCommand(gold, 'cancel', 'Cancel a gold spot order [kt50003]')
    .requiredOption('--order-id <ord_no>', 'original order number')
    .option('-q, --qty <n>', 'quantity; 0 = all remaining', (v) => parseDecimal(v, 'qty'), '0')
    .option('-s, --symbol <code>', 'gold code', DEFAULT)
    .action(kaction(async (opts) => submit(opts, 'gold.cancel', buildGoldCancel({ symbol: opts.symbol, orderId: opts.orderId, qty: opts.qty }))));
}
