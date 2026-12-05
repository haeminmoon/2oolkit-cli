import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { parseList } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { OkxBotTriggerParam, OkxDcaOrderRequest, OkxGridOrderRequest, OkxRecurringBuyRequest, OkxSignalBotRequest } from '../types';
import { endpoint, P, writeEndpoint, type ParamDef } from './shared';

/**
 * Trading bots (/api/v5/tradingBot): grid, DCA, signal bot, recurring buy.
 * Docs: https://www.okx.com/docs-v5/en/#order-book-trading-grid-trading (and the DCA / signal bot / recurring buy sections).
 */

const need = (cond: unknown, msg: string) => {
  if (!cond) throw new ActionableError(msg);
};

function drop<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

const GRID_TYPES = ['grid', 'contract_grid'] as const;
const DCA_TYPES = ['spot_dca', 'contract_dca'] as const;

const algoType = (choices: readonly string[], desc: string, required = true): ParamDef => ({ name: 'algoOrdType', flag: '-t, --type', desc, required, choices });
const gridType = (required = true) => algoType(GRID_TYPES, 'grid (spot grid) | contract_grid', required);
const dcaType = () => algoType(DCA_TYPES, 'spot_dca | contract_dca');
const page = (what: string): ParamDef[] => [P.after(`records earlier than this ${what}`), P.before(`records newer than this ${what}`), P.limit()];
const triggerParams = (required = false): ParamDef => ({
  name: 'triggerParams',
  desc: 'trigger params JSON array, e.g. [{"triggerAction":"start","triggerStrategy":"instant"}] (or @file)',
  kind: 'json',
  required,
});

function asArray(v: unknown, name: string): Record<string, unknown>[] {
  const arr = Array.isArray(v) ? v : [v];
  if (!arr.every((x) => x && typeof x === 'object' && !Array.isArray(x))) throw new ActionableError(`--${name} must be a JSON object or an array of objects`);
  return arr as Record<string, unknown>[];
}

/** CLI params → POST /tradingBot/grid/order-algo body, with the per-type requirements from the docs. */
export function buildOkxGridOrder(p: Record<string, any>): OkxGridOrderRequest {
  need(p.instId && p.algoOrdType && p.maxPx && p.minPx && p.gridNum, '-s/--symbol, -t/--type, --max-px, --min-px and --grid-num are required');
  need(new Decimal(p.maxPx).gt(p.minPx), '--max-px must be above --min-px');
  const o: OkxGridOrderRequest = {
    instId: p.instId,
    algoOrdType: p.algoOrdType,
    maxPx: p.maxPx,
    minPx: p.minPx,
    gridNum: String(p.gridNum),
    runType: p.runType,
    tpTriggerPx: p.tpTriggerPx,
    slTriggerPx: p.slTriggerPx,
    algoClOrdId: p.algoClOrdId,
    tag: p.tag,
    profitSharingRatio: p.profitSharingRatio,
    triggerParams: p.triggerParams === undefined ? undefined : (asArray(p.triggerParams, 'trigger-params') as OkxBotTriggerParam[]),
  };
  if (p.algoOrdType === 'grid') {
    need(p.quoteSz !== undefined || p.baseSz !== undefined, 'spot grid needs --quote-sz and/or --base-sz');
    for (const k of ['sz', 'direction', 'lever', 'basePos', 'tpRatio', 'slRatio']) need(p[k] === undefined, `--${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} only applies to contract_grid`);
    Object.assign(o, { quoteSz: p.quoteSz, baseSz: p.baseSz, tradeQuoteCcy: p.tradeQuoteCcy });
  } else {
    need(p.sz && p.direction && p.lever, 'contract_grid needs --sz (USDT margin), --direction long|short|neutral and --lever');
    need(!(p.direction === 'neutral' && p.basePos !== undefined), '--base-pos must be omitted for a neutral contract grid');
    for (const k of ['quoteSz', 'baseSz', 'tradeQuoteCcy']) need(p[k] === undefined, `--${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} only applies to a spot grid`);
    Object.assign(o, { sz: p.sz, direction: p.direction, lever: p.lever, basePos: p.basePos, tpRatio: p.tpRatio, slRatio: p.slRatio });
  }
  return drop(o);
}

/** CLI params → POST /tradingBot/dca/create body. Safety-order fields are required once maxSafetyOrds ≥ 1. */
export function buildOkxDcaOrder(p: Record<string, any>): OkxDcaOrderRequest {
  need(p.instId && p.algoOrdType && p.initOrdAmt && p.maxSafetyOrds !== undefined && p.tpPct, '-s/--symbol, -t/--type, --init-ord-amt, --max-safety-ords and --tp-pct are required');
  if (Number(p.maxSafetyOrds) >= 1) {
    need(p.safetyOrdAmt && p.pxSteps && p.pxStepsMult && p.volMult, '--max-safety-ords ≥ 1 needs --safety-ord-amt, --px-steps, --px-steps-mult and --vol-mult');
  }
  if (p.algoOrdType === 'contract_dca') need(p.direction, 'contract_dca needs --direction long|short');
  const o: OkxDcaOrderRequest = {
    instId: p.instId,
    algoOrdType: p.algoOrdType,
    initOrdAmt: p.initOrdAmt,
    maxSafetyOrds: String(p.maxSafetyOrds),
    tpPct: p.tpPct,
    // the docs mark lever as required (only meaningful for contract_dca); spot DCA sends "1"
    lever: p.lever ?? (p.algoOrdType === 'spot_dca' ? '1' : undefined),
    triggerParams: p.triggerParams === undefined ? [{ triggerAction: 'start', triggerStrategy: 'instant' }] : (asArray(p.triggerParams, 'trigger-params') as OkxBotTriggerParam[]),
    allowReinvest: p.allowReinvest,
    safetyOrdAmt: p.safetyOrdAmt,
    pxSteps: p.pxSteps,
    pxStepsMult: p.pxStepsMult,
    volMult: p.volMult,
    slPct: p.slPct,
    slMode: p.slMode,
    direction: p.direction,
    profitSharingRatio: p.profitSharingRatio,
    trackingMode: p.trackingMode,
    tag: p.tag,
    algoClOrdId: p.algoClOrdId,
    tradeQuoteCcy: p.tradeQuoteCcy,
  };
  need(o.lever, 'contract_dca needs --lever');
  return drop(o);
}

/** CLI params → POST /tradingBot/signal/order-algo body. */
export function buildOkxSignalBot(p: Record<string, any>): OkxSignalBotRequest {
  need(p.includeAll || p.instIds, 'pass --inst-ids or --include-all');
  return drop({
    signalChanId: p.signalChanId,
    lever: p.lever,
    investAmt: p.investAmt,
    subOrdType: p.subOrdType,
    includeAll: p.includeAll ? true : undefined,
    instIds: p.instIds ? parseList(p.instIds) : undefined,
    ratio: p.ratio,
    entrySettingParam: p.entrySettingParam,
    exitSettingParam: p.exitSettingParam,
  });
}

/** `BTC:0.6,ETH:0.4` or a JSON array → recurringList. Ratios must add up to 1. */
export function parseRecurringList(v: unknown): OkxRecurringBuyRequest['recurringList'] {
  let list: Array<{ ccy: string; ratio: string; minPx?: string; maxPx?: string }>;
  if (typeof v === 'string') {
    list = parseList(v).map((item) => {
      const [ccy, ratio] = item.split(':');
      if (!ccy || !ratio) throw new ActionableError(`--recurring-list item "${item}" must be CCY:RATIO (e.g. BTC:0.5)`);
      return { ccy: ccy.toUpperCase(), ratio };
    });
  } else list = asArray(v, 'recurring-list') as typeof list;
  need(list.length > 0, '--recurring-list is empty');
  let total = new Decimal(0);
  for (const x of list) {
    need(/^\d+(\.\d+)?$/.test(String(x.ratio)), `--recurring-list ratio "${x.ratio}" must be a decimal number`);
    total = total.plus(x.ratio);
  }
  need(total.eq(1), `--recurring-list ratios must add up to 1 (got ${total.toFixed()})`);
  return list;
}

/** CLI params → POST /tradingBot/recurring/order-algo body. */
function checkSchedule(p: Record<string, any>): void {
  const intIn = (v: unknown, lo: number, hi: number) => /^-?\d+$/.test(String(v)) && Number(v) >= lo && Number(v) <= hi;
  if (p.recurringTime !== undefined) need(intIn(p.recurringTime, 0, 23), '--recurring-time must be an integer 0-23');
  if (p.timeZone !== undefined) need(intIn(p.timeZone, -12, 14), '--time-zone must be an integer -12…14');
  if (p.recurringDay !== undefined && p.period === 'monthly') need(intIn(p.recurringDay, 1, 28), '--recurring-day must be 1-28 for monthly');
  if (p.recurringDay !== undefined && p.period === 'weekly') need(intIn(p.recurringDay, 1, 7), '--recurring-day must be 1-7 for weekly');
}

export function buildOkxRecurringBuy(p: Record<string, any>): OkxRecurringBuyRequest {
  checkSchedule(p);
  if (p.period === 'monthly' || p.period === 'weekly') need(p.recurringDay, `--period ${p.period} needs --recurring-day (monthly 1-28, weekly 1-7)`);
  if (p.period === 'hourly') need(p.recurringHour, '--period hourly needs --recurring-hour 1|4|8|12');
  return drop({
    stgyName: p.stgyName,
    recurringList: parseRecurringList(p.recurringList),
    period: p.period,
    recurringDay: p.recurringDay,
    recurringHour: p.recurringHour,
    recurringTime: p.recurringTime,
    timeZone: p.timeZone,
    amt: p.amt,
    investmentCcy: p.investmentCcy,
    tdMode: p.tdMode,
    algoClOrdId: p.algoClOrdId,
    tag: p.tag,
    tradeQuoteCcy: p.tradeQuoteCcy,
    source: p.source ? parseList(p.source) : undefined,
    recurringTimeType: p.recurringTimeType,
  });
}

const clientId = (): ParamDef => ({ name: 'algoClOrdId', flag: '--client-id', desc: 'client algo id (1-32 alphanumerics)' });

export function registerGridCommands(cmd: Command): void {
  const grid = cmd.command('grid').description('Grid trading bots: spot grid and contract grid (credentials required except the public calculators)');

  writeEndpoint(grid, {
    cmd: 'place',
    desc: 'Create a grid bot (spot grid: --quote-sz/--base-sz; contract grid: --sz USDT margin, --direction, --lever)',
    action: 'grid.place',
    params: [
      P.instId(true, 'instrument id, e.g. BTC-USDT (grid) or BTC-USDT-SWAP (contract_grid)'),
      gridType(),
      { name: 'maxPx', desc: 'upper price of the range', kind: 'dec', required: true },
      { name: 'minPx', desc: 'lower price of the range', kind: 'dec', required: true },
      { name: 'gridNum', desc: 'number of grids (see `grid max-quantity`)', kind: 'int', required: true },
      { name: 'runType', desc: '1 arithmetic (default) | 2 geometric', choices: ['1', '2'] },
      { name: 'quoteSz', desc: '[grid] investment in quote currency', kind: 'dec' },
      { name: 'baseSz', desc: '[grid] investment in base currency', kind: 'dec' },
      { name: 'tradeQuoteCcy', desc: '[grid] quote currency used for trading' },
      { name: 'sz', desc: '[contract_grid] margin used, in USDT', kind: 'dec' },
      { name: 'direction', desc: '[contract_grid] long | short | neutral', choices: ['long', 'short', 'neutral'] },
      { name: 'lever', desc: '[contract_grid] leverage', kind: 'dec' },
      { name: 'basePos', desc: '[contract_grid] open a position when the bot starts (not for neutral)', kind: 'bool' },
      { name: 'tpRatio', desc: '[contract_grid] take-profit ratio, 0.1 = 10%', kind: 'dec' },
      { name: 'slRatio', desc: '[contract_grid] stop-loss ratio, 0.1 = 10%', kind: 'dec' },
      { name: 'tpTriggerPx', flag: '--tp-trigger-price', desc: 'take-profit trigger price', kind: 'dec' },
      { name: 'slTriggerPx', flag: '--sl-trigger-price', desc: 'stop-loss trigger price', kind: 'dec' },
      { name: 'profitSharingRatio', desc: 'lead-trader profit sharing: 0 | 0.1 | 0.2 | 0.3', choices: ['0', '0.1', '0.2', '0.3'] },
      triggerParams(),
      clientId(),
      { name: 'tag', desc: 'order tag' },
    ],
    build: buildOkxGridOrder,
    run: (c, p) => c.placeGridOrder(p as OkxGridOrderRequest),
  });

  writeEndpoint(grid, {
    cmd: 'amend-range <algoId>',
    desc: 'Change the price range / grid count (contract grid: --topup-amount tops up the required margin)',
    action: 'grid.amend-range',
    params: [
      { name: 'minPx', desc: 'new lower price', kind: 'dec', required: true },
      { name: 'maxPx', desc: 'new upper price', kind: 'dec', required: true },
      { name: 'gridNum', desc: 'new grid count', kind: 'int', required: true },
      { name: 'topupAmount', desc: '[contract_grid] top-up investment ("0"/omitted = the required amount)', kind: 'dec' },
    ],
    build: (p) => drop({ ...p, gridNum: String(p.gridNum) }),
    run: (c, p) => c.amendGridBasicParam(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'amend <algoId>',
    desc: 'Amend TP/SL ("" cancels), top up a spot grid, or change trigger params',
    action: 'grid.amend',
    params: [
      P.instId(true),
      { name: 'tpTriggerPx', flag: '--tp-trigger-price', desc: 'new take-profit trigger ("" cancels)' },
      { name: 'slTriggerPx', flag: '--sl-trigger-price', desc: 'new stop-loss trigger ("" cancels)' },
      { name: 'tpRatio', desc: '[contract_grid] take-profit ratio ("" cancels)' },
      { name: 'slRatio', desc: '[contract_grid] stop-loss ratio ("" cancels)' },
      { name: 'topUpAmt', desc: '[grid] top-up amount', kind: 'dec' },
      triggerParams(),
    ],
    build: (p) => {
      need(['tpTriggerPx', 'slTriggerPx', 'tpRatio', 'slRatio', 'topUpAmt', 'triggerParams'].some((k) => p[k] !== undefined), 'nothing to amend');
      return drop({ ...p, triggerParams: p.triggerParams === undefined ? undefined : asArray(p.triggerParams, 'trigger-params') });
    },
    run: (c, p) => c.amendGridOrder(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'stop <algoId>',
    desc: 'Stop a grid bot (stop type 1: sell base / market-close positions, 2: keep)',
    action: 'grid.stop',
    params: [P.instId(true), gridType(), { name: 'stopType', desc: '1 sell/close all | 2 keep', required: true, choices: ['1', '2'] }],
    build: (p) => ({ algoId: p.algoId, instId: p.instId, algoOrdType: p.algoOrdType, stopType: p.stopType }),
    run: (c, p) => c.stopGridOrders([p as never]),
  });

  writeEndpoint(grid, {
    cmd: 'close-position <algoId>',
    desc: 'Contract grid: market-close all positions, or place a limit close (--sz contracts at --px)',
    action: 'grid.close-position',
    params: [
      { name: 'mktClose', flag: '--market', desc: 'market-close all positions', kind: 'flag' },
      { name: 'sz', flag: '-q, --qty', desc: 'contracts to close (limit close)', kind: 'dec' },
      { name: 'px', flag: '-p, --price', desc: 'close price (limit close)', kind: 'dec' },
    ],
    build: (p) => {
      const mktClose = !!p.mktClose;
      need(mktClose || (p.sz && p.px), 'pass --market, or -q/--qty and -p/--price for a limit close');
      return drop({ algoId: p.algoId, mktClose, sz: mktClose ? undefined : p.sz, px: mktClose ? undefined : p.px });
    },
    run: (c, p) => c.closeGridPosition(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'cancel-close <algoId> <ordId>',
    desc: 'Contract grid: cancel a pending close-position order',
    action: 'grid.cancel-close',
    run: (c, p) => c.cancelGridCloseOrder(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'trigger <algoId>',
    desc: 'Start a grid that is waiting on its trigger condition now',
    action: 'grid.trigger',
    params: [{ name: 'topUpAmt', desc: '[grid] top-up amount', kind: 'dec' }],
    run: (c, p) => c.triggerGridOrder(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'withdraw-income <algoId>',
    desc: 'Spot grid: move the arbitrage profit to the trading account',
    action: 'grid.withdraw-income',
    run: (c, p) => c.withdrawGridIncome(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'margin <algoId>',
    desc: 'Contract grid: add or reduce margin (by --amt or --percent)',
    action: 'grid.margin',
    params: [{ name: 'type', desc: 'add | reduce', required: true, choices: ['add', 'reduce'] }, { name: 'amt', desc: 'amount', kind: 'dec' }, { name: 'percent', desc: 'percentage', kind: 'dec' }],
    build: (p) => {
      need(p.amt !== undefined || p.percent !== undefined, 'pass --amt or --percent');
      return p;
    },
    run: (c, p) => c.adjustGridMarginBalance(p as never),
  });

  endpoint(grid, {
    cmd: 'margin-estimate <algoId>',
    desc: 'Contract grid: estimate an add/reduce margin change (POST compute-margin-balance; changes nothing)',
    auth: true,
    params: [{ name: 'type', desc: 'add | reduce', required: true, choices: ['add', 'reduce'] }, { name: 'amt', desc: 'amount', kind: 'dec' }],
    run: (c, p) => c.computeGridMarginBalance(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'add-investment <algoId>',
    desc: 'Add investment to a grid bot',
    action: 'grid.add-investment',
    params: [{ name: 'amt', desc: 'amount to add', kind: 'dec', required: true }, { name: 'allowReinvestProfit', desc: '[grid] reinvest profits (default true)', choices: ['true', 'false'] }],
    run: (c, p) => c.addGridInvestment(p as never),
  });

  writeEndpoint(grid, {
    cmd: 'copy',
    desc: 'Copy a lead grid bot (spot: --quote-sz; contract: --lever and --sz with --auto-reserve, or --actual-margin-sz)',
    action: 'grid.copy',
    params: [
      P.instId(true),
      gridType(),
      { name: 'sourceAlgoId', desc: 'lead algo id to copy', required: true },
      { name: 'quoteSz', desc: '[grid] quote investment', kind: 'dec' },
      { name: 'lever', desc: '[contract_grid] leverage', kind: 'dec' },
      { name: 'autoReserve', desc: '[contract_grid] compute margin from --sz', kind: 'bool' },
      { name: 'sz', desc: '[contract_grid] total investment in USDT (with --auto-reserve true)', kind: 'dec' },
      { name: 'actualMarginSz', desc: '[contract_grid] actual margin (with --auto-reserve false)', kind: 'dec' },
      { name: 'extraMarginSz', desc: '[contract_grid] extra reserved margin', kind: 'dec' },
      clientId(),
      { name: 'tag', desc: 'order tag' },
    ],
    run: (c, p) => c.copyGridOrder(p as never),
  });

  endpoint(grid, {
    cmd: 'open',
    desc: 'Running grid bots',
    auth: true,
    params: [gridType(), { name: 'algoId', desc: 'algo id' }, P.instId(), P.instType(false, ['SPOT', 'MARGIN', 'FUTURES', 'SWAP']), ...page('algoId')],
    run: (c, p) => c.getGridOrdersPending(p as never),
  });

  endpoint(grid, {
    cmd: 'history',
    desc: 'Stopped grid bots',
    auth: true,
    params: [gridType(), { name: 'algoId', desc: 'algo id' }, P.instId(), P.instType(false, ['SPOT', 'MARGIN', 'FUTURES', 'SWAP']), ...page('algoId')],
    run: (c, p) => c.getGridOrdersHistory(p as never),
  });

  endpoint(grid, { cmd: 'get <algoId>', desc: 'Grid bot details', auth: true, params: [gridType()], run: (c, p) => c.getGridOrderDetails(p as never) });

  endpoint(grid, {
    cmd: 'sub-orders <algoId>',
    desc: 'Grid sub-orders (live or filled)',
    auth: true,
    params: [gridType(), { name: 'type', flag: '--state', desc: 'sub-order state (OKX `type`): live | filled', required: true, choices: ['live', 'filled'] }, { name: 'groupId', desc: 'group id' }, ...page('ordId')],
    run: (c, p) => c.getGridSubOrders(p as never),
  });

  endpoint(grid, {
    cmd: 'positions <algoId>',
    desc: 'Contract grid positions',
    auth: true,
    run: (c, p) => c.getGridPositions({ algoOrdType: 'contract_grid', algoId: p.algoId }),
  });

  // public calculators
  endpoint(grid, {
    cmd: 'ai-param',
    desc: 'Backtested AI grid parameters (public)',
    params: [gridType(), P.instId(true), { name: 'direction', desc: '[contract_grid, required] long | short | neutral', choices: ['long', 'short', 'neutral'] }, { name: 'duration', desc: 'backtest days: 7D | 30D | 180D (spot), 7D | 14D | 30D (contract)' }],
    run: (c, p) => c.getGridAiParam(p as never),
  });

  endpoint(grid, {
    cmd: 'min-investment',
    desc: 'Minimum investment for a grid (public POST that only computes)',
    params: [
      P.instId(true),
      gridType(),
      { name: 'maxPx', desc: 'upper price', kind: 'dec', required: true },
      { name: 'minPx', desc: 'lower price', kind: 'dec', required: true },
      { name: 'gridNum', desc: 'grid count', required: true },
      { name: 'runType', desc: '1 arithmetic | 2 geometric', required: true, choices: ['1', '2'] },
      { name: 'direction', desc: '[contract_grid] long | short | neutral', choices: ['long', 'short', 'neutral'] },
      { name: 'lever', desc: '[contract_grid] leverage' },
      { name: 'basePos', desc: '[contract_grid] open a position at start', kind: 'bool' },
      { name: 'investmentType', desc: '[grid] quote | base | dual', choices: ['quote', 'base', 'dual'] },
      { name: 'triggerStrategy', desc: 'instant | price | rsi', choices: ['instant', 'price', 'rsi'] },
      { name: 'topUpAmt', desc: '[grid] top-up amount', kind: 'dec' },
      { name: 'investmentData', desc: 'JSON array [{"amt":"…","ccy":"…"}]', kind: 'json' },
    ],
    run: (c, p) => c.computeGridMinInvestment(p as never),
  });

  endpoint(grid, {
    cmd: 'rsi-backtest',
    desc: 'RSI trigger backtest (public, SPOT)',
    params: [
      P.instId(true, 'SPOT instrument, e.g. BTC-USDT'),
      { name: 'timeframe', desc: '3m 5m 15m 30m 1H 4H 1D', required: true, choices: ['3m', '5m', '15m', '30m', '1H', '4H', '1D'] },
      { name: 'thold', desc: 'threshold 1-100', required: true },
      { name: 'timePeriod', desc: 'RSI period (14)', default: '14' },
      { name: 'triggerCond', desc: 'cross_up | cross_down (default) | above | below | cross', choices: ['cross_up', 'cross_down', 'above', 'below', 'cross'] },
      { name: 'duration', desc: 'backtest duration (1M)' },
    ],
    run: (c, p) => c.getRsiBackTesting(p as never),
  });

  endpoint(grid, {
    cmd: 'max-quantity',
    desc: 'Maximum grid count for a price range (public)',
    params: [
      P.instId(true),
      { name: 'runType', desc: '1 arithmetic | 2 geometric', required: true, choices: ['1', '2'] },
      gridType(),
      { name: 'maxPx', desc: 'upper price', kind: 'dec', required: true },
      { name: 'minPx', desc: 'lower price', kind: 'dec', required: true },
      { name: 'lever', desc: '[contract_grid, required] leverage' },
    ],
    run: (c, p) => c.getGridMaxQuantity(p as never),
  });
}

export function registerDcaCommands(cmd: Command): void {
  const dca = cmd.command('dca').description('DCA (martingale) bots: spot_dca and contract_dca (credentials required)');

  writeEndpoint(dca, {
    cmd: 'place',
    desc: 'Create a DCA bot (safety orders need --safety-ord-amt, --px-steps, --px-steps-mult, --vol-mult)',
    action: 'dca.place',
    params: [
      P.instId(true, 'instrument id, e.g. BTC-USDT'),
      dcaType(),
      { name: 'initOrdAmt', desc: 'initial order amount (quote currency)', kind: 'dec', required: true },
      { name: 'maxSafetyOrds', desc: 'max number of safety orders (0 = none)', kind: 'int', required: true },
      { name: 'tpPct', desc: 'take-profit per cycle, 0.05 = 5%', kind: 'dec', required: true },
      { name: 'safetyOrdAmt', desc: 'safety order amount', kind: 'dec' },
      { name: 'pxSteps', desc: 'price step to the first safety order, 0.01 = 1%', kind: 'dec' },
      { name: 'pxStepsMult', desc: 'price step multiplier', kind: 'dec' },
      { name: 'volMult', desc: 'safety order amount multiplier', kind: 'dec' },
      { name: 'slPct', desc: 'stop-loss, 0.05 = 5%', kind: 'dec' },
      { name: 'slMode', desc: 'limit | market', choices: ['limit', 'market'] },
      { name: 'direction', desc: '[contract_dca] long | short', choices: ['long', 'short'] },
      { name: 'lever', desc: '[contract_dca] leverage (spot_dca sends 1)', kind: 'dec' },
      { name: 'allowReinvest', desc: '[contract_dca] reinvest profit (default true)', choices: ['true', 'false'] },
      { name: 'trackingMode', desc: '[contract_dca] sync | async', choices: ['sync', 'async'] },
      { name: 'profitSharingRatio', desc: '[contract_dca] 0 | 0.1 | 0.2 | 0.3', choices: ['0', '0.1', '0.2', '0.3'] },
      { name: 'tradeQuoteCcy', desc: '[spot_dca] quote currency used for trading' },
      triggerParams(),
      clientId(),
      { name: 'tag', desc: 'order tag' },
    ],
    build: buildOkxDcaOrder,
    run: (c, p) => c.placeDcaOrder(p as OkxDcaOrderRequest),
  });

  writeEndpoint(dca, {
    cmd: 'amend <algoId>',
    desc: 'Spot DCA: replace the basic parameters (every field is required by OKX)',
    action: 'dca.amend',
    params: [
      { name: 'pxSteps', desc: 'price step ratio', kind: 'dec', required: true },
      { name: 'pxStepsMult', desc: 'price step multiplier', kind: 'dec', required: true },
      { name: 'volMult', desc: 'amount multiplier', kind: 'dec', required: true },
      { name: 'tpPct', desc: 'take-profit, 0.05 = 5%', kind: 'dec', required: true },
      { name: 'slPct', desc: 'stop-loss, 0.05 = 5%', kind: 'dec', required: true },
      { name: 'initOrdAmt', desc: 'initial order amount (quote)', kind: 'dec', required: true },
      { name: 'safetyOrdAmt', desc: 'safety order amount (quote)', kind: 'dec', required: true },
      { name: 'maxSafetyOrds', desc: 'max safety orders', required: true },
      { name: 'reserveFunds', desc: 'reserve all funds', kind: 'bool', required: true },
      triggerParams(),
    ],
    build: (p) => ({ ...p, triggerParams: p.triggerParams === undefined ? [{ triggerAction: 'start', triggerStrategy: 'instant' }] : asArray(p.triggerParams, 'trigger-params') }),
    run: (c, p) => c.amendDcaOrder(p as never),
  });

  writeEndpoint(dca, {
    cmd: 'stop <algoId>',
    desc: 'Stop a DCA bot (stop type 1: close/sell, 2: keep)',
    action: 'dca.stop',
    params: [dcaType(), { name: 'stopType', desc: '1 close positions / sell base | 2 keep', required: true, choices: ['1', '2'] }],
    run: (c, p) => c.stopDcaOrder(p as never),
  });

  writeEndpoint(dca, {
    cmd: 'manual-buy <algoId>',
    desc: 'Add investment with a manual buy',
    action: 'dca.manual-buy',
    params: [
      dcaType(),
      { name: 'price', flag: '-p, --price', desc: 'limit price of the added order', kind: 'dec', required: true },
      { name: 'amt', desc: 'amount', kind: 'dec', required: true },
      { name: 'ordType', flag: '--ord-type', desc: '[spot_dca] limit | market', choices: ['limit', 'market'] },
      { name: 'tradeQuoteCcy', desc: '[spot_dca] quote currency' },
    ],
    run: (c, p) => c.addDcaInvestment(p as never),
  });

  writeEndpoint(dca, {
    cmd: 'set-reinvest <algoId> <allowReinvest>',
    desc: 'Contract DCA: reinvest profit (true | false)',
    action: 'dca.set-reinvest',
    build: (p) => {
      need(p.allowReinvest === 'true' || p.allowReinvest === 'false', 'allowReinvest must be true or false');
      return { algoId: p.algoId, algoOrdType: 'contract_dca', allowReinvest: p.allowReinvest === 'true' };
    },
    run: (c, p) => c.setDcaReinvestment(p as never),
  });

  writeEndpoint(dca, {
    cmd: 'set-take-profit <algoId> <tpPrice>',
    desc: 'Contract DCA: take-profit price',
    action: 'dca.set-take-profit',
    build: (p) => ({ algoId: p.algoId, algoOrdType: 'contract_dca', tpPrice: p.tpPrice }),
    run: (c, p) => c.setDcaTakeProfit(p as never),
  });

  writeEndpoint(dca, {
    cmd: 'margin <type> <algoId> <amt>',
    desc: 'Contract DCA: add or reduce margin (type = add | reduce)',
    action: 'dca.margin',
    build: (p) => {
      need(p.type === 'add' || p.type === 'reduce', 'type must be add or reduce');
      return p;
    },
    run: (c, p) => (p.type === 'add' ? c.addDcaMargin({ algoId: p.algoId, amt: p.amt }) : c.reduceDcaMargin({ algoId: p.algoId, amt: p.amt })),
  });

  endpoint(dca, { cmd: 'open', desc: 'Running DCA bots', auth: true, params: [dcaType(), { name: 'algoId', desc: 'algo id' }, ...page('algoId')], run: (c, p) => c.getDcaOrdersPending(p as never) });
  endpoint(dca, { cmd: 'history', desc: 'Stopped DCA bots', auth: true, params: [dcaType(), { name: 'algoId', desc: 'algo id' }, ...page('algoId')], run: (c, p) => c.getDcaOrdersHistory(p as never) });
  endpoint(dca, {
    cmd: 'sub-orders <algoId>',
    desc: 'DCA sub-orders',
    auth: true,
    params: [dcaType(), { name: 'cycleId', desc: 'cycle id' }, ...page('ordId')],
    run: (c, p) => c.getDcaSubOrders(p as never),
  });
  endpoint(dca, { cmd: 'position <algoId>', desc: 'DCA position details', auth: true, params: [dcaType()], run: (c, p) => c.getDcaPositionDetails(p as never) });
  endpoint(dca, { cmd: 'cycles <algoId>', desc: 'DCA cycles', auth: true, params: [dcaType(), P.instId(), ...page('cycleId')], run: (c, p) => c.getDcaCycles(p as never) });
}

export function registerSignalCommands(cmd: Command): void {
  const signal = cmd.command('signal').description('Signal bots (TradingView-style webhooks driving contract orders; credentials required)');

  writeEndpoint(signal, {
    cmd: 'create-channel <signalChanName>',
    desc: 'Create a signal channel',
    action: 'signal.create-channel',
    params: [{ name: 'signalChanDesc', desc: 'description' }],
    run: (c, p) => c.createSignal(p as never),
  });

  endpoint(signal, {
    cmd: 'channels',
    desc: 'Signal channels (source 1 own, 2 subscribed, 3 free)',
    auth: true,
    params: [{ name: 'signalSourceType', desc: 'source type', required: true, choices: ['1', '2', '3'] }, { name: 'signalChanId', desc: 'channel id' }, ...page('timestamp')],
    run: (c, p) => c.getSignals(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'place',
    desc: 'Create a signal bot',
    action: 'signal.place',
    params: [
      { name: 'signalChanId', desc: 'signal channel id', required: true },
      { name: 'lever', desc: 'leverage', kind: 'dec', required: true },
      { name: 'investAmt', desc: 'investment amount', kind: 'dec', required: true },
      { name: 'subOrdType', desc: '1 limit | 2 market | 9 TradingView signal', required: true, choices: ['1', '2', '9'] },
      { name: 'instIds', desc: 'instruments, comma separated (e.g. BTC-USDT-SWAP,ETH-USDT-SWAP)' },
      { name: 'includeAll', desc: 'every USDT-margined contract', kind: 'flag' },
      { name: 'ratio', desc: '[limit] price offset ratio from best bid/ask', kind: 'dec' },
      { name: 'entrySettingParam', desc: 'entry settings JSON (allowMultipleEntry, entryType, amt, ratio)', kind: 'json' },
      { name: 'exitSettingParam', desc: 'exit settings JSON (tpSlType, tpPct, slPct)', kind: 'json' },
    ],
    build: buildOkxSignalBot,
    run: (c, p) => c.placeSignalBot(p as OkxSignalBotRequest),
  });

  writeEndpoint(signal, {
    cmd: 'stop <algoId>',
    desc: 'Stop a signal bot',
    action: 'signal.stop',
    build: (p) => ({ algoId: p.algoId }),
    run: (c, p) => c.stopSignalBots([p as never]),
  });

  writeEndpoint(signal, {
    cmd: 'margin <algoId>',
    desc: 'Add or reduce signal bot margin',
    action: 'signal.margin',
    params: [{ name: 'type', desc: 'add | reduce', required: true, choices: ['add', 'reduce'] }, { name: 'amt', desc: 'amount', kind: 'dec', required: true }, { name: 'allowReinvest', desc: 'reinvest the added margin', kind: 'bool' }],
    run: (c, p) => c.adjustSignalMarginBalance(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'amend-tpsl <algoId>',
    desc: 'Amend the bot TP/SL settings',
    action: 'signal.amend-tpsl',
    params: [{ name: 'exitSettingParam', desc: 'exit settings JSON (tpSlType, tpPct, slPct)', kind: 'json', required: true }],
    run: (c, p) => c.amendSignalTpSl(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'set-instruments <algoId>',
    desc: 'Change the instruments a signal bot trades',
    action: 'signal.set-instruments',
    params: [{ name: 'instIds', desc: 'instruments, comma separated' }, { name: 'includeAll', desc: 'every USDT-margined contract', kind: 'flag' }],
    build: (p) => {
      need(p.includeAll || p.instIds, 'pass --inst-ids or --include-all');
      return { algoId: p.algoId, instIds: p.instIds ? parseList(p.instIds) : [], includeAll: !!p.includeAll };
    },
    run: (c, p) => c.setSignalInstruments(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'close-position <algoId>',
    desc: 'Market-close the bot position of one instrument',
    action: 'signal.close-position',
    params: [P.instId(true)],
    run: (c, p) => c.closeSignalBotPosition(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'sub-order <algoId>',
    desc: 'Place a manual order inside a signal bot (sz in contracts)',
    action: 'signal.sub-order',
    params: [
      P.instId(true),
      { name: 'side', desc: 'buy | sell', required: true, choices: ['buy', 'sell'] },
      { name: 'ordType', flag: '-t, --type', desc: 'market | limit', required: true, choices: ['market', 'limit'] },
      { name: 'sz', flag: '-q, --qty', desc: 'contracts', kind: 'dec', required: true },
      { name: 'px', flag: '-p, --price', desc: 'limit price', kind: 'dec' },
      { name: 'reduceOnly', desc: 'reduce-only', kind: 'flag' },
    ],
    build: (p) => {
      if (p.ordType === 'limit') need(p.px, '-p/--price is required for -t limit');
      return drop({ ...p, reduceOnly: p.reduceOnly ? true : undefined });
    },
    run: (c, p) => c.placeSignalSubOrder(p as never),
  });

  writeEndpoint(signal, {
    cmd: 'cancel-sub-order <algoId> <signalOrdId>',
    desc: 'Cancel a manual signal bot order',
    action: 'signal.cancel-sub-order',
    params: [P.instId(true)],
    run: (c, p) => c.cancelSignalSubOrder(p as never),
  });

  const contract = { name: 'algoOrdType', desc: 'algo type', choices: ['contract'], default: 'contract' } as ParamDef;
  endpoint(signal, { cmd: 'get <algoId>', desc: 'Signal bot details', auth: true, params: [contract], run: (c, p) => c.getSignalBotDetails(p as never) });
  endpoint(signal, { cmd: 'open', desc: 'Active signal bots', auth: true, params: [contract, { name: 'algoId', desc: 'algo id' }, ...page('algoId')], run: (c, p) => c.getSignalBotsPending(p as never) });
  endpoint(signal, { cmd: 'history <algoId>', desc: 'Signal bot history', auth: true, params: [contract, ...page('algoId')], run: (c, p) => c.getSignalBotsHistory(p as never) });
  endpoint(signal, { cmd: 'positions <algoId>', desc: 'Signal bot positions', auth: true, params: [contract], run: (c, p) => c.getSignalBotPositions(p as never) });
  endpoint(signal, {
    cmd: 'positions-history <algoId>',
    desc: 'Closed signal bot positions',
    auth: true,
    params: [P.instId(), ...page('uTime')],
    run: (c, p) => c.getSignalBotPositionsHistory(p as never),
  });
  endpoint(signal, {
    cmd: 'sub-orders <algoId>',
    desc: 'Signal bot sub-orders (--state or --signal-ord-id)',
    auth: true,
    params: [
      contract,
      { name: 'state', desc: 'live | partially_filled | filled | cancelled', choices: ['live', 'partially_filled', 'filled', 'cancelled'] },
      { name: 'signalOrdId', desc: 'sub-order id' },
      { name: 'type', desc: 'live | filled', choices: ['live', 'filled'] },
      { name: 'clOrdId', flag: '--client-id', desc: 'sub-order client id (deprecated by OKX)' },
      ...page('ordId'),
      P.begin(),
      P.end(),
    ],
    run: (c, p) => c.getSignalSubOrders(p as never),
  });
  endpoint(signal, { cmd: 'events <algoId>', desc: 'Signal bot event history', auth: true, params: page('eventCtime'), run: (c, p) => c.getSignalEventHistory(p as never) });
}

export function registerRecurringCommands(cmd: Command): void {
  const rec = cmd.command('recurring').description('Recurring buy (spot DCA by schedule; credentials required)');

  const schedule = (required: boolean): ParamDef[] => [
    { name: 'period', desc: 'monthly | weekly | daily | hourly', required, choices: ['monthly', 'weekly', 'daily', 'hourly'] },
    { name: 'recurringDay', desc: 'monthly: 1-28, weekly: 1-7 (Monday = 1)' },
    { name: 'recurringHour', desc: 'hourly: every 1 | 4 | 8 | 12 hours', choices: ['1', '4', '8', '12'] },
    { name: 'recurringTime', desc: 'hour of day 0-23 (hourly: first run hour)', required: required },
    { name: 'timeZone', desc: 'UTC offset -12…14, e.g. 8', required },
  ];

  writeEndpoint(rec, {
    cmd: 'place',
    desc: 'Create a recurring buy (--recurring-list BTC:0.6,ETH:0.4 or a JSON array with minPx/maxPx)',
    action: 'recurring.place',
    params: [
      { name: 'stgyName', desc: 'bot name (≤ 40 chars)', required: true },
      { name: 'recurringList', desc: 'CCY:RATIO list (ratios add up to 1) or JSON array', required: true },
      ...schedule(true),
      { name: 'amt', desc: 'amount invested per cycle', kind: 'dec', required: true },
      { name: 'investmentCcy', desc: 'USDT | USDC', required: true, choices: ['USDT', 'USDC'] },
      { name: 'tdMode', desc: 'cross | cash', required: true, choices: ['cross', 'cash'] },
      { name: 'source', desc: 'funding sources: 1 trading (default), 2 funding, 3 simple earn (comma separated)' },
      { name: 'recurringTimeType', desc: '1 custom time (default) | 2 immediate', choices: ['1', '2'] },
      { name: 'tradeQuoteCcy', desc: 'quote currency used for trading' },
      clientId(),
      { name: 'tag', desc: 'order tag' },
    ],
    build: (p) => {
      // recurringList arrives as a string; a JSON array is accepted too
      const raw = String(p.recurringList).trim();
      let list: unknown = raw;
      if (raw.startsWith('[')) {
        try {
          list = JSON.parse(raw);
        } catch {
          throw new ActionableError('--recurring-list is not valid JSON');
        }
      }
      return buildOkxRecurringBuy({ ...p, recurringList: list });
    },
    run: (c, p) => c.placeRecurringBuy(p as OkxRecurringBuyRequest),
  });

  writeEndpoint(rec, { cmd: 'rename <algoId> <stgyName>', desc: 'Rename a recurring buy', action: 'recurring.rename', run: (c, p) => c.amendRecurringBuy(p as never) });

  writeEndpoint(rec, {
    cmd: 'stop <algoId>',
    desc: 'Stop a recurring buy',
    action: 'recurring.stop',
    build: (p) => ({ algoId: p.algoId }),
    run: (c, p) => c.stopRecurringBuys([p as never]),
  });

  writeEndpoint(rec, {
    cmd: 'amend-time <algoId>',
    desc: 'Change the schedule',
    action: 'recurring.amend-time',
    params: [{ name: 'recurringTimeType', desc: '1 custom time | 2 immediate', required: true, choices: ['1', '2'] }, ...schedule(false).map((x) => (x.name === 'period' || x.name === 'timeZone' ? { ...x, required: true } : x))],
    build: (p) => {
      checkSchedule(p);
      if (p.recurringTimeType === '1') need(p.recurringTime !== undefined, '--recurring-time is required with --recurring-time-type 1');
      if (p.period === 'hourly') need(p.recurringHour, '--period hourly needs --recurring-hour 1|4|8|12');
      if (p.period === 'monthly' || p.period === 'weekly') need(p.recurringDay, `--period ${p.period} needs --recurring-day`);
      return p;
    },
    run: (c, p) => c.amendRecurringBuyTime(p as never),
  });

  writeEndpoint(rec, {
    cmd: 'amend-amount <algoId> <amount>',
    desc: 'Change the amount per cycle (in the investment currency)',
    action: 'recurring.amend-amount',
    run: (c, p) => c.amendRecurringBuyAmount(p as never),
  });

  writeEndpoint(rec, {
    cmd: 'add-investment <algoId> <amount>',
    desc: 'Add investment',
    action: 'recurring.add-investment',
    run: (c, p) => c.addRecurringBuyInvestment(p as never),
  });

  writeEndpoint(rec, { cmd: 'pause <algoId>', desc: 'Pause a recurring buy', action: 'recurring.pause', run: (c, p) => c.pauseRecurringBuy(p as never) });
  writeEndpoint(rec, { cmd: 'restart <algoId>', desc: 'Restart a paused recurring buy', action: 'recurring.restart', run: (c, p) => c.restartRecurringBuy(p as never) });

  writeEndpoint(rec, {
    cmd: 'amend-price-range <algoId>',
    desc: 'Set per-currency price ranges ("" = no limit)',
    action: 'recurring.amend-price-range',
    params: [{ name: 'recurringList', desc: 'JSON array [{"ccy":"BTC","minPx":"","maxPx":"100000"}] or @file', kind: 'json', required: true }],
    build: (p) => ({ algoId: p.algoId, recurringList: asArray(p.recurringList, 'recurring-list') }),
    run: (c, p) => c.amendRecurringBuyPriceRange(p as never),
  });

  endpoint(rec, { cmd: 'open', desc: 'Running recurring buys', auth: true, params: [{ name: 'algoId', desc: 'algo id' }, ...page('algoId')], run: (c, p) => c.getRecurringBuysPending(p as never) });
  endpoint(rec, { cmd: 'history', desc: 'Stopped recurring buys', auth: true, params: [{ name: 'algoId', desc: 'algo id' }, ...page('algoId')], run: (c, p) => c.getRecurringBuysHistory(p as never) });
  endpoint(rec, { cmd: 'get <algoId>', desc: 'Recurring buy details', auth: true, run: (c, p) => c.getRecurringBuyDetails(p as never) });
  endpoint(rec, {
    cmd: 'sub-orders <algoId>',
    desc: 'Recurring buy sub-orders',
    auth: true,
    params: [{ name: 'ordId', flag: '--order-id', desc: 'sub-order id' }, ...page('algoId')],
    run: (c, p) => c.getRecurringBuySubOrders(p as never),
  });
}
