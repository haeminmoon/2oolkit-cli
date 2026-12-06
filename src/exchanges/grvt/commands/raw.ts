import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { inferGateway, isPlainPath, isReadRoute, normalizePath, type GrvtGateway } from '../builders';
import { ID, privateClient, publicClient } from './shared';

/**
 * `raw <METHOD> <path>`: any documented route.
 *   - gateway RPCs are POST: a bare route (`ticker`), `/full/v{n}/<route>` or `/lite/v{n}/<route>` (lite field names)
 *   - edge: `/auth/...` (POST) and `/api/v1/...` (GET or POST; deposit addresses, bridge, referrals)
 *   - `GET /time`
 * Calls that change state (create_order, transfer, edge POSTs other than quotes/queries, …) go through the dry-run
 * gate. Signed routes need a pre-signed payload in --params (the dedicated commands sign for you).
 */
export function registerRaw(cmd: Command): void {
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description(
        'Call any documented endpoint, e.g. `raw POST ticker --params \'{"instrument":"BTC_USDT_Perp"}\'`, `raw GET /api/v1/referral/epochs` (state-changing calls: dry run unless --yes)',
      ),
  )
    .option('--params <json>', 'request body as JSON (POST)', (v) => parseJson(v, 'params'))
    .option('--private', 'attach the session (default for trading-gateway and edge /api routes)')
    .option('--gateway <gw>', 'md | td | edge (default: inferred from the route)', oneOf(['md', 'td', 'edge'] as const, 'gateway'))
    .action(
      action(async (method: string, rawPath: string, opts) => {
        const m = method.toUpperCase();
        if (m !== 'POST' && m !== 'GET') throw new ActionableError('GRVT routes are POST (GET for /time and edge /api/v1 reads)');
        if (!isPlainPath(rawPath)) throw new ActionableError(`"${rawPath}" is not a route: use letters, digits, "_", "-" and "/" (e.g. open_orders, /api/v1/referral/epochs)`);
        const path = normalizePath(rawPath);
        const gateway: GrvtGateway = opts.gateway ?? inferGateway(path);
        if (m === 'GET' && gateway !== 'edge' && path !== '/time') throw new ActionableError('gateway RPCs are POST; GET is only for /time and edge /api/v1 routes');
        const body = m === 'GET' ? undefined : (opts.params ?? {});
        const auth = !!opts.private || gateway === 'td' || (gateway === 'edge' && path.startsWith('/api/'));
        if (!isReadRoute(path, m)) {
          if (!confirmWrite(opts, { exchange: ID, action: `raw ${m} ${path}`, request: { gateway, body } })) return;
        }
        const client = auth ? privateClient() : publicClient();
        return client.request(path, body, { gateway, auth, method: m });
      }),
    );
}
