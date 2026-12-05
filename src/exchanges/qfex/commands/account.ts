import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, oneOf, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { buildBuilderCodeBody } from '../client';
import { ID, parseIso, parseSymbol, parseUuid, privateClient, rows } from './shared';

/** Integer basis points within the documented bounds (qfex_fee_share_bps 5000-10000, builder_fee_share_bps 0-5000). */
const bps = (flag: string, min: number, max: number) => (v: string) => {
  const n = Number(v);
  if (v.trim() === '' || !Number.isInteger(n) || n < min || n > max) throw new InvalidArgumentError(`${flag} must be an integer ${min}-${max}`);
  return n;
};

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Balances, fees, PnL, volume and account history (credentials required)');

  readCommand(account, 'balance', 'Balance of the selected account (deposit, margins, PnL, funding, available)')
    .action(action(async () => (await privateClient().getPositions()).balance));

  readCommand(account, 'fees', 'Maker/taker fee fractions per symbol (user level)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(
      action(async (opts) => {
        const fees = await privateClient().getFees();
        const list = Object.entries(fees).map(([symbol, f]) => ({ symbol, ...f }));
        return opts.symbol ? list.filter((f) => f.symbol === opts.symbol) : list;
      }),
    );

  readCommand(account, 'equity-history', 'Account equity over time')
    .option('--duration <d>', 'preset duration, e.g. 1d, 1w, 1m, 3m, 1y, all (default 1w)')
    .action(action(async (opts) => rows(await privateClient().getEquityHistory(opts.duration), opts)));

  readCommand(account, 'pnl-history', 'PnL change over a preset duration')
    .option('--duration <d>', 'e.g. 1d, 1w, 1m, all (default 1w)')
    .option('--unit <unit>', 'number | percent', oneOf(['number', 'percent'] as const, 'unit'))
    .option('-s, --symbol <symbols>', 'comma-separated symbol filter')
    .action(action(async (opts) => rows(await privateClient().getPnlHistory({ duration: opts.duration, unit: opts.unit, symbol: opts.symbol }), opts)));

  readCommand(account, 'pnl-hourly', 'Approximate hourly position snapshots (realised/unrealised PnL, funding, fees)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .option('--start <time>', 'from', (v) => parseIso(v, 'start'))
    .option('--end <time>', 'to', (v) => parseIso(v, 'end'))
    .option('--limit-hours <n>', '1-2160 (default 168)', (v) => parseInteger(v, 'limit-hours'))
    .action(
      action(async (opts) =>
        rows(await privateClient().getHourlyPnl({ symbol: opts.symbol, start: opts.start, end: opts.end, limitHours: opts.limitHours }), opts),
      ),
    );

  readCommand(account, 'volume', 'Daily notional volume (maker/taker totals)')
    .option('--range <r>', '1w | 1m | ytd | all (default 1w)')
    .option('-s, --symbol <symbols>', 'comma-separated symbol filter')
    .action(action(async (opts) => rows(await privateClient().getVolume({ range: opts.range, symbol: opts.symbol }), opts)));

  const executions = (name: string, description: string, fixedType?: string) =>
    readCommand(account, name, description)
      .option('-s, --symbol <symbol>', 'symbol filter', parseSymbol)
      .option('--start <time>', 'from (inclusive)', (v) => parseIso(v, 'start'))
      .option('--end <time>', 'to (inclusive)', (v) => parseIso(v, 'end'))
      .option('--limit <n>', '1-100 (default 10)', (v) => parseInteger(v, 'limit'))
      .option('--sort <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'sort'));

  executions('executions', 'Balance movements: funding, deposits, withdrawals, referral rewards, fee rebates')
    .option('--type <types>', 'comma-separated execution types (e.g. funding,deposit,withdrawal,referral_reward,fee_rebate)')
    .action(
      action(async (opts) =>
        rows(
          await privateClient().getExecutions({
            executionType: opts.type,
            symbol: opts.symbol,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            sortDir: opts.sort,
          }),
          opts,
        ),
      ),
    );

  executions('funding', 'Funding payments received/paid (executions of type funding)').action(
    action(async (opts) =>
      rows(
        await privateClient().getExecutions({
          executionType: 'funding',
          symbol: opts.symbol,
          startTime: opts.start,
          endTime: opts.end,
          limit: opts.limit,
          sortDir: opts.sort,
        }),
        opts,
      ),
    ),
  );

  readCommand(account, 'flat-funding', 'Net funding per symbol since the position was last flat')
    .action(action(async (opts) => rows(await privateClient().getFlatFunding(), opts)));

  readCommand(account, 'referral-volume', '14-day and lifetime notional volume of you and your direct referrals')
    .action(action(async () => privateClient().getReferralVolume()));

  readCommand(account, 'referral-rewards', 'Daily referral rewards')
    .option('--duration <d>', 'e.g. 1w, 1m (default 1w)')
    .action(action(async (opts) => rows(await privateClient().getReferralRewards(opts.duration), opts)));

  readCommand(account, 'affiliate-challenges', 'Trading challenges you own as an affiliate')
    .action(action(async () => privateClient().getOwnedAffiliateChallenges()));

  readCommand(account, 'affiliate-leaderboard <challenge-id>', 'Standings, prize pool and payouts of a challenge you own')
    .action(action(async (challengeId: string, opts) => rows(await privateClient().getAffiliateChallengeLeaderboard(parseUuid(challengeId)), opts)));

  readCommand(account, 'builder-code', 'Your builder code and fee shares')
    .action(action(async () => privateClient().getBuilderCode()));

  writeCommand(account, 'builder-code-create', 'Create your builder code (QFEX share >= 5000 bps, builder share 0-5000, sum <= 10000)')
    .requiredOption('--qfex-bps <n>', 'QFEX fee share in basis points (5000-10000)', bps('qfex-bps', 5000, 10000))
    .requiredOption('--builder-bps <n>', 'builder fee share in basis points (0-5000)', bps('builder-bps', 0, 5000))
    .action(
      action(async (opts) => {
        const body = buildBuilderCodeBody({ qfexFeeShareBps: opts.qfexBps, builderFeeShareBps: opts.builderBps });
        const note = 'one active builder code per account (a second create answers 409); traders pay (qfex + builder) / 10000 of the base fee';
        if (!confirmWrite(opts, { exchange: ID, action: 'account.builder-code-create', request: { method: 'POST', path: '/user/builder-code', body }, note })) return;
        return privateClient().createBuilderCode({ qfexFeeShareBps: opts.qfexBps, builderFeeShareBps: opts.builderBps });
      }),
    );

  readCommand(account, 'export <kind>', 'Full history as CSV: trades | orders | twaps')
    .option('-s, --symbol <symbol>', 'symbol filter (twaps only)', parseSymbol)
    .action(
      action(async (kind: string, opts) => {
        const c = privateClient();
        let csv: string;
        if (kind === 'trades') csv = await c.exportTradesCsv();
        else if (kind === 'orders') csv = await c.exportHistoricOrdersCsv();
        else if (kind === 'twaps') csv = await c.exportHistoricTwapsCsv(opts.symbol);
        else throw new InvalidArgumentError('kind must be trades, orders or twaps');
        const text = typeof csv === 'string' ? csv : JSON.stringify(csv);
        process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
        return undefined;
      }),
    );
}
