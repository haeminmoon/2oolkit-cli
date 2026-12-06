import { Command, InvalidArgumentError } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, parseJson, parseTime, readCommand, readInputFile, writeCommand } from '../../../core/cli';
import { parseSwitch, requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { OkxClient, type OkxClientOptions } from '../client';
import type { OkxEnv } from '../constants';
import { OKX_CREDENTIALS } from '../credentials';

export const ID = 'okx';

/** Non-secret settings (env, hosts) from config/env. OKX_DEMO=true also selects demo. */
export function okxClientOptions(): OkxClientOptions {
  const c = resolveCredentials(ID, OKX_CREDENTIALS);
  return { env: okxEnv(c), baseUrl: c.baseUrl || undefined, wsBaseUrl: c.wsBaseUrl || undefined };
}

/** The environment a set of settings selects: live unless `env` (or OKX_DEMO) says demo; any other name is an error. */
export function okxEnv(c: Record<string, string | undefined>): OkxEnv {
  const raw = (c.env ?? 'live').toLowerCase();
  if (raw !== 'live' && raw !== 'demo') {
    throw new ActionableError(`okx: env must be live or demo, got "${c.env}"`, '2oolkit config set okx env demo');
  }
  // OKX_DEMO is a yes/no switch read for every account: it can only make a request less real. "1" or "on" is yes;
  // a value that is neither is an error rather than "live".
  return raw === 'demo' || parseSwitch(process.env.OKX_DEMO, 'OKX_DEMO') ? 'demo' : 'live';
}

export const publicClient = (): OkxClient => new OkxClient({}, okxClientOptions());

export const privateClient = (): OkxClient => {
  const c = requireCredentials(ID, OKX_CREDENTIALS);
  return new OkxClient({ apiKey: c.apiKey, secretKey: c.secretKey, passphrase: c.passphrase }, okxClientOptions());
};

/** Credentials for WebSocket login (throws an actionable error when missing). */
export function wsCredentials(): { apiKey: string; secretKey: string; passphrase: string } {
  const c = requireCredentials(ID, OKX_CREDENTIALS);
  return { apiKey: c.apiKey, secretKey: c.secretKey, passphrase: c.passphrase };
}

// ─── parsers ─────────────────────────────────────────────────────────

export const dec = (name: string) => (v: string) => parseDecimal(v, name);
export const int = (name: string) => (v: string) => parseInteger(v, name);
/** Time flag → epoch ms as a string (OKX wants strings). */
export const time = (name: string) => (v: string) => String(parseTime(v, name));
export const bool = (name: string) => (v: string) => {
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new InvalidArgumentError(`${name} must be true or false`);
};

/** JSON flag value; `@path` reads the JSON from a file. */
export const json = (name: string) => (v: string) => {
  if (v.startsWith('@')) return parseJson(readInputFile(v.slice(1), name), name);
  return parseJson(v, name);
};

export function jsonArray(name: string) {
  return (v: string): Record<string, unknown>[] => {
    const parsed = json(name)(v);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    if (!arr.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      throw new InvalidArgumentError(`${name} must be a JSON object or an array of objects`);
    }
    return arr as Record<string, unknown>[];
  };
}

export function jsonObject(name: string) {
  return (v: string): Record<string, unknown> => {
    const parsed = json(name)(v);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InvalidArgumentError(`${name} must be a JSON object`);
    return parsed as Record<string, unknown>;
  };
}

export function need<T>(v: T | undefined, flag: string, ctx = ''): T {
  if (v === undefined || v === null || v === '') throw new ActionableError(`${ctx ? ctx + ': ' : ''}${flag} is required`);
  return v;
}

// ─── declarative endpoint commands ───────────────────────────────────

/** `flag` = value-less switch (true when present); `bool` = explicit true|false value. */
export type ParamKind = 'str' | 'int' | 'dec' | 'time' | 'bool' | 'flag' | 'json';

export interface ParamDef {
  /** OKX parameter name (camelCase). */
  name: string;
  desc: string;
  kind?: ParamKind;
  required?: boolean;
  choices?: readonly string[];
  /** Override the flag spelling, e.g. `-c, --ccy`. Value placeholder is appended automatically. */
  flag?: string;
  default?: string;
}

export interface EndpointDef {
  /** commander name + positionals, e.g. `funding-rate <instId>` — positional names must be OKX param names. */
  cmd: string;
  desc: string;
  params?: ParamDef[];
  /** Needs credentials. */
  auth?: boolean;
  run: (client: OkxClient, p: Record<string, any>) => Promise<unknown> | unknown;
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * CLI flag for an OKX param, following the project conventions:
 * instId → `-s, --symbol`, begin/end → `--start`/`--end`, everything else kebab-cased (`instType` → `--inst-type`).
 */
export function flagFor(p: ParamDef): { flags: string; key: string } {
  const placeholder = p.kind === 'flag' ? '' : ` <${p.name}>`;
  if (p.flag) {
    const long = /--([a-z0-9-]+)/.exec(p.flag)![1];
    return { flags: `${p.flag}${placeholder}`, key: long.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase()) };
  }
  if (p.name === 'instId') return { flags: `-s, --symbol${placeholder}`, key: 'symbol' };
  if (p.name === 'begin') return { flags: `--start${placeholder}`, key: 'start' };
  if (p.name === 'end') return { flags: `--end${placeholder}`, key: 'end' };
  const k = kebab(p.name);
  return { flags: `--${k}${placeholder}`, key: p.name };
}

function parserFor(p: ParamDef): ((v: string) => unknown) | undefined {
  if (p.choices) return oneOf(p.choices as readonly string[], p.name);
  switch (p.kind) {
    case 'int':
      return int(p.name);
    case 'dec':
      return dec(p.name);
    case 'time':
      return time(p.name);
    case 'bool':
      return bool(p.name);
    case 'json':
      return json(p.name);
    default:
      return undefined;
  }
}

function describe(p: ParamDef): string {
  let d = p.desc;
  if (p.choices) d += ` (${p.choices.join(' | ')})`;
  if (p.kind === 'time') d += ' [epoch ms/s or date]';
  if (p.kind === 'bool') d += ' (true | false)';
  return d;
}

/** Attach the endpoint's options to a command (positionals excluded). */
export function addParamOptions(c: Command, def: EndpointDef): Command {
  const positional = positionalNames(def.cmd);
  for (const p of def.params ?? []) {
    if (positional.includes(p.name)) continue;
    const { flags } = flagFor(p);
    const parser = parserFor(p);
    if (p.required) {
      if (parser) c.requiredOption(flags, describe(p), parser as (v: string, prev: unknown) => unknown);
      else c.requiredOption(flags, describe(p));
    } else if (parser) {
      c.option(flags, describe(p), parser as (v: string, prev: unknown) => unknown, p.default);
    } else {
      c.option(flags, describe(p), p.default);
    }
  }
  return c;
}

function positionalNames(cmd: string): string[] {
  return Array.from(cmd.matchAll(/[<[]([A-Za-z0-9]+)(?:\.\.\.)?[>\]]/g)).map((m) => m[1]);
}

/** Collect OKX params from commander positionals + options. */
export function collectParams(def: EndpointDef, positionals: unknown[], opts: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  positionalNames(def.cmd).forEach((name, i) => {
    if (positionals[i] !== undefined) out[name] = positionals[i];
  });
  for (const p of def.params ?? []) {
    if (p.name in out) continue;
    const v = opts[flagFor(p).key];
    if (v !== undefined) out[p.name] = v;
  }
  return out;
}

/** Register a read-only endpoint command. */
export function endpoint(group: Command, def: EndpointDef): Command {
  const c = addParamOptions(readCommand(group, def.cmd, def.desc), def);
  return c.action(
    action(async (...args: unknown[]) => {
      const opts = args[args.length - 2] as Record<string, unknown>;
      const p = collectParams(def, args.slice(0, -2), opts);
      return def.run(def.auth ? privateClient() : publicClient(), p);
    }),
  );
}

/**
 * Register a state-changing endpoint command (dry run unless --yes; always needs credentials).
 * `build` turns the collected params into the exact request body (shown in the preview and passed to `run`).
 */
export function writeEndpoint(
  group: Command,
  def: EndpointDef & { action: string; build?: (p: Record<string, any>) => Record<string, any>; note?: (p: Record<string, any>) => string | undefined },
): Command {
  const c = addParamOptions(writeCommand(group, def.cmd, def.desc), def);
  return c.action(
    action(async (...args: unknown[]) => {
      const opts = args[args.length - 2] as Record<string, unknown>;
      const collected = collectParams(def, args.slice(0, -2), opts);
      const body = def.build ? def.build(collected) : collected;
      if (!confirmWrite(opts, { exchange: ID, action: def.action, request: body, note: def.note?.(body) })) return;
      return def.run(privateClient(), body);
    }),
  );
}

// Common param definitions
export const P = {
  instType: (required = false, choices?: readonly string[]): ParamDef => ({
    name: 'instType',
    desc: 'instrument type',
    required,
    choices: choices ?? ['SPOT', 'MARGIN', 'SWAP', 'FUTURES', 'OPTION', 'EVENTS'],
  }),
  instFamily: (required = false): ParamDef => ({ name: 'instFamily', desc: 'instrument family, e.g. BTC-USDT', required }),
  instId: (required = false, desc = 'instrument id, e.g. BTC-USDT-SWAP'): ParamDef => ({ name: 'instId', desc, required }),
  ccy: (required = false, desc = 'currency, e.g. USDT (comma list where allowed)'): ParamDef => ({ name: 'ccy', desc, required }),
  after: (desc = 'pagination: records earlier than this id/ts'): ParamDef => ({ name: 'after', desc }),
  before: (desc = 'pagination: records newer than this id/ts'): ParamDef => ({ name: 'before', desc }),
  limit: (max = 100): ParamDef => ({ name: 'limit', desc: `rows per request (max ${max})`, kind: 'int' }),
  begin: (): ParamDef => ({ name: 'begin', desc: 'start time', kind: 'time' }),
  end: (): ParamDef => ({ name: 'end', desc: 'end time', kind: 'time' }),
  mgnMode: (required = false): ParamDef => ({ name: 'mgnMode', desc: 'margin mode', required, choices: ['cross', 'isolated'] }),
  period: (desc = 'bar size, e.g. 5m 1H 1D'): ParamDef => ({ name: 'period', desc }),
};
