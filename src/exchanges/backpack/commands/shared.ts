import { Command, InvalidArgumentError } from 'commander';
import { action, parseInteger, parseList, parseTime } from '../../../core/cli';
import { requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { BackpackApiError, BackpackClient } from '../client';
import { BACKPACK_CREDENTIALS } from '../credentials';
import { MARKET_TYPES, SORT_DIRECTIONS } from '../constants';
import type { BackpackMarketType, BackpackSide, BackpackSortDirection } from '../types';

export const ID = 'backpack';

function clientOptions(c: Record<string, string | undefined>) {
  return {
    baseUrl: c.baseUrl || undefined,
    window: c.window ? parseInteger(c.window, 'window') : undefined,
    brokerId: c.brokerId || undefined,
    brokerKey: c.brokerKey || undefined,
  };
}

/** Client for public endpoints (no credentials needed). */
export function publicClient(): BackpackClient {
  return new BackpackClient({}, clientOptions(resolveCredentials(ID, BACKPACK_CREDENTIALS)));
}

/** Client for signed endpoints; throws an actionable error naming missing credentials. */
export function privateClient(): BackpackClient {
  const c = requireCredentials(ID, BACKPACK_CREDENTIALS);
  return new BackpackClient({ apiKey: c.apiKey, secretKey: c.secretKey }, clientOptions(c));
}

export function privateCredentials(): { apiKey: string; secretKey: string; window?: number } {
  const c = requireCredentials(ID, BACKPACK_CREDENTIALS);
  return { apiKey: c.apiKey, secretKey: c.secretKey, window: c.window ? parseInteger(c.window, 'window') : undefined };
}

/**
 * `action()` plus Backpack-specific hints: auth failures become ActionableErrors that point at the config.
 */
export function act(fn: (...args: any[]) => unknown) {
  return action(async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (err) {
      // A bad signature comes back as 400 INVALID_CLIENT_REQUEST "Invalid signature…" (live probe 2026-12-05).
      if (err instanceof BackpackApiError && (err.status === 401 || isSignatureError(err))) {
        throw new ActionableError(
          err.message,
          '`2oolkit backpack account api-key` checks that apiKey matches secretKey; `2oolkit config list` shows what is set',
        );
      }
      throw err;
    }
  });
}

function isSignatureError(err: BackpackApiError): boolean {
  return err.code === 'INVALID_SIGNATURE' || err.code === 'UNAUTHORIZED' || /invalid signature/i.test(err.message);
}

// ─── Parsers ─────────────────────────────────────────────────────────────

/** Case-insensitive enum parser returning the canonical spelling. */
export function enumOf<T extends string>(allowed: readonly T[], name: string, aliases: Record<string, T> = {}): (v: string) => T {
  return (value: string) => {
    const v = value.trim();
    const alias = aliases[v.toLowerCase()];
    if (alias) return alias;
    const hit = allowed.find((a) => a.toLowerCase() === v.toLowerCase());
    if (!hit) throw new InvalidArgumentError(`${name} must be one of: ${[...allowed, ...Object.keys(aliases)].join(', ')}`);
    return hit;
  };
}

/** Like enumOf but passes unknown values through unchanged (lists that grow, e.g. blockchains). */
export function canonicalOf(known: readonly string[]): (v: string) => string {
  return (value: string) => known.find((k) => k.toLowerCase() === value.trim().toLowerCase()) ?? value.trim();
}

/** buy|sell|bid|ask → Bid|Ask */
export const parseSide = enumOf(['Bid', 'Ask'] as const, 'side', { buy: 'Bid', sell: 'Ask', long: 'Bid', short: 'Ask' }) as (
  v: string,
) => BackpackSide;

export const parseSort = enumOf(SORT_DIRECTIONS, 'sort') as (v: string) => BackpackSortDirection;

export const parseMarketType = enumOf(MARKET_TYPES, 'market-type') as (v: string) => BackpackMarketType;

export function parseMarketTypes(value: string): BackpackMarketType[] {
  return parseList(value).map(parseMarketType);
}

export function parseBool(value: string, name = 'value'): boolean {
  const v = value.trim().toLowerCase();
  if (['true', 'yes', 'on', '1'].includes(v)) return true;
  if (['false', 'no', 'off', '0'].includes(v)) return false;
  throw new InvalidArgumentError(`${name} must be true or false, got "${value}"`);
}

export function parseUint32(value: string, name = 'value'): number {
  const n = parseInteger(value, name);
  if (n < 0 || n > 4_294_967_295) throw new InvalidArgumentError(`${name} must be a uint32 (0..4294967295)`);
  return n;
}

export function parseNonNegInt(value: string, name = 'value'): number {
  const n = parseInteger(value, name);
  if (n < 0) throw new InvalidArgumentError(`${name} must be ≥ 0`);
  return n;
}

export const timeOpt = (name: string) => (v: string) => parseTime(v, name);

/** Adds `--limit`, `--offset` and (optionally) `--sort` to a history command. */
export function withPaging(cmd: Command, opts: { max?: number; sort?: boolean } = {}): Command {
  cmd
    .option('--limit <n>', `max rows (default 100, max ${opts.max ?? 1000})`, (v) => parseNonNegInt(v, 'limit'))
    .option('--offset <n>', 'pagination offset (default 0)', (v) => parseNonNegInt(v, 'offset'));
  if (opts.sort !== false) cmd.option('--sort <dir>', 'asc | desc', parseSort);
  return cmd;
}

export function paging(opts: { limit?: number; offset?: number; sort?: BackpackSortDirection }) {
  return { limit: opts.limit, offset: opts.offset, sortDirection: opts.sort };
}

/** Exactly one of two options. */
export function exactlyOne(a: unknown, b: unknown, names: string): void {
  if ((a === undefined) === (b === undefined)) throw new ActionableError(`pass exactly one of ${names}`);
}
