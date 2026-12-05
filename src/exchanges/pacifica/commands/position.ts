import { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, oneOf, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import {
  accountRead,
  addBuilderOptions,
  addLegOptions,
  configuredClient,
  ID,
  int,
  legFromOpts,
  paged,
  parseSide,
  positiveDecimal,
  readAccount,
  resolveBuilder,
  signingClient,
} from './context';
import { sendSpec } from './order';

interface PositionRow {
  symbol: string;
  side: R.PacificaSide;
  amount: string;
}

async function findPosition(symbol: string): Promise<PositionRow | undefined> {
  const client = signingClient();
  const res = (await client.getPositions()) as { data?: PositionRow[] } | PositionRow[];
  const rows = Array.isArray(res) ? res : (res.data ?? []);
  return rows.find((p) => p.symbol === symbol);
}

/** Reduce-only market order that closes `qty` (default: all) of a position. */
export function closePositionSpec(
  pos: PositionRow,
  o: { qty?: string; slippage?: string; builderCode?: string | null; feeRate?: string },
): R.PacificaRequestSpec {
  if (o.qty && new Decimal(o.qty).gt(pos.amount)) throw new ActionableError(`--qty ${o.qty} exceeds the position size ${pos.amount}`);
  return R.marketOrderRequest({
    symbol: pos.symbol,
    side: pos.side === 'bid' ? 'ask' : 'bid',
    amount: o.qty ?? pos.amount,
    slippagePercent: o.slippage,
    reduceOnly: true,
    builderCode: o.builderCode,
    feeRate: o.feeRate,
  });
}

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Positions, TP/SL, leverage, margin mode and isolated margin');

  accountRead(position, 'list', 'Open positions').action(action(async (o) => paged(await configuredClient().getPositions(readAccount(o)), o)));

  accountRead(position, 'liquidation-prices', 'Estimated liquidation prices of open positions')
    .option('-s, --symbol <symbol>', 'only this market')
    .action(action(async (o) => configuredClient().getPositionLiquidationPrices({ account: readAccount(o), symbol: o.symbol })));

  addBuilderOptions(
    writeCommand(position, 'close', 'Close a position with a reduce-only market order')
      .requiredOption('-s, --symbol <symbol>', 'market symbol')
      .option('-q, --qty <qty>', 'amount to close (default: whole position)', positiveDecimal('qty'))
      .option('--slippage <percent>', 'max slippage in percent (default 0.5)', positiveDecimal('slippage')),
  ).action(
    action(async (o) => {
      const pos = await findPosition(o.symbol);
      if (!pos) throw new ActionableError(`no open ${o.symbol} position`);
      const spec = closePositionSpec(pos, { ...o, ...resolveBuilder(o, o.symbol) });
      if (!confirmWrite(o, { exchange: ID, action: 'position.close', request: spec, note: `position ${pos.side} ${pos.amount}` })) return;
      return sendSpec(spec);
    }),
  );

  const tpsl = writeCommand(position, 'tpsl', 'Set take profit / stop loss on an open position')
    .requiredOption('-s, --symbol <symbol>', 'market symbol')
    .option('--side <side>', 'side of the TP/SL orders (default: opposite of the position)', parseSide);
  addLegOptions(tpsl, 'tp');
  addLegOptions(tpsl, 'sl');
  addBuilderOptions(tpsl).action(
    action(async (o) => {
      const takeProfit = legFromOpts(o, 'tp');
      const stopLoss = legFromOpts(o, 'sl');
      if (!takeProfit && !stopLoss) throw new ActionableError('pass --tp <price> and/or --sl <price>');
      let side: R.PacificaSide | undefined = o.side;
      if (!side) {
        const pos = await findPosition(o.symbol);
        if (!pos) throw new ActionableError(`no open ${o.symbol} position; pass --side to set TP/SL anyway`);
        side = pos.side === 'bid' ? 'ask' : 'bid';
      }
      const spec = R.positionTpslRequest({
        symbol: o.symbol,
        side,
        takeProfit,
        stopLoss,
        ...resolveBuilder(o, o.symbol),
      });
      if (!confirmWrite(o, { exchange: ID, action: 'position.tpsl', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(position, 'leverage', 'Set leverage for a market (open positions can only increase it)')
    .requiredOption('-s, --symbol <symbol>', 'market symbol')
    .requiredOption('-l, --leverage <n>', 'leverage (integer ≤ market max)', int('leverage'))
    .action(
      action(async (o) => {
        const spec = R.updateLeverageRequest({ symbol: o.symbol, leverage: o.leverage });
        if (!confirmWrite(o, { exchange: ID, action: 'position.leverage', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(position, 'margin-mode', 'Switch isolated / cross margin (not allowed with an open position)')
    .requiredOption('-s, --symbol <symbol>', 'market symbol')
    .requiredOption('--mode <mode>', 'isolated | cross', oneOf(['isolated', 'cross'] as const, 'mode'))
    .action(
      action(async (o) => {
        const spec = R.updateMarginModeRequest({ symbol: o.symbol, isIsolated: o.mode === 'isolated' });
        if (!confirmWrite(o, { exchange: ID, action: 'position.margin-mode', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(position, 'add-margin', 'Move USDC from free balance into an isolated position')
    .requiredOption('-s, --symbol <symbol>', 'market symbol')
    .requiredOption('--amount <usdc>', 'USDC amount', positiveDecimal('amount'))
    .action(
      action(async (o) => {
        const spec = R.addIsolatedMarginRequest({ symbol: o.symbol, amount: o.amount });
        if (!confirmWrite(o, { exchange: ID, action: 'position.add-margin', request: spec })) return;
        return sendSpec(spec);
      }),
    );
}

