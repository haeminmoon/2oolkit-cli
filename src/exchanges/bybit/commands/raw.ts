import type { Command } from 'commander';
import { action, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { privateClient, publicClient, send } from './shared';

/** Normalise `raw` arguments (exported for tests). Paths may omit the leading slash or `/v5`. */
export function buildRawRequest(method: string, path: string, params?: unknown): { method: 'GET' | 'POST'; path: string; params: Record<string, unknown> } {
  const m = method.toUpperCase();
  if (m !== 'GET' && m !== 'POST') throw new ActionableError('Bybit V5 uses GET and POST only');
  if (params !== undefined && (!params || typeof params !== 'object' || Array.isArray(params))) throw new ActionableError('--params must be a JSON object');
  let p = path.startsWith('/') ? path : `/${path}`;
  if (!p.startsWith('/v5/') && !p.startsWith('/v3/')) p = `/v5${p}`;
  return { method: m, path: p, params: (params as Record<string, unknown>) ?? {} };
}

export function registerRaw(cmd: Command): void {
  withWrite(cmd.command('raw <method> <path>'))
    .description('Call any documented endpoint, e.g. `raw GET /v5/market/tickers --params \'{"category":"linear"}\'` (POST: dry run unless --yes)')
    .option('--params <json>', 'query (GET) or JSON body (POST) as a JSON object', (v) => parseJson(v, 'params'))
    .option('--private', 'sign the request (credentials required)')
    .action(
      action(async (method: string, path: string, opts) => {
        const req = buildRawRequest(method, path, opts.params);
        const call = () => (opts.private ? privateClient() : publicClient()).request(req.method, req.path, req.params, { auth: !!opts.private });
        if (req.method === 'GET') return call();
        return send(opts, `raw.${req.path}`, { method: req.method, path: req.path, body: req.params, signed: !!opts.private }, call);
      }),
    );
}
