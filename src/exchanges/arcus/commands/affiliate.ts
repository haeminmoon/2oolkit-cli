import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseInteger, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { validateReferralCode } from '../client';
import { ID, makeClient, parseAddress, publicClient } from './shared';

/**
 * Referral / affiliate group. Public reads take any address; "signed" reads are Scheme-2 signed GETs scoped to
 * the configured key's own address. Writes (Scheme 2, body `address` = the key's master address) go through
 * confirmWrite: create/rename/revoke a code, set the kickback, register under a code, redeem an invite, claim.
 */
export function registerAffiliateCommands(cmd: Command): void {
  const aff = cmd.command('affiliate').description('Referral / affiliate program: codes, referees, commissions, invite codes');

  readCommand(aff, 'referrer', 'Referral code this address registered under (null when none)')
    .option('--address <0x…>', 'address (default: configured)', parseAddress)
    .action(action(async (opts) => makeClient().getMyReferrer(opts.address)));

  readCommand(aff, 'code-available <code>', 'Whether a referral code is still free (advisory)').action(
    action(async (code: string) => publicClient().checkReferralCodeAvailable(code)),
  );

  readCommand(aff, 'leaderboard', 'Top affiliates by lifetime commission')
    .option('--limit <n>', 'rows (≤ 100)', (v) => parseInteger(v, 'limit'))
    .action(action(async (opts) => publicClient().getAffiliateLeaderboard(opts.limit)));

  readCommand(aff, 'info', 'Own affiliate info: code, tier, commission totals (signed)').action(action(async () => makeClient().getAffiliateInfo()));

  readCommand(aff, 'code', 'Own referral code (signed; empty when not an affiliate)').action(action(async () => makeClient().getAffiliateCode()));

  readCommand(aff, 'referees', 'Own T1/T2/T3 downline (signed)')
    .option('--parent <0x…>', 'page the downline under one referee', parseAddress)
    .option('--start <time>', 'boundAt from', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'boundAt to', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'rows (≤ 1000)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <c>', 'nextCursor of the previous page')
    .action(
      action(async (opts) => makeClient().getReferees({ parent: opts.parent, from: opts.start, to: opts.end, limit: opts.limit, cursor: opts.cursor })),
    );

  readCommand(aff, 'commissions', 'Own per-fill commission events (signed)')
    .option('--start <time>', 'from', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'to', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'rows (≤ 1000)', (v) => parseInteger(v, 'limit'))
    .option('--cursor <c>', 'nextCursor of the previous page')
    .action(action(async (opts) => makeClient().getReferralCommissions({ from: opts.start, to: opts.end, limit: opts.limit, cursor: opts.cursor })));

  readCommand(aff, 'claims', 'Own commission claim history (signed)')
    .option('--start <time>', 'from', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'to', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'rows (≤ 1000)', (v) => parseInteger(v, 'limit'))
    .action(action(async (opts) => makeClient().getReferralClaims({ from: opts.start, to: opts.end, limit: opts.limit })));

  readCommand(aff, 'claim <id>', 'One claim by id (= on-chain transferId; signed)').action(action(async (id: string) => makeClient().getReferralClaimStatus(id)));

  readCommand(aff, 'invite-codes', 'Own earned invite codes (signed)')
    .option('--status <s>', 'available | used', oneOf(['available', 'used'] as const, 'status'))
    .option('--limit <n>', 'page size (≤ 500)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'skip this many', (v) => parseInteger(v, 'offset'))
    .action(action(async (opts) => makeClient().getInviteCodes({ status: opts.status, limit: opts.limit, offset: opts.offset })));

  // ── writes ──
  const code = (v: string) => validateReferralCode(v.trim().toUpperCase());
  const bps = (v: string) => parseInteger(v, 'kickback-bps');

  writeCommand(aff, 'create-code <code>', 'Become an affiliate: create your referral code (A-Z 0-9 _ -, 1-32)')
    .requiredOption('--kickback-bps <bps>', 'share of commission passed to referees, 0-5000 bps', bps)
    .action(
      action(async (c: string, opts) => {
        const params = { code: code(c), kickbackBps: opts.kickbackBps };
        if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.createCode', request: params })) return;
        return makeClient().createReferralCode(params);
      }),
    );

  writeCommand(aff, 'rename-code <code>', 'Rename your referral code in place').action(
    action(async (c: string, opts) => {
      const params = { code: code(c) };
      if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.modifyCode', request: params })) return;
      return makeClient().modifyReferralCode(params);
    }),
  );

  writeCommand(aff, 'revoke-code', 'Revoke your referral code (existing referees stay bound)').action(
    action(async (opts) => {
      if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.revokeCode', request: {} })) return;
      return makeClient().revokeReferralCode();
    }),
  );

  writeCommand(aff, 'set-kickback <bps>', 'Set the referee kickback of your code (0-5000 bps)').action(
    action(async (b: string, opts) => {
      const params = { kickbackBps: bps(b) };
      if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.kickback', request: params })) return;
      return makeClient().updateKickback(params);
    }),
  );

  writeCommand(aff, 'register <code>', 'Register as a referee under a referral code').action(
    action(async (c: string, opts) => {
      const params = { code: code(c) };
      if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.registerAffiliate', request: params })) return;
      return makeClient().registerAffiliate(params);
    }),
  );

  writeCommand(aff, 'redeem-invite <inviteCode>', 'Redeem a single-use invite code to gain trading access').action(
    action(async (inviteCode: string, opts) => {
      const params = { inviteCode };
      if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.redeemInvite', request: params })) return;
      return makeClient().redeemInvite(params);
    }),
  );

  writeCommand(aff, 'claim-commission', 'Claim accrued affiliate commission')
    .option('--cutoff-fill-id <id>', 'optimistic check: must equal the server-computed cutoff', (v) => parseInteger(v, 'cutoff-fill-id'))
    .option('--amount-quantums <n>', 'optimistic check: must equal the pending balance in quantums', (v) => parseInteger(v, 'amount-quantums'))
    .action(
      action(async (opts) => {
        const params = { cutoffFillId: opts.cutoffFillId, amountQuantums: opts.amountQuantums };
        if (!confirmWrite(opts, { exchange: ID, action: 'affiliate.claim', request: params })) return;
        return makeClient().claimCommission(params);
      }),
    );
}
