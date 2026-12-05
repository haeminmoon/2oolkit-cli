import { InvalidArgumentError, type Command } from 'commander';
import { action, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { CreateStrategyRequest } from '../types';
import { dec, int, json, oneOfLower, parsePositionIdx, parseSide, privateClient, send, view, withExtra } from './shared';

export const STRATEGY_CATEGORIES = ['UTA_USDT', 'UTA_USDC', 'UTA_USDC_FUTURE', 'UTA_SPOT', 'UTA_INVERSE', 'UTA_INVERSE_FUTURE', 'UTA_USDT_FUTURE'] as const;
const STRATEGY_TYPES: Record<string, CreateStrategyRequest['strategyType']> = { twap: 'twap', chase: 'chaseOrder', chaseorder: 'chaseOrder', iceberg: 'iceberg', pov: 'pov' };

const POV_MODES: Record<string, NonNullable<CreateStrategyRequest['povParams']>['mode']> = {
  tradedvolume: 'TradedVolume',
  volume: 'TradedVolume',
  oppositesideliquidity: 'OppositeSideLiquidity',
  opposite: 'OppositeSideLiquidity',
  samesideliquidity: 'SameSideLiquidity',
  same: 'SameSideLiquidity',
};
const TWAP_INTERVALS = [5, 10, 15, 30, 60, 120];

export interface StrategyFlags {
  category: string;
  symbol: string;
  side: 'Buy' | 'Sell';
  type: string;
  size?: string;
  value?: string;
  duration?: number;
  interval?: number;
  reduceOnly?: boolean;
  positionIdx?: 0 | 1 | 2;
  borrow?: boolean;
  random?: boolean;
  triggerPrice?: string;
  maxChasePrice?: string;
  chaseDistance?: string;
  chaseBps?: number;
  subSize?: string;
  orderCount?: number;
  subValue?: string;
  takerAllowed?: boolean;
  limitPrice?: string;
  povMode?: string;
  participationRate?: string;
  referenceWindow?: string;
  depthReference?: number;
  params?: unknown;
}

/** `strategy create` flags → POST /v5/strategy/create body, checked against the per-type rules of the docs. */
export function buildStrategyRequest(o: StrategyFlags): CreateStrategyRequest {
  const strategyType = STRATEGY_TYPES[o.type.toLowerCase()];
  if (!strategyType) throw new ActionableError('--type must be one of: twap, chase, iceberg, pov');
  if (o.size && o.value) throw new ActionableError('--size and --value are mutually exclusive');
  if (!o.size && !o.value) throw new ActionableError('pass --size or --value');
  if (o.borrow && o.category !== 'UTA_SPOT') throw new ActionableError('--borrow (leverageType 1) is UTA_SPOT only');
  const only = (types: string[], flags: [string, unknown][]) => {
    for (const [flag, v] of flags) if (v !== undefined && v !== false && !types.includes(strategyType)) throw new ActionableError(`${flag} applies to ${types.join(' / ')} only`);
  };
  only(['twap', 'pov'], [['--duration', o.duration], ['--interval', o.interval]]);
  only(['twap'], [['--random', o.random]]);
  only(['twap', 'chaseOrder'], [['--trigger-price', o.triggerPrice]]);
  only(['twap', 'chaseOrder', 'iceberg'], [['--max-chase-price', o.maxChasePrice], ['--chase-distance', o.chaseDistance], ['--chase-bps', o.chaseBps]]);
  only(['iceberg'], [['--sub-size', o.subSize], ['--order-count', o.orderCount], ['--sub-value', o.subValue], ['--taker-allowed', o.takerAllowed], ['--limit-price', o.limitPrice]]);
  only(['pov'], [['--pov-mode', o.povMode], ['--participation-rate', o.participationRate], ['--reference-window', o.referenceWindow], ['--depth-reference', o.depthReference]]);
  if (strategyType === 'twap') {
    if (o.duration === undefined) throw new ActionableError('twap requires --duration (300-86400 s)');
    if (o.duration < 300 || o.duration > 86400) throw new ActionableError('twap --duration must be 300-86400 seconds');
    const interval = o.interval ?? 30;
    if (!TWAP_INTERVALS.includes(interval)) throw new ActionableError(`twap --interval must be one of: ${TWAP_INTERVALS.join(', ')}`);
    if (o.duration % interval !== 0) throw new ActionableError('twap --duration must be divisible by --interval');
  }
  if (o.orderCount !== undefined && (o.orderCount < 1 || o.orderCount > 200)) throw new ActionableError('--order-count must be 1-200');
  let povParams: CreateStrategyRequest['povParams'];
  if (strategyType === 'pov') {
    const mode = o.povMode ? POV_MODES[o.povMode.toLowerCase()] : undefined;
    if (!mode) throw new ActionableError('pov requires --pov-mode, one of: TradedVolume, OppositeSideLiquidity, SameSideLiquidity');
    if (!o.participationRate) throw new ActionableError('pov requires --participation-rate (1-100)');
    if (mode === 'TradedVolume' && !o.referenceWindow) throw new ActionableError('pov TradedVolume requires --reference-window (60-14400 s)');
    if (mode !== 'TradedVolume' && o.depthReference === undefined) throw new ActionableError(`pov ${mode} requires --depth-reference (1-10)`);
    if (o.duration !== undefined && (o.duration < 900 || o.duration > 86400)) throw new ActionableError('pov --duration must be 900-86400 seconds');
    povParams = withExtra({ mode, participationRate: o.participationRate, referenceWindow: o.referenceWindow, depthReference: o.depthReference });
  }
  return withExtra<CreateStrategyRequest>(
    {
      category: o.category,
      symbol: o.symbol.toUpperCase(),
      side: o.side,
      strategyType,
      size: o.size,
      positionValue: o.value,
      duration: o.duration,
      interval: o.interval,
      reduceOnly: o.reduceOnly || undefined,
      positionIdx: o.positionIdx,
      leverageType: o.borrow ? 1 : undefined,
      isRandom: o.random || undefined,
      triggerPrice: o.triggerPrice,
      maxChasePrice: o.maxChasePrice,
      chaseDistance: o.chaseDistance,
      chasePercentE4: o.chaseBps,
      subSize: o.subSize,
      orderCount: o.orderCount,
      subPositionValue: o.subValue,
      postOnly: strategyType === 'iceberg' && o.takerAllowed !== undefined ? (o.takerAllowed ? 1 : 0) : undefined,
      limitPrice: o.limitPrice,
      povParams,
    },
    o.params,
  );
}

/** epoch ms → seconds (strategy list filters use beginTimeE0/endTimeE0 in seconds). */
const toSec = (v?: string) => (v === undefined ? undefined : Math.floor(parseTime(v) / 1000));

export function registerStrategy(cmd: Command): void {
  const strategy = cmd.command('strategy').description('Strategy orders: TWAP, chase, iceberg, POV (credentials required)');

  writeCommand(strategy, 'create', 'Create a strategy order: TWAP, chase, iceberg or POV (docs /v5/strategy/create-strategy)')
    .requiredOption('--category <category>', STRATEGY_CATEGORIES.join(' | '), (v) => oneOfLower(STRATEGY_CATEGORIES, 'category')(v.toUpperCase()))
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--side <side>', 'buy | sell', parseSide)
    .requiredOption('-t, --type <type>', 'twap | chase | iceberg | pov', (v) => {
      if (!STRATEGY_TYPES[v.toLowerCase()]) throw new InvalidArgumentError('type must be one of: twap, chase, iceberg, pov');
      return v;
    })
    .option('--size <qty>', 'total quantity (coin)', dec('size'))
    .option('--value <value>', 'total value (quote) instead of --size', dec('value'))
    .option('--duration <sec>', 'twap: 300-86400 (required, divisible by --interval); pov: 900-86400 stop condition', int('duration'))
    .option('--interval <sec>', 'twap: 5|10|15|30|60|120 (default 30); pov: 0 one shot or 5-3600', int('interval'))
    .option('--reduce-only', 'reduce-only')
    .option('--position-idx <idx>', '0 | 1 | 2 (hedge mode)', parsePositionIdx)
    .option('--borrow', 'UTA_SPOT: borrow to trade (leverageType 1)')
    .option('--random', 'twap: randomise sub-order size ±20%')
    .option('--trigger-price <price>', 'twap/chase: activate at this price', dec('trigger-price'))
    .option('--max-chase-price <price>', 'twap: stop price; chase: max chase price; iceberg: price limit', dec('max-chase-price'))
    .option('--chase-distance <price>', 'twap/chase/iceberg: absolute distance from best bid/ask', dec('chase-distance'))
    .option('--chase-bps <n>', 'twap/chase (0-500) / iceberg (0-100): offset in basis points (chasePercentE4)', int('chase-bps'))
    .option('--sub-size <qty>', 'iceberg: quantity per sub-order', dec('sub-size'))
    .option('--order-count <n>', 'iceberg: number of sub-orders 1-200', int('order-count'))
    .option('--sub-value <value>', 'iceberg: value per sub-order', dec('sub-value'))
    .option('--taker-allowed', 'iceberg: allow taker fills (postOnly 1; default post-only 0 when given)')
    .option('--limit-price <price>', 'iceberg: fixed limit price for every sub-order', dec('limit-price'))
    .option('--pov-mode <mode>', 'pov: TradedVolume | OppositeSideLiquidity | SameSideLiquidity')
    .option('--participation-rate <pct>', 'pov: 1-100, one decimal', dec('participation-rate'))
    .option('--reference-window <sec>', 'pov TradedVolume: 60-14400')
    .option('--depth-reference <n>', 'pov liquidity modes: 1-10 levels', int('depth-reference'))
    .option('--params <json>', 'extra native fields (JSON object, merged last)', json('params'))
    .action(
      action(async (opts) => {
        const req = buildStrategyRequest(opts);
        return send(opts, 'strategy.create', req, () => privateClient().createStrategy(req));
      }),
    );

  readCommand(strategy, 'list', 'Strategies')
    .option('--strategy-id <id>', 'strategy id')
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--status <n>', '2 running | 3 terminated | 4 terminated unfilled | 5 paused | 6 untriggered')
    .option('--category <category>', STRATEGY_CATEGORIES.join(' | '))
    .option('-t, --type <type>', 'twap | chaseOrder | iceberg | pov')
    .option('--start <time>', 'begin time')
    .option('--end <time>', 'end time')
    .option('--limit <n>', 'page size (≤50)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getStrategyList(
            withExtra({
              strategyId: opts.strategyId,
              symbol: opts.symbol?.toUpperCase(),
              status: opts.status,
              category: opts.category,
              strategyType: opts.type ? (STRATEGY_TYPES[opts.type.toLowerCase()] ?? opts.type) : undefined,
              beginTimeE0: toSec(opts.start),
              endTimeE0: toSec(opts.end),
              pageSize: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  readCommand(strategy, 'orders <strategyId>', 'Sub-orders of a strategy')
    .option('-s, --symbol <symbol>', 'symbol')
    .option('-t, --type <type>', 'twap | chaseOrder | iceberg | pov')
    .option('--status <n>', '2 created | 3 failed | 4 partial | 5 filled | 6 rejected | 7 canceled')
    .option('--start <time>', 'begin time')
    .option('--end <time>', 'end time')
    .option('--limit <n>', 'page size', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (strategyId: string, opts) =>
        view(
          opts,
          await privateClient().getStrategyOrderList(
            withExtra({
              strategyId,
              symbol: opts.symbol?.toUpperCase(),
              strategyType: opts.type ? (STRATEGY_TYPES[opts.type.toLowerCase()] ?? opts.type) : undefined,
              status: opts.status,
              beginTimeE0: toSec(opts.start),
              endTimeE0: toSec(opts.end),
              pageSize: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  writeCommand(strategy, 'stop <strategyId>', 'Stop a strategy').action(
    action(async (strategyId: string, opts) => send(opts, 'strategy.stop', { strategyId }, () => privateClient().stopStrategy({ strategyId }))),
  );
}
