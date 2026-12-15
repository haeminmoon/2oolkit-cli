import { Argument, Command } from 'commander';
import { action, confirmWrite, oneOf, readCommand, writeCommand } from '../../../core/cli';
import { namedCode } from '../../../core/codes';
import { ActionableError } from '../../../core/errors';
import Decimal from 'decimal.js';
import { PORTFOLIO_TIME_RANGES, PRIVACY_MODES } from '../constants';
import * as R from '../requests';
import { publicKeyFromSecret } from '../signing';
import {
  accountRead,
  addProofOptions,
  configuredClient,
  ID,
  mainKeyClient,
  paged,
  parseBool,
  parseUuid,
  proofFromOpts,
  rate,
  rateSetting,
  readAccount,
  settings,
  signingClient,
  time,
} from './context';
import { sendSpec } from './order';

export const AUTO_LEND_STATES = ['enabled', 'disabled', 'default'] as const;

/** `enabled` → false (auto-lend on), `disabled` → true, `default` → null (docs: `disabled` true | false | null). */
export function autoLendValue(v: string): boolean | null {
  if (v === 'default') return null;
  if (v === 'enabled') return false;
  if (v === 'disabled') return true;
  throw new ActionableError(`state must be one of: ${AUTO_LEND_STATES.join(', ')}`);
}

/**
 * `--code` of an approval or a revocation, as typed: a code, or an error. A word that means none names nothing —
 * and must not quietly stand for the account's own code, which is what leaving the option out means.
 */
function codeOption(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const code = namedCode(value);
  if (!code) throw new ActionableError(`--code ${value}: not a builder code`, 'name the code itself, or leave --code out for the account’s own (the builderCode setting)');
  return code;
}

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Balances, settings, history and builder-code approval');

  readCommand(account, 'whoami', 'Configured account, signer and settings (no network, no secrets)').action(
    action(async () => {
      const s = settings();
      const derived = s.privateKey ? publicKeyFromSecret(s.privateKey) : undefined;
      const agent = s.agentPrivateKey ? publicKeyFromSecret(s.agentPrivateKey) : undefined;
      return {
        env: s.env,
        account: s.account ?? derived ?? '(not set)',
        walletKey: derived ? `set (${derived})` : 'not set',
        agentWallet: agent ?? 'not set',
        signer: agent ? 'agent wallet' : derived ? 'wallet key' : 'none (read-only)',
        apiKey: s.apiKey ? 'set' : 'not set',
        builderCode: s.builderCode ?? 'none',
        ...(s.builderCode ? { builderFeeRate: s.builderFeeRate ?? '(the code’s own)' } : {}),
      };
    }),
  );

  accountRead(account, 'info', 'Balance, equity, margin, fee tier, spot balances')
    .option('--full', 'add Print order equity and total account equity')
    .action(action(async (o) => configuredClient().getAccountInfo({ account: readAccount(o), full: o.full })));

  accountRead(account, 'settings', 'Non-default leverage/margin per market, privacy mode, spot settings, auto-lend').action(
    action(async (o) => configuredClient().getAccountSettings(readAccount(o))),
  );

  accountRead(account, 'trades', 'Trade (fill) history (with --builder-code and no account: every trade of that code)', { page: true, max: 4000 })
    .option('-s, --symbol <symbol>', 'filter by market')
    .option('--builder-code <code>', 'only trades carrying this builder code')
    .option('--start <time>', 'start time', time('start'))
    .option('--end <time>', 'end time', time('end'))
    .action(
      action(async (o) =>
        paged(
          await configuredClient().getTradeHistory({
            // The docs make `account` optional: with --builder-code alone this lists every trade of that code.
            account: o.builderCode && !o.account ? configuredClient().account : readAccount(o),
            symbol: o.symbol,
            builderCode: o.builderCode,
            startTime: o.start,
            endTime: o.end,
            limit: o.limit,
            cursor: o.cursor,
          }),
          o,
        ),
      ),
    );

  accountRead(account, 'funding', 'Funding payments', { page: true }).action(
    action(async (o) => paged(await configuredClient().getFundingHistory({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o)),
  );

  accountRead(account, 'equity', 'Equity and PnL history', { page: true })
    .option('--range <range>', PORTFOLIO_TIME_RANGES.join(' | '), oneOf(PORTFOLIO_TIME_RANGES, 'range'), '7d')
    .option('--start <time>', 'start time', time('start'))
    .option('--end <time>', 'end time', time('end'))
    .action(
      action(async (o) =>
        paged(
          await configuredClient().getPortfolio({
            account: readAccount(o),
            timeRange: o.range,
            startTime: o.start,
            endTime: o.end,
            limit: o.limit,
            cursor: o.cursor,
          }),
          o,
        ),
      ),
    );

  accountRead(account, 'balance-history', 'Balance events: deposits, withdrawals, transfers, funding, payouts', { page: true })
    .option('--include-trades', 'include trade events')
    .action(
      action(async (o) =>
        paged(
          await configuredClient().getBalanceHistory({ account: readAccount(o), includeTrades: o.includeTrades, limit: o.limit, cursor: o.cursor }),
          o,
        ),
      ),
    );

  accountRead(account, 'loan', 'Unified-margin loan: borrowed, interest, collateral utilization').action(
    action(async (o) => configuredClient().getAccountLoan(readAccount(o))),
  );

  accountRead(account, 'payouts', 'Payout history (affiliate/rewards)', { page: true }).action(
    action(async (o) => paged(await configuredClient().getPayoutHistory({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o)),
  );

  accountRead(account, 'activity', 'Daily activity summary (may be frontend-only on mainnet)')
    .requiredOption('--start <time>', 'start time', time('start'))
    .requiredOption('--end <time>', 'end time', time('end'))
    .action(action(async (o) => configuredClient().getDailyActivity({ account: readAccount(o), startTime: o.start, endTime: o.end })));

  // ── settings writes ──
  writeCommand(account, 'privacy <mode>', `Leaderboard privacy: ${PRIVACY_MODES.join(' | ')}`).action(
    action(async (mode: string, o) => {
      const spec = R.updateAccountSettingsRequest({ privacyMode: oneOf(PRIVACY_MODES, 'mode')(mode) });
      if (!confirmWrite(o, { exchange: ID, action: 'account.privacy', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(account, 'spot-collateral <symbol> <included>', 'Include (true) or exclude (false) a spot asset from unified-margin collateral').action(
    action(async (symbol: string, included: string, o) => {
      const spec = R.updateSpotSettingsRequest({ symbol, unifiedMarginExcluded: !parseBool(included, 'included') });
      if (!confirmWrite(o, { exchange: ID, action: 'account.spot-collateral', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(account, 'auto-lend', 'Automatic lending of idle balance')
    .addArgument(new Argument('<state>', 'enabled | disabled | default (back to the exchange default)').choices(AUTO_LEND_STATES))
    .action(
    action(async (state: string, o) => {
      const spec = R.setAutoLendDisabledRequest(autoLendValue(state));
      if (!confirmWrite(o, { exchange: ID, action: 'account.auto-lend', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  // ── builder codes ──
  accountRead(account, 'builder-approvals', 'Builder codes this account approved').action(
    action(async (o) => configuredClient().getBuilderCodeApprovals(readAccount(o))),
  );

  writeCommand(account, 'builder-approve', 'Approve a builder code (required before orders carry it)')
    .option('--code <code>', 'builder code (default: the builderCode setting)')
    .option(
      '--max-fee-rate <rate>',
      'highest fee rate you accept, as a fraction below 1, e.g. 0.0001 = 1 bp (default, for the account’s own code only: the builderMaxFeeRate setting)',
      rate('max-fee-rate'),
    )
    .action(
      action(async (o) => {
        const s = settings();
        const code = codeOption(o.code) ?? s.builderCode;
        if (!code) throw new ActionableError('no builder code: pass --code or set builderCode');
        const own = code === s.builderCode;
        // Nothing is approved on a guess: the ceiling is the person's own number. The stored one belongs to the
        // account's own code; for any other code the rate comes with the command.
        const maxFeeRate: string | undefined = o.maxFeeRate ?? (own ? rateSetting(s, 'builderMaxFeeRate') : undefined);
        if (!maxFeeRate) {
          throw new ActionableError(
            `no fee rate to approve for builder code ${code}`,
            `2oolkit ${ID} account builder-approve${own ? '' : ` --code ${code}`} --max-fee-rate <rate>   (the highest rate you accept, as a fraction: 0.0001 = 1 bp)`,
          );
        }
        const spec = R.approveBuilderCodeRequest({ builderCode: code, maxFeeRate });
        // the ceiling in the unit people think in: a rate typed as 5 for "5 bp" would be 500%
        const ceiling = `max fee rate ${maxFeeRate} = ${new Decimal(maxFeeRate).mul(100).toFixed()}% of an order’s notional${o.maxFeeRate === undefined ? ' (the builderMaxFeeRate setting)' : ''}`;
        const note = own ? `one-time: orders carry builder code ${code} (the builderCode setting) and are rejected until it is approved; ${ceiling}` : ceiling;
        if (!confirmWrite(o, { exchange: ID, action: 'account.builder-approve', request: spec, note })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(account, 'builder-revoke', 'Revoke a builder code approval')
    .option('--code <code>', 'builder code (default: the builderCode setting)')
    .action(
      action(async (o) => {
        const code = codeOption(o.code) ?? settings().builderCode;
        if (!code) throw new ActionableError('no builder code: pass --code', `2oolkit ${ID} account builder-approvals lists the codes the account has approved`);
        const spec = R.revokeBuilderCodeRequest(code);
        if (!confirmWrite(o, { exchange: ID, action: 'account.builder-revoke', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(account, 'referral-claim <code>', 'Claim a referral code (links the account to the code owner)').action(
    action(async (code: string, o) => {
      const spec = R.claimReferralCodeRequest(code);
      if (!confirmWrite(o, { exchange: ID, action: 'account.referral-claim', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  registerTwoFactorCommands(cmd);
}

function registerTwoFactorCommands(cmd: Command): void {
  const twofa = cmd
    .command('twofa')
    .description('Two-factor authentication for withdrawals (authenticator app / TOTP; passkeys work only in the Pacifica app)');

  readCommand(twofa, 'status', 'Whether 2FA is on, factors, remaining recovery keys (signed request)').action(
    action(async () => signingClient().getTwoFactorStatus()),
  );

  const mainSend = async (spec: R.PacificaRequestSpec) => mainKeyClient().execute(spec, { mainKey: true });

  addProofOptions(
    writeCommand(twofa, 'totp-begin', 'Start adding an authenticator app; returns the secret and otpauth URI')
      .requiredOption('--label <label>', 'factor name (1-64 chars)'),
  ).action(
    action(async (o) => {
      const spec = R.beginTotpEnrollmentRequest({ label: o.label, twoFactor: proofFromOpts(o) });
      if (!confirmWrite(o, { exchange: ID, action: 'twofa.totp-begin', request: spec, note: 'proof required when 2FA is already on' })) return;
      return mainSend(spec);
    }),
  );

  writeCommand(twofa, 'totp-finish', 'Confirm the authenticator app with its current code (turns 2FA on; save the recovery keys)')
    .requiredOption('--enrollment-id <uuid>', 'enrollment_id from totp-begin', parseUuid('enrollment-id'))
    .requiredOption('--code <code>', 'current 6-digit code')
    .action(
      action(async (o) => {
        const spec = R.finishTotpEnrollmentRequest({ enrollmentId: o.enrollmentId, code: o.code });
        if (!confirmWrite(o, { exchange: ID, action: 'twofa.totp-finish', request: spec })) return;
        return mainSend(spec);
      }),
    );

  addProofOptions(writeCommand(twofa, 'disable', 'Turn 2FA off and delete every factor and recovery key')).action(
    action(async (o) => {
      const proof = proofFromOpts(o);
      if (!proof) throw new ActionableError('pass --totp <code> or --recovery-key <key>');
      const spec = R.disableTwoFactorRequest(proof);
      if (!confirmWrite(o, { exchange: ID, action: 'twofa.disable', request: spec })) return;
      return mainSend(spec);
    }),
  );

  addProofOptions(writeCommand(twofa, 'remove-factor <factorId>', 'Remove one factor (not the last one)')).action(
    action(async (factorId: string, o) => {
      const proof = proofFromOpts(o);
      if (!proof) throw new ActionableError('pass --totp <code> or --recovery-key <key>');
      const spec = R.removeTwoFactorFactorRequest({ factorId, proof });
      if (!confirmWrite(o, { exchange: ID, action: 'twofa.remove-factor', request: spec })) return;
      return mainSend(spec);
    }),
  );

  writeCommand(twofa, 'rename-factor <factorId>', 'Rename a factor (no proof needed)')
    .requiredOption('--label <label>', 'new name')
    .action(
      action(async (factorId: string, o) => {
        const spec = R.renameTwoFactorFactorRequest({ factorId, label: o.label });
        if (!confirmWrite(o, { exchange: ID, action: 'twofa.rename-factor', request: spec })) return;
        return mainSend(spec);
      }),
    );

  addProofOptions(writeCommand(twofa, 'regenerate-recovery-keys', 'Replace all recovery keys with a new set of 10')).action(
    action(async (o) => {
      const proof = proofFromOpts(o);
      if (!proof) throw new ActionableError('pass --totp <code> or --recovery-key <key>');
      const spec = R.regenerateRecoveryKeysRequest(proof);
      if (!confirmWrite(o, { exchange: ID, action: 'twofa.regenerate-recovery-keys', request: spec })) return;
      return mainSend(spec);
    }),
  );
}

