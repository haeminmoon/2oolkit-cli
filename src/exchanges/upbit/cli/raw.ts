import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import type { UpbitParams } from '../signing';
import { normalizePath } from '../client';
import { ID, privateClient, publicClient } from './shared';

const METHODS = ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'] as const;

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description('Call any documented endpoint, e.g. `raw GET /ticker --params \'{"markets":"KRW-BTC"}\'` (non-GET: dry run unless --yes)'),
  )
    .option('--params <json>', 'query (GET/DELETE) or JSON body (POST) as a JSON object; arrays become key[]=v', (v) => parseJson(v, 'params'))
    .option('--private', 'sign with the API key (Exchange API)')
    .action(
      action(async (method: string, path: string, opts) => {
        const m = oneOf(METHODS, 'method')(method.toUpperCase()) as HttpMethod;
        const params = (opts.params ?? {}) as UpbitParams;
        if (typeof params !== 'object' || Array.isArray(params)) throw new ActionableError('--params must be a JSON object');
        const p = normalizePath(path);
        if (m !== 'GET') {
          const request = { method: m, path: `/v1${p}`, params, private: !!opts.private };
          if (!confirmWrite(opts, { exchange: ID, action: 'raw', request })) return;
        }
        const client = opts.private ? privateClient() : publicClient();
        return client.request(m, p, params, { auth: !!opts.private });
      }),
    );
}
