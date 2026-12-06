import { Argument, InvalidArgumentError, type Command } from 'commander';
import { confirmWrite, parseDecimal, parseInteger, parseJson, parseTime } from '../../../core/cli';
import { credentialSource, parseSwitch, requireCredentials, resolveCredentials, type ResolvedCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { BybitClient, type BybitClientOptions } from '../client';
import { BYBIT_ENVS, KLINE_INTERVALS, type BybitEnv } from '../constants';
import { BYBIT_CREDENTIALS } from '../credentials';
import type { KlineInterval, OrderSide, PositionIdx, TimeInForce, TriggerBy } from '../types';

export const ID = 'bybit';

/** env setting → BybitEnv. The legacy BYBIT_TESTNET=true flag applies only when env was not set explicitly. */
export function resolveEnv(creds: ResolvedCredentials): BybitEnv {
  const envSpec = BYBIT_CREDENTIALS.find((s) => s.key === 'env')!;
  const legacyTestnet = parseSwitch(creds.testnet, 'bybit testnet'); // "1" or "on" is yes, anything unclear is an error
  const explicit = credentialSource(ID, envSpec) !== 'default';
  if (!explicit && legacyTestnet) return 'testnet';
  const env = (creds.env ?? 'mainnet') as BybitEnv;
  if (!BYBIT_ENVS.includes(env)) {
    throw new ActionableError(`bybit: env must be one of ${BYBIT_ENVS.join(', ')} (got "${env}")`, '2oolkit config set bybit env mainnet');
  }
  // Two settings that disagree about real money are not resolved by picking one.
  if (legacyTestnet && env === 'mainnet') throw new ActionableError('bybit: testnet is true but env is mainnet — they disagree', 'keep one: 2oolkit config set bybit env testnet   (or unset testnet)');
  return env;
}

export function clientOptions(creds: ResolvedCredentials): BybitClientOptions {
  return {
    env: resolveEnv(creds),
    baseUrl: creds.baseUrl || undefined,
    recvWindow: creds.recvWindow ? parseInteger(creds.recvWindow, 'recvWindow') : undefined,
  };
}

export function publicClient(): BybitClient {
  return new BybitClient({}, clientOptions(resolveCredentials(ID, BYBIT_CREDENTIALS)));
}

export function privateClient(): BybitClient {
  const c = requireCredentials(ID, BYBIT_CREDENTIALS);
  return new BybitClient({ apiKey: c.apiKey, secretKey: c.secretKey }, clientOptions(c));
}

/** Gate + send for state-changing commands. Returns undefined on dry run. */
export async function send<T>(opts: any, action: string, request: unknown, fn: () => Promise<T>, note?: string): Promise<T | undefined> {
  if (!confirmWrite(opts, { exchange: ID, action, request, note })) return undefined;
  return fn();
}

/**
 * Table output shows `result.list` rows (pagination cursor on stderr); --json prints the payload verbatim.
 */
export function view(opts: any, result: any): unknown {
  if (isJson(opts) || !result || typeof result !== 'object' || Array.isArray(result)) return result;
  const listKey = ['list', 'rows', 'subMembers', 'balance'].find((k) => Array.isArray(result[k]));
  if (!listKey) return result;
  const cursor = result.nextPageCursor || result.nextCursor;
  if (cursor) console.error(`next cursor: ${cursor}`);
  return result[listKey];
}

/** Drop undefined values and merge `--params` JSON (escape hatch for fields not mapped to flags). */
export function withExtra<T extends object>(base: T, extra?: unknown): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) out[k] = v;
  if (extra !== undefined) {
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new ActionableError('--params must be a JSON object');
    Object.assign(out, extra);
  }
  return out as T;
}

export function need<T>(v: T | undefined, flag: string): T {
  if (v === undefined || v === null || (v as unknown) === '') throw new ActionableError(`missing required ${flag}`);
  return v;
}

// ─── Parsers ──────────────────────────────────────────────────────────

function choice<T>(map: Record<string, T>, name: string): (value: string) => T {
  return (value: string) => {
    const v = map[value.toLowerCase()];
    if (v === undefined) throw new InvalidArgumentError(`${name} must be one of: ${Object.keys(map).join(', ')}`);
    return v;
  };
}

export const parseSide = choice<OrderSide>({ buy: 'Buy', sell: 'Sell' }, 'side');
export const parseOrderType = choice<'Limit' | 'Market'>({ limit: 'Limit', market: 'Market' }, 'type');
export const parseTif = choice<TimeInForce>(
  { gtc: 'GTC', ioc: 'IOC', fok: 'FOK', postonly: 'PostOnly', post_only: 'PostOnly', 'post-only': 'PostOnly', rpi: 'RPI' },
  'tif',
);
export const parseTriggerBy = choice<TriggerBy>(
  { last: 'LastPrice', lastprice: 'LastPrice', mark: 'MarkPrice', markprice: 'MarkPrice', index: 'IndexPrice', indexprice: 'IndexPrice' },
  'trigger-by',
);
export const parseTpslMode = choice<'Full' | 'Partial'>({ full: 'Full', partial: 'Partial' }, 'tpsl-mode');
export const parseOrderKind = choice<'Market' | 'Limit'>({ market: 'Market', limit: 'Limit' }, 'order type');
export const parseOnOff = choice<'ON' | 'OFF'>({ on: 'ON', off: 'OFF' }, 'value');
export const parseBit = choice<'1' | '0'>({ on: '1', off: '0', '1': '1', '0': '0', true: '1', false: '0' }, 'value');
export const parseTriggerDirection = choice<1 | 2>({ rise: 1, up: 1, '1': 1, fall: 2, down: 2, '2': 2 }, 'trigger-direction');
export const parseMarketUnit = choice<'baseCoin' | 'quoteCoin'>({ base: 'baseCoin', basecoin: 'baseCoin', quote: 'quoteCoin', quotecoin: 'quoteCoin' }, 'market-unit');
export const parseSmp = choice<'None' | 'CancelMaker' | 'CancelTaker' | 'CancelBoth'>(
  { none: 'None', 'cancel-maker': 'CancelMaker', cancelmaker: 'CancelMaker', 'cancel-taker': 'CancelTaker', canceltaker: 'CancelTaker', 'cancel-both': 'CancelBoth', cancelboth: 'CancelBoth' },
  'smp',
);
export const parseOrderFilter = choice<'Order' | 'tpslOrder' | 'StopOrder' | 'OcoOrder' | 'BidirectionalTpslOrder'>(
  { order: 'Order', tpsl: 'tpslOrder', tpslorder: 'tpslOrder', stop: 'StopOrder', stoporder: 'StopOrder', oco: 'OcoOrder', ocoorder: 'OcoOrder', bidirectional: 'BidirectionalTpslOrder', bidirectionaltpslorder: 'BidirectionalTpslOrder' },
  'order-filter',
);
export const parseSlippageType = choice<'TickSize' | 'Percent'>({ ticksize: 'TickSize', tick: 'TickSize', percent: 'Percent', pct: 'Percent' }, 'slippage-type');
export const parseBboSide = choice<'Queue' | 'Counterparty'>({ queue: 'Queue', counterparty: 'Counterparty' }, 'bbo-side');

export function parsePositionIdx(value: string): PositionIdx {
  if (value !== '0' && value !== '1' && value !== '2') throw new InvalidArgumentError('position-idx must be 0 (one-way), 1 (hedge long) or 2 (hedge short)');
  return Number(value) as PositionIdx;
}

const FRIENDLY_INTERVALS: Record<string, KlineInterval> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '2h': '120', '4h': '240', '6h': '360', '12h': '720',
  '1d': 'D', d: 'D', '1w': 'W', w: 'W', '1M': 'M', M: 'M',
};

/** Native (1,3,5,15,30,60,120,240,360,720,D,W,M) or friendly (1m…12h, 1d, 1w, 1M). */
export function parseKlineInterval(value: string): KlineInterval {
  if ((KLINE_INTERVALS as readonly string[]).includes(value)) return value as KlineInterval;
  const v = FRIENDLY_INTERVALS[value] ?? FRIENDLY_INTERVALS[value.toLowerCase()];
  if (v) return v;
  throw new InvalidArgumentError(`interval must be one of ${KLINE_INTERVALS.join(',')} or 1m,3m,5m,15m,30m,1h,2h,4h,6h,12h,1d,1w,1M`);
}

/**
 * A positional argument restricted to `choices` (case-insensitive; the value passed to the action is
 * the canonical spelling). Commander lists the choices in --help, and the dry-run sweep can fill it.
 */
export function choiceArg(name: string, description: string, choices: readonly string[]): Argument {
  return new Argument(name, description).choices(choices).argParser((v: string) => {
    const hit = choices.find((c) => c.toLowerCase() === v.toLowerCase());
    if (!hit) throw new InvalidArgumentError(`${name.replace(/[<>[\]]/g, '')} must be one of: ${choices.join(', ')}`);
    return hit;
  });
}

export function oneOfLower<T extends string>(allowed: readonly T[], name: string): (value: string) => T {
  return (value: string) => {
    if (!allowed.includes(value as T)) throw new InvalidArgumentError(`${name} must be one of: ${allowed.join(', ')}`);
    return value as T;
  };
}

// ─── Option groups ────────────────────────────────────────────────────

/** Every product category (docs /v5/enum#category). */
export const CAT_ALL = ['spot', 'linear', 'inverse', 'option'] as const;
/** Endpoints without options (klines, full / RPI orderbook, price limit, account instruments). */
export const CAT_SLI = ['spot', 'linear', 'inverse'] as const;
/** Futures / perpetuals only (leverage, margin, funding, open interest). */
export const CAT_DERIV = ['linear', 'inverse'] as const;
/** Categories with positions (position list, trading-stop, delivery). */
export const CAT_POS = ['linear', 'inverse', 'option'] as const;

export function categoryOpt(cmd: Command, allowed: readonly string[] = CAT_ALL, def: string | undefined = 'linear'): Command {
  return cmd.option('-c, --category <category>', `${allowed.join(' | ')}`, oneOfLower(allowed, 'category'), def);
}

export function timeOpts(cmd: Command): Command {
  return cmd
    .option('--start <time>', 'start time (epoch ms/s or date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (epoch ms/s or date)', (v) => parseTime(v, 'end'));
}

export function pageOpts(cmd: Command, maxLimit?: number): Command {
  return cmd
    .option('--limit <n>', `rows per page${maxLimit ? ` (max ${maxLimit})` : ''}`, (v) => parseInteger(v, 'limit'))
    .option('--cursor <cursor>', 'nextPageCursor from the previous page');
}

export function extraOpt(cmd: Command): Command {
  return cmd.option('--params <json>', 'extra native request fields as a JSON object (merged last)', (v) => parseJson(v, 'params'));
}

export const dec = (name: string) => (v: string) => parseDecimal(v, name);
export const int = (name: string) => (v: string) => parseInteger(v, name);
export const json = (name: string) => (v: string) => parseJson(v, name);
