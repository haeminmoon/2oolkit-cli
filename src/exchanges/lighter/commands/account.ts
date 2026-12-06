import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { LIGHTER_ACCOUNT_TRADING_MODE, LIGHTER_ASSET_MARGIN_MODE, LIGHTER_VOLUME_QUOTA_ACCOUNT } from '../types';
import { candleWindow } from './market';
import { clean, confirm, parseIndex, publicClient, readClient, sendAndWait, signerClient, timeOpt, txOptions, withTxOptions } from './shared';

export function registerAccount(cmd: Command): void {
  const account = cmd.command('account').description('Account snapshot, limits/tier, PnL, metadata, trading mode, notifications, integrators, volume quota');

  readCommand(account, 'info', 'Account snapshot: collateral, available balance, positions, assets, pool shares (public)')
    .option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))
    .option('--l1 <address>', 'look up by L1 address instead')
    .option('--active-only', 'hide markets without an active position')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const res = await c.getAccount(
          opts.l1 ? { by: 'l1_address', value: opts.l1, activeOnly: opts.activeOnly } : { by: 'index', value: opts.account ?? String(c.requireAccountIndex()), activeOnly: opts.activeOnly },
        );
        return res.accounts?.length === 1 ? res.accounts[0] : res.accounts;
      }),
    );

  readCommand(account, 'list', 'Accounts of an L1 address: master first, then sub-accounts and pools (public)')
    .requiredOption('--l1 <address>', 'Ethereum address')
    .option('--cursor <cursor>', 'next_cursor')
    .action(action(async (opts) => publicClient().getAccountsByL1Address(opts.l1, opts.cursor)));

  readCommand(account, 'limits', 'Tier, current maker/taker fee ticks, LLP limits (auth)')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => readClient().getAccountLimits(opts.account)));

  readCommand(account, 'metadata', 'Account name / description / color')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .option('--l1 <address>', 'all accounts of an L1 address')
    .action(
      action(async (opts) => {
        const c = publicClient();
        return c.getAccountMetadata(opts.l1 ? { by: 'l1_address', value: opts.l1 } : { by: 'index', value: opts.account ?? String(c.requireAccountIndex()) });
      }),
    );

  writeCommand(account, 'set-metadata', 'Set name / description / color of an account under the same L1 address')
    .option('--target <index>', 'account to label (default: configured)', (v) => parseIndex(v, 'target'))
    .option('--name <name>', 'up to 256 characters')
    .option('--description <text>', 'up to 256 characters')
    .option('--color <hex>', '#RRGGBB or #RRGGBBAA')
    .action(
      action(async (opts) => {
        if (opts.color && !/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(opts.color)) throw new ActionableError('--color must be #RRGGBB or #RRGGBBAA');
        const metadata = clean({ name: opts.name, description: opts.description, metadata: opts.color ? { color: opts.color } : undefined });
        if (Object.keys(metadata).length === 0) throw new ActionableError('pass --name, --description or --color');
        if (!confirm(opts, 'account.set-metadata', { target_account_index: opts.target ?? '(configured)', metadata })) return;
        return signerClient().setAccountMetadata({ targetAccountIndex: opts.target, metadata });
      }),
    );

  readCommand(account, 'l1-metadata', 'L1 address metadata (auth)')
    .requiredOption('--l1 <address>', 'Ethereum address')
    .action(action(async (opts) => readClient().getL1Metadata(opts.l1)));

  readCommand(account, 'pnl', 'PnL chart (public). 1h covers the last 10 days; 1d since 2025-01-01')
    .option('-i, --interval <res>', '1h | 1d', oneOf(['1h', '1d'] as const, 'interval'), '1d')
    .option('--start <time>', 'from', timeOpt)
    .option('--end <time>', 'to (default now)', timeOpt)
    .option('--count <n>', 'points when --start is omitted', (v) => parseInteger(v, 'count'), 30)
    .option('--ignore-transfers', 'exclude deposits, withdrawals and transfers')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const w = candleWindow({ resolution: opts.interval, start: opts.start, end: opts.end, count: opts.count });
        return publicClient().getPnl({ accountIndex: opts.account, resolution: opts.interval, ...w, ignoreTransfers: opts.ignoreTransfers });
      }),
    );

  writeCommand(account, 'tier <tier>', 'Change account tier: standard | plus | premium (downgrades once per 24 h)')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (tier: string, opts) => {
        const t = oneOf(['standard', 'plus', 'premium'] as const, 'tier')(tier);
        if (!confirm(opts, 'account.tier', { account_index: opts.account ?? '(configured)', new_tier: t })) return;
        return signerClient().changeAccountTier(t, opts.account);
      }),
    );

  withTxOptions(writeCommand(account, 'trading-mode <mode>', 'Switch trading mode: simple | unified (UTA)')).action(
    action(async (mode: string, opts) => {
      const m = oneOf(['simple', 'unified'] as const, 'mode')(mode);
      const code = m === 'unified' ? LIGHTER_ACCOUNT_TRADING_MODE.UNIFIED : LIGHTER_ACCOUNT_TRADING_MODE.SIMPLE;
      if (!confirm(opts, 'account.trading-mode', { accountTradingMode: code, mode: m, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updateAccountConfig(code, txOptions(opts)));
    }),
  );

  withTxOptions(writeCommand(account, 'asset-margin <asset> <state>', 'Use a spot asset as margin in unified mode (state: on | off)')).action(
    action(async (asset: string, state: string, opts) => {
      const s = oneOf(['on', 'off'] as const, 'state')(state);
      const a = await publicClient().resolveAsset(asset);
      const mode = s === 'on' ? LIGHTER_ASSET_MARGIN_MODE.ENABLED : LIGHTER_ASSET_MARGIN_MODE.DISABLED;
      if (!confirm(opts, 'account.asset-margin', { asset: a.symbol, assetIndex: a.asset_id, assetMarginMode: mode, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updateAccountAssetConfig(a.asset_id, mode, txOptions(opts)));
    }),
  );

  readCommand(account, 'notifications', 'Notifications: liquidation, deleverage, announcement, cash_flow, price_alert (auth)')
    .option('--kind <kinds>', 'comma separated kinds')
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 20)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => readClient().getNotifications({ accountIndex: opts.account, kind: opts.kind, limit: opts.limit, cursor: opts.cursor })));

  writeCommand(account, 'ack-notification', 'Acknowledge one notification (--id) or all (--all)')
    .option('--id <id>', 'notification id')
    .option('--all', 'acknowledge everything')
    .action(
      action(async (opts) => {
        if (!opts.id && !opts.all) throw new ActionableError('pass --id or --all');
        if (!confirm(opts, 'account.ack-notification', clean({ notif_id: opts.id, ack_all: opts.all ? true : undefined }))) return;
        return signerClient().ackNotification({ notifId: opts.id, ackAll: opts.all });
      }),
    );

  withTxOptions(
    writeCommand(account, 'approve-integrator', 'Approve a partner to charge fees up to the given maxima (all 0 = revoke)')
      .requiredOption('--integrator <index>', 'partner account index', (v) => parseIndex(v, 'integrator'))
      .option('--perps-taker <ticks>', 'max perps taker fee (1e6 = 100%; 100 = 1 bp)', (v) => parseInteger(v, 'perps-taker'), 0)
      .option('--perps-maker <ticks>', 'max perps maker fee', (v) => parseInteger(v, 'perps-maker'), 0)
      .option('--spot-taker <ticks>', 'max spot taker fee', (v) => parseInteger(v, 'spot-taker'), 0)
      .option('--spot-maker <ticks>', 'max spot maker fee', (v) => parseInteger(v, 'spot-maker'), 0)
      .option('--expiry <time>', 'approval expiry (default +365 days)', timeOpt)
      .option('--l1-sign <mode>', 'auto | yes | no — L1 wallet signature (needed for another owner with fees)', oneOf(['auto', 'yes', 'no'] as const, 'l1-sign'), 'auto'),
  ).action(
    action(async (opts) => {
      const params = {
        integratorAccountIndex: opts.integrator,
        maxPerpsTakerFee: opts.perpsTaker,
        maxPerpsMakerFee: opts.perpsMaker,
        maxSpotTakerFee: opts.spotTaker,
        maxSpotMakerFee: opts.spotMaker,
        approvalExpiry: opts.expiry ?? Date.now() + 365 * 86_400_000,
      };
      if (!confirm(opts, 'account.approve-integrator', { ...params, l1Sign: opts.l1Sign, options: clean(txOptions(opts)) })) return;
      const l1Sign = opts.l1Sign === 'auto' ? 'auto' : opts.l1Sign === 'yes';
      return sendAndWait(opts, (c) => c.approveIntegrator({ ...params, l1Sign }, txOptions(opts)));
    }),
  );

  readCommand(account, 'partner-stats', 'Integrator (partner) stats; all-time without a range (public). --accounts: up to 100 at once (v2)')
    .option('--start <time>', 'from', timeOpt)
    .option('--end <time>', 'to', timeOpt)
    .option('--period <p>', 'rolling window (v2: 7d | 30d; not with --start/--end)')
    .option('--account <index>', 'integrator account index', (v) => parseIndex(v, 'account'))
    .option('--accounts <indexes>', 'comma-separated integrator accounts → GET /api/v2/partnerStats (totals + per account)', (v) =>
      v.split(',').map((x) => parseIndex(x.trim(), 'accounts')),
    )
    .action(
      action(async (opts) => {
        const c = publicClient();
        if (opts.accounts) {
          if (opts.account) throw new ActionableError('pass --account or --accounts, not both');
          const period = opts.period === undefined ? undefined : oneOf(['7d', '30d'] as const, 'period')(opts.period);
          if (period && (opts.start !== undefined || opts.end !== undefined)) throw new ActionableError('--period cannot be combined with --start/--end');
          return c.getPartnerStatsBatch({ accountIndexes: opts.accounts, startTimestamp: opts.start, endTimestamp: opts.end, period });
        }
        return c.getPartnerStats({ accountIndex: opts.account, startTimestamp: opts.start, endTimestamp: opts.end, period: opts.period });
      }),
    );

  readCommand(account, 'leaderboard', 'PnL leaderboard (public)')
    .option('--window <w>', '24h | 7d | 30d | all', oneOf(['24h', '7d', '30d', 'all'] as const, 'window'))
    .option('--sort <field>', 'pnl | roi | volume | account_value | streak', oneOf(['pnl', 'roi', 'volume', 'account_value', 'streak'] as const, 'sort'))
    .option('--dir <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'dir'))
    .option('--limit <n>', '1-100 (default 10)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', '0-100000', (v) => parseInteger(v, 'offset'))
    .option('--search <text>', 'account name or address')
    .option('--l1 <addresses>', 'comma-separated L1 addresses (≤ 150)', parseList)
    .option('--integrator <index>', 'only trades attributed to this integrator', (v) => parseIndex(v, 'integrator'))
    .action(
      action(async (opts) =>
        publicClient().getPnlLeaderboard({
          timeWindow: opts.window,
          sortBy: opts.sort,
          sortDir: opts.dir,
          limit: opts.limit,
          offset: opts.offset,
          search: opts.search,
          l1Addresses: opts.l1,
          integratorAccountIndex: opts.integrator,
        }),
      ),
    );

  withTxOptions(
    writeCommand(account, 'buy-quota <quota>', 'Buy volume quota (Plus/Premium): pays quota × 0.0005 USDC via a signed transfer')
      .option('--destination <l1>', 'credit another Plus/Premium L1 address')
      .option('--l1-sign <mode>', 'auto | yes | no — L1 wallet signature on the payment transfer', oneOf(['auto', 'yes', 'no'] as const, 'l1-sign'), 'auto'),
  ).action(
    action(async (quota: string, opts) => {
      const q = parseInteger(quota, 'quota');
      if (q <= 0 || q > 15_000_000) throw new ActionableError('quota must be 1-15,000,000 per request');
      const usdc = (BigInt(q) * 500n).toString();
      // the payment is a transfer to Lighter's quota account of this environment (a constant of this program): shown, not implied
      const paidTo = LIGHTER_VOLUME_QUOTA_ACCOUNT[publicClient().env];
      if (!confirm(opts, 'account.buy-quota', clean({ quota: q, paymentUsdcUnits: usdc, paysAccount: paidTo, destination_l1_address: opts.destination, l1Sign: opts.l1Sign }), `costs ${Number(usdc) / 1e6} USDC + transfer fee, paid to account ${paidTo ?? '(none on this environment)'}`)) return;
      return sendAndWait(opts, (c) => c.buyVolumeQuota({ quota: q, destinationL1Address: opts.destination, l1Sign: opts.l1Sign === 'auto' ? 'auto' : opts.l1Sign === 'yes' }, txOptions(opts)));
    }),
  );

  writeCommand(account, 'claim-quota <txHash>', 'Claim a volume-quota purchase that answered status=pending').action(
    action(async (txHash: string, opts) => {
      if (!confirm(opts, 'account.claim-quota', { tx_hash: txHash })) return;
      return signerClient().claimVolumeQuota(txHash);
    }),
  );

  readCommand(account, 'export', 'Export trade or funding history (async; returns a download URL when ready; auth)')
    .requiredOption('--type <type>', 'trade | funding', oneOf(['trade', 'funding'] as const, 'type'))
    .option('-s, --symbol <symbol>', 'one market')
    .option('--start <time>', 'from (≥ 2025-01-01)', timeOpt)
    .option('--end <time>', 'to', timeOpt)
    .option('--side <side>', 'all | long | short', oneOf(['all', 'long', 'short'] as const, 'side'))
    .option('--role <role>', 'all | maker | taker', oneOf(['all', 'maker', 'taker'] as const, 'role'))
    .option('--trade-type <t>', 'all | trade | liquidation | deleverage | market-settlement')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = readClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return c.getExport({
          type: opts.type,
          accountIndex: opts.account,
          marketId: m?.marketId,
          startTimestamp: opts.start,
          endTimestamp: opts.end,
          side: opts.side,
          role: opts.role,
          tradeType: opts.tradeType,
        });
      }),
    );

  readCommand(account, 'historical-trades <date>', 'Global trades export for a UTC day YYYY-MM-DD (one-time 100 LIT payment; auth)')
    .requiredOption('--l1 <address>', 'L1 address that paid')
    .action(action(async (date: string, opts) => readClient().getHistoricalTradesExport({ l1Address: opts.l1, date })));

}
