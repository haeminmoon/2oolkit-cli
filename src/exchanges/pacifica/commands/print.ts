import { Command } from 'commander';
import { action, confirmWrite, oneOf, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import { addBuilderOptions, dec, ID, int, parseUuid, positiveDecimal, resolveBuilder } from './context';
import { sendSpec } from './order';

export interface CliPrintOpts {
  game: string;
  amount: string;
  direction: 'long' | 'short';
  strike: string;
  leverage: string;
  segments?: number;
  idempotencyKey?: string;
  builderCode?: string | null;
  feeRate?: string;
}

/** CLI flags → `deposit_to_game` spec. */
export function printCreateSpec(o: CliPrintOpts): R.PacificaRequestSpec {
  if (!/^[A-Za-z0-9]+_[A-Za-z0-9]+$/.test(o.game)) throw new ActionableError(`--game must look like BTC_24H, BTC_7D or BTC_1M, got "${o.game}"`);
  return R.printOrderRequest({
    game: o.game,
    depositAmount: o.amount,
    direction: o.direction,
    strikePrice: o.strike,
    leverage: o.leverage,
    totalSegments: o.segments,
    idempotencyKey: o.idempotencyKey,
    builderCode: o.builderCode,
    feeRate: o.feeRate,
  });
}

export function registerPrintCommands(cmd: Command): void {
  const print = cmd
    .command('print')
    .description('Print orders: lock USDC for a premium each cycle; a position opens if the price reaches the strike');

  addBuilderOptions(
    writeCommand(print, 'create', 'Place a Print order (POST /game/deposit)')
      .requiredOption('--game <product>', 'market + cycle length: BTC_24H, BTC_7D, BTC_1M (30 days), ETH_24H, …')
      .requiredOption('--amount <usdc>', 'USDC deposit (minimum 10)', positiveDecimal('amount'))
      .requiredOption('--direction <dir>', 'long: opens a long if the price falls to the strike | short: a short if it rises to it', oneOf(['long', 'short'] as const, 'direction'))
      .requiredOption('--strike <price>', 'target (strike) price', positiveDecimal('strike'))
      .requiredOption('-l, --leverage <x>', 'leverage (up to the market maximum)', dec('leverage'))
      .option('--segments <n>', 'number of cycles, 1-1000 (default: roll over until ended)', int('segments'))
      .option('--idempotency-key <uuid>', 'UUID preventing duplicate orders', parseUuid('idempotency-key')),
  ).action(
    action(async (o) => {
      const spec = printCreateSpec({ ...o, ...resolveBuilder(o, o.game) });
      if (!confirmWrite(o, { exchange: ID, action: 'print.create', request: spec, note: `locks ${o.amount} USDC` })) return;
      return sendSpec(spec);
    }),
  );
}
