import type { Command } from 'commander';
import { endpoint, P, writeEndpoint } from './shared';
import { accountId } from './wallet';

export function registerSubaccountCommands(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Sub-accounts: list, balances, transfers, API keys (master account key)');

  endpoint(sub, {
    cmd: 'list',
    desc: 'Sub-accounts',
    auth: true,
    params: [
      { name: 'enable', desc: 'true normal, false frozen', choices: ['true', 'false'] },
      { name: 'subAcct', desc: 'sub-account name' },
      P.after('created earlier than this ts'),
      P.before('created later than this ts'),
      P.limit(),
    ],
    run: (c, p) => c.getSubAccountList(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'create <subAcct>',
    desc: 'Create a sub-account',
    action: 'subaccount.create',
    params: [
      { name: 'type', desc: '1 standard, 5 custody (Copper), 12 custody (Komainu)', default: '1' },
      { name: 'label', desc: 'notes' },
      { name: 'pwd', desc: 'login password (KYB users only)' },
    ],
    run: (c, p) => c.createSubAccount(p as never),
  });

  endpoint(sub, {
    cmd: 'trading-balance <subAcct>',
    desc: 'Sub-account trading account balance',
    auth: true,
    run: (c, p) => c.getSubAccountTradingBalance(p as never),
  });

  endpoint(sub, {
    cmd: 'funding-balance <subAcct>',
    desc: 'Sub-account funding account balance',
    auth: true,
    params: [P.ccy(false, 'currencies, up to 20')],
    run: (c, p) => c.getSubAccountFundingBalance(p as never),
  });

  endpoint(sub, {
    cmd: 'max-withdrawal <subAcct>',
    desc: 'Sub-account max transferable amounts',
    auth: true,
    params: [P.ccy(false, 'currencies, up to 20')],
    run: (c, p) => c.getSubAccountMaxWithdrawal(p as never),
  });

  endpoint(sub, {
    cmd: 'transfers',
    desc: 'Master ↔ sub-account transfer history (type 0 master→sub, 1 sub→master)',
    auth: true,
    params: [P.ccy(false, 'currency'), { name: 'type', desc: 'direction', choices: ['0', '1'] }, { name: 'subAcct', desc: 'sub-account name' }, P.after('earlier than this ts'), P.before('later than this ts'), P.limit()],
    run: (c, p) => c.getSubAccountBills(p as never),
  });

  endpoint(sub, {
    cmd: 'managed-transfers',
    desc: 'Managed (custody) sub-account transfer history',
    auth: true,
    params: [
      P.ccy(false, 'currency'),
      { name: 'type', desc: 'direction', choices: ['0', '1'] },
      { name: 'subAcct', desc: 'sub-account name' },
      { name: 'subUid', desc: 'sub-account UID' },
      P.after('earlier than this ts'),
      P.before('later than this ts'),
      P.limit(),
    ],
    run: (c, p) => c.getManagedSubAccountBills(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'transfer',
    desc: 'Transfer between two sub-accounts (master key). Master ↔ sub: `wallet transfer --type 1|2`',
    action: 'subaccount.transfer',
    params: [
      P.ccy(true, 'currency'),
      { name: 'amt', desc: 'amount', kind: 'dec', required: true },
      { name: 'from', desc: 'funding | trading (6 | 18) of the source sub-account', required: true, choices: ['funding', 'trading', '6', '18'] },
      { name: 'to', desc: 'funding | trading (6 | 18) of the destination sub-account', required: true, choices: ['funding', 'trading', '6', '18'] },
      { name: 'fromSubAccount', desc: 'source sub-account', required: true },
      { name: 'toSubAccount', desc: 'destination sub-account', required: true },
      { name: 'loanTrans', desc: 'allow borrowed coins', kind: 'flag' },
      { name: 'omitPosRisk', desc: 'ignore position risk (Portfolio margin)', kind: 'flag' },
    ],
    build: (p) => ({
      ...p,
      from: accountId(p.from, '--from'),
      to: accountId(p.to, '--to'),
      loanTrans: p.loanTrans ? true : undefined,
      omitPosRisk: p.omitPosRisk ? 'true' : undefined,
    }),
    run: (c, p) => c.subAccountTransfer(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'set-transfer-out <subAcct>',
    desc: 'Allow/deny a sub-account to transfer out to other sub-accounts (subAcct: up to 20, comma separated)',
    action: 'subaccount.set-transfer-out',
    params: [{ name: 'canTransOut', desc: 'true (default) | false', choices: ['true', 'false'] }],
    build: (p) => ({ subAcct: p.subAcct, canTransOut: p.canTransOut === undefined ? undefined : p.canTransOut === 'true' }),
    run: (c, p) => c.setSubAccountTransferOut(p as never),
  });

  endpoint(sub, {
    cmd: 'apikey <subAcct>',
    desc: 'Sub-account API keys (label, perm, ip)',
    auth: true,
    params: [{ name: 'apiKey', desc: 'one API key' }],
    run: (c, p) => c.getSubAccountApiKey(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'apikey-create <subAcct>',
    desc: 'Create a sub-account API key',
    action: 'subaccount.apikey-create',
    params: [
      { name: 'label', desc: 'key label', required: true },
      { name: 'passphrase', desc: 'key passphrase (8-32 chars incl. number, upper, lower, special)', required: true },
      { name: 'perm', desc: 'read_only | trade (comma separated)' },
      { name: 'ip', desc: 'bound IPs, comma separated (up to 20)' },
    ],
    run: (c, p) => c.createSubAccountApiKey(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'apikey-modify <subAcct>',
    desc: 'Modify a sub-account API key (label / perm / ip; --ip "" unbinds all IPs)',
    action: 'subaccount.apikey-modify',
    params: [{ name: 'apiKey', desc: 'API key', required: true }, { name: 'label', desc: 'new label' }, { name: 'perm', desc: 'read_only | trade' }, { name: 'ip', desc: 'bound IPs, comma separated' }],
    run: (c, p) => c.modifySubAccountApiKey(p as never),
  });

  writeEndpoint(sub, {
    cmd: 'apikey-delete <subAcct>',
    desc: 'Delete a sub-account API key',
    action: 'subaccount.apikey-delete',
    params: [{ name: 'apiKey', desc: 'API key', required: true }],
    run: (c, p) => c.deleteSubAccountApiKey(p as never),
  });

  endpoint(sub, {
    cmd: 'custody-list',
    desc: 'Custody trading sub-accounts',
    auth: true,
    params: [{ name: 'subAcct', desc: 'sub-account name' }],
    run: (c, p) => c.getCustodySubAccountList(p as never),
  });
}
