import type { Command } from 'commander';
import { action, confirmWrite, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { OkxClient } from '../client';
import { OKX_WS_TRADE_OPS, type OkxWsTradeOp } from '../constants';
import { OkxWebSocket } from '../ws';
import { ID, jsonArray, okxClientOptions, time, wsCredentials } from './shared';

/**
 * WebSocket trading operations (docs: Order Book Trading → Trade → WS / …, Spread Trading → Websocket Trade API).
 * Order-book ops run on /ws/v5/private and take `instIdCode` (see `market instruments`); spread ops run on
 * /ws/v5/business. The REST equivalents live in `order` / `spread`; this command exists for latency-sensitive callers
 * and to exercise the documented WS trade API.
 */

/** Validate op + args and return the frame payload ({ op, args, expTime? }) without the id. */
export function buildWsTradeRequest(op: string, args: Record<string, unknown>[], expTime?: string): { op: OkxWsTradeOp; endpoint: 'private' | 'business'; args: Record<string, unknown>[]; expTime?: string } {
  if (!(op in OKX_WS_TRADE_OPS)) throw new ActionableError(`op must be one of: ${Object.keys(OKX_WS_TRADE_OPS).join(', ')}`);
  const o = op as OkxWsTradeOp;
  const batch = o.startsWith('batch-');
  if (args.length === 0) throw new ActionableError('--args is empty');
  if (!batch && args.length !== 1) throw new ActionableError(`${o} takes exactly one args object (use batch-* for several)`);
  if (batch && args.length > 20) throw new ActionableError('batch ops take at most 20 orders');
  if (['order', 'batch-orders', 'cancel-order', 'batch-cancel-orders', 'amend-order', 'batch-amend-orders'].includes(o)) {
    for (const a of args) if (a.instIdCode === undefined) throw new ActionableError(`${o}: every arg needs instIdCode (integer from \`market instruments\`)`);
  }
  if (o === 'mass-cancel') for (const a of args) if (a.instType !== 'OPTION' || !a.instFamily) throw new ActionableError('mass-cancel needs {"instType":"OPTION","instFamily":"…"}');
  return { op: o, endpoint: OKX_WS_TRADE_OPS[o], args, ...(expTime ? { expTime } : {}) };
}

export function registerWsTradeCommand(cmd: Command): void {
  writeCommand(cmd, 'ws-trade <op>', `Send one WebSocket trading op after login (${Object.keys(OKX_WS_TRADE_OPS).join(', ')})`)
    .requiredOption('--args <json>', 'op args: one object or an array (batch-*), e.g. {"instIdCode":10459,"tdMode":"cash","side":"buy","ordType":"limit","sz":"0.01","px":"1"} or @file', jsonArray('args'))
    .option('--exp-time <time>', 'request expiry (expTime): discarded if the server receives it later', time('exp-time'))
    .option('--timeout <ms>', 'acknowledgement timeout', '10000')
    .action(
      action(async (op: string, opts) => {
        const req = buildWsTradeRequest(op, opts.args, opts.expTime);
        if (!confirmWrite(opts, { exchange: ID, action: `ws-trade.${req.op}`, request: { endpoint: `/ws/v5/${req.endpoint}`, op: req.op, args: req.args, expTime: req.expTime } })) return;
        const url = new OkxClient({}, okxClientOptions()).wsUrl(req.endpoint);
        const ws = new OkxWebSocket({ url, credentials: wsCredentials(), requestTimeoutMs: Number(opts.timeout) || 10_000 });
        try {
          await ws.connect();
          await ws.login();
          return await ws.request(req.op, req.args, { expTime: req.expTime });
        } finally {
          ws.close();
        }
      }),
    );
}
