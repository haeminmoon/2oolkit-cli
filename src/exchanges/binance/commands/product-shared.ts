import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseInteger, parseJson, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import type { BinanceRestBase, BinanceSecurity } from '../base';
import type { BinanceStream } from '../stream';
import { ID, read, write, type AuthLevel, type CmdDef, type Params, type WriteDef } from './shared';

/**
 * Helpers shared by the margin / options / pm / algo / convert command groups.
 */

// ─── Validation ──────────────────────────────────────────────────────────────

/** `--isolated` flag → native "TRUE"; `required` endpoints get an explicit "FALSE" (cross) when the flag is absent. */
export function isolatedParam(p: Params, required = false): void {
  if (p.isIsolated === 'true' || p.isIsolated === true) p.isIsolated = 'TRUE';
  else if (required && p.isIsolated === undefined) p.isIsolated = 'FALSE';
}

/** Every listed param, when present, must be a digit string (ids above 2^53 stay exact). */
export function digits(p: Params, ...names: string[]): void {
  for (const n of names) {
    if (p[n] !== undefined && !/^\d+$/.test(String(p[n]))) throw new ActionableError(`${n} must be a whole number, got "${String(p[n])}"`);
  }
}

/** Exactly one of the names. */
export function exactlyOne(p: Params, ...names: string[]): void {
  const n = names.filter((x) => p[x] !== undefined).length;
  if (n !== 1) throw new ActionableError(`send exactly one of ${names.join(' / ')}`);
}

/** `p[name]` must be a JSON array with 1..max object entries. */
export function jsonArray(p: Params, name: string, flag: string, max: number): void {
  const v = p[name];
  if (!Array.isArray(v) || v.length === 0) throw new ActionableError(`${flag} must be a non-empty JSON array of objects`);
  if (v.length > max) throw new ActionableError(`${flag}: at most ${max} entries (got ${v.length})`);
  if (v.some((o) => !o || typeof o !== 'object' || Array.isArray(o))) throw new ActionableError(`${flag} entries must be objects`);
}

/** Compose checks. */
export function checks(...fns: Array<((p: Params) => void) | undefined>): (p: Params) => void {
  return (p) => fns.forEach((f) => f?.(p));
}

// ─── Command registration (with an inspectable registry for tests) ──────────

/** Every read/write definition registered by the product groups, keyed by `<group path> <name>`. */
export const PRODUCT_DEFS = new Map<string, { kind: 'read' | 'write'; group: string; def: CmdDef | WriteDef }>();

function groupPath(cmd: Command): string {
  const parts: string[] = [];
  for (let c: Command | null = cmd; c && c.parent; c = c.parent) parts.unshift(c.name());
  return parts.join(' ');
}

function remember(kind: 'read' | 'write', parent: Command, def: CmdDef | WriteDef): void {
  const group = groupPath(parent);
  PRODUCT_DEFS.set(`${group} ${def.name.split(' ')[0]}`, { kind, group, def });
}

export const pread = (parent: Command, def: CmdDef): Command => {
  remember('read', parent, def);
  return read(parent, def);
};
export const pwrite = (parent: Command, def: WriteDef): Command => {
  remember('write', parent, def);
  return write(parent, def);
};

/** pread()/pwrite() that first normalise `--isolated` (margin endpoints take "TRUE"/"FALSE"). */
export const readIso = (parent: Command, def: CmdDef): Command => pread(parent, { ...def, check: checks((p) => isolatedParam(p), def.check) });
export const writeIso = (parent: Command, def: WriteDef): Command => pwrite(parent, { ...def, check: checks((p) => isolatedParam(p), def.check) });

// ─── NDJSON stream runner ────────────────────────────────────────────────────

export interface StreamOpts {
  count?: number;
  duration?: number;
}

export const countOpt = (v: string) => parseInteger(v, 'count');
export const durationOpt = (v: string) => parseInteger(v, 'duration');

/** Run sockets until --count messages or --duration seconds; prints one JSON object per line. */
export function runNdjson(open: (emit: (msg: unknown) => void, fail: (err: Error) => void) => BinanceStream[], opts: StreamOpts, onStop?: () => void): Promise<void> {
  return new Promise((resolve) => {
    let seen = 0;
    let done = false;
    let sockets: BinanceStream[] = [];
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', stop);
      onStop?.();
      for (const s of sockets) s.close();
      Promise.all(sockets.map((s) => s.closed)).then(() => resolve());
      setTimeout(resolve, 2000).unref();
    };
    const emit = (msg: unknown) => {
      if (done) return;
      process.stdout.write(JSON.stringify(msg) + '\n');
      seen += 1;
      if (opts.count !== undefined && seen >= opts.count) stop();
    };
    const fail = (err: Error) => {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
      stop();
    };
    sockets = open(emit, fail);
    for (const s of sockets) s.closed.then(() => !done && sockets.every((x) => x.socket.readyState === x.socket.CLOSED) && stop());
    if (opts.duration !== undefined) timer = setTimeout(stop, opts.duration * 1000);
    process.on('SIGINT', stop);
  });
}

/** Wrap a stream action: errors → message + exit code 1. */
export function streamAction<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      console.error(`Error: ${(err as Error).message}`);
      process.exitCode = 1;
    }
  };
}

// ─── raw (per product host) ──────────────────────────────────────────────────

/**
 * `raw <method> <path>` bound to one product client (the top-level `binance raw` only routes /api, /sapi, /fapi,
 * /dapi). GET runs without --yes; anything else goes through confirmWrite.
 */
export function registerProductRaw(parent: Command, prefix: string, make: (level: AuthLevel) => BinanceRestBase): void {
  const methods = oneOf(['GET', 'POST', 'PUT', 'DELETE'] as const, 'method');
  writeCommand(parent, 'raw <method> <path>', `Call any documented ${prefix} endpoint (GET runs without --yes)`)
    .option('--params <json>', 'parameters as a JSON object (arrays/objects are sent as JSON)')
    .option('--private', 'sign the request (TRADE / USER_DATA)')
    .option('--key', 'send the API key header only (USER_STREAM / MARKET_DATA)')
    .action(
      action(async (method: string, path: string, opts: Record<string, unknown>) => {
        const m = methods(method.toUpperCase()) as HttpMethod;
        if (!path.startsWith(prefix)) throw new ActionableError(`path must start with ${prefix}`);
        const params = opts.params ? (parseJson(String(opts.params), '--params') as Record<string, unknown>) : {};
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw new ActionableError('--params must be a JSON object');
        const security: BinanceSecurity = opts.private ? 'SIGNED' : opts.key ? 'KEY' : 'NONE';
        if (m !== 'GET' && !confirmWrite(opts, { exchange: ID, action: 'raw', request: { method: m, path, security, params } })) return;
        return make(security === 'SIGNED' ? 'signed' : security === 'KEY' ? 'key' : 'none').request(m, path, params, security);
      }),
    );
}

