import { Command } from 'commander';
import { confirmWrite, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { SETTLEMENT_SOURCE_FILTERS } from '../constants';
import type { UpdateAccountParams } from '../types';
import { act, enumOf, ID, paging, parseBool, parseNonNegInt, parseSide, privateClient, privateCredentials, withPaging } from './shared';
import { publicKeyFromSecret } from '../signing';

/** CLI flags → PATCH /api/v1/account body; at least one setting is required. */
export function buildAccountUpdate(o: {
  autoBorrowSettlements?: boolean;
  autoLend?: boolean;
  autoRepayBorrows?: boolean;
  leverageLimit?: string;
}): UpdateAccountParams {
  const body: UpdateAccountParams = {};
  if (o.autoBorrowSettlements !== undefined) body.autoBorrowSettlements = o.autoBorrowSettlements;
  if (o.autoLend !== undefined) body.autoLend = o.autoLend;
  if (o.autoRepayBorrows !== undefined) body.autoRepayBorrows = o.autoRepayBorrows;
  if (o.leverageLimit !== undefined) body.leverageLimit = o.leverageLimit;
  if (Object.keys(body).length === 0) {
    throw new ActionableError('nothing to update', 'pass --auto-borrow-settlements, --auto-lend, --auto-repay-borrows or --leverage-limit');
  }
  return body;
}

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Account settings, balances, collateral and limits (credentials required)');

  readCommand(account, 'info', 'Account settings, fee rates (bps), leverage/borrow/position limits').action(
    act(() => privateClient().getAccount()),
  );

  writeCommand(account, 'update', 'Change account settings (auto borrow/lend/repay, leverage limit)')
    .option('--auto-borrow-settlements <bool>', 'borrow during collateral reconciliation', (v) => parseBool(v, 'auto-borrow-settlements'))
    .option('--auto-lend <bool>', 'automatically lend available balance', (v) => parseBool(v, 'auto-lend'))
    .option('--auto-repay-borrows <bool>', 'automatically repay borrows with available balance', (v) => parseBool(v, 'auto-repay-borrows'))
    .option('--leverage-limit <x>', 'account-wide max leverage, e.g. 10', (v) => parseDecimal(v, 'leverage-limit'))
    .action(
      act(async (opts) => {
        const body = buildAccountUpdate(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'account.update', request: body })) return;
        return (await privateClient().updateAccount(body)) ?? { ok: true, ...body };
      }),
    );

  readCommand(account, 'balances', 'Available / locked / staked balance per asset').action(act(() => privateClient().getBalances()));

  readCommand(account, 'collateral', 'Net equity, margin fractions and per-asset collateral').action(
    act(() => privateClient().getCollateral()),
  );

  readCommand(account, 'max-borrow <asset>', 'Maximum borrowable quantity of an asset').action(
    act((asset: string) => privateClient().getMaxBorrowQuantity({ symbol: asset })),
  );

  readCommand(account, 'max-order', 'Maximum order quantity for a market and side')
    .requiredOption('-s, --symbol <symbol>', 'market, e.g. SOL_USDC_PERP')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .option('-p, --price <price>', 'limit price (omit for market orders)', (v) => parseDecimal(v, 'price'))
    .option('--reduce-only', 'reduce-only order')
    .option('--auto-borrow', 'order may borrow (spot margin)')
    .option('--auto-borrow-repay', 'order may repay borrows (spot margin)')
    .option('--auto-lend-redeem', 'order may redeem lends (spot margin)')
    .action(
      act((opts) =>
        privateClient().getMaxOrderQuantity({
          symbol: opts.symbol,
          side: opts.side,
          price: opts.price,
          reduceOnly: opts.reduceOnly,
          autoBorrow: opts.autoBorrow,
          autoBorrowRepay: opts.autoBorrowRepay,
          autoLendRedeem: opts.autoLendRedeem,
        }),
      ),
    );

  readCommand(account, 'max-withdrawal <asset>', 'Maximum withdrawable quantity of an asset')
    .option('--auto-borrow', 'withdrawal may borrow')
    .option('--auto-lend-redeem', 'withdrawal may redeem lends')
    .action(
      act((asset: string, opts) =>
        privateClient().getMaxWithdrawalQuantity({ symbol: asset, autoBorrow: opts.autoBorrow, autoLendRedeem: opts.autoLendRedeem }),
      ),
    );

  writeCommand(account, 'convert-dust', 'Convert dust balances to USDC (one asset, or all dust when --asset is omitted)')
    .option('--asset <asset>', 'asset to convert, e.g. BONK')
    .action(
      act(async (opts) => {
        const body = opts.asset ? { symbol: opts.asset as string } : {};
        if (!confirmWrite(opts, { exchange: ID, action: 'account.convertDust', request: body, note: opts.asset ? undefined : 'converts every dust balance' })) return;
        return privateClient().convertDust(body);
      }),
    );

  withPaging(readCommand(account, 'dust-history', 'Dust conversion history'))
    .option('--id <id>', 'one dust conversion id', (v) => parseNonNegInt(v, 'id'))
    .option('--asset <asset>', 'filter by asset')
    .action(act((opts) => privateClient().getDustHistory({ id: opts.id, symbol: opts.asset, ...paging(opts) })));

  withPaging(readCommand(account, 'settlements', 'Settlement history (fees, funding, realized PnL, backstop liquidations)'))
    .option('--source <source>', SETTLEMENT_SOURCE_FILTERS.join(' | '), enumOf(SETTLEMENT_SOURCE_FILTERS, 'source'))
    .action(act((opts) => privateClient().getSettlementHistory({ source: opts.source, ...paging(opts) })));

  readCommand(account, 'api-key', 'Check locally that apiKey is the public key of secretKey (no network call)').action(
    act(() => {
      const c = privateCredentials();
      const derived = publicKeyFromSecret(c.secretKey);
      return {
        apiKey: c.apiKey,
        derivedFromSecret: derived,
        matches: derived === c.apiKey.trim(),
        window: c.window ?? 5000,
      };
    }),
  );
}
