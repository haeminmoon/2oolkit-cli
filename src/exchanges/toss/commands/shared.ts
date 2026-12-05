import * as path from 'path';
import { InvalidArgumentError, type Command } from 'commander';
import { action, parseInteger, parseList, parseTime } from '../../../core/cli';
import { getConfigDir, requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { isJson, type OutputOptions } from '../../../core/output';
import { TossClient } from '../client';
import { MAX_SYMBOLS, SYMBOL_PATTERN } from '../constants';
import { TOSS_CREDENTIALS } from '../credentials';
import { TossApiError } from '../errors';
import { FileTokenStore } from '../token';
import { toKstDate, toKstIso } from '../util';

export const ID = 'toss';

/** Token cache shared by every CLI invocation (Toss allows one valid token per client). */
export function tokenCachePath(): string {
  return path.join(getConfigDir(), 'cache', 'toss-token.json');
}

export function tossClient(): TossClient {
  const c = requireCredentials(ID, TOSS_CREDENTIALS);
  return new TossClient(
    { clientId: c.clientId, clientSecret: c.clientSecret },
    { baseUrl: c.baseUrl, accountSeq: c.accountSeq || undefined, tokenStore: new FileTokenStore(tokenCachePath()) },
  );
}

/** The account a write would use, for dry-run previews (no network): --account → config → auto. */
export function previewAccount(override?: string): string | number {
  if (override) return parseAccountOpt(override);
  const configured = resolveCredentials(ID, TOSS_CREDENTIALS).accountSeq;
  return configured ? parseAccountOpt(configured) : 'auto (first BROKERAGE account from GET /api/v1/accounts)';
}

export function addAccountOption(cmd: Command): Command {
  return cmd.option('-a, --account <seq>', 'accountSeq (default: config accountSeq, else the first BROKERAGE account)', parseAccountOpt);
}

export function parseAccountOpt(v: string): string {
  if (!/^\d+$/.test(String(v).trim()) || Number(v) <= 0) throw new InvalidArgumentError(`account must be a positive integer, got "${v}"`);
  return String(v).trim();
}

/** Recovery hints for Toss error codes the user can fix. */
const HINTS: Record<string, string> = {
  invalid_client: '2oolkit config set toss clientId  /  2oolkit config set toss clientSecret',
  invalid_request: 'clientId / clientSecret is empty or malformed — copy both again from WTS → 설정 → Open API (no spaces or newlines)',
  access_denied: 'register this machine’s public IP in WTS → 설정 → Open API → 허용 IP 관리',
  'ip-not-allowed': 'register this machine’s public IP in WTS → 설정 → Open API → 허용 IP 관리',
  'account-header-required': '2oolkit toss account list, then 2oolkit config set toss accountSeq <seq> (or pass -a <seq>)',
  'account-not-found': '2oolkit toss account list, then 2oolkit config set toss accountSeq <seq> (or pass -a <seq>)',
  'confirm-high-value-required': 're-run with --confirm-high-value',
  'prerequisite-required': 'complete the required agreement / risk notice for this stock in the Toss Securities app',
  'investor-exchange-not-integrated': 'set the investor exchange to 통합(SOR) in the Toss Securities app',
  'token-revoked': 'another process issued a newer token for this client_id (one valid token per client) — share one token cache, or run `2oolkit toss auth clear`',
  'rate-limit-exceeded': 'slow down — limits are per client × API group (see X-RateLimit-* headers)',
  'edge-rate-limit-exceeded': 'slow down — limits are per client × API group (see X-RateLimit-* headers)',
};

/** `action()` plus friendly hints for fixable Toss errors. */
export function run(fn: (...args: any[]) => Promise<unknown> | unknown): (...args: any[]) => Promise<void> {
  return action(async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof TossApiError && typeof err.code === 'string' && HINTS[err.code]) {
        const wait = err.retryAfter !== undefined ? `retry after ${err.retryAfter}s; ` : '';
        throw new ActionableError(err.message, wait + HINTS[err.code]);
      }
      throw err;
    }
  });
}

/**
 * Table mode shows the interesting array; JSON mode returns the payload untouched.
 * Cursor fields (nextCursor / nextBefore / nextUntil) are echoed to stderr in table mode.
 */
export function view<T>(opts: OutputOptions, data: T, pick: (d: T) => unknown, cursor?: (d: T) => string | null | undefined): unknown {
  if (isJson(opts)) return data;
  const c = cursor?.(data);
  if (c) process.stderr.write(`next cursor: ${c}\n`);
  return pick(data);
}

// ─── parsers ────────────────────────────────────────────────────────────────

/** Case-insensitive enum → canonical value. */
export function enumArg<T extends string>(allowed: readonly T[], name: string): (v: string) => T {
  return (v: string) => {
    const hit = allowed.find((a) => a.toLowerCase() === String(v).trim().toLowerCase());
    if (!hit) throw new InvalidArgumentError(`${name} must be one of: ${allowed.join(', ')}`);
    return hit;
  };
}

export function intArg(name: string, min: number, max: number): (v: string) => number {
  return (v: string) => {
    const n = parseInteger(v, name);
    if (n < min || n > max) throw new InvalidArgumentError(`${name} must be between ${min} and ${max}`);
    return n;
  };
}

export function parseSymbol(v: string): string {
  const s = String(v).trim();
  if (!SYMBOL_PATTERN.test(s)) throw new InvalidArgumentError(`invalid symbol "${v}" (KR: 005930, US: AAPL)`);
  return s;
}

export function parseSymbols(v: string): string[] {
  const list = parseList(v);
  if (list.length === 0) throw new InvalidArgumentError('at least one symbol is required');
  if (list.length > MAX_SYMBOLS) throw new InvalidArgumentError(`at most ${MAX_SYMBOLS} symbols per request`);
  return list.map(parseSymbol);
}

/** `YYYY-MM-DD` passes through; anything parseTime accepts becomes the KST date. */
export function parseDate(v: string, name = 'date'): string {
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return toKstDate(parseTime(s, name));
}

/** ISO date-time with offset passes through untouched (e.g. a `nextBefore` cursor); otherwise → KST ISO. */
export function parseDateTime(v: string, name = 'time'): string {
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(s)) return s;
  return toKstIso(parseTime(s, name));
}

export function parseBool(v: string): boolean {
  const s = String(v).trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(s)) return true;
  if (['false', '0', 'no', 'n'].includes(s)) return false;
  throw new InvalidArgumentError(`expected true or false, got "${v}"`);
}

/** Follow `nextCursor` while `hasNext`, up to `maxPages`; returns every row plus the last cursor. */
export async function collectPages<P extends { hasNext: boolean; nextCursor?: string | null }, R>(
  fetchPage: (cursor: string | undefined) => Promise<P>,
  rows: (page: P) => R[],
  maxPages: number,
  startCursor?: string,
): Promise<{ rows: R[]; nextCursor: string | null; hasNext: boolean; pages: number }> {
  const out: R[] = [];
  let cursor = startCursor;
  let last: P | undefined;
  let pages = 0;
  while (pages < maxPages) {
    last = await fetchPage(cursor);
    pages++;
    out.push(...rows(last));
    if (!last.hasNext || !last.nextCursor) break;
    cursor = last.nextCursor;
  }
  return { rows: out, nextCursor: last?.hasNext ? (last.nextCursor ?? null) : null, hasNext: !!last?.hasNext, pages };
}
