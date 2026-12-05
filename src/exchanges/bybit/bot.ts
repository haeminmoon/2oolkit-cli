import { ExchangeError } from '../../core/errors';
import type { BybitClient } from './client';

/**
 * Trading bots: futures grid / combo / martingale, spot grid, DCA — docs /v5/bot/*.
 * Reached through `client.bot`. Every method returns `result` of the V5 envelope (retCode ≠ 0 → BybitApiError).
 *
 * The bot endpoints use snake_case field names; the param objects here are camelCase and are mapped
 * key-by-key to the native names (`minPrice` → `min_price`, nested arrays/objects included).
 * Every bot endpoint is a POST — including the reads (detail, validate, getlimit), which change no state.
 *
 * Inside a retCode 0 envelope the bot service reports its own outcome in `result.status_code`
 * (`0` or `200` = success; e.g. `421` = user banned, `405` = grid cannot be closed). A non-success
 * `status_code` throws ExchangeError('bybit', status_code, debug_msg | ban_reason_text, result).
 * `check_code` (validate/getlimit/create) is a validation result to inspect, not an error.
 */

/** `1` Neutral, `2` Long, `3` Short */
export type FuturesGridMode = 1 | 2 | 3;
/** `1` Arithmetic, `2` Geometric */
export type GridType = 1 | 2;
/** `1` TP & SL by %, `2` TP & SL by price, `3` TP price + SL %, `4` TP % + SL price */
export type BotTpSlType = 1 | 2 | 3 | 4;
/** `1` Time, `2` Percentage, `3` Time or percentage, `4` Manual, `5` On settings change, `6` On transfer */
export type ComboAdjustPositionMode = 1 | 2 | 3 | 4 | 5 | 6;
/** `1` Long, `2` Short */
export type BotSide = 1 | 2;
/** `0` Quote only (default), `1` Base only, `2` Base + Quote */
export type SpotGridInvestMode = 0 | 1 | 2;
/** Spot grid settlement: `2` base token, `3` quote token, `4` base + quote as-is */
export type SpotGridCloseMode = '2' | '3' | '4';
/** DCA settlement: `2` base token, `3` quote token */
export type DcaCloseMode = '2' | '3';

/** POST /v5/fgridbot/validate */
export interface ValidateFuturesGridRequest {
  symbol: string;
  cellNumber: number;
  minPrice: string;
  maxPrice: string;
  leverage: string;
  gridType: GridType;
  gridMode: FuturesGridMode;
  stopLossPrice?: string;
  takeProfitPrice?: string;
  tpSlType?: BotTpSlType;
  entryPrice?: string;
  /** docs example: `"10"` means 10% on this endpoint (create documents `"0.1"` = 10%) */
  stopLossPer?: string;
  takeProfitPer?: string;
  trailingStopPer?: string;
  initMargin?: string;
  moveUpPrice?: string;
  moveDownPrice?: string;
}

/** POST /v5/fgridbot/create */
export interface CreateFuturesGridRequest {
  symbol: string;
  gridMode: FuturesGridMode;
  minPrice: string;
  maxPrice: string;
  /** ≥ 2 */
  cellNumber: number;
  leverage: string;
  gridType: GridType;
  /** quote currency, e.g. "1000" USDT */
  totalInvestment: string;
  /** "0.2" = 20% */
  takeProfitPer?: string;
  stopLossPer?: string;
  takeProfitPrice?: string;
  stopLossPrice?: string;
  tpSlType?: BotTpSlType;
  entryPrice?: string;
  trailingStopPer?: string;
  /** not applicable when gridType = 2 */
  moveUpPrice?: string;
  moveDownPrice?: string;
}

export interface ComboSymbolSetting {
  symbol: string;
  /** weight as a fraction; all symbols must sum to 1 ("0.5" = 50%) */
  targetPositionPercent: string;
  side: BotSide;
}

/** POST /v5/fcombobot/getlimit */
export interface GetFuturesComboLimitRequest {
  leverage: string;
  initMargin: string;
  adjustPositionMode: ComboAdjustPositionMode;
  symbolSettings: ComboSymbolSetting[];
  adjustPositionPercent?: string;
  /** seconds */
  adjustPositionTimeInterval?: number;
  slPercent?: string;
  tpPercent?: string;
  trailingStopPercent?: string;
  needToSlippage?: boolean;
}

/** POST /v5/fcombobot/create */
export interface CreateFuturesComboRequest {
  leverage: string;
  initMargin: string;
  adjustPositionMode: ComboAdjustPositionMode;
  symbolSettings: ComboSymbolSetting[];
  /** [0.01, 0.5]; required when the mode includes percentage */
  adjustPositionPercent?: string;
  /** seconds; required when the mode includes time */
  adjustPositionTimeInterval?: number;
  slPercent?: string;
  tpPercent?: string;
  trailingStopPercent?: string;
}

/** POST /v5/fmartingalebot/getlimit */
export interface GetFuturesMartingaleLimitRequest {
  symbol: string;
  martingaleMode: BotSide;
  leverage: string;
  priceFloatPercent?: string;
  addPositionPercent?: string;
  addPositionNum?: number;
  initMargin?: string;
  roundTpPercent?: string;
  slPercent?: string;
  entryPrice?: string;
  needToSlippage?: boolean;
}

/** POST /v5/fmartingalebot/create */
export interface CreateFuturesMartingaleRequest {
  symbol: string;
  /** `1` Long (buy dips), `2` Short (sell rallies) */
  martingaleMode: BotSide;
  leverage: string;
  /** "0.015" = add when price moves 1.5% against the position */
  priceFloatPercent: string;
  /** "1.1" = 1.1x base position */
  addPositionPercent: string;
  addPositionNum: number;
  initMargin: string;
  /** "0.03" = 3% */
  roundTpPercent: string;
  /** `1` enable (restart after TP), `2` disable */
  autoCycleToggle?: 1 | 2;
  slPercent?: string;
  entryPrice?: string;
}

/** POST /v5/grid/validate-input */
export interface ValidateSpotGridRequest {
  symbol: string;
  cellNumber: number;
  minPrice: string;
  maxPrice: string;
  investMode?: SpotGridInvestMode;
  baseInvestment?: string;
  quoteInvestment?: string;
  /** absolute price (create calls it stop_loss_price) */
  stopLoss?: string;
  takeProfit?: string;
  entryPrice?: string;
  /** [0, 0.99] */
  tsPercent?: string;
  enableTrailing?: boolean;
  limitUpPrice?: string;
}

/** POST /v5/grid/create-grid */
export interface CreateSpotGridRequest {
  symbol: string;
  maxPrice: string;
  minPrice: string;
  cellNumber: number;
  investMode?: SpotGridInvestMode;
  /** required when investMode is 1 or 2 */
  baseInvestment?: string;
  /** required when investMode is 0 or 2 */
  quoteInvestment?: string;
  entryPrice?: string;
  stopLossPrice?: string;
  takeProfitPrice?: string;
  tsPercent?: string;
  /** requires cellNumber ≥ 5 */
  enableTrailing?: boolean;
  limitUpPrice?: string;
}

export interface DcaPair {
  /** coin to buy, e.g. BTC */
  base: string;
  /** per-round amount in quote coin */
  amount: string;
}

/** POST /v5/dca/create-bot */
export interface CreateDcaRequest {
  parameters: {
    /** ≥ 10 seconds */
    frequencyInSecond: number;
    quoteCoin: string;
    /** 1-5 pairs */
    pairs: DcaPair[];
    maxInvestAmount?: string;
  };
}

/** Bot result envelope fields shared by every endpoint (the rest is endpoint specific). */
export interface BotResult {
  status_code?: number;
  debug_msg?: string;
  check_code?: string;
  ban_reason_text?: string;
  [k: string]: unknown;
}

/** camelCase → snake_case (`cellNumber` → `cell_number`). */
export function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** Map a camelCase param object to the native snake_case body (recursively; undefined values dropped). */
export function toNativeBotParams(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toNativeBotParams);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== undefined) out[snakeCase(k)] = toNativeBotParams(v);
    return out;
  }
  return value;
}

/** Throws on a non-success inner `status_code` (0 and 200 are success). */
export function assertBotStatus<T extends BotResult>(result: T, path: string): T {
  const code = result?.status_code;
  if (typeof code === 'number' && code !== 0 && code !== 200) {
    const reason = result.ban_reason_text || result.debug_msg || 'bot request failed';
    throw new ExchangeError('bybit', code, `${reason} (${path} status_code ${code})`, result);
  }
  return result;
}

function need(params: object, keys: string[], what: string): void {
  const p = params as Record<string, unknown>;
  const missing = keys.filter((k) => p[k] === undefined || p[k] === null || p[k] === '');
  if (missing.length) throw new Error(`${what}: missing ${missing.join(', ')}`);
}

function assertCells(n: number, min = 2): void {
  if (!Number.isInteger(n) || n < min) throw new Error(`cellNumber must be an integer ≥ ${min}`);
}

function assertComboSettings(settings: ComboSymbolSetting[] | undefined): void {
  if (!settings?.length) throw new Error('symbolSettings requires at least one symbol');
  for (const s of settings) need(s, ['symbol', 'targetPositionPercent', 'side'], 'symbolSettings item');
}

export class BybitBotApi {
  constructor(private readonly c: BybitClient) {}

  private async post<T extends BotResult>(path: string, params: object): Promise<T> {
    const body = toNativeBotParams(params) as Record<string, unknown>;
    return assertBotStatus(await this.c.request<T>('POST', path, body, { auth: true }), path);
  }

  // ─── Futures grid ─────────────────────────────────────────────────

  /** POST /v5/fgridbot/validate — read-only: validates inputs and returns the allowed ranges (`check_code`). */
  async validateFuturesGrid(params: ValidateFuturesGridRequest) {
    need(params, ['symbol', 'cellNumber', 'minPrice', 'maxPrice', 'leverage', 'gridType', 'gridMode'], 'validateFuturesGrid');
    assertCells(params.cellNumber);
    return this.post('/v5/fgridbot/validate', params);
  }

  /** POST /v5/fgridbot/create — starts a futures grid bot (returns `bot_id`). */
  async createFuturesGrid(params: CreateFuturesGridRequest) {
    need(params, ['symbol', 'gridMode', 'minPrice', 'maxPrice', 'cellNumber', 'leverage', 'gridType', 'totalInvestment'], 'createFuturesGrid');
    assertCells(params.cellNumber);
    return this.post('/v5/fgridbot/create', params);
  }

  /** POST /v5/fgridbot/close — cancels the grid orders and closes the position (running bots only). */
  async closeFuturesGrid(params: { botId: string }) {
    need(params, ['botId'], 'closeFuturesGrid');
    return this.post('/v5/fgridbot/close', params);
  }

  /** POST /v5/fgridbot/detail — read-only: configuration, status, PnL, position. */
  async getFuturesGridDetail(params: { botId: string }) {
    need(params, ['botId'], 'getFuturesGridDetail');
    return this.post('/v5/fgridbot/detail', params);
  }

  // ─── Futures combo ────────────────────────────────────────────────

  /** POST /v5/fcombobot/getlimit — read-only: validates inputs and returns the allowed ranges. */
  async getFuturesComboLimit(params: GetFuturesComboLimitRequest) {
    need(params, ['leverage', 'initMargin', 'adjustPositionMode'], 'getFuturesComboLimit');
    assertComboSettings(params.symbolSettings);
    return this.post('/v5/fcombobot/getlimit', params);
  }

  /** POST /v5/fcombobot/create — starts a multi-symbol futures combo bot. */
  async createFuturesCombo(params: CreateFuturesComboRequest) {
    need(params, ['leverage', 'initMargin', 'adjustPositionMode'], 'createFuturesCombo');
    assertComboSettings(params.symbolSettings);
    return this.post('/v5/fcombobot/create', params);
  }

  /** POST /v5/fcombobot/close — cancels orders and closes every position of the combo. */
  async closeFuturesCombo(params: { botId: string }) {
    need(params, ['botId'], 'closeFuturesCombo');
    return this.post('/v5/fcombobot/close', params);
  }

  /** POST /v5/fcombobot/detail — read-only. */
  async getFuturesComboDetail(params: { botId: string }) {
    need(params, ['botId'], 'getFuturesComboDetail');
    return this.post('/v5/fcombobot/detail', params);
  }

  // ─── Futures martingale ───────────────────────────────────────────

  /** POST /v5/fmartingalebot/getlimit — read-only: validates inputs and returns the allowed ranges. */
  async getFuturesMartingaleLimit(params: GetFuturesMartingaleLimitRequest) {
    need(params, ['symbol', 'martingaleMode', 'leverage'], 'getFuturesMartingaleLimit');
    return this.post('/v5/fmartingalebot/getlimit', params);
  }

  /** POST /v5/fmartingalebot/create — starts a futures martingale bot. */
  async createFuturesMartingale(params: CreateFuturesMartingaleRequest) {
    need(
      params,
      ['symbol', 'martingaleMode', 'leverage', 'priceFloatPercent', 'addPositionPercent', 'addPositionNum', 'initMargin', 'roundTpPercent'],
      'createFuturesMartingale',
    );
    return this.post('/v5/fmartingalebot/create', params);
  }

  /** POST /v5/fmartingalebot/close */
  async closeFuturesMartingale(params: { botId: string }) {
    need(params, ['botId'], 'closeFuturesMartingale');
    return this.post('/v5/fmartingalebot/close', params);
  }

  /** POST /v5/fmartingalebot/detail — read-only. */
  async getFuturesMartingaleDetail(params: { botId: string }) {
    need(params, ['botId'], 'getFuturesMartingaleDetail');
    return this.post('/v5/fmartingalebot/detail', params);
  }

  // ─── Spot grid ────────────────────────────────────────────────────

  /**
   * POST /v5/grid/validate-input — read-only. The docs call it unauthenticated ("guest mode"), but an unsigned
   * request is rejected with 10001 "apiKey is missing" on mainnet and testnet (live probe 2026-12-05), so it is signed.
   */
  async validateSpotGrid(params: ValidateSpotGridRequest) {
    need(params, ['symbol', 'cellNumber', 'minPrice', 'maxPrice'], 'validateSpotGrid');
    assertCells(params.cellNumber);
    return this.post('/v5/grid/validate-input', params);
  }

  /** POST /v5/grid/create-grid — starts a spot grid bot (returns `grid_id`). */
  async createSpotGrid(params: CreateSpotGridRequest) {
    need(params, ['symbol', 'maxPrice', 'minPrice', 'cellNumber'], 'createSpotGrid');
    assertCells(params.cellNumber, params.enableTrailing ? 5 : 2);
    return this.post('/v5/grid/create-grid', params);
  }

  /** POST /v5/grid/close-grid — closes with a settlement mode (`2` base, `3` quote, `4` base + quote). */
  async closeSpotGrid(params: { gridId: string; closeMode: SpotGridCloseMode }) {
    need(params, ['gridId', 'closeMode'], 'closeSpotGrid');
    return this.post('/v5/grid/close-grid', params);
  }

  /** POST /v5/grid/query-grid-detail — read-only. */
  async getSpotGridDetail(params: { gridId: string }) {
    need(params, ['gridId'], 'getSpotGridDetail');
    return this.post('/v5/grid/query-grid-detail', params);
  }

  // ─── DCA ──────────────────────────────────────────────────────────

  /** POST /v5/dca/create-bot — buys each pair every `frequencyInSecond` (≥ 10 s, ≤ 5 pairs). */
  async createDca(params: CreateDcaRequest) {
    const p = params.parameters;
    if (!p) throw new Error('createDca: missing parameters');
    need(p, ['frequencyInSecond', 'quoteCoin'], 'createDca');
    if (!Number.isInteger(p.frequencyInSecond) || p.frequencyInSecond < 10) throw new Error('frequencyInSecond must be an integer ≥ 10');
    if (!p.pairs?.length || p.pairs.length > 5) throw new Error('createDca requires 1-5 pairs');
    for (const pair of p.pairs) need(pair, ['base', 'amount'], 'DCA pair');
    return this.post('/v5/dca/create-bot', params);
  }

  /** POST /v5/dca/close-bot — closes with a settlement mode (`2` base, `3` quote). */
  async closeDca(params: { botId: string; closeMode: DcaCloseMode }) {
    need(params, ['botId', 'closeMode'], 'closeDca');
    return this.post('/v5/dca/close-bot', params);
  }
}
