import * as path from 'path';
import { Command, InvalidArgumentError } from 'commander';
import { action, parseInteger, parseJson, readCommand } from '../../../core/cli';
import { getConfigDir, requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { isJson, output, type OutputOptions } from '../../../core/output';
import { KiwoomClient } from '../client';
import { parseKiwoomEnv } from '../constants';
import { KIWOOM_CREDENTIALS } from '../credentials';
import { getEndpoint, type KiwoomEndpoint } from '../endpoints';
import { FileTokenStore } from '../token';
import type { KiwoomEnv, KiwoomPage, KiwoomPayload } from '../types';

export const ID = 'kiwoom';

/** Non-secret settings (env, page delay) — readable without credentials, e.g. for dry-run previews. */
export function settings(): { env: KiwoomEnv; pageDelayMs: number } {
  const s = resolveCredentials(ID, KIWOOM_CREDENTIALS);
  let env: KiwoomEnv;
  try {
    env = parseKiwoomEnv(s.env);
  } catch (err) {
    throw new ActionableError((err as Error).message, '2oolkit config set kiwoom env real   (or mock)');
  }
  const delay = Number(s.pageDelayMs);
  return { env, pageDelayMs: Number.isFinite(delay) && delay >= 0 ? delay : 250 };
}

export function tokenCachePath(): string {
  return path.join(getConfigDir(), 'cache', 'kiwoom-token.json');
}

/** Authenticated client (every Kiwoom TR needs a token, market data included). */
export function client(): KiwoomClient {
  const c = requireCredentials(ID, KIWOOM_CREDENTIALS);
  const s = settings();
  return new KiwoomClient(
    { appKey: c.appKey, secretKey: c.secretKey },
    { env: s.env, pageDelayMs: s.pageDelayMs, tokenStore: new FileTokenStore(tokenCachePath()) },
  );
}

/** Dry-run note naming the environment an order would hit. */
export function envNote(extra?: string): string {
  const { env } = settings();
  const base = env === 'real' ? 'env real — REAL MONEY' : 'env mock (모의투자)';
  return extra ? `${base}; ${extra}` : base;
}

/**
 * Turn well-known Kiwoom return codes into errors with a next step. The server usually reports a generic
 * user-facing code with the specific one embedded in the message (the guide's error table maps each code to a
 * `userIndcErrorCode`: 8005 → 3, 1700 → 5, 1511 → 2, …), so the embedded code wins when present.
 */
export function explain(err: unknown): unknown {
  if (!(err instanceof ExchangeError) || err.exchange !== ID) return err;
  const embedded = /\[(\d{3,5}):|CODE=(\d{3,5})/.exec(err.message);
  const code = embedded ? Number(embedded[1] ?? embedded[2]) : Number(err.code);
  const hint = HINTS[code];
  return hint ? new ActionableError(err.message, hint) : err;
}

const HINTS: Record<number, string> = {
  1511: 'a required field is missing — see `2oolkit kiwoom spec show <api-id>`',
  1517: 'a field has the wrong format — see `2oolkit kiwoom spec show <api-id>`',
  1518: 'the next-key is malformed — pass the value printed by the previous page unchanged',
  1700: 'request-rate limit hit — slow down or raise `2oolkit config set kiwoom pageDelayMs 500`',
  1701: 'total request-rate limit hit — wait a moment and retry',
  1702: 'group request-rate limit hit — wait a moment and retry',
  1901: 'unknown market code — check the symbol',
  1902: 'unknown stock code — check the symbol (6 characters, e.g. 005930)',
  1903: 'unknown stock code for that exchange — check the symbol and --exchange',
  1904: 'this stock cannot be ordered on NXT — use --exchange KRX (or SOR)',
  8001: 'app key / secret key rejected — `2oolkit config set kiwoom appKey` and `… secretKey`',
  8002: 'app key / secret key rejected — `2oolkit config set kiwoom appKey` and `… secretKey`',
  8005: 'the access token was rejected after one automatic re-issue — check the app key / IP registration, then `2oolkit kiwoom auth token --refresh`',
  8010: 'the token was issued from another IP — `2oolkit kiwoom auth token --refresh`',
  8030: 'this app key belongs to the other environment — `2oolkit config set kiwoom env real` (or mock)',
  8031: 'the token belongs to the other environment — `2oolkit config set kiwoom env real` (or mock)',
  8040: 'device authentication failed — register this machine/IP on openapi.kiwoom.com',
  8050: 'designated-device authentication failed — register this machine/IP on openapi.kiwoom.com',
  8104: 'not available in mock trading — `2oolkit config set kiwoom env real`',
  8200: 'not available for corporate accounts',
};

/** `action()` plus Kiwoom error hints. */
export function kaction(fn: (...args: any[]) => unknown): (...args: any[]) => Promise<void> {
  return action(async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (err) {
      throw explain(err);
    }
  });
}

/** Case-insensitive choice → mapped value (e.g. `kospi` → `001`). Raw values of the map are accepted too. */
export function choice(map: Record<string, string>, name: string): (v: string) => string {
  return (v: string) => {
    const key = v.trim().toLowerCase();
    if (key in map) return map[key];
    if (Object.values(map).includes(v.trim())) return v.trim();
    throw new InvalidArgumentError(`${name} must be one of: ${Object.keys(map).join(', ')}`);
  };
}

export const parseYmd = (name: string) => (v: string) => {
  const s = v.trim().replace(/-/g, '');
  if (!/^\d{8}$/.test(s)) throw new InvalidArgumentError(`${name} must be YYYYMMDD`);
  return s;
};

export const parsePositive = (name: string) => (v: string) => {
  const n = parseInteger(v, name);
  if (n < 1) throw new InvalidArgumentError(`${name} must be ≥ 1`);
  return n;
};

/**
 * Drop undefined values; stringify scalars (Kiwoom scalar fields are strings). Arrays and objects pass through
 * untouched — a few TRs take JSON values (ka10103 `input_list`, usa20512 `stk_cd: [{stex_tp, stk_cd}]`).
 */
export function body(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === 'object' ? v : String(v);
  }
  return out;
}

/**
 * Table-mode presentation: summary scalars first, then the rows of the primary list (other lists as
 * extra tables). JSON mode returns the payload untouched.
 */
export function present(data: KiwoomPayload, opts: OutputOptions, listKey?: string): unknown {
  if (isJson(opts)) return data;
  const arrays = Object.keys(data).filter((k) => Array.isArray(data[k]));
  const primary = listKey && Array.isArray(data[listKey]) ? listKey : arrays[0];
  const scalars = Object.fromEntries(Object.entries(data).filter(([k, v]) => !Array.isArray(v) && k !== 'return_code' && k !== 'return_msg'));
  if (!primary) return Object.keys(scalars).length ? scalars : data;
  if (Object.keys(scalars).length) output(scalars, opts);
  for (const k of arrays.filter((a) => a !== primary)) {
    console.log(`\n${k}:`);
    output(data[k], opts);
  }
  if (Object.keys(scalars).length || arrays.length > 1) console.log(`\n${primary}:`);
  return data[primary];
}

/** Print a continuation hint on stderr (stdout stays parseable). */
export function cursorHint(page: Pick<KiwoomPage, 'contYn' | 'nextKey'>): void {
  if (page.contYn && page.nextKey) console.error(`more data: add --next-key ${page.nextKey}  (or --all)`);
}

export interface PagingOptions {
  all?: boolean;
  maxPages?: number;
  nextKey?: string;
}

export function withPaging(cmd: Command): Command {
  return cmd
    .option('--all', 'follow cont-yn/next-key and merge every page')
    .option('--max-pages <n>', 'page cap with --all (default 100)', parsePositive('max-pages'))
    .option('--next-key <key>', 'continue from a previous page (next-key printed on stderr)');
}

/** Run a TR honouring --all / --max-pages / --next-key; prints the continuation hint. */
export async function runTr(c: KiwoomClient, apiId: string, params: Record<string, unknown>, opts: PagingOptions = {}): Promise<KiwoomPage> {
  const start = opts.nextKey ? { contYn: 'Y' as const, nextKey: opts.nextKey } : {};
  const page = opts.all ? await c.callAll(apiId, params, { ...start, maxPages: opts.maxPages }) : await c.request(apiId, params, start);
  cursorHint(page);
  return page;
}

export interface TrCommandSpec {
  apiId: string;
  /** Command name and positionals, e.g. `quote <symbol>`. */
  usage: string;
  /** Defaults to the TR's Korean name. */
  description?: string;
  options?: (cmd: Command) => void;
  /** Positionals + options → native request fields (undefined values are dropped). May look things up with the client. */
  build: (args: string[], opts: any, client: KiwoomClient) => Record<string, unknown> | Promise<Record<string, unknown>>;
  paged?: boolean;
  listKey?: string;
  /** Custom table rendering (JSON mode always prints the payload). */
  render?: (data: KiwoomPayload, opts: any) => unknown;
}

/** A read command bound to one TR, with `--params` for any other documented field. */
export function trCommand(parent: Command, spec: TrCommandSpec): Command {
  const ep: KiwoomEndpoint = getEndpoint(spec.apiId);
  const cmd = readCommand(parent, spec.usage, `${spec.description ?? ep.name} [${ep.id}]${ep.deprecated ? ' (not in the current guide)' : ''}`);
  spec.options?.(cmd);
  cmd.option('--params <json>', `extra or overriding native fields (see \`spec show ${ep.id}\`)`, (v) => parseJson(v, 'params'));
  if (spec.paged) withPaging(cmd);
  cmd.action(
    kaction(async (...args: any[]) => {
      const opts = args[args.length - 2] as OutputOptions & PagingOptions & { params?: Record<string, unknown> };
      const positionals = args.slice(0, -2) as string[];
      const c = client();
      const params = { ...body(await spec.build(positionals, opts, c)), ...body(asObject(opts.params)) };
      if (ep.deprecated) console.error(`warning: ${ep.id} is ${ep.deprecated}`);
      const page = await runTr(c, ep.id, params, opts);
      return spec.render && !isJson(opts) ? spec.render(page.data, opts) : present(page.data, opts, spec.listKey ?? ep.lists[0]);
    }),
  );
  return cmd;
}

export function asObject(v: unknown): Record<string, unknown> {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ActionableError('--params must be a JSON object, e.g. {"stk_cd":"005930"}');
  return v as Record<string, unknown>;
}
