import { InvalidArgumentError } from 'commander';
import { parseTime } from '../../../core/cli';
import { requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { isJson, type OutputOptions } from '../../../core/output';
import { QfexClient, type QfexClientOptions } from '../client';
import {
  QFEX_CANDLE_ALIASES,
  QFEX_CANDLE_RESOLUTIONS,
  QFEX_ENDPOINTS,
  QFEX_ID,
  type QfexCandleResolution,
  type QfexEnv,
  type QfexSide,
  type QfexTradeChannel,
} from '../constants';
import { QFEX_CREDENTIALS } from '../credentials';
import { checkOrderAgainstMarket } from '../orders';
import type { PlaceOrderResult, QfexTradeSession } from '../trade';

export const ID = QFEX_ID;

function clientOptions(s: Record<string, string | undefined>): QfexClientOptions {
  const env = (s.env || 'prod').toLowerCase() as QfexEnv;
  if (!QFEX_ENDPOINTS[env]) throw new ActionableError(`qfex: unknown env "${s.env}"`, '2oolkit config set qfex env prod   (or uat)');
  return { env, apiVersion: s.apiVersion || undefined, builderCode: s.builderCode };
}

/** Client without credentials (market data). Honours the env / apiVersion settings. */
export function publicClient(): QfexClient {
  return new QfexClient({}, clientOptions(resolveCredentials(ID, QFEX_CREDENTIALS)));
}

/** Client with credentials; throws an actionable error naming missing keys. */
export function privateClient(): QfexClient {
  const c = requireCredentials(ID, QFEX_CREDENTIALS);
  return new QfexClient({ apiKey: c.apiKey, secretKey: c.secretKey, accountId: c.accountId || undefined }, clientOptions(c));
}

/**
 * One-shot trade session for a CLI command: connect + auth (+ subscribe), run, close.
 * cancel-on-disconnect is never armed here — it would cancel every open order when the CLI exits.
 */
export function withSession<T>(fn: (s: QfexTradeSession) => Promise<T>, channels: QfexTradeChannel[] = ['order_responses']): Promise<T> {
  return privateClient().withTradeSession(fn, { channels, cancelOnDisconnect: false, autoReconnect: false });
}

export function parseSymbol(value: string): string {
  const s = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._]*-[A-Z0-9]+$/.test(s) && s !== '*') throw new InvalidArgumentError(`symbol must look like AAPL-USD, got "${value}"`);
  return s;
}

export function parseSymbols(value: string): string[] {
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map(parseSymbol);
}

export function parseSide(value: string): QfexSide {
  const v = value.trim().toUpperCase();
  if (v !== 'BUY' && v !== 'SELL') throw new InvalidArgumentError('side must be buy or sell');
  return v;
}

/** `1m`…`1d` or native (`1MIN`, `5MINS`, `1HOUR`, …). */
export function parseResolution(value: string): QfexCandleResolution {
  const alias = QFEX_CANDLE_ALIASES[value.trim()];
  if (alias) return alias;
  const upper = value.trim().toUpperCase() as QfexCandleResolution;
  if (QFEX_CANDLE_RESOLUTIONS.includes(upper)) return upper;
  throw new InvalidArgumentError(`interval must be one of 1m,5m,15m,30m,1h,4h,1d (or ${QFEX_CANDLE_RESOLUTIONS.join(',')})`);
}

/** Time flag → RFC 3339 seconds (what QFEX date-time params accept; epoch input is rejected server-side). */
export function parseIso(value: string, name = 'time'): string {
  return new Date(parseTime(value, name)).toISOString().replace(/\.\d+Z$/, 'Z');
}

/** Time flag → unix seconds (trade-WS get_user_trades). */
export function parseUnixSeconds(value: string, name = 'time'): number {
  return Math.floor(parseTime(value, name) / 1000);
}

export function parseUuid(value: string): string {
  const v = value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new InvalidArgumentError(`expected a UUID, got "${value}"`);
  return v.toLowerCase();
}

/** Table output shows the `data` rows of `{data, count, …}` payloads; --json prints the full payload. */
export function rows(result: unknown, opts: OutputOptions): unknown {
  if (!isJson(opts) && result && typeof result === 'object' && !Array.isArray(result)) {
    const data = (result as { data?: unknown }).data;
    if (Array.isArray(data)) return data;
  }
  return result;
}

/** Engine rejection → non-zero exit with the full reply attached (printed with --json). */
export function failIfRejected<T extends PlaceOrderResult>(result: T): T {
  if (!result.accepted) {
    throw new ExchangeError(ID, result.status ?? result.error?.error_code, `order rejected: ${result.rejectReason ?? 'unknown reason'}`, result);
  }
  return result;
}

/** Check tick/lot/min-max/order type/status against live refdata; warnings go to stderr. */
export async function validateOrder(order: { symbol: string; orderType: string; side?: string; quantity: string; price?: string }): Promise<void> {
  const market = await publicClient().getMarket(order.symbol);
  const { errors, warnings } = checkOrderAgainstMarket(market, order);
  for (const w of warnings) console.error(`warning: ${w}`);
  if (errors.length > 0) {
    throw new ActionableError(`${order.symbol}: ${errors.join('; ')}`, 'fix the order, or pass --no-validate to let the exchange decide');
  }
}

export function timeoutOption(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new InvalidArgumentError('timeout must be a positive integer (ms)');
  return n;
}
