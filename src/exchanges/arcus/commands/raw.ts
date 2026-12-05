import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, writeCommand } from '../../../core/cli';
import type { HttpMethod } from '../../../core/http';
import { ID, makeClient, publicClient } from './shared';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

export function registerRawCommand(cmd: Command): void {
  writeCommand(cmd, 'raw <method> <path>', 'Call any documented endpoint, e.g. `raw GET /v1/markets --params {"market":"BTC-USD"}`; GET runs without --yes')
    .option('--params <json>', 'GET: query parameters; other methods: JSON body', (v) => parseJson(v, '--params'))
    .option(
      '--private',
      'sign with the legacy scheme (ts + last path segment + canonical body) and add ?address= — cancelAllOrders, scheduleCancel, setLeverage, adjustIsolatedMargin, settleLoan, /v1/affiliate/*',
    )
    .action(
      action(async (methodArg: string, path: string, opts) => {
        const method = oneOf(METHODS, 'method')(methodArg.toUpperCase() as (typeof METHODS)[number]) as HttpMethod;
        const params = (opts.params ?? {}) as Record<string, unknown>;
        if (method !== 'GET' && !confirmWrite(opts, { exchange: ID, action: `raw ${method} ${path}`, request: { params, signed: !!opts.private } })) return;
        const client = opts.private ? makeClient() : publicClient();
        return client.rawRequest(method, path, { params, signed: !!opts.private });
      }),
    );
}
