import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { ArcusPosition, PlaceOrderParams } from '../types';
import { floorSizeToStep } from '../margin';
import { postViaWs } from './order';
import { ID, makeClient, publicClient, readSel, withReadAccount, withWriteAccount } from './shared';

/** Reduce-only MARKET (IOC) order that closes `qty` (default: all) of a position. */
export function buildCloseOrder(pos: Pick<ArcusPosition, 'marketDisplayName' | 'size' | 'side'>, price: string, qty?: string, accountIndex?: number): PlaceOrderParams {
  const size = new Decimal(pos.size);
  if (size.isZero() || pos.side === 'FLAT') throw new ActionableError(`no open position on ${pos.marketDisplayName}`);
  const abs = size.abs();
  if (qty !== undefined && new Decimal(qty).gt(abs)) throw new ActionableError(`--qty ${qty} exceeds the position size ${abs.toFixed()}`);
  const order: PlaceOrderParams = {
    market: pos.marketDisplayName,
    side: size.isPositive() ? 'SELL' : 'BUY',
    type: 'MARKET',
    quantity: qty ?? abs.toFixed(),
    price,
    timeInForce: 'IOC',
    reduceOnly: true,
  };
  if (accountIndex !== undefined) order.accountIndex = accountIndex;
  return order;
}

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage and isolated margin');

  withReadAccount(readCommand(position, 'list', 'Open perpetual positions (keyed by marketId)'))
    .option('-s, --symbol <market>', 'one market')
    .action(action(async (opts) => makeClient(opts).getPositions({ ...readSel(opts), market: opts.symbol })));

  withReadAccount(readCommand(position, 'leverages', 'Effective leverage and margin mode per market'))
    .option('-s, --symbol <market>', 'one market')
    .action(action(async (opts) => makeClient(opts).getLeverages({ ...readSel(opts), market: opts.symbol })));

  withWriteAccount(
    writeCommand(position, 'set-leverage <market> <leverage>', 'Set leverage for a market (and optionally the margin mode)')
      .option('--isolated', 'switch to isolated margin (rejected while a position is open)')
      .option('--cross', 'switch to cross margin (rejected while a position is open)'),
  ).action(
    action(async (market: string, leverageArg: string, opts) => {
      const leverage = parseInteger(leverageArg, 'leverage');
      if (opts.isolated && opts.cross) throw new ActionableError('pass only one of --isolated / --cross');
      const params = { market, leverage, isolated: opts.isolated ? true : opts.cross ? false : undefined, accountIndex: opts.accountIndex };
      if (!confirmWrite(opts, { exchange: ID, action: 'position.setLeverage', request: params })) return;
      return makeClient(opts).setLeverage(params);
    }),
  );

  withWriteAccount(
    writeCommand(position, 'margin <market> <amount>', 'Add (+) or remove (−) USD margin on an isolated position, e.g. 100 or -40.5'),
  ).action(
    action(async (market: string, amountArg: string, opts) => {
      const amount = parseDecimal(amountArg, 'amount');
      const params = { market, amount, accountIndex: opts.accountIndex };
      if (!confirmWrite(opts, { exchange: ID, action: 'position.adjustIsolatedMargin', request: params })) return;
      return makeClient(opts).adjustIsolatedMargin(params);
    }),
  );

  withWriteAccount(
    writeCommand(position, 'close <market>', 'Close a position with a reduce-only MARKET order (protective price from BBO/mark)')
      .option('-q, --qty <qty>', 'close only this much (default: all)', (v) => parseDecimal(v, 'qty'))
      .option('--slippage <pct>', 'protective price slippage % (default 1, max 9)', (v) => parseDecimal(v, 'slippage'))
      .option('-p, --price <price>', 'explicit protective price', (v) => parseDecimal(v, 'price'))
      .option('--ws', 'send over the WebSocket order API'),
  ).action(
    action(async (market: string, opts) => {
      const client = makeClient(opts);
      const info = await client.resolveMarket(market);
      const pos = (await client.getPositions({ market })).positions?.[String(info.marketId)];
      if (!pos) throw new ActionableError(`no open position on ${market}`);
      const side = new Decimal(pos.size).isPositive() ? 'SELL' : 'BUY';
      const price = opts.price ?? (await publicClient().marketOrderPrice(market, side, opts.slippage));
      const qty = opts.qty ? floorSizeToStep(info, opts.qty) : undefined;
      const order = buildCloseOrder(pos, price, qty, opts.accountIndex);
      if (!confirmWrite(opts, { exchange: ID, action: 'position.close', request: order })) return;
      return opts.ws ? postViaWs(client, 'placeOrder', order) : client.placeOrder(order);
    }),
  );
}
