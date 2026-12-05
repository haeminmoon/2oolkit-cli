import { Command } from 'commander';
import Decimal from 'decimal.js';
import { confirmWrite, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { POSITION_STATES } from '../constants';
import type { OrderExecutePayload } from '../types';
import { BackpackApiError, type BackpackClient } from '../client';
import { act, enumOf, ID, paging, parseMarketType, parseMarketTypes, parseUint32, privateClient, withPaging } from './shared';

/**
 * The open position on `symbol` (GET /api/v1/position?symbol=…), or an ActionableError when there is none.
 * The API answers 404 "Position not found" for a symbol without a position (docs: get_positions → 404).
 */
export async function findOpenPosition(client: BackpackClient, symbol: string): Promise<{ symbol: string; netQuantity: string }> {
  let positions: unknown;
  try {
    positions = await client.getPositions({ symbol });
  } catch (err) {
    if (err instanceof BackpackApiError && err.status === 404) throw new ActionableError(`no open position on ${symbol}`);
    throw err;
  }
  const pos = (Array.isArray(positions) ? (positions as Array<{ symbol: string; netQuantity: string }>) : []).find((p) => p.symbol === symbol);
  if (!pos) throw new ActionableError(`no open position on ${symbol}`, '`2oolkit backpack position list` shows the open positions');
  return pos;
}

/**
 * Reduce-only order that closes (all or `qty` of) a futures position. Market unless `price` is given.
 * `netQuantity` is positive for longs, negative for shorts.
 */
export function buildCloseOrder(
  position: { symbol: string; netQuantity: string },
  o: { qty?: string; price?: string; clientId?: number } = {},
): OrderExecutePayload {
  const net = new Decimal(position.netQuantity);
  if (net.isZero()) throw new ActionableError(`no open position on ${position.symbol}`);
  const size = net.abs();
  if (o.qty !== undefined) {
    const q = new Decimal(o.qty);
    if (q.lte(0)) throw new ActionableError('--qty must be positive');
    if (q.gt(size)) throw new ActionableError(`--qty ${o.qty} exceeds the position size ${size.toFixed()}`);
  }
  const body: OrderExecutePayload = {
    symbol: position.symbol,
    side: net.isPositive() ? 'Ask' : 'Bid',
    orderType: o.price !== undefined ? 'Limit' : 'Market',
    quantity: o.qty ?? size.toFixed(),
    reduceOnly: true,
  };
  if (o.price !== undefined) body.price = o.price;
  if (o.clientId !== undefined) body.clientId = o.clientId;
  return body;
}

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Futures positions, position history, funding, leverage (credentials required)');

  readCommand(position, 'list', 'Open positions (entry, mark, liquidation price, PnL, IMF/MMF)')
    .option('-s, --symbol <symbol>', 'one market (also returns its estimated liquidation price)')
    .option('--market-type <type>', 'PERP | DATED | …', parseMarketType)
    .action(act((opts) => privateClient().getPositions({ symbol: opts.symbol, marketType: opts.marketType })));

  withPaging(readCommand(position, 'history', 'Position history (open and closed)'))
    .option('-s, --symbol <symbol>', 'market')
    .option('--state <state>', 'open | closed', enumOf(POSITION_STATES, 'state'))
    .option('--market-type <types>', 'comma separated market types', parseMarketTypes)
    .action(
      act((opts) =>
        privateClient().getPositionHistory({ symbol: opts.symbol, state: opts.state, marketType: opts.marketType, ...paging(opts) }),
      ),
    );

  withPaging(readCommand(position, 'funding', 'Funding payments received / paid'))
    .option('-s, --symbol <symbol>', 'market')
    .action(act((opts) => privateClient().getFundingPayments({ symbol: opts.symbol, ...paging(opts) })));

  writeCommand(position, 'leverage <limit>', 'Set the account-wide leverage limit (Backpack has no per-market leverage)').action(
    act(async (limit: string, opts) => {
      const body = { leverageLimit: parseDecimal(limit, 'limit') };
      if (!confirmWrite(opts, { exchange: ID, action: 'account.update', request: body, note: 'applies to every market of this (sub)account' })) {
        return;
      }
      return (await privateClient().updateAccount(body)) ?? { ok: true, ...body };
    }),
  );

  writeCommand(position, 'close', 'Close a position with a reduce-only order (reads the position first)')
    .requiredOption('-s, --symbol <symbol>', 'market, e.g. SOL_USDC_PERP')
    .option('-q, --qty <qty>', 'close only this much (default: all)', (v) => parseDecimal(v, 'qty'))
    .option('-p, --price <price>', 'limit price (default: market order)', (v) => parseDecimal(v, 'price'))
    .option('--client-id <id>', 'client order id (uint32)', (v) => parseUint32(v, 'client-id'))
    .action(
      act(async (opts) => {
        // The preview needs the position's side and size, so this read happens before confirmWrite.
        const client = privateClient();
        const pos = await findOpenPosition(client, opts.symbol);
        const body = buildCloseOrder(pos, { qty: opts.qty, price: opts.price, clientId: opts.clientId });
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: body, note: `position netQuantity ${pos.netQuantity}` })) return;
        return client.executeOrder(body);
      }),
    );
}
