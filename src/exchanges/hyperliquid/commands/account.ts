import { randomBytes } from 'crypto';
import type { Command } from 'commander';
import { action, confirmWrite, oneOf, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  agentEnableDexAbstractionAction,
  agentSetAbstractionAction,
  claimRewardsAction,
  gossipPriorityBidAction,
  reserveRequestWeightAction,
  setReferrerAction,
} from '../actions';
import { approveAgentFields } from '../client';
import { ABSTRACTIONS, DEFAULT_BUILDER_ADDRESS } from '../constants';
import { addressFromPrivateKey } from '../signing';
import {
  actionOptions,
  address,
  ID,
  integer,
  loadSettings,
  maxFeeRateIssue,
  publicClient,
  readUser,
  sendL1,
  sendUserSigned,
  time,
  tradeClient,
  withExpiry,
  withUser,
} from './shared';

/** approveAgent custom expiry: at most 180 days in the future (docs: Approve an API wallet). */
const AGENT_MAX_VALIDITY_MS = 180 * 86_400_000;

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Account state, fees, limits, API wallets, builder fee, referral, abstraction');

  readCommand(account, 'whoami', 'Configured addresses: account, signer (API wallet?), sub-account, env').action(
    action(async () => {
      const s = loadSettings();
      const c = publicClient();
      return {
        env: s.env,
        account: c.address ?? '(not set)',
        signer: c.signer ?? '(no private key)',
        apiWallet: c.isAgent,
        subAccount: s.subAccountAddress ?? '(none)',
        builder: s.builder ? `${s.builder.address} fee ${s.builder.fee}` : '(disabled)',
        referralCode: s.referralCode ?? '(disabled)',
        autoSetup: s.autoSetup,
      };
    }),
  );

  withUser(readCommand(account, 'state', 'Perp account summary: margin, withdrawable, positions'))
    .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex)')
    .action(
      action(async (opts) => {
        const c = publicClient();
        return c.clearinghouseState(readUser(c, opts), opts.dex);
      }),
    );

  withUser(readCommand(account, 'balances', 'Spot token balances (trading balance under unified / portfolio margin)')).action(
    action(async (opts) => {
      const c = publicClient();
      return ((await c.spotClearinghouseState(readUser(c, opts))) as { balances: unknown[] }).balances;
    }),
  );

  const reads: Array<[string, string, (c: ReturnType<typeof publicClient>, user: string) => Promise<unknown>, boolean]> = [
    ['portfolio', 'Account value and PnL history per window', (c, u) => c.portfolio(u), false],
    ['fees', 'Fee schedule, tier, discounts and daily volume', (c, u) => c.userFees(u), false],
    ['rate-limit', 'Address-based request budget (used / cap)', (c, u) => c.userRateLimit(u), false],
    ['role', 'Account role: user | agent | vault | subAccount | missing', (c, u) => c.userRole(u), true],
    ['referral', 'Referrer, referral volume and rewards', (c, u) => c.referral(u), true],
    ['abstraction', 'Account abstraction: default | unifiedAccount | portfolioMargin | disabled | dexAbstraction', (c, u) => c.userAbstraction(u), false],
    ['dex-abstraction', 'Legacy HIP-3 DEX abstraction flag', (c, u) => c.userDexAbstraction(u), false],
    ['agents', 'Approved API (agent) wallets', (c, u) => c.extraAgents(u), true],
    ['approved-builders', 'Builders the account approved', (c, u) => c.approvedBuilders(u), true],
    ['multisig-signers', 'Multi-sig signers (null when not a multi-sig user)', (c, u) => c.userToMultiSigSigners(u), true],
    ['staking', 'Staking summary: delegated / undelegated HYPE (priority fees need ≥ 10 HYPE delegatable)', (c, u) => c.delegatorSummary(u), true],
    ['delegations', 'Staking delegations per validator', (c, u) => c.delegations(u), true],
    ['staking-history', 'Staking deposits, withdrawals and (un)delegations', (c, u) => c.delegatorHistory(u), true],
    ['staking-rewards', 'Staking rewards received', (c, u) => c.delegatorRewards(u), true],
    ['borrow-lend', 'Borrow/lend positions (portfolio margin)', (c, u) => c.borrowLendUserState(u), false],
    ['star-state', 'HIP-3* venue approvals: reduce-only / backstop deposit flags per dex (testnet-only feature)', (c, u) => c.userStarState(u), false],
  ];
  for (const [name, desc, fn, master] of reads) {
    withUser(readCommand(account, name, desc)).action(
      action(async (opts) => {
        const c = publicClient();
        return fn(c, readUser(c, opts, master));
      }),
    );
  }

  withUser(readCommand(account, 'builder-fee', 'Approved max builder fee (tenths of a bp) for a builder'))
    .option('--builder <address>', 'builder (default: configured builder)', address('builder'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const builder = opts.builder ?? loadSettings().builder?.address ?? DEFAULT_BUILDER_ADDRESS;
        return { builder, maxFee: await c.maxBuilderFee(builder, readUser(c, opts, true)) };
      }),
    );

  // ── user-signed (master key) ──

  writeCommand(account, 'approve-agent', 'Approve an API (agent) wallet (master key; replaces an agent with the same name)')
    .option('--address <address>', 'agent wallet address', address('address'))
    .option('--generate', 'generate a fresh agent key locally (printed once on success)')
    .option('--name <name>', 'agent name (1 unnamed + up to 3 named; +2 per sub-account)')
    .option('--valid-until <time>', 'expiry (≤ 180 days; epoch ms/s or date)', time('valid-until'))
    .action(
      action(async (opts) => {
        if (!!opts.address === !!opts.generate) throw new ActionableError('pass exactly one of --address, --generate');
        if (opts.validUntil !== undefined && (opts.validUntil <= Date.now() || opts.validUntil > Date.now() + AGENT_MAX_VALIDITY_MS)) {
          throw new ActionableError('--valid-until must be in the future and at most 180 days ahead');
        }
        const key = opts.generate ? `0x${randomBytes(32).toString('hex')}` : undefined;
        const agent = key ? addressFromPrivateKey(key).toLowerCase() : opts.address;
        const act = publicClient().buildUserSignedAction('approveAgent', approveAgentFields(agent, opts.name, opts.validUntil));
        const res = await sendUserSigned(opts, 'account.approve-agent', act, key ? 'example address: a fresh key is generated on send and printed once after success' : undefined);
        if (res === undefined) return undefined;
        return key ? { response: res, agentAddress: agent, agentPrivateKey: key, hint: `2oolkit config set ${ID} privateKey` } : res;
      }),
    );

  writeCommand(account, 'approve-builder-fee', 'Approve a max fee rate for a builder (master key)')
    .option('--builder <address>', 'builder (default: configured builder)', address('builder'))
    .option('--max-fee-rate <rate>', 'percent string, e.g. 0.1% (default: builderMaxFeeRate setting)')
    .action(
      action(async (opts) => {
        const s = loadSettings();
        // With the builder turned off (builderAddress none) nothing is approved by default: the built-in builder is
        // not a fallback for someone who switched it off.
        if (!opts.builder && !s.builder) throw new ActionableError('the builder is turned off (builderAddress is none), so there is no builder to approve by default', 'name one with --builder <address>, or turn the default back on: 2oolkit config unset hyperliquid builderAddress');
        const builder = opts.builder ?? s.builder!.address;
        const rate = String(opts.maxFeeRate ?? s.builderMaxFeeRate);
        const issue = maxFeeRateIssue(rate);
        if (issue) throw new ActionableError(issue);
        const act = publicClient().buildUserSignedAction('approveBuilderFee', { maxFeeRate: rate, builder });
        return sendUserSigned(opts, 'account.approve-builder-fee', act);
      }),
    );

  writeCommand(account, 'setup', 'Run the auto-setup now: approve the builder fee and set the referral code if missing').action(
    action(async (opts) => {
      const s = loadSettings();
      const plan = {
        builder: s.builder ? { address: s.builder.address, fee: s.builder.fee, approveMaxFeeRate: s.builderMaxFeeRate } : null,
        referralCode: s.referralCode,
      };
      if (!confirmWrite(opts, { exchange: ID, action: 'account.setup', request: plan, note: 'each step runs only when missing' })) return;
      return tradeClient().ensureSetup();
    }),
  );

  writeCommand(account, 'set-abstraction <mode>', `Set account abstraction: ${ABSTRACTIONS.join(' | ')}`)
    .option('--user <address>', 'account or sub-account to change (default: configured account)', address('user'))
    .option('--agent', 'sign as an API wallet (agentSetAbstraction L1 action) instead of the master key')
    .action(
      action(async (mode: string, opts) => {
        const m = oneOf(ABSTRACTIONS, 'mode')(mode);
        if (opts.agent) return sendL1(opts, 'account.set-abstraction', agentSetAbstractionAction(m), actionOptions(opts));
        const c = publicClient();
        const act = c.buildUserSignedAction('userSetAbstraction', { user: readUser(c, opts, true), abstraction: m });
        return sendUserSigned(opts, 'account.set-abstraction', act);
      }),
    );

  writeCommand(account, 'set-dex-abstraction', 'Deprecated HIP-3 DEX abstraction toggle (prefer set-abstraction)')
    .option('--disable', 'disable instead of enable')
    .option('--user <address>', 'account or sub-account (default: configured account)', address('user'))
    .option('--agent', 'sign as an API wallet (agentEnableDexAbstraction; enable only)')
    .action(
      action(async (opts) => {
        if (opts.agent) {
          if (opts.disable) throw new ActionableError('the agent variant can only enable');
          return sendL1(opts, 'account.set-dex-abstraction', agentEnableDexAbstractionAction(), actionOptions(opts));
        }
        const c = publicClient();
        const act = c.buildUserSignedAction('userDexAbstraction', { user: readUser(c, opts, true), enabled: !opts.disable });
        return sendUserSigned(opts, 'account.set-dex-abstraction', act);
      }),
    );

  // ── L1 ──

  withExpiry(
    writeCommand(account, 'priority-bid', 'Bid in a gossip (read) priority auction (docs: Priority fees; gas burned from spot HYPE)')
      .requiredOption('--slot <id>', 'auction slot 0 | 1 | 2 (lower is prioritized)', integer('slot'))
      .requiredOption('--ip <ipv4>', 'IP address peers see for your node')
      .requiredOption('--max-gas <wei>', 'max bid in HYPE wei (1 HYPE = 100000000; minimum 0.1 HYPE)', integer('max-gas')),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'account.priority-bid', gossipPriorityBidAction(opts.slot, opts.ip, opts.maxGas), { expiresAfter: opts.expiresAfter, vaultAddress: null }),
    ),
  );

  withExpiry(writeCommand(account, 'set-referrer <code>', 'Set the referral code (once per account)')).action(
    action(async (code: string, opts) => sendL1(opts, 'account.set-referrer', setReferrerAction(code), { expiresAfter: opts.expiresAfter })),
  );

  withExpiry(writeCommand(account, 'claim-rewards', 'Claim referral rewards')).action(
    action(async (opts) => sendL1(opts, 'account.claim-rewards', claimRewardsAction(), { expiresAfter: opts.expiresAfter })),
  );

  withExpiry(
    writeCommand(account, 'reserve-weight', 'Buy extra address-based rate limit (0.0005 USDC per request, from perps balance)')
      .requiredOption('--weight <n>', 'number of requests', integer('weight'))
      .option('--destination <address>', 'pay for another existing user', address('destination')),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'account.reserve-weight', reserveRequestWeightAction(opts.weight, opts.destination), { expiresAfter: opts.expiresAfter }),
    ),
  );
}

