import * as fs from 'fs';
import * as os from 'os';
import { Command, InvalidArgumentError, Option } from 'commander';
import { action, confirmWrite, parseDecimal, parseInteger, parseJson, parseList, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { missingCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import type { BinanceClientOptions, BinanceCredentials } from '../base';
import { BINANCE_ENVS, type BinanceEnv } from '../constants';
import { BINANCE_CREDENTIALS } from '../credentials';
import { BinanceSigner } from '../signing';

export const ID = 'binance';

/**
 * Declarative option specs: every command lists its flags once, and `collectParams` maps the parsed
 * commander options to native Binance params (in spec order). Pure — unit-tested.
 *
 * kinds:
 *   str     string as given            sym    uppercased (symbols, pairs, assets)
 *   enum    uppercased, `-`→`_`, checked against `c` (e.g. `stop-loss-limit` → STOP_LOSS_LIMIT)
 *   choice  exact match against `c` (case-sensitive values like `1M`, `5m`)
 *   dec     decimal string             int    integer
 *   time    epoch ms (accepts ms, s, ISO)
 *   flag    boolean switch → "true"    bool   `<true|false>` → "true"/"false"
 *   list    comma list → JSON array    csv    comma list → "a,b" string
 *   ints    comma list → number[]      json   JSON value
 */
export type Kind = 'str' | 'sym' | 'enum' | 'choice' | 'dec' | 'int' | 'time' | 'flag' | 'bool' | 'list' | 'csv' | 'ints' | 'json';

export interface P {
  /** commander flags, e.g. `-s, --symbol <symbol>` or `--reduce-only`. */
  f: string;
  /** native param name (default: camelCase of the long flag). */
  n?: string;
  k?: Kind;
  /** allowed native values for enum/choice. */
  c?: readonly string[];
  req?: boolean;
  d: string;
  def?: string;
}

export type Params = Record<string, unknown>;

export function attrName(spec: P): string {
  return new Option(spec.f).attributeName();
}

export function nativeName(spec: P): string {
  return spec.n ?? attrName(spec);
}

function label(spec: P): string {
  return new Option(spec.f).long ?? spec.f;
}

export function normalizeEnum(value: string): string {
  return value.trim().toUpperCase().replace(/-/g, '_');
}

/** Parse one raw CLI value according to the spec kind. Throws InvalidArgumentError. */
/**
 * An integer exactly as typed: a number while a number can hold it, the digits as a string beyond 2^53 (order ids
 * of some products are that large; as a number such an id would be rounded and name another order). The request
 * carries either form digit for digit.
 */
export function exactInteger(value: string, name: string): number | string {
  const v = value.trim();
  if (!/^[+-]?\d+$/.test(v)) throw new InvalidArgumentError(`${name} must be an integer, got "${value}"`);
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v.replace(/^\+/, '');
}

export function parseValue(spec: P, raw: unknown): unknown {
  const name = label(spec);
  const k = spec.k ?? 'str';
  if (k === 'flag') return raw === true ? 'true' : undefined;
  const v = String(raw);
  switch (k) {
    case 'str':
      return v;
    case 'sym':
      return v.trim().toUpperCase();
    case 'enum': {
      const n = normalizeEnum(v);
      if (spec.c && !spec.c.includes(n)) throw new InvalidArgumentError(`${name} must be one of: ${spec.c.join(', ')}`);
      return n;
    }
    case 'choice':
      if (spec.c && !spec.c.includes(v)) throw new InvalidArgumentError(`${name} must be one of: ${spec.c.join(', ')}`);
      return v;
    case 'dec':
      return parseDecimal(v, name);
    case 'int':
      return exactInteger(v, name);
    case 'time':
      return parseTime(v, name);
    case 'bool': {
      const b = v.trim().toLowerCase();
      if (b !== 'true' && b !== 'false') throw new InvalidArgumentError(`${name} must be true or false`);
      return b;
    }
    case 'list':
      return parseList(v);
    case 'csv':
      return parseList(v).join(',');
    case 'ints':
      return parseList(v).map((x) => exactInteger(x, name));
    case 'json':
      return parseJson(v, name);
  }
}

/** Register the spec options on a command (values stay raw; `collectParams` parses them). */
export function addOptions(cmd: Command, specs: P[]): Command {
  for (const s of specs) {
    const desc = s.c && s.k !== 'flag' ? `${s.d} (${s.c.join('|')})` : s.d;
    const opt = new Option(s.f, desc);
    if (s.def !== undefined) opt.default(s.def);
    if (s.req) opt.makeOptionMandatory(true);
    // Native param name and allowed values, read by the doc-parameter test (flags → documented params / enums).
    Object.assign(opt, { nativeParam: nativeName(s), nativeChoices: s.k === 'enum' || s.k === 'choice' ? s.c : undefined });
    cmd.addOption(opt);
  }
  return cmd;
}

/** Map parsed commander options → native params, in spec order. `--extra <json>` is merged last. */
export function collectParams(opts: Record<string, unknown>, specs: P[]): Params {
  const out: Params = {};
  for (const s of specs) {
    const raw = opts[attrName(s)];
    if (raw === undefined || raw === null || raw === false) continue;
    const v = parseValue(s, raw);
    if (v !== undefined) out[nativeName(s)] = v;
  }
  if (opts.extra !== undefined) {
    const extra = typeof opts.extra === 'string' ? parseJson(opts.extra, '--extra') : opts.extra;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new InvalidArgumentError('--extra must be a JSON object of native params');
    Object.assign(out, extra);
  }
  return out;
}

export interface CmdDef {
  /** e.g. `depth <symbol>` */
  name: string;
  desc: string;
  opts?: P[];
  /** native param names for positional arguments, in order (symbols are uppercased). */
  pos?: string[];
  /** Extra validation on the collected params (throw ActionableError). */
  check?: (p: Params) => void;
  run: (p: Params, o: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface WriteDef extends CmdDef {
  /** e.g. `POST /api/v3/order` (shown in the dry run). */
  endpoint: string | ((p: Params, o: Record<string, unknown>) => string);
  /** e.g. `spot.order.create` */
  action: string;
  note?: (p: Params) => string | undefined;
}

const EXTRA: P = { f: '--extra <json>', d: 'additional native params as a JSON object (merged last)' };

function positional(def: CmdDef, args: unknown[], p: Params): void {
  (def.pos ?? []).forEach((name, i) => {
    const v = args[i];
    if (v === undefined) return;
    p[name] = /^(symbol|pair|asset|coin|marginAsset)$/.test(name) ? String(v).trim().toUpperCase() : v;
  });
}

export function read(parent: Command, def: CmdDef): Command {
  const cmd = addOptions(readCommand(parent, def.name, def.desc), def.opts ?? []);
  return cmd.action(
    action(async (...args: unknown[]) => {
      const o = args[args.length - 2] as Record<string, unknown>;
      const p = collectParams(o, def.opts ?? []);
      positional(def, args.slice(0, -2), p);
      def.check?.(p);
      return def.run(p, o);
    }),
  );
}

export function write(parent: Command, def: WriteDef): Command {
  const cmd = addOptions(writeCommand(parent, def.name, def.desc), [...(def.opts ?? []), EXTRA]);
  return cmd.action(
    action(async (...args: unknown[]) => {
      const o = args[args.length - 2] as Record<string, unknown>;
      const p = collectParams(o, def.opts ?? []);
      positional(def, args.slice(0, -2), p);
      def.check?.(p);
      const endpoint = typeof def.endpoint === 'function' ? def.endpoint(p, o) : def.endpoint;
      const shown = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith('_')));
      if (!confirmWrite(o, { exchange: ID, action: def.action, request: { endpoint, params: shown }, note: def.note?.(p) })) return;
      return def.run(p, o);
    }),
  );
}

// ─── Validation helpers ──────────────────────────────────────────────────────

export function need(p: Params, ...names: string[]): void {
  const missing = names.filter((n) => p[n] === undefined);
  if (missing.length) throw new ActionableError(`missing required parameter(s): ${missing.join(', ')}`);
}

export function needOne(p: Params, ...names: string[]): void {
  if (!names.some((n) => p[n] !== undefined)) throw new ActionableError(`one of ${names.join(' / ')} is required`);
}

// ─── Common option specs ─────────────────────────────────────────────────────

export const O = {
  symbolReq: { f: '-s, --symbol <symbol>', k: 'sym', req: true, d: 'symbol, e.g. BTCUSDT' } as P,
  symbol: { f: '-s, --symbol <symbol>', k: 'sym', d: 'symbol filter' } as P,
  start: { f: '--start <time>', n: 'startTime', k: 'time', d: 'start time (epoch ms/s or ISO date)' } as P,
  end: { f: '--end <time>', n: 'endTime', k: 'time', d: 'end time (epoch ms/s or ISO date)' } as P,
  limit: { f: '--limit <n>', k: 'int', d: 'max rows' } as P,
  fromId: { f: '--from-id <id>', n: 'fromId', k: 'int', d: 'start from this id (inclusive)' } as P,
  orderId: { f: '--order-id <id>', n: 'orderId', k: 'int', d: 'exchange order id' } as P,
  origClientId: { f: '--client-id <id>', n: 'origClientOrderId', d: 'client order id of the order' } as P,
  recv: { f: '--recv-window <ms>', n: 'recvWindow', k: 'int', d: 'recvWindow override (ms, max 60000)' } as P,
};

export const range = (): P[] => [O.start, O.end, O.limit];

// ─── Clients ─────────────────────────────────────────────────────────────────

export interface BinanceSettings {
  env: BinanceEnv;
  recvWindow?: number;
  autoSyncTime: boolean;
}

export function loadSettings(creds = resolveCredentials(ID, BINANCE_CREDENTIALS)): BinanceSettings {
  const env = (creds.env ?? 'prod') as BinanceEnv;
  if (!BINANCE_ENVS.includes(env)) throw new ActionableError(`binance env must be one of ${BINANCE_ENVS.join(', ')} (got "${env}")`, '2oolkit config set binance env prod');
  let recvWindow: number | undefined;
  if (creds.recvWindow) {
    recvWindow = Number(creds.recvWindow);
    if (!Number.isInteger(recvWindow) || recvWindow <= 0 || recvWindow > 60000) throw new ActionableError('binance recvWindow must be an integer 1–60000');
  }
  return { env, recvWindow, autoSyncTime: creds.syncTime === 'true' };
}

export function clientOptions(s = loadSettings()): BinanceClientOptions {
  return { env: s.env, recvWindow: s.recvWindow, autoSyncTime: s.autoSyncTime };
}

export type AuthLevel = 'none' | 'key' | 'signed';

/** Which key set a command uses: `futures` (USDⓈ-M / COIN-M) prefers the optional `futures*` credentials. */
export type KeyScope = 'spot' | 'futures';

/** Pick the credential fields for a scope: the `futures*` set when `futuresApiKey` is configured, else the main one. Pure. */
export function scopedCredentials(c: Record<string, string | undefined>, scope: KeyScope = 'spot'): { apiKey?: string; secretKey?: string; privateKey?: string; privateKeyPath?: string; privateKeyPassphrase?: string; prefix: string } {
  if (scope === 'futures' && c.futuresApiKey) {
    return { apiKey: c.futuresApiKey, secretKey: c.futuresSecretKey, privateKey: c.futuresPrivateKey, privateKeyPath: c.futuresPrivateKeyPath, privateKeyPassphrase: c.privateKeyPassphrase, prefix: 'futures' };
  }
  return { apiKey: c.apiKey, secretKey: c.secretKey, privateKey: c.privateKey, privateKeyPath: c.privateKeyPath, privateKeyPassphrase: c.privateKeyPassphrase, prefix: '' };
}

/**
 * Credentials for a command: `none` passes the API key when configured (MARKET_DATA), `key`/`signed` require it.
 * `scope` 'futures' uses `futuresApiKey`/`futuresSecretKey`/`futuresPrivateKey(Path)` when set.
 */
export function loadCredentials(level: AuthLevel, scope: KeyScope = 'spot'): BinanceCredentials {
  const c = scopedCredentials(resolveCredentials(ID, BINANCE_CREDENTIALS), scope);
  if (level === 'none') return { apiKey: c.apiKey };
  if (!c.apiKey) throw missingCredentials(ID, ['apiKey'], 'binance: missing credentials: apiKey (env BINANCE_API_KEY)', '2oolkit config set binance apiKey');
  if (level === 'key') return { apiKey: c.apiKey };
  let privateKey = c.privateKey;
  if (!privateKey && c.privateKeyPath) {
    const path = c.privateKeyPath.replace(/^~(?=\/|$)/, os.homedir());
    try {
      privateKey = fs.readFileSync(path, 'utf-8');
    } catch (err) {
      throw new ActionableError(`binance: cannot read privateKeyPath ${path}: ${(err as Error).message}`);
    }
  }
  if (!privateKey && !c.secretKey) {
    throw missingCredentials(
      ID,
      ['secretKey'],
      'binance: signed endpoints need secretKey (HMAC) or a private key (RSA/Ed25519)',
      '2oolkit config set binance secretKey  /  2oolkit config set binance privateKeyPath ~/.binance/ed25519.pem',
    );
  }
  const signer = new BinanceSigner({ secretKey: privateKey ? undefined : c.secretKey, privateKey, privateKeyPassphrase: c.privateKeyPassphrase });
  return { apiKey: c.apiKey, signer };
}
