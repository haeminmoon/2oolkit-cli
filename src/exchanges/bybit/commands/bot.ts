import { Argument, InvalidArgumentError, type Command } from 'commander';
import { action, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import {
  toNativeBotParams,
  type BotSide,
  type BotTpSlType,
  type ComboAdjustPositionMode,
  type ComboSymbolSetting,
  type CreateDcaRequest,
  type CreateFuturesComboRequest,
  type CreateFuturesGridRequest,
  type CreateFuturesMartingaleRequest,
  type CreateSpotGridRequest,
  type DcaPair,
  type FuturesGridMode,
  type GetFuturesComboLimitRequest,
  type GetFuturesMartingaleLimitRequest,
  type GridType,
  type SpotGridInvestMode,
  type ValidateFuturesGridRequest,
  type ValidateSpotGridRequest,
} from '../bot';
import { dec, extraOpt, int, privateClient, send, withExtra } from './shared';

// ─── Parsers ──────────────────────────────────────────────────────────

function choice<T>(map: Record<string, T>, name: string): (value: string) => T {
  return (value: string) => {
    const v = map[value.toLowerCase()];
    if (v === undefined) throw new InvalidArgumentError(`${name} must be one of: ${Object.keys(map).join(', ')}`);
    return v;
  };
}

export const parseGridMode = choice<FuturesGridMode>({ neutral: 1, long: 2, short: 3, '1': 1, '2': 2, '3': 3 }, 'mode');
export const parseGridType = choice<GridType>({ arithmetic: 1, geometric: 2, '1': 1, '2': 2 }, 'grid-type');
export const parseTpSlType = choice<BotTpSlType>(
  { percent: 1, price: 2, 'tp-price-sl-percent': 3, 'tp-percent-sl-price': 4, '1': 1, '2': 2, '3': 3, '4': 4 },
  'tpsl-type',
);
export const parseBotSide = choice<BotSide>({ long: 1, short: 2, '1': 1, '2': 2 }, 'mode');
export const parseAdjustMode = choice<ComboAdjustPositionMode>(
  { time: 1, percent: 2, 'time-or-percent': 3, manual: 4, settings: 5, transfer: 6, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6 },
  'adjust-mode',
);
export const parseInvestMode = choice<SpotGridInvestMode>({ quote: 0, base: 1, both: 2, '0': 0, '1': 1, '2': 2 }, 'invest-mode');
export const parseAutoCycle = choice<1 | 2>({ on: 1, off: 2, '1': 1, '2': 2 }, 'auto-cycle');

const COMBO_INTERVALS: Record<string, number> = {
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '8h': 28800,
  '12h': 43200,
  '1d': 86400,
  '3d': 259200,
  '7d': 604800,
  '14d': 1209600,
  '28d': 2419200,
};

/** Combo rebalance interval: seconds, or one of 30M, 1H, 4H, 8H, 12H, 1D, 3D, 7D, 14D, 28D (docs list) → seconds. */
export function parseComboInterval(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  const s = COMBO_INTERVALS[value.toLowerCase()];
  if (s === undefined) throw new InvalidArgumentError(`adjust-interval must be seconds or one of: ${Object.keys(COMBO_INTERVALS).join(', ')}`);
  return s;
}

/** DCA frequency: seconds (≥ 10) or `<n>s|m|h|d` → seconds. */
export function parseFrequency(value: string): number {
  const m = /^(\d+)([smhd]?)$/i.exec(value.trim());
  if (!m) throw new InvalidArgumentError('frequency must be seconds or <n>s|m|h|d, e.g. 600 or 1h');
  const n = Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2].toLowerCase()];
  if (n < 10) throw new InvalidArgumentError('frequency must be at least 10 seconds');
  return n;
}

/** `BTCUSDT:0.5:long,ETHUSDT:0.5:short` or a JSON array of `{symbol, targetPositionPercent|target_position_percent, side}`. */
export function parseComboSymbols(value: string): ComboSymbolSetting[] {
  const v = value.trim();
  if (v.startsWith('[')) {
    let arr: unknown;
    try {
      arr = JSON.parse(v);
    } catch {
      throw new InvalidArgumentError('symbols must be valid JSON or SYMBOL:WEIGHT:long|short,…');
    }
    if (!Array.isArray(arr) || !arr.length) throw new InvalidArgumentError('symbols must be a non-empty JSON array');
    return arr.map((o: any) => {
      const side = typeof o?.side === 'number' ? (o.side as BotSide) : parseBotSide(String(o?.side ?? ''));
      const weight = o?.targetPositionPercent ?? o?.target_position_percent;
      if (!o?.symbol || weight === undefined) throw new InvalidArgumentError('each symbol needs symbol, targetPositionPercent and side');
      return { symbol: String(o.symbol).toUpperCase(), targetPositionPercent: String(weight), side };
    });
  }
  return parseList(v).map((entry) => {
    const [symbol, weight, side] = entry.split(':');
    if (!symbol || !weight || !side || !/^\d+(\.\d+)?$/.test(weight)) {
      throw new InvalidArgumentError(`symbols entries must be SYMBOL:WEIGHT:long|short, got "${entry}"`);
    }
    return { symbol: symbol.toUpperCase(), targetPositionPercent: weight, side: parseBotSide(side) };
  });
}

/** `BTC:10,ETH:5` → DCA pairs (≤ 5). */
export function parseDcaPairs(value: string): DcaPair[] {
  const pairs = parseList(value).map((entry) => {
    const [base, amount] = entry.split(':');
    if (!base || !amount || !/^\d+(\.\d+)?$/.test(amount)) throw new InvalidArgumentError(`pairs entries must be COIN:AMOUNT, got "${entry}"`);
    return { base: base.toUpperCase(), amount };
  });
  if (!pairs.length || pairs.length > 5) throw new InvalidArgumentError('pairs takes 1-5 COIN:AMOUNT entries');
  return pairs;
}

/**
 * TP/SL type from the flags given when --tpsl-type is omitted: prices only → 2, percentages only → 1,
 * TP price + SL % → 3, TP % + SL price → 4. Undefined when no TP/SL flag is set.
 */
export function inferTpSlType(o: { tpslType?: BotTpSlType; tpPrice?: string; slPrice?: string; tpPercent?: string; slPercent?: string }): BotTpSlType | undefined {
  if (o.tpPrice && o.tpPercent) throw new ActionableError('pass --tp-price or --tp-percent, not both');
  if (o.slPrice && o.slPercent) throw new ActionableError('pass --sl-price or --sl-percent, not both');
  if (o.tpslType !== undefined) return o.tpslType;
  const tp = o.tpPrice ? 'price' : o.tpPercent ? 'pct' : undefined;
  const sl = o.slPrice ? 'price' : o.slPercent ? 'pct' : undefined;
  if (!tp && !sl) return undefined;
  if ((tp ?? sl) === (sl ?? tp)) return (tp ?? sl) === 'price' ? 2 : 1;
  return tp === 'price' ? 3 : 4;
}

// ─── Builders (exported for tests) ────────────────────────────────────

export interface FuturesGridFlags {
  symbol: string;
  mode: FuturesGridMode;
  minPrice: string;
  maxPrice: string;
  cells: number;
  leverage: string;
  gridType: GridType;
  investment?: string;
  initMargin?: string;
  tpPrice?: string;
  slPrice?: string;
  tpPercent?: string;
  slPercent?: string;
  tpslType?: BotTpSlType;
  entryPrice?: string;
  trailingStopPercent?: string;
  moveUpPrice?: string;
  moveDownPrice?: string;
  params?: unknown;
}

function gridCommon(o: FuturesGridFlags) {
  if (o.gridType === 2 && (o.moveUpPrice || o.moveDownPrice)) throw new ActionableError('--move-up-price / --move-down-price do not apply to geometric grids');
  return {
    symbol: o.symbol.toUpperCase(),
    gridMode: o.mode,
    minPrice: o.minPrice,
    maxPrice: o.maxPrice,
    cellNumber: o.cells,
    leverage: o.leverage,
    gridType: o.gridType,
    takeProfitPrice: o.tpPrice,
    stopLossPrice: o.slPrice,
    takeProfitPer: o.tpPercent,
    stopLossPer: o.slPercent,
    tpSlType: inferTpSlType(o),
    entryPrice: o.entryPrice,
    trailingStopPer: o.trailingStopPercent,
    moveUpPrice: o.moveUpPrice,
    moveDownPrice: o.moveDownPrice,
  };
}

/** `bot futures-grid create` flags → createFuturesGrid params. */
export function buildFuturesGridCreate(o: FuturesGridFlags): CreateFuturesGridRequest {
  if (!o.investment) throw new ActionableError('missing required --investment');
  return withExtra<CreateFuturesGridRequest>({ ...gridCommon(o), totalInvestment: o.investment }, o.params);
}

/** `bot futures-grid validate` flags → validateFuturesGrid params. */
export function buildFuturesGridValidate(o: FuturesGridFlags): ValidateFuturesGridRequest {
  return withExtra<ValidateFuturesGridRequest>({ ...gridCommon(o), initMargin: o.initMargin ?? o.investment }, o.params);
}

export interface ComboFlags {
  leverage: string;
  initMargin: string;
  adjustMode: ComboAdjustPositionMode;
  symbols: ComboSymbolSetting[];
  adjustPercent?: string;
  adjustInterval?: number;
  slPercent?: string;
  tpPercent?: string;
  trailingStopPercent?: string;
  slippage?: boolean;
  params?: unknown;
}

function comboCommon(o: ComboFlags) {
  const timeBased = o.adjustMode === 1 || o.adjustMode === 3;
  const pctBased = o.adjustMode === 2 || o.adjustMode === 3;
  if (timeBased && o.adjustInterval === undefined) throw new ActionableError('--adjust-interval is required for a time-based rebalance mode');
  if (pctBased && o.adjustPercent === undefined) throw new ActionableError('--adjust-percent is required for a percentage-based rebalance mode');
  return {
    leverage: o.leverage,
    initMargin: o.initMargin,
    adjustPositionMode: o.adjustMode,
    symbolSettings: o.symbols,
    adjustPositionPercent: o.adjustPercent,
    adjustPositionTimeInterval: o.adjustInterval,
    slPercent: o.slPercent,
    tpPercent: o.tpPercent,
    trailingStopPercent: o.trailingStopPercent,
  };
}

export function buildFuturesComboCreate(o: ComboFlags): CreateFuturesComboRequest {
  return withExtra<CreateFuturesComboRequest>(comboCommon(o), o.params);
}

export function buildFuturesComboLimit(o: ComboFlags): GetFuturesComboLimitRequest {
  return withExtra<GetFuturesComboLimitRequest>({ ...comboCommon(o), needToSlippage: o.slippage || undefined }, o.params);
}

export interface MartingaleFlags {
  symbol: string;
  mode: BotSide;
  leverage: string;
  priceFloatPercent?: string;
  addPositionPercent?: string;
  addPositionNum?: number;
  initMargin?: string;
  roundTpPercent?: string;
  autoCycle?: 1 | 2;
  slPercent?: string;
  entryPrice?: string;
  slippage?: boolean;
  params?: unknown;
}

function martingaleCommon(o: MartingaleFlags) {
  return {
    symbol: o.symbol.toUpperCase(),
    martingaleMode: o.mode,
    leverage: o.leverage,
    priceFloatPercent: o.priceFloatPercent,
    addPositionPercent: o.addPositionPercent,
    addPositionNum: o.addPositionNum,
    initMargin: o.initMargin,
    roundTpPercent: o.roundTpPercent,
    slPercent: o.slPercent,
    entryPrice: o.entryPrice,
  };
}

export function buildFuturesMartingaleCreate(o: MartingaleFlags): CreateFuturesMartingaleRequest {
  const missing = (
    [
      ['priceFloatPercent', '--price-float-percent'],
      ['addPositionPercent', '--add-position-percent'],
      ['addPositionNum', '--add-position-num'],
      ['initMargin', '--init-margin'],
      ['roundTpPercent', '--round-tp-percent'],
    ] as const
  ).filter(([k]) => o[k] === undefined);
  if (missing.length) throw new ActionableError(`missing required ${missing.map(([, f]) => f).join(', ')}`);
  return withExtra<CreateFuturesMartingaleRequest>({ ...martingaleCommon(o), autoCycleToggle: o.autoCycle } as CreateFuturesMartingaleRequest, o.params);
}

export function buildFuturesMartingaleLimit(o: MartingaleFlags): GetFuturesMartingaleLimitRequest {
  return withExtra<GetFuturesMartingaleLimitRequest>({ ...martingaleCommon(o), needToSlippage: o.slippage || undefined }, o.params);
}

export interface SpotGridFlags {
  symbol: string;
  minPrice: string;
  maxPrice: string;
  cells: number;
  investMode?: SpotGridInvestMode;
  baseInvestment?: string;
  quoteInvestment?: string;
  entryPrice?: string;
  slPrice?: string;
  tpPrice?: string;
  tsPercent?: string;
  trailing?: boolean;
  limitUpPrice?: string;
  params?: unknown;
}

function spotGridInvestment(o: SpotGridFlags): void {
  const mode = o.investMode ?? 0;
  if (mode !== 1 && !o.quoteInvestment) throw new ActionableError('--quote-investment is required for invest mode quote/both');
  if (mode !== 0 && !o.baseInvestment) throw new ActionableError('--base-investment is required for invest mode base/both');
  if (o.trailing && o.cells < 5) throw new ActionableError('--trailing requires --cells ≥ 5');
}

export function buildSpotGridCreate(o: SpotGridFlags): CreateSpotGridRequest {
  spotGridInvestment(o);
  return withExtra<CreateSpotGridRequest>(
    {
      symbol: o.symbol.toUpperCase(),
      maxPrice: o.maxPrice,
      minPrice: o.minPrice,
      cellNumber: o.cells,
      investMode: o.investMode,
      baseInvestment: o.baseInvestment,
      quoteInvestment: o.quoteInvestment,
      entryPrice: o.entryPrice,
      stopLossPrice: o.slPrice,
      takeProfitPrice: o.tpPrice,
      tsPercent: o.tsPercent,
      enableTrailing: o.trailing || undefined,
      limitUpPrice: o.limitUpPrice,
    },
    o.params,
  );
}

export function buildSpotGridValidate(o: SpotGridFlags): ValidateSpotGridRequest {
  return withExtra<ValidateSpotGridRequest>(
    {
      symbol: o.symbol.toUpperCase(),
      cellNumber: o.cells,
      minPrice: o.minPrice,
      maxPrice: o.maxPrice,
      investMode: o.investMode,
      baseInvestment: o.baseInvestment,
      quoteInvestment: o.quoteInvestment,
      stopLoss: o.slPrice,
      takeProfit: o.tpPrice,
      entryPrice: o.entryPrice,
      tsPercent: o.tsPercent,
      enableTrailing: o.trailing || undefined,
      limitUpPrice: o.limitUpPrice,
    },
    o.params,
  );
}

export function buildDcaCreate(o: { quoteCoin: string; frequency: number; pairs: DcaPair[]; maxInvest?: string }): CreateDcaRequest {
  return {
    parameters: withExtra({
      frequencyInSecond: o.frequency,
      quoteCoin: o.quoteCoin.toUpperCase(),
      pairs: o.pairs,
      maxInvestAmount: o.maxInvest,
    }),
  };
}

// ─── Flag groups ──────────────────────────────────────────────────────

function futuresGridFlags(cmd: Command, create: boolean): Command {
  extraOpt(cmd)
    .requiredOption('-s, --symbol <symbol>', 'linear symbol, e.g. BTCUSDT')
    .requiredOption('--mode <mode>', 'neutral | long | short', parseGridMode)
    .requiredOption('--min-price <price>', 'grid lower bound', dec('min-price'))
    .requiredOption('--max-price <price>', 'grid upper bound', dec('max-price'))
    .requiredOption('--cells <n>', 'grid levels (≥ 2)', int('cells'))
    .requiredOption('--leverage <x>', 'leverage (≥ 1)', dec('leverage'))
    .requiredOption('--grid-type <type>', 'arithmetic | geometric', parseGridType);
  if (create) cmd.requiredOption('--investment <amount>', 'total investment in quote coin (total_investment)', dec('investment'));
  else cmd.option('--init-margin <amount>', 'initial margin in quote coin', dec('init-margin'));
  return cmd
    .option('--tp-price <price>', 'take-profit price', dec('tp-price'))
    .option('--sl-price <price>', 'stop-loss price', dec('sl-price'))
    .option('--tp-percent <ratio>', 'take-profit percentage (create docs: "0.2" = 20%)', dec('tp-percent'))
    .option('--sl-percent <ratio>', 'stop-loss percentage', dec('sl-percent'))
    .option('--tpsl-type <type>', 'percent | price | tp-price-sl-percent | tp-percent-sl-price (inferred from the TP/SL flags when omitted)', parseTpSlType)
    .option('--entry-price <price>', 'delayed activation price', dec('entry-price'))
    .option('--trailing-stop-percent <ratio>', 'trailing stop exit percentage', dec('trailing-stop-percent'))
    .option('--move-up-price <price>', 'grid shift up price (arithmetic only)', dec('move-up-price'))
    .option('--move-down-price <price>', 'grid shift down price (arithmetic only)', dec('move-down-price'));
}

function comboFlags(cmd: Command, limit: boolean): Command {
  extraOpt(cmd)
    .requiredOption('--leverage <x>', 'leverage (≥ 1)', dec('leverage'))
    .requiredOption('--init-margin <amount>', 'initial investment in quote coin', dec('init-margin'))
    .requiredOption('--adjust-mode <mode>', 'time | percent | time-or-percent | manual | settings | transfer', parseAdjustMode)
    .requiredOption('--symbols <list>', 'SYMBOL:WEIGHT:long|short,… (weights sum to 1) or a JSON array', parseComboSymbols)
    .option('--adjust-percent <ratio>', 'rebalance drift threshold 0.01-0.5 (percent modes)', dec('adjust-percent'))
    .option('--adjust-interval <interval>', 'rebalance interval: seconds or 30M,1H,4H,8H,12H,1D,3D,7D,14D,28D (time modes)', parseComboInterval)
    .option('--sl-percent <ratio>', 'stop-loss as a fraction of margin ("0.2" = 20%)', dec('sl-percent'))
    .option('--tp-percent <ratio>', 'take-profit as a fraction of margin', dec('tp-percent'))
    .option('--trailing-stop-percent <ratio>', 'trailing stop callback', dec('trailing-stop-percent'));
  if (limit) cmd.option('--slippage', 'include slippage in the calculation (need_to_slippage)');
  return cmd;
}

function martingaleFlags(cmd: Command, create: boolean): Command {
  const opt = (flags: string, desc: string, parse: (v: string) => unknown) => (create ? cmd.requiredOption(flags, desc, parse) : cmd.option(flags, desc, parse));
  extraOpt(cmd)
    .requiredOption('-s, --symbol <symbol>', 'linear symbol, e.g. BTCUSDT')
    .requiredOption('--mode <mode>', 'long | short', parseBotSide)
    .requiredOption('--leverage <x>', 'leverage (≥ 1)', dec('leverage'));
  opt('--price-float-percent <ratio>', 'adverse move that triggers an add ("0.015" = 1.5%)', dec('price-float-percent'));
  opt('--add-position-percent <ratio>', 'add size as a multiple of the base position ("1.1" = 1.1x)', dec('add-position-percent'));
  opt('--add-position-num <n>', 'max adds per round', int('add-position-num'));
  opt('--init-margin <amount>', 'initial investment in quote coin', dec('init-margin'));
  opt('--round-tp-percent <ratio>', 'round take-profit ("0.03" = 3%)', dec('round-tp-percent'));
  cmd.option('--sl-percent <ratio>', 'stop-loss as a fraction of margin', dec('sl-percent')).option('--entry-price <price>', 'entry trigger price', dec('entry-price'));
  if (create) cmd.option('--auto-cycle <on|off>', 'restart after each round TP (on) or stop (off)', parseAutoCycle);
  else cmd.option('--slippage', 'include slippage in the calculation (need_to_slippage)');
  return cmd;
}

function spotGridFlags(cmd: Command): Command {
  return extraOpt(cmd)
    .requiredOption('-s, --symbol <symbol>', 'spot symbol, e.g. BTCUSDT')
    .requiredOption('--min-price <price>', 'grid lower bound', dec('min-price'))
    .requiredOption('--max-price <price>', 'grid upper bound', dec('max-price'))
    .requiredOption('--cells <n>', 'grid intervals (≥ 2; ≥ 5 with --trailing)', int('cells'))
    .option('--invest-mode <mode>', 'quote (default) | base | both', parseInvestMode)
    .option('--quote-investment <amount>', 'investment in quote coin (modes quote/both)', dec('quote-investment'))
    .option('--base-investment <amount>', 'investment in base coin (modes base/both)', dec('base-investment'))
    .option('--entry-price <price>', 'activation price', dec('entry-price'))
    .option('--sl-price <price>', 'stop-loss price', dec('sl-price'))
    .option('--tp-price <price>', 'take-profit price', dec('tp-price'))
    .option('--ts-percent <ratio>', 'trailing stop callback 0-0.99', dec('ts-percent'))
    .option('--trailing', 'enable grid trailing (auto-shift)')
    .option('--limit-up-price <price>', 'trailing upper limit price', dec('limit-up-price'));
}

const botIdArg = () => new Argument('<botId>', 'bot id (from create)');

export function registerBot(cmd: Command): void {
  const bot = cmd.command('bot').description('Trading bots: futures grid / combo / martingale, spot grid, DCA (credentials required)');

  // ── futures grid ──
  const fgrid = bot.command('futures-grid').description('Futures grid bot');
  futuresGridFlags(readCommand(fgrid, 'validate', 'Validate inputs and get the allowed ranges (check_code)'), false).action(
    action(async (opts) => privateClient().bot.validateFuturesGrid(buildFuturesGridValidate(opts))),
  );
  futuresGridFlags(writeCommand(fgrid, 'create', 'Create a futures grid bot (run `validate` first)'), true).action(
    action(async (opts) => {
      const req = buildFuturesGridCreate(opts);
      return send(opts, 'bot.futures-grid.create', toNativeBotParams(req), () => privateClient().bot.createFuturesGrid(req));
    }),
  );
  writeCommand(fgrid, 'close', 'Close a futures grid bot (cancels orders, closes the position)')
    .addArgument(botIdArg())
    .action(action(async (botId: string, opts) => send(opts, 'bot.futures-grid.close', toNativeBotParams({ botId }), () => privateClient().bot.closeFuturesGrid({ botId }))));
  readCommand(fgrid, 'detail', 'Configuration, status, PnL and position of a futures grid bot')
    .addArgument(botIdArg())
    .action(action(async (botId: string) => privateClient().bot.getFuturesGridDetail({ botId })));

  // ── futures combo ──
  const combo = bot.command('futures-combo').description('Futures combo (multi-symbol portfolio) bot');
  comboFlags(readCommand(combo, 'limit', 'Validate inputs and get the allowed ranges'), true).action(
    action(async (opts) => privateClient().bot.getFuturesComboLimit(buildFuturesComboLimit(opts))),
  );
  comboFlags(writeCommand(combo, 'create', 'Create a futures combo bot (run `limit` first)'), false).action(
    action(async (opts) => {
      const req = buildFuturesComboCreate(opts);
      return send(opts, 'bot.futures-combo.create', toNativeBotParams(req), () => privateClient().bot.createFuturesCombo(req));
    }),
  );
  writeCommand(combo, 'close', 'Close a futures combo bot (closes every position)')
    .addArgument(botIdArg())
    .action(action(async (botId: string, opts) => send(opts, 'bot.futures-combo.close', toNativeBotParams({ botId }), () => privateClient().bot.closeFuturesCombo({ botId }))));
  readCommand(combo, 'detail', 'Configuration, status, PnL and positions of a futures combo bot')
    .addArgument(botIdArg())
    .action(action(async (botId: string) => privateClient().bot.getFuturesComboDetail({ botId })));

  // ── futures martingale ──
  const mart = bot.command('futures-martingale').description('Futures martingale bot');
  martingaleFlags(readCommand(mart, 'limit', 'Validate inputs and get the allowed ranges'), false).action(
    action(async (opts) => privateClient().bot.getFuturesMartingaleLimit(buildFuturesMartingaleLimit(opts))),
  );
  martingaleFlags(writeCommand(mart, 'create', 'Create a futures martingale bot (run `limit` first)'), true).action(
    action(async (opts) => {
      const req = buildFuturesMartingaleCreate(opts);
      return send(opts, 'bot.futures-martingale.create', toNativeBotParams(req), () => privateClient().bot.createFuturesMartingale(req));
    }),
  );
  writeCommand(mart, 'close', 'Close a futures martingale bot')
    .addArgument(botIdArg())
    .action(
      action(async (botId: string, opts) => send(opts, 'bot.futures-martingale.close', toNativeBotParams({ botId }), () => privateClient().bot.closeFuturesMartingale({ botId }))),
    );
  readCommand(mart, 'detail', 'Configuration, status, PnL and round progress of a martingale bot')
    .addArgument(botIdArg())
    .action(action(async (botId: string) => privateClient().bot.getFuturesMartingaleDetail({ botId })));

  // ── spot grid ──
  const sgrid = bot.command('spot-grid').description('Spot grid bot');
  spotGridFlags(readCommand(sgrid, 'validate', 'Validate inputs and get the allowed ranges')).action(
    action(async (opts) => privateClient().bot.validateSpotGrid(buildSpotGridValidate(opts))),
  );
  spotGridFlags(writeCommand(sgrid, 'create', 'Create a spot grid bot (run `validate` first)')).action(
    action(async (opts) => {
      const req = buildSpotGridCreate(opts);
      return send(opts, 'bot.spot-grid.create', toNativeBotParams(req), () => privateClient().bot.createSpotGrid(req));
    }),
  );
  writeCommand(sgrid, 'close', 'Close a spot grid bot with a settlement mode')
    .addArgument(new Argument('<gridId>', 'grid id (from create)'))
    .addArgument(new Argument('<closeMode>', 'settle as base | quote | both (as-is)').choices(['base', 'quote', 'both']))
    .action(
      action(async (gridId: string, mode: string, opts) => {
        const req = { gridId, closeMode: ({ base: '2', quote: '3', both: '4' } as const)[mode as 'base' | 'quote' | 'both'] };
        return send(opts, 'bot.spot-grid.close', toNativeBotParams(req), () => privateClient().bot.closeSpotGrid(req));
      }),
    );
  readCommand(sgrid, 'detail', 'Configuration, status, profit and close reason of a spot grid bot')
    .addArgument(new Argument('<gridId>', 'grid id'))
    .action(action(async (gridId: string) => privateClient().bot.getSpotGridDetail({ gridId })));

  // ── DCA ──
  const dca = bot.command('dca').description('Spot DCA (dollar-cost averaging) bot');
  writeCommand(dca, 'create', 'Create a DCA bot buying each pair every --frequency')
    .requiredOption('--quote-coin <coin>', 'coin paid with, e.g. USDT')
    .requiredOption('--frequency <interval>', 'seconds (≥ 10) or <n>s|m|h|d, e.g. 1h', parseFrequency)
    .requiredOption('--pairs <list>', 'COIN:AMOUNT per round, ≤ 5, e.g. BTC:10,ETH:5', parseDcaPairs)
    .option('--max-invest <amount>', 'stop after this cumulative spend (quote coin)', dec('max-invest'))
    .action(
      action(async (opts) => {
        const req = buildDcaCreate(opts);
        return send(opts, 'bot.dca.create', toNativeBotParams(req), () => privateClient().bot.createDca(req));
      }),
    );
  writeCommand(dca, 'close', 'Close a DCA bot with a settlement mode')
    .addArgument(botIdArg())
    .addArgument(new Argument('<closeMode>', 'settle as base | quote').choices(['base', 'quote']))
    .action(
      action(async (botId: string, mode: string, opts) => {
        const req = { botId, closeMode: (mode === 'base' ? '2' : '3') as '2' | '3' };
        return send(opts, 'bot.dca.close', toNativeBotParams(req), () => privateClient().bot.closeDca(req));
      }),
    );
}
