import { Command, InvalidArgumentError } from 'commander';
import { action, confirmWrite, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { normalizeApiPath, operationTypeForPath } from '../constants';
import type { PacificaRequestSpec } from '../requests';
import { configuredClient, ID, mainKeyClient, publicClient, readJsonArg, signingClient } from './context';

export interface RawRequest {
  method: 'GET' | 'POST';
  path: string;
  params: Record<string, unknown>;
  /** Signed POST spec, when --private. */
  spec?: PacificaRequestSpec;
}

/** Resolve a raw invocation: GET → query; POST --private → signed spec (type from --type or the path table). */
export function buildRawRequest(
  method: string,
  path: string,
  o: { params?: unknown; private?: boolean; type?: string; unsigned?: unknown },
): RawRequest {
  const m = method.toUpperCase();
  if (m !== 'GET' && m !== 'POST') throw new InvalidArgumentError('Pacifica only uses GET and POST');
  const p = o.params ?? {};
  if (typeof p !== 'object' || Array.isArray(p) || p === null) throw new InvalidArgumentError('--params must be a JSON object');
  const params = p as Record<string, unknown>;
  const norm = normalizeApiPath(path);
  if (m === 'GET') return { method: 'GET', path: norm, params };
  if (!o.private) return { method: 'POST', path: norm, params };
  const type = o.type ?? operationTypeForPath(norm);
  if (!type) throw new ActionableError(`no known operation type for ${norm}`, 'pass --type <operation_type> (docs: Signing → Operation Types)');
  const unsigned = o.unsigned as Record<string, unknown> | undefined;
  return { method: 'POST', path: norm, params, spec: { path: norm, type, data: params, unsigned } };
}

export function registerRawCommand(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description('Call any endpoint below /api/v1: GET is sent, POST is a dry run unless --yes'),
  )
    .option('--params <json>', 'GET query or POST data (inline JSON, @file or -)')
    .option('--private', 'GET: add the configured account; POST: sign the params as `data`')
    .option('--type <operation>', 'signature operation type (default: looked up from the path)')
    .option('--unsigned <json>', 'extra body fields not covered by the signature (two_factor, proof, code)')
    .option('--main-key', 'sign with the account key even when an agent key is configured')
    .action(
      action(async (method: string, path: string, o) => {
        const r = buildRawRequest(method, path, {
          params: o.params ? readJsonArg(o.params, 'params') : undefined,
          private: o.private,
          type: o.type,
          unsigned: o.unsigned ? readJsonArg(o.unsigned, 'unsigned') : undefined,
        });
        if (r.method === 'GET') {
          const params = { ...r.params };
          if (o.private && params.account === undefined) {
            const account = configuredClient().account;
            if (!account) throw new ActionableError('no account configured');
            params.account = account;
          }
          const client = o.private ? configuredClient() : publicClient();
          return client.get(r.path, params as Record<string, string | number | boolean>);
        }
        if (!confirmWrite(o, { exchange: ID, action: `raw POST ${r.path}`, request: r.spec ?? { path: r.path, body: r.params } })) return;
        if (r.spec) {
          const client = o.mainKey ? mainKeyClient() : signingClient();
          return client.execute(r.spec, { mainKey: o.mainKey });
        }
        return publicClient().post(r.path, r.params);
      }),
    );
}
