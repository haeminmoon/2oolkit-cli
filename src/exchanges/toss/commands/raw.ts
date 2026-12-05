import { InvalidArgumentError, type Command } from 'commander';
import { confirmWrite, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod, QueryParams } from '../../../core/http';
import { resolveCredentials } from '../../../core/config';
import { pathNeedsAccount, TossClient } from '../client';
import { TOSS_ACCOUNT_HEADER, TOSS_JWKS_PATH, TOSS_TOKEN_PATH } from '../constants';
import { TOSS_CREDENTIALS } from '../credentials';
import { addAccountOption, ID, previewAccount, run, tossClient } from './shared';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

/** Validate and shape a raw call. Exported for tests. */
export function buildRawRequest(method: string, path: string, opts: { params?: unknown; private?: boolean; account?: string }) {
  const m = method.toUpperCase() as HttpMethod;
  if (!(METHODS as readonly string[]).includes(m)) throw new InvalidArgumentError(`method must be one of ${METHODS.join(', ')}`);
  if (/^https?:\/\//i.test(path)) throw new ActionableError('pass a path relative to the API base URL, e.g. /api/v1/prices');
  const p = path.startsWith('/') ? path : `/${path}`;
  if (p.split('?')[0] === TOSS_TOKEN_PATH) {
    throw new ActionableError('token issuance is handled by the client (one valid token per client)', '2oolkit toss auth token  /  2oolkit toss auth refresh');
  }
  const params = opts.params;
  const inQuery = m === 'GET' || m === 'DELETE';
  if (params !== undefined && (typeof params !== 'object' || params === null || (inQuery && Array.isArray(params)))) {
    throw new InvalidArgumentError('--params must be a JSON object');
  }
  // Auth-group endpoints (GET /oauth2/jwks) are called without the Authorization header.
  const auth = p.split('?')[0] !== TOSS_JWKS_PATH;
  const account = auth && (!!opts.private || !!opts.account || pathNeedsAccount(p));
  return {
    method: m,
    path: p,
    auth,
    account,
    query: inQuery ? (params as QueryParams | undefined) : undefined,
    body: inQuery ? undefined : (params ?? {}),
  };
}

export function registerRaw(cmd: Command): void {
  addAccountOption(
    withWrite(
      cmd
        .command('raw <method> <path>')
        .description(
          'Call any documented endpoint, e.g. `raw GET /api/v1/prices --params \'{"symbols":"005930"}\'`. ' +
            'The bearer token is attached (except GET /oauth2/jwks); X-Tossinvest-Account for account/order paths or with --private. ' +
            'Non-GET requests are a dry run unless --yes',
        ),
    ),
  )
    .option('--params <json>', 'GET/DELETE: query parameters; POST/PUT/PATCH: JSON body', (v) => parseJson(v, 'params'))
    .option('--private', 'force the X-Tossinvest-Account header')
    .action(
      run(async (method: string, path: string, opts) => {
        const req = buildRawRequest(method, path, opts);
        if (req.method !== 'GET') {
          const preview = {
            method: req.method,
            path: req.path,
            headers: req.account ? { [TOSS_ACCOUNT_HEADER]: previewAccount(opts.account) } : {},
            ...(req.query !== undefined ? { query: req.query } : {}),
            ...(req.body !== undefined ? { body: req.body } : {}),
          };
          if (!confirmWrite(opts, { exchange: ID, action: `raw.${req.method.toLowerCase()}`, request: preview })) return;
        }
        const client = req.auth ? tossClient() : new TossClient({}, { baseUrl: resolveCredentials(ID, TOSS_CREDENTIALS).baseUrl });
        return client.request(req.method, req.path, {
          query: req.query,
          body: req.body,
          account: req.account ? (opts.account ?? true) : undefined,
          auth: req.auth,
        });
      }),
    );
}
