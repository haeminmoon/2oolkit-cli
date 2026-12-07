import type { Command } from 'commander';
import { action, confirmWrite, readCommand, secretOption, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { ID, int, json, oneOfLower, privateClient, send, view, withExtra } from './shared';

export function registerSubaccount(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Sub accounts and their API keys (master key required)');

  readCommand(sub, 'list', 'Sub UIDs (up to 10k)').action(action(async (opts) => view(opts, await privateClient().getSubUidListLimited())));

  readCommand(sub, 'list-all', 'Sub UIDs, paginated')
    .option('--page-size <n>', 'rows per page (≤100)', int('page-size'))
    .option('--cursor <cursor>', 'nextCursor')
    .action(action(async (opts) => view(opts, await privateClient().getSubUidListUnlimited({ pageSize: opts.pageSize, nextCursor: opts.cursor }))));

  readCommand(sub, 'custodial', 'Fund custodial sub accounts')
    .option('--page-size <n>', 'rows per page (≤100)', int('page-size'))
    .option('--cursor <cursor>', 'nextCursor')
    .action(action(async (opts) => view(opts, await privateClient().getFundCustodialSubAccounts({ pageSize: opts.pageSize, nextCursor: opts.cursor }))));

  readCommand(sub, 'wallet-type', 'Wallet types of this UID or sub UIDs')
    .option('--member-ids <uids>', 'sub UIDs, comma separated')
    .action(action(async (opts) => privateClient().getUidWalletType({ memberIds: opts.memberIds })));

  writeCommand(sub, 'create', 'Create a sub UID')
    .requiredOption('--username <name>', '6-16 chars, letters and digits')
    .option('--type <type>', 'normal | custodial', oneOfLower(['normal', 'custodial'] as const, 'type'), 'normal')
    .option('--password <password>', '8-30 chars incl. digits, upper and lower case ("-" reads it from standard input)')
    .option('--quick-login', 'enable quick login')
    .option('--note <note>', 'remark')
    .action(
      action(async (opts) => {
        const req = withExtra({
          username: opts.username,
          memberType: (opts.type === 'custodial' ? 6 : 1) as 1 | 6,
          password: secretOption(opts.password, '--password'),
          switch: opts.quickLogin ? (1 as const) : undefined,
          note: opts.note,
        });
        // never echo the password in the dry-run preview
        const preview = withExtra({ ...req, password: req.password ? '***' : undefined });
        if (!confirmWrite(opts, { exchange: ID, action: 'subaccount.create', request: preview })) return;
        return privateClient().createSubUid(req);
      }),
    );

  for (const [name, frozen] of [
    ['freeze', 1],
    ['unfreeze', 0],
  ] as const) {
    writeCommand(sub, `${name} <uid>`, `${name === 'freeze' ? 'Freeze' : 'Unfreeze'} a sub UID`).action(
      action(async (uid: string, opts) => {
        const req = { subuid: int('uid')(uid), frozen: frozen as 0 | 1 };
        return send(opts, `subaccount.${name}`, req, () => privateClient().freezeSubUid(req));
      }),
    );
  }

  writeCommand(sub, 'delete <uid>', 'Delete a sub UID (must be empty)').action(
    action(async (uid: string, opts) => send(opts, 'subaccount.delete', { subMemberId: uid }, () => privateClient().deleteSubUid({ subMemberId: uid }))),
  );

  readCommand(sub, 'api-keys <uid>', 'API keys of a sub UID')
    .option('--limit <n>', 'rows (≤20)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(action(async (uid: string, opts) => view(opts, await privateClient().getSubApiKeys({ subMemberId: uid, limit: opts.limit, cursor: opts.cursor }))));

  writeCommand(sub, 'create-api-key', 'Create an API key for a sub UID')
    .requiredOption('--uid <uid>', 'sub UID', int('uid'))
    .requiredOption('--permissions <json>', 'e.g. {"ContractTrade":["Order","Position"],"Spot":["SpotTrade"]}', json('permissions'))
    .option('--read-only', 'read-only key (default read-write)')
    .option('--ips <ips>', 'bound IPs, comma separated (unbound keys expire after 90 days)')
    .option('--note <note>', 'remark')
    .action(
      action(async (opts) => {
        if (!opts.permissions || typeof opts.permissions !== 'object') throw new ActionableError('--permissions must be a JSON object');
        const req = withExtra({ subuid: opts.uid, readOnly: (opts.readOnly ? 1 : 0) as 0 | 1, permissions: opts.permissions, ips: opts.ips, note: opts.note });
        return send(opts, 'subaccount.create-api-key', req, () => privateClient().createSubApiKey(req), 'the response contains the new secret — store it safely');
      }),
    );

  writeCommand(sub, 'update-api-key', 'Modify a sub API key (master: pass --apikey)')
    .option('--apikey <key>', 'sub API key (required with a master key)')
    .option('--read-only <0|1>', '0 read-write, 1 read-only', oneOfLower(['0', '1'] as const, 'read-only'))
    .option('--ips <ips>', 'bound IPs, comma separated')
    .option('--permissions <json>', 'full permissions object to keep', json('permissions'))
    .action(
      action(async (opts) => {
        const req = withExtra({ apikey: opts.apikey, readOnly: opts.readOnly === undefined ? undefined : (Number(opts.readOnly) as 0 | 1), ips: opts.ips, permissions: opts.permissions });
        return send(opts, 'subaccount.update-api-key', req, () => privateClient().modifySubApiKey(req));
      }),
    );

  writeCommand(sub, 'delete-api-key', 'Delete a sub API key (master: pass --apikey)')
    .option('--apikey <key>', 'sub API key')
    .action(
      action(async (opts) => {
        const req = withExtra({ apikey: opts.apikey });
        return send(opts, 'subaccount.delete-api-key', req, () => privateClient().deleteSubApiKey(req));
      }),
    );

  writeCommand(sub, 'demo-account', 'Create (or return) the demo trading account of this UID (call on mainnet)').action(
    action(async (opts) => send(opts, 'subaccount.demo-account', {}, () => privateClient().createDemoAccount())),
  );
}
