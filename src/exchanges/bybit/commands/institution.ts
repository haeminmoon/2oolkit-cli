import type { Command } from 'commander';
import { action, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { API_LIMIT_BIZ_TYPES } from '../constants';
import type { ApiRateLimitSetItem } from '../types';
import { int, json, oneOfLower, pageOpts, privateClient, send, view } from './shared';

const UIDS = /^\d+(,\d+)*$/;

/**
 * `rate-limit set` flags → POST /v5/apilimit/set body. Either one entry from --uids/--biz-type/--rate,
 * or several from --list (native JSON array).
 */
export function buildApiRateLimitSet(o: { uids?: string; bizType?: string; rate?: number; list?: unknown }): { list: ApiRateLimitSetItem[] } {
  let list: unknown[];
  if (o.list !== undefined) {
    if (o.uids || o.bizType || o.rate !== undefined) throw new ActionableError('use --list or --uids/--biz-type/--rate, not both');
    if (!Array.isArray(o.list) || !o.list.length) throw new ActionableError('--list must be a non-empty JSON array');
    list = o.list;
  } else {
    if (!o.uids || !o.bizType || o.rate === undefined) throw new ActionableError('pass --uids, --biz-type and --rate (or --list)');
    list = [{ uids: o.uids, bizType: o.bizType, rate: o.rate }];
  }
  return {
    list: list.map((raw, i) => {
      const it = raw as Record<string, unknown>;
      const uids = String(it?.uids ?? '').replace(/\s+/g, '');
      if (!UIDS.test(uids)) throw new ActionableError(`item ${i}: uids must be comma-separated numeric UIDs`);
      const bizType = String(it.bizType ?? '').toUpperCase();
      if (!(API_LIMIT_BIZ_TYPES as readonly string[]).includes(bizType)) throw new ActionableError(`item ${i}: bizType must be one of: ${API_LIMIT_BIZ_TYPES.join(', ')}`);
      const rate = Number(it.rate);
      if (!Number.isInteger(rate) || rate < 1) throw new ActionableError(`item ${i}: rate must be a positive whole number (requests per second)`);
      return { uids, bizType: bizType as ApiRateLimitSetItem['bizType'], rate };
    }),
  };
}

/** API rate-limit management for institutional ("Pro") accounts and the dedicated-connection info endpoints. */
export function registerInstitution(cmd: Command): void {
  const rl = cmd.command('rate-limit').description('API rate limits per UID for institutional accounts (docs /v5/rate-limit/rules-for-pros; credentials required)');

  writeCommand(rl, 'set', 'Set per-second API rate limits for UIDs')
    .option('--uids <uids>', 'comma-separated UIDs')
    .option('--biz-type <type>', API_LIMIT_BIZ_TYPES.join(' | '), (v) => oneOfLower(API_LIMIT_BIZ_TYPES, 'biz-type')(v.toUpperCase()))
    .option('--rate <n>', 'requests per second', int('rate'))
    .option('--list <json>', 'several entries: [{"uids":"1,2","bizType":"SPOT","rate":50}]', json('list'))
    .action(
      action(async (opts) => {
        const req = buildApiRateLimitSet(opts);
        return send(opts, 'rate-limit.set', req, () => privateClient().setApiRateLimit(req));
      }),
    );

  readCommand(rl, 'get <uids>', 'Rate limits of the given UIDs (comma separated)').action(
    action(async (uids: string) => {
      if (!UIDS.test(uids)) throw new ActionableError('uids must be comma-separated numeric UIDs');
      return privateClient().getApiRateLimit({ uids });
    }),
  );

  pageOpts(readCommand(rl, 'all', 'Rate limits of every master and sub account'), 1000)
    .option('--uids <uids>', 'restrict to these UIDs (comma separated)')
    .action(action(async (opts) => privateClient().getAllApiRateLimits({ uids: opts.uids, limit: opts.limit, cursor: opts.cursor })));

  readCommand(rl, 'cap', 'Total rate-limit quota of the institution per business type').action(action(async () => privateClient().getApiRateLimitCap()));

  const ins = cmd.command('institution').description('Dedicated institutional connection info (docs /v5/institution; credentials required)');

  readCommand(ins, 'connection-limit', 'JSON / SBE connection limits and current usage per dedicated endpoint').action(action(async () => privateClient().getInsConnectionLimit()));

  readCommand(ins, 'ips', 'IPs of the dedicated connection (for allow-listing)').action(action(async () => privateClient().getInsWhitelistIp()));

  pageOpts(readCommand(ins, 'ip-changelog', 'Change log of the dedicated connection IPs'), 50)
    .option('--start <time>', 'start time (epoch ms/s or date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (epoch ms/s or date)', (v) => parseTime(v, 'end'))
    .action(
      action(async (opts) =>
        view(opts, await privateClient().getInsIpChangelog({ startTime: opts.start === undefined ? undefined : String(opts.start), endTime: opts.end === undefined ? undefined : String(opts.end), limit: opts.limit, cursor: opts.cursor })),
      ),
    );
}
