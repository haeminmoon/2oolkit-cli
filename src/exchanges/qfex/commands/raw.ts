import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, parseList, writeCommand } from '../../../core/cli';
import type { HttpMethod, QueryParams } from '../../../core/http';
import { QFEX_RAW_EXPECT, type TradeFrameKind } from '../trade';
import { ID, privateClient, publicClient, timeoutOption, withSession } from './shared';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Trade-WS message types that only read state (no confirmation needed). */
export const QFEX_READ_ONLY_WS_TYPES = new Set([
  'get_order',
  'get_user_orders',
  'get_user_trades',
  'get_user_leverage',
  'get_available_leverage_levels',
  'subscribe',
  'unsubscribe',
]);

const KINDS: TradeFrameKind[] = [
  'order',
  'fill',
  'position',
  'balance',
  'twap',
  'stop_order',
  'get_order',
  'all_orders',
  'user_trades',
  'user_leverage',
  'available_leverage',
  'ack',
  'subscribed',
  'unsubscribed',
];

export function registerRawCommands(cmd: Command): void {
  writeCommand(cmd, 'raw <method> <path>', 'Call any REST endpoint (api.qfex.com, or banker.qfex.com with --host banker); GET runs without --yes')
    .option('--params <json>', 'GET: query parameters; other methods: JSON body', (v) => parseJson(v, 'params'))
    .option('--query <json>', 'query parameters for non-GET requests', (v) => parseJson(v, 'query'))
    .option('--private', 'sign the request (x-qfex-* HMAC headers)')
    .option('--host <host>', 'api | banker', oneOf(['api', 'banker'] as const, 'host'), 'api')
    .option('--no-account-header', 'do not send x-qfex-requested-account-id even if accountId is configured')
    .action(
      action(async (method: string, path: string, opts) => {
        const m = method.toUpperCase() as HttpMethod;
        if (!METHODS.includes(m as (typeof METHODS)[number])) throw new InvalidArgumentError(`method must be one of ${METHODS.join(', ')}`);
        const host = opts.host === 'banker' ? 'banker' : 'rest';
        const isGet = m === 'GET';
        const query = (isGet ? opts.params : opts.query) as QueryParams | undefined;
        const body = isGet ? undefined : opts.params;
        const req = { query, body, auth: !!opts.private, accountHeader: opts.accountHeader !== false, host } as const;
        if (!isGet && !confirmWrite(opts, { exchange: ID, action: 'raw', request: { method: m, host: opts.host, path, query, body, private: !!opts.private } })) {
          return;
        }
        const client = opts.private ? privateClient() : publicClient();
        return client.raw(m, path, req);
      }),
    );

  writeCommand(cmd, 'raw-ws <type>', 'Send any trade-WebSocket message (e.g. get_user_orders, add_order) and print the reply; read-only types run without --yes')
    .option('--params <json>', 'message params (JSON object)', (v) => parseJson(v, 'params'), {})
    .option('--expect <kinds>', `reply kinds to wait for (${KINDS.join(',')}); "none" = fire and forget`)
    .option('--subscribe <channels>', 'channels to subscribe before sending', 'order_responses')
    .option('--timeout <ms>', 'reply timeout', timeoutOption, 15_000)
    .action(
      action(async (type: string, opts) => {
        const params = opts.params as Record<string, unknown>;
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw new InvalidArgumentError('--params must be a JSON object');
        const expect: TradeFrameKind[] | undefined = opts.expect === 'none' ? [] : opts.expect ? (parseList(opts.expect) as TradeFrameKind[]) : undefined;
        if (expect) {
          const bad = expect.filter((k) => !KINDS.includes(k));
          if (bad.length) throw new InvalidArgumentError(`unknown reply kind(s): ${bad.join(', ')}`);
        } else if (!QFEX_RAW_EXPECT[type]) {
          throw new InvalidArgumentError(`unknown message type "${type}" — pass --expect <kinds> (or none) to send it anyway`);
        }
        if (!QFEX_READ_ONLY_WS_TYPES.has(type) && !confirmWrite(opts, { exchange: ID, action: 'raw-ws', request: { type, params } })) return;
        return withSession((s) => s.requestRaw(type, params, { expect, timeoutMs: opts.timeout }), parseList(opts.subscribe) as never);
      }),
    );
}
