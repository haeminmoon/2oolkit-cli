import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, oneOf, parseDecimal, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import type { GrvtClient } from '../client';
import { POSITION_CLOSE_STATUSES, POSITION_MARGIN_TYPES, type GrvtPositionMarginType } from '../constants';
import { ID, kindFrom, page, privateClient, rangeFrom, subAccount, withKind, withRange, withSub } from './shared';

const marginType = (v: string) => oneOf(POSITION_MARGIN_TYPES, 'margin type')(v.toUpperCase());
const marginTypes = (v: string) => parseList(v).map(marginType);
const closeStatuses = (v: string) => parseList(v).map((s) => oneOf(POSITION_CLOSE_STATUSES, 'status')(s.toUpperCase()));

/** Current leverage + margin type of an instrument (get_all_initial_leverage). */
export async function currentLeverage(client: GrvtClient, instrument: string, subAccountId: string) {
  const res = await client.getAllInitialLeverage({ subAccountId });
  const rows: { instrument: string; leverage?: string; margin_type?: string }[] = Array.isArray(res) ? res : (res?.results ?? res?.result ?? []);
  const row = rows.find((r) => r.instrument === instrument);
  if (!row) throw new ActionableError(`no leverage setting found for ${instrument}`, 'pass both --leverage and --margin-type');
  return { leverage: row.leverage, marginType: row.margin_type as GrvtPositionMarginType | undefined };
}

export function registerPosition(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage, margin mode and isolated margin (credentials required)');

  withSub(withKind(readCommand(position, 'list', 'Open positions'))).action(
    action(async (opts) => privateClient().getPositions({ ...kindFrom(opts), subAccountId: opts.subAccount })),
  );

  withSub(withRange(withKind(readCommand(position, 'history', 'Closed / liquidated / partially closed positions (paginated)'))))
    .option('--status <statuses>', `comma list: ${POSITION_CLOSE_STATUSES.join(', ')}`, closeStatuses)
    .option('--long', 'long positions only')
    .option('--short', 'short positions only')
    .option('--margin-type <types>', 'comma list: ISOLATED, CROSS', marginTypes)
    .action(
      action(async (opts) =>
        page(
          await privateClient().getPositionHistory({
            ...kindFrom(opts),
            ...rangeFrom(opts),
            status: opts.status,
            isLong: opts.long,
            isShort: opts.short,
            marginType: opts.marginType,
            subAccountId: opts.subAccount,
          }),
          opts,
        ),
      ),
    );

  withSub(readCommand(position, 'leverages', 'Leverage, min/max leverage and margin type per instrument')).action(
    action(async (opts) => {
      const res = await privateClient().getAllInitialLeverage({ subAccountId: opts.subAccount });
      return isJson(opts) ? res : (res?.results ?? res);
    }),
  );

  withSub(
    writeCommand(position, 'leverage', 'Set leverage of an instrument (set_position_config, signed)')
      .requiredOption('-s, --symbol <instrument>', 'instrument')
      .requiredOption('-l, --leverage <x>', 'leverage, e.g. 10', (v) => parseDecimal(v, 'leverage'))
      .option('--margin-type <type>', 'CROSS | ISOLATED (default: keep the current one)', marginType),
  ).action(
    action(async (opts) => {
      const sub = subAccount(opts);
      const req = { sub_account_id: sub, instrument: opts.symbol, margin_type: opts.marginType ?? '(current)', leverage: opts.leverage };
      if (!confirmWrite(opts, { exchange: ID, action: 'position.leverage', request: req })) return;
      const client = privateClient();
      const mt = opts.marginType ?? (await currentLeverage(client, opts.symbol, sub)).marginType ?? 'CROSS';
      return client.setPositionConfig({ instrument: opts.symbol, marginType: mt, leverage: opts.leverage, subAccountId: sub });
    }),
  );

  withSub(
    writeCommand(position, 'margin-mode', 'Switch an instrument between CROSS and ISOLATED margin (set_position_config, signed)')
      .requiredOption('-s, --symbol <instrument>', 'instrument')
      .requiredOption('--mode <type>', 'CROSS | ISOLATED', marginType)
      .option('-l, --leverage <x>', 'leverage (default: keep the current one)', (v) => parseDecimal(v, 'leverage')),
  ).action(
    action(async (opts) => {
      const sub = subAccount(opts);
      const req = { sub_account_id: sub, instrument: opts.symbol, margin_type: opts.mode, leverage: opts.leverage ?? '(current)' };
      if (!confirmWrite(opts, { exchange: ID, action: 'position.margin-mode', request: req })) return;
      const client = privateClient();
      const lev = opts.leverage ?? (await currentLeverage(client, opts.symbol, sub)).leverage;
      if (!lev) throw new ActionableError('could not read the current leverage', 'pass --leverage');
      return client.setPositionConfig({ instrument: opts.symbol, marginType: opts.mode, leverage: lev, subAccountId: sub });
    }),
  );

  const marginCmd = (name: string, desc: string, sign: 1 | -1) =>
    withSub(
      writeCommand(position, name, desc)
        .requiredOption('-s, --symbol <instrument>', 'instrument')
        .requiredOption('--amount <amount>', 'amount in the quote currency', (v) => parseDecimal(v, 'amount')),
    ).action(
      action(async (opts) => {
        if (new Decimal(opts.amount).lte(0)) throw new ActionableError('--amount must be positive');
        const amount = sign === 1 ? opts.amount : new Decimal(opts.amount).neg().toFixed();
        const req = { sub_account_id: subAccount(opts), instrument: opts.symbol, amount };
        if (!confirmWrite(opts, { exchange: ID, action: `position.${name}`, request: req })) return;
        return privateClient().addPositionMargin({ instrument: opts.symbol, amount, subAccountId: req.sub_account_id });
      }),
    );
  marginCmd('add-margin', 'Add margin to an isolated position (signed)', 1);
  marginCmd('remove-margin', 'Remove margin from an isolated position (signed)', -1);

  withSub(readCommand(position, 'margin-limits', 'How much isolated margin can be added / removed').requiredOption('-s, --symbol <instrument>', 'instrument')).action(
    action(async (opts) => privateClient().getPositionMarginLimits({ instrument: opts.symbol, subAccountId: opts.subAccount })),
  );

  withSub(withRange(withKind(readCommand(position, 'funding-payments', 'Funding payment history (paginated)'))))
    .option('-s, --symbol <instrument>', 'instrument filter')
    .action(
      action(async (opts) =>
        page(
          await privateClient().getFundingPaymentHistory({ instrument: opts.symbol, ...kindFrom(opts), ...rangeFrom(opts), subAccountId: opts.subAccount }),
          opts,
        ),
      ),
    );

  withSub(
    writeCommand(position, 'set-initial-leverage', 'DEPRECATED endpoint (use `position leverage`); kept for completeness')
      .requiredOption('-s, --symbol <instrument>', 'instrument')
      .requiredOption('-l, --leverage <x>', 'leverage', (v) => parseDecimal(v, 'leverage')),
  ).action(
    action(async (opts) => {
      const req = { sub_account_id: subAccount(opts), instrument: opts.symbol, leverage: opts.leverage };
      if (!confirmWrite(opts, { exchange: ID, action: 'position.set-initial-leverage', request: req, note: 'deprecated by GRVT' })) return;
      return privateClient().setInitialLeverage({ instrument: opts.symbol, leverage: opts.leverage, subAccountId: req.sub_account_id });
    }),
  );
}
