import type { Command } from 'commander';
import { action, confirmWrite, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import { ID, json, privateClient, publicClient } from './shared';

/** Validate a raw request: path must be an OKX V5 path. GET params go to the query, POST params to the JSON body. */
export function buildRawRequest(method: string, path: string, params: unknown): { method: HttpMethod; path: string; params?: Record<string, unknown>; body?: unknown } {
  const m = method.toUpperCase();
  if (m !== 'GET' && m !== 'POST') throw new ActionableError('OKX V5 uses GET and POST only');
  if (!path.startsWith('/api/v5/')) throw new ActionableError('path must start with /api/v5/ (e.g. /api/v5/public/time)');
  if (path.includes('?')) throw new ActionableError('put query parameters in --params, not in the path (the signature covers the exact query)');
  if (m === 'GET') {
    if (params !== undefined && (typeof params !== 'object' || Array.isArray(params) || params === null)) throw new ActionableError('GET --params must be a JSON object');
    return { method: 'GET', path, params: params as Record<string, unknown> | undefined };
  }
  return { method: 'POST', path, body: params ?? {} };
}

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description('Call any documented V5 endpoint: GET params → query, POST params → JSON body (object or array). POST is dry run unless --yes'),
  )
    .option('--params <json>', 'parameters as JSON (or @file)', json('params'))
    .option('--private', 'sign the request (credentials required)')
    .action(
      action(async (method: string, path: string, opts) => {
        const req = buildRawRequest(method, path, opts.params);
        if (req.method !== 'GET' && !confirmWrite(opts, { exchange: ID, action: 'raw', request: req })) return;
        const client = opts.private ? privateClient() : publicClient();
        return client.request(req.method, req.path, { params: req.params, body: req.body, auth: !!opts.private });
      }),
    );
}
