import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { UpbitLendingParams, UpbitRepayLendingParams } from '../types';
import { parseRequestIdentifier, parseUpbitCollaterals, requireOneOf } from './builders';
import { ID, privateClient, timeArg } from './shared';

/**
 * 코인빌리기 (Lending): borrow a digital asset against KRW / digital-asset collateral.
 * KR main-pocket keys with the `lending` permission only. Applications, top-ups, collateral additions and
 * repayments are asynchronous: the API answers 202 with a `request_uuid`; poll `lending request`.
 * Docs: https://docs.upbit.com/kr/reference/lending-overview
 */

/** Flags → POST /v1/lendings(/test) body. Exported for tests. */
export function buildUpbitLending(o: { currency: string; amount: string; collaterals: UpbitLendingParams['collaterals']; clientId?: string }): UpbitLendingParams {
  const body: UpbitLendingParams = { borrow_currency: o.currency, borrow_amount: o.amount, collaterals: o.collaterals };
  if (o.clientId) body.identifier = o.clientId;
  return body;
}

/** Flags → POST /v1/lendings/repay body: `--amount` (mode amount) or `--full` (mode full, no amount). Exported for tests. */
export function buildUpbitRepay(o: { uuid: string; amount?: string; full?: boolean; clientId?: string }): UpbitRepayLendingParams {
  if (o.amount && o.full) throw new ActionableError('pass --amount or --full, not both');
  if (!o.amount && !o.full) throw new ActionableError('pass --amount <qty> (partial/exact repayment) or --full (repay everything left)');
  const body: UpbitRepayLendingParams = o.full ? { uuid: o.uuid, repayment_mode: 'full' } : { uuid: o.uuid, repayment_amount: o.amount };
  if (o.clientId) body.identifier = o.clientId;
  return body;
}

function applicationFlags(cmd: Command): Command {
  return cmd
    .requiredOption('-c, --currency <ccy>', 'asset to borrow, e.g. BTC')
    .requiredOption('--amount <qty>', 'quantity to borrow', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--collaterals <list>', 'collateral as CUR:AMOUNT[,CUR:AMOUNT…], e.g. KRW:1500000,ETH:0.2', parseUpbitCollaterals)
    .option('--client-id <id>', 'request identifier (1-64 chars: letters, digits, _ . -; never reusable)', parseRequestIdentifier);
}

const CLIENT_ID = ['--client-id <id>', 'request identifier (1-64 chars: letters, digits, _ . -; never reusable)'] as const;

export function registerLendingCommands(cmd: Command): void {
  const lending = cmd
    .command('lending')
    .description('코인빌리기 (coin lending): borrow assets against collateral (KR main-pocket key with lending permission)');

  readCommand(lending, 'chance', 'Lendable assets, collateral policy, LTV range and account limits')
    .action(action(async () => privateClient().getLendingChance()));

  applicationFlags(readCommand(lending, 'test', 'Validate an application and get estimated_ltv (POST /lendings/test; nothing is created)')).action(
    action(async (opts) => privateClient().testLending(buildUpbitLending(opts))),
  );

  applicationFlags(writeCommand(lending, 'borrow', 'Apply for a lending (async: poll `lending request`)')).action(
    action(async (opts) => {
      const params = buildUpbitLending(opts);
      if (!confirmWrite(opts, { exchange: ID, action: 'lending.borrow', request: params })) return;
      return privateClient().createLending(params);
    }),
  );

  readCommand(lending, 'request', 'Processing state of a lending request (processing | done | failed)')
    .option('--request-uuid <uuid>', 'request_uuid returned by the POST')
    .option('--client-id <id>', 'identifier sent with the request')
    .action(
      action(async (opts) => {
        requireOneOf(opts, ['requestUuid', 'clientId']);
        return privateClient().getLendingRequest({ requestUuid: opts.requestUuid, identifier: opts.clientId });
      }),
    );

  readCommand(lending, 'get <uuid>', 'One position (current_ltv while active)')
    .action(action(async (uuid: string) => privateClient().getLending(uuid)));

  writeCommand(lending, 'borrow-more <uuid>', 'Borrow more of the same asset on a position (not after adding collateral)')
    .requiredOption('--amount <qty>', 'additional quantity to borrow', (v) => parseDecimal(v, 'amount'))
    .option(...CLIENT_ID, parseRequestIdentifier)
    .action(
      action(async (uuid: string, opts) => {
        const params = { uuid, borrow_amount: opts.amount as string, ...(opts.clientId ? { identifier: opts.clientId as string } : {}) };
        if (!confirmWrite(opts, { exchange: ID, action: 'lending.borrow-more', request: params })) return;
        return privateClient().borrowMore(params);
      }),
    );

  writeCommand(lending, 'add-collateral <uuid>', 'Add collateral to a position (adjust_collateral type=add)')
    .requiredOption('--collaterals <list>', 'collateral to add as CUR:AMOUNT[,…], e.g. KRW:500000', parseUpbitCollaterals)
    .option(...CLIENT_ID, parseRequestIdentifier)
    .action(
      action(async (uuid: string, opts) => {
        const params = { uuid, type: 'add' as const, collaterals: opts.collaterals, ...(opts.clientId ? { identifier: opts.clientId as string } : {}) };
        if (!confirmWrite(opts, { exchange: ID, action: 'lending.add-collateral', request: params })) return;
        return privateClient().adjustCollateral(params);
      }),
    );

  writeCommand(lending, 'repay <uuid>', 'Repay with the borrowed asset: --amount <qty> or --full')
    .option('--amount <qty>', 'quantity to repay (repayment_mode amount)', (v) => parseDecimal(v, 'amount'))
    .option('--full', 'repay everything left at processing time (repayment_mode full)')
    .option(...CLIENT_ID, parseRequestIdentifier)
    .action(
      action(async (uuid: string, opts) => {
        const params = buildUpbitRepay({ uuid, amount: opts.amount, full: opts.full, clientId: opts.clientId });
        if (!confirmWrite(opts, { exchange: ID, action: 'lending.repay', request: params })) return;
        return privateClient().repayLending(params);
      }),
    );

  writeCommand(lending, 'repay-with-collateral <uuid>', 'Repay the whole position from its collateral (sells/buys as needed)')
    .option(...CLIENT_ID, parseRequestIdentifier)
    .action(
      action(async (uuid: string, opts) => {
        const params = { uuid, ...(opts.clientId ? { identifier: opts.clientId as string } : {}) };
        if (!confirmWrite(opts, { exchange: ID, action: 'lending.repay-with-collateral', request: params })) return;
        return privateClient().repayLendingWithCollateral(params);
      }),
    );

  readCommand(lending, 'ongoing', 'Open positions (active, suspended, liquidating)')
    .option('-c, --currency <ccy>', 'borrowed asset filter')
    .option('--limit <n>', 'rows (1-100, default 20)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <uuid>', 'position uuid to continue after')
    .action(
      action(async (opts) => privateClient().listOngoingLendings({ borrowedCurrency: opts.currency, limit: opts.limit, cursor: opts.cursor })),
    );

  readCommand(lending, 'closed', 'Closed positions (window of at most 30 days)')
    .option('-c, --currency <ccy>', 'borrowed asset filter')
    .option('--start <time>', 'window start (epoch ms/s or date)', timeArg('start'))
    .option('--end <time>', 'window end (epoch ms/s or date)', timeArg('end'))
    .option('--limit <n>', 'rows (1-100, default 20)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <uuid>', 'position uuid to continue after')
    .action(
      action(async (opts) =>
        privateClient().listClosedLendings({
          borrowedCurrency: opts.currency,
          startTime: opts.start,
          endTime: opts.end,
          limit: opts.limit,
          cursor: opts.cursor,
        }),
      ),
    );

  readCommand(lending, 'transactions <lending-uuid>', 'Transactions of one position (borrow, collateral, repay, …)')
    .option('--include-entries', 'include asset movements / settlements per transaction')
    .option('--limit <n>', 'rows (1-100, default 20)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <uuid>', 'transaction uuid to continue after')
    .option('--order-by <dir>', 'desc | asc', oneOf(['desc', 'asc'] as const, 'order-by'))
    .action(
      action(async (lendingUuid: string, opts) =>
        privateClient().listLendingTransactions({
          lendingUuid,
          includeEntries: opts.includeEntries || undefined,
          limit: opts.limit,
          cursor: opts.cursor,
          orderBy: opts.orderBy,
        }),
      ),
    );
}
