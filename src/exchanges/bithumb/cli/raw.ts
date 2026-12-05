import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import type { BithumbParams, BithumbScalar } from '../signing';
import { ID, privateClient, publicClient } from './shared';

const METHODS = ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'] as const;

/**
 * Read-only legacy (API 1.0) endpoints: everything under /info/ only reads.
 * Every other legacy endpoint (/trade/…) is treated as state-changing and goes through confirmWrite.
 */
function isLegacyRead(path: string): boolean {
  return path.startsWith('/info/');
}

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description(
        'Call any documented endpoint, e.g. `raw GET /v1/ticker --params \'{"markets":"KRW-BTC"}\'`; ' +
          '`--legacy` signs an API 1.0 POST (e.g. `raw POST /info/balance --legacy --params \'{"currency":"BTC"}\'`). ' +
          'State-changing calls are dry runs unless --yes',
      ),
  )
    .option('--params <json>', 'query (GET/DELETE) or JSON body (POST) as a JSON object', (v) => parseJson(v, 'params'))
    .option('--private', 'sign with the API key (JWT)')
    .option('--legacy', 'legacy API 1.0: POST form signed with HMAC (Api-Key/Api-Sign)')
    .action(
      action(async (method: string, path: string, opts) => {
        const m = oneOf(METHODS, 'method')(method.toUpperCase()) as HttpMethod;
        const params = (opts.params ?? {}) as Record<string, unknown>;
        if (typeof params !== 'object' || Array.isArray(params)) throw new ActionableError('--params must be a JSON object');
        const p = '/' + path.split('/').filter(Boolean).join('/');
        if (opts.legacy) {
          if (m !== 'POST') throw new ActionableError('legacy API calls are always POST');
          for (const [k, v] of Object.entries(params)) {
            if (v !== null && typeof v === 'object') throw new ActionableError(`--params.${k}: legacy params must be scalars`);
          }
          if (!isLegacyRead(p) && !confirmWrite(opts, { exchange: ID, action: 'raw.legacy', request: { endpoint: p, params } })) return;
          return privateClient().legacyRequest(p, params as Record<string, BithumbScalar>);
        }
        if (m !== 'GET' && !confirmWrite(opts, { exchange: ID, action: 'raw', request: { method: m, path: p, params, private: !!opts.private } })) return;
        const client = opts.private ? privateClient() : publicClient();
        return client.request(m, p, params as BithumbParams, { auth: !!opts.private });
      }),
    );
}
