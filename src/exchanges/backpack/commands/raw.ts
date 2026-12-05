import { Command, InvalidArgumentError } from 'commander';
import { confirmWrite, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod } from '../../../core/http';
import { instructionFor } from '../constants';
import { act, ID, privateClient, publicClient } from './shared';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

export interface RawRequest {
  method: HttpMethod;
  path: string;
  params?: Record<string, unknown> | Array<Record<string, unknown>>;
  signed: boolean;
  instruction?: string;
}

/** Validate `raw` arguments; resolves the signing instruction for --private. */
export function buildRawRequest(o: { method: string; path: string; params?: unknown; private?: boolean; instruction?: string }): RawRequest {
  const method = o.method.toUpperCase() as HttpMethod;
  if (!METHODS.includes(method)) throw new InvalidArgumentError(`method must be one of ${METHODS.join(', ')}`);
  const path = o.path.startsWith('/') ? o.path : `/${o.path}`;
  if (path.includes('?')) throw new ActionableError('put query parameters in --params, not in the path');
  const params = o.params;
  if (params !== undefined) {
    const okObject = typeof params === 'object' && params !== null;
    if (!okObject) throw new ActionableError('--params must be a JSON object (or an array of orders for POST /api/v1/orders)');
    if (Array.isArray(params) && method === 'GET') throw new ActionableError('GET --params must be a JSON object');
  }
  const signed = !!o.private || !!o.instruction;
  const instruction = signed ? (o.instruction ?? instructionFor(method, path)) : undefined;
  if (signed && !instruction) {
    throw new ActionableError(`no known signing instruction for ${method} ${path}`, 'pass --instruction <name> (see the route description in the docs)');
  }
  return { method, path, params: params as RawRequest['params'], signed, instruction };
}

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description('Call any documented endpoint, e.g. `raw GET /api/v1/markPrices` or `raw GET /api/v1/capital --private` (non-GET: dry run unless --yes)'),
  )
    .option('--params <json>', 'query (GET) or JSON body (other methods)', (v) => parseJson(v, 'params'))
    .option('--private', 'sign the request (instruction looked up from the route)')
    .option('--instruction <name>', 'signing instruction for routes not in the built-in table (implies --private)')
    .action(
      act(async (method: string, path: string, opts) => {
        const req = buildRawRequest({ method, path, params: opts.params, private: opts.private, instruction: opts.instruction });
        if (req.method !== 'GET' && !confirmWrite(opts, { exchange: ID, action: `raw.${req.method} ${req.path}`, request: req })) return;
        const client = req.signed ? privateClient() : publicClient();
        return client.request(req.method, req.path, req.params, { signed: req.signed, instruction: req.instruction });
      }),
    );
}
