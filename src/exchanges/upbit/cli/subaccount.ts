import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { UPBIT_TRANSFER_STATES } from '../constants';
import type { UpbitPocketTransferListParams } from '../types';
import { maxItems, parseRequestIdentifier } from './builders';
import { ID, privateClient, timeArg } from './shared';

/**
 * Pockets = Upbit sub-accounts (1 main pocket + up to 5 sub-pockets, each with its own API keys
 * and rate-limit budget). Main-pocket keys manage every pocket; sub-pocket keys only move their own assets.
 */
function transferHistoryFlags(cmd: Command): Command {
  return cmd
    .option('--states <states>', `${UPBIT_TRANSFER_STATES.join(',')}`, (v) => {
      const list = parseList(v);
      for (const x of list) oneOf(UPBIT_TRANSFER_STATES, 'states')(x);
      return list;
    })
    .option('--uuids <uuids>', 'transfer uuids, comma separated (max 20)', parseList)
    .option('--client-ids <ids>', 'client identifiers, comma separated (max 20)', parseList)
    .option('--start <time>', 'window start (epoch ms/s or date)', timeArg('start'))
    .option('--end <time>', 'window end (max 7 days after start)', timeArg('end'))
    .option('-c, --currency <ccy>', 'currency filter')
    .option('--limit <n>', 'rows (default 20, max 100)', (v) => parseInteger(v, 'limit'))
    .option('--order-by <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'order-by'));
}

function transferHistoryParams(opts: Record<string, any>): UpbitPocketTransferListParams {
  maxItems(opts.uuids, 20, '--uuids');
  maxItems(opts.clientIds, 20, '--client-ids');
  return {
    states: opts.states,
    uuids: opts.uuids,
    identifiers: opts.clientIds,
    startTime: opts.start,
    endTime: opts.end,
    currency: opts.currency,
    limit: opts.limit,
    orderBy: opts.orderBy,
  };
}

export function registerSubaccountCommands(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Pockets (sub-accounts): list, balances, API keys, transfers');

  readCommand(sub, 'list', 'Main pocket and sub-pockets (uuid, name)').action(action(async () => privateClient().listPockets()));

  readCommand(sub, 'api-keys', 'API keys per pocket (main-pocket key)')
    .option('--uuids <uuids>', 'pocket uuids, comma separated', parseList)
    .option('--include-expired', 'include expired keys')
    .action(action(async (opts) => privateClient().listPocketApiKeys({ uuids: opts.uuids, includeExpired: opts.includeExpired })));

  readCommand(sub, 'balance <uuid>', 'Balances of one sub-pocket (main-pocket key)')
    .action(action(async (uuid: string) => privateClient().getSubPocketBalance(uuid)));

  writeCommand(sub, 'transfer', 'Move assets between pockets (main-pocket key)')
    .requiredOption('--to <uuid>', 'receiving pocket uuid')
    .option('--from <uuid>', 'sending pocket uuid (default: the key’s pocket)')
    .requiredOption('-c, --currency <ccy>', 'asset, e.g. KRW or BTC')
    .requiredOption('--amount <amount>', 'amount', (v) => parseDecimal(v, 'amount'))
    .option('--client-id <id>', 'client identifier → identifier (1-64 chars: letters, digits, _ . -)', parseRequestIdentifier)
    .action(
      action(async (opts) => {
        const params = { from: opts.from, to: opts.to, currency: opts.currency, amount: opts.amount, identifier: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'subaccount.transfer', request: params })) return;
        return privateClient().universalTransfer(params);
      }),
    );

  transferHistoryFlags(readCommand(sub, 'transfers', 'Transfers made with a main-pocket key'))
    .option('--from <uuid>', 'sending pocket uuid')
    .option('--to <uuid>', 'receiving pocket uuid')
    .action(
      action(async (opts) => privateClient().listUniversalTransfers({ ...transferHistoryParams(opts), from: opts.from, to: opts.to })),
    );

  writeCommand(sub, 'sub-transfer', 'Move assets out of the calling sub-pocket (sub-pocket key)')
    .option('--to <uuid>', 'receiving pocket uuid (default: main pocket)')
    .requiredOption('-c, --currency <ccy>', 'asset, e.g. KRW or BTC')
    .requiredOption('--amount <amount>', 'amount', (v) => parseDecimal(v, 'amount'))
    .option('--client-id <id>', 'client identifier → identifier (1-64 chars: letters, digits, _ . -)', parseRequestIdentifier)
    .action(
      action(async (opts) => {
        const params = { to: opts.to, currency: opts.currency, amount: opts.amount, identifier: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'subaccount.sub-transfer', request: params })) return;
        return privateClient().subPocketTransfer(params);
      }),
    );

  transferHistoryFlags(readCommand(sub, 'sub-transfers', 'Transfers of the calling sub-pocket'))
    .option('--direction <dir>', 'in | out | all', oneOf(['in', 'out', 'all'] as const, 'direction'))
    .action(action(async (opts) => privateClient().listSubPocketTransfers({ ...transferHistoryParams(opts), direction: opts.direction })));
}
