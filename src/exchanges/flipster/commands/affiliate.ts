import type { Command } from 'commander';
import { action, parseInteger, parseTime, readCommand } from '../../../core/cli';
import { msToNs } from '../utils';
import { parseDate, privateClient } from './shared';

export function registerAffiliateCommands(cmd: Command): void {
  const affiliate = cmd
    .command('affiliate')
    .description('Affiliate/referral reads. user-info works for any key; the rest need a registered affiliate (UserNotKol otherwise)');

  readCommand(affiliate, 'user-info', 'Your uid, own referral code and the code used at sign-up')
    .action(action(async () => privateClient().getAffiliateUserInfo()));

  readCommand(affiliate, 'referees', 'Referees under your code (offset pagination)')
    .option('--limit <n>', 'page size 1–100 (native `count`)', (v) => parseInteger(v, 'limit'), 100)
    .option('--page <n>', '1-indexed page', (v) => parseInteger(v, 'page'))
    .option('--signed-up-from <time>', 'sign-up time lower bound (inclusive)', (v) => parseTime(v, 'signed-up-from'))
    .option('--signed-up-to <time>', 'sign-up time upper bound (exclusive)', (v) => parseTime(v, 'signed-up-to'))
    .option('--referral-code <code>', "a direct sub-affiliate's code to list their referees")
    .option('--uid <uid>', 'exact-match UID')
    .option('--user-id <id>', 'exact-match user id', (v) => parseInteger(v, 'user-id'))
    .action(
      action(async (opts) =>
        privateClient().getRefereeInfo({
          count: opts.limit,
          page: opts.page,
          signedUpFrom: opts.signedUpFrom !== undefined ? msToNs(opts.signedUpFrom) : undefined,
          signedUpTo: opts.signedUpTo !== undefined ? msToNs(opts.signedUpTo) : undefined,
          referralCode: opts.referralCode,
          uid: opts.uid,
          userId: opts.userId,
        }),
      ),
    );

  readCommand(affiliate, 'history', 'Daily referee history (rewards, volume, fees, per-user details), ≤ 25 days per page')
    .option('--start-date <date>', 'YYYY-MM-DD inclusive', parseDate)
    .option('--end-date <date>', 'YYYY-MM-DD inclusive', parseDate)
    .option('--last-date <date>', 'cursor: date of the last item of the previous page', parseDate)
    .option('--username <name>', 'filter by referee username')
    .option('--user-id <id>', 'filter by referee user id (named in the docs prose, not in the OpenAPI parameters)', (v) => parseInteger(v, 'user-id'))
    .option('--referral-code <code>', "a direct sub-affiliate's code")
    .action(
      action(async (opts) =>
        privateClient().getRefereeHistory({
          startDate: opts.startDate,
          endDate: opts.endDate,
          lastDate: opts.lastDate,
          username: opts.username,
          userId: opts.userId,
          referralCode: opts.referralCode,
        }),
      ),
    );

  readCommand(affiliate, 'history-csv', 'Referee history as CSV (printed to stdout; redirect to a file)')
    .option('--start-date <date>', 'YYYY-MM-DD inclusive (omit for all time)', parseDate)
    .option('--end-date <date>', 'YYYY-MM-DD inclusive (omit for all time)', parseDate)
    .option('--username <name>', 'filter by referee username')
    .option('--user-id <id>', 'filter by referee user id (named in the docs prose, not in the OpenAPI parameters)', (v) => parseInteger(v, 'user-id'))
    .option('--referral-code <code>', "a direct sub-affiliate's code")
    .action(
      action(async (opts) => {
        const csv = await privateClient().downloadRefereeHistory({
          startDate: opts.startDate,
          endDate: opts.endDate,
          username: opts.username,
          userId: opts.userId,
          referralCode: opts.referralCode,
        });
        if (opts.json || opts.output === 'json') return { csv };
        process.stdout.write(csv.endsWith('\n') ? csv : `${csv}\n`);
        return undefined;
      }),
    );
}
