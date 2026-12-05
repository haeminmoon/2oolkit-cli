import type { Command } from 'commander';
import { action, confirmWrite, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import { normalizePath } from '../client';
import { FLIPSTER_BASE_PATH } from '../constants';
import { ID, privateClient, publicClient } from './shared';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

/** Validate and normalise `raw` arguments. Exported for tests. */
export function buildRawRequest(method: string, path: string, params?: unknown): { method: HttpMethod; path: string; params: Record<string, unknown> } {
  const m = method.toUpperCase() as HttpMethod;
  if (!(METHODS as readonly string[]).includes(m)) throw new ActionableError(`method must be one of ${METHODS.join(', ')}`);
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
    throw new ActionableError('--params must be a JSON object');
  }
  return { method: m, path: normalizePath(path), params: (params as Record<string, unknown>) ?? {} };
}

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description(
        `Call any documented endpoint, e.g. \`raw GET /market/ticker --params '{"symbol":"BTCUSDT.PERP"}' --private\`. ` +
          `Path with or without ${FLIPSTER_BASE_PATH}. GET params → query; other methods → JSON body. Non-GET is a dry run unless --yes`,
      ),
  )
    .option('--params <json>', 'parameters as a JSON object', (v) => parseJson(v, 'params'))
    .option('--private', 'sign the request (every route except /public/* requires it)')
    .action(
      action(async (method: string, path: string, opts) => {
        const req = buildRawRequest(method, path, opts.params);
        if (req.method !== 'GET') {
          const preview = { method: req.method, path: `${FLIPSTER_BASE_PATH}${req.path}`, body: req.params, signed: !!opts.private };
          if (!confirmWrite(opts, { exchange: ID, action: 'raw', request: preview })) return;
        }
        const client = opts.private ? privateClient() : publicClient();
        return client.rawRequest(req.method, req.path, req.params, !!opts.private);
      }),
    );
}
