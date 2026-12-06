import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { BYBIT_WS_HOST, DEFAULT_RECV_WINDOW, type BybitEnv } from './constants';
import { buildWsAuthMessage, type BybitSignType } from './signing';
import type { BybitWsTradeOp, BybitWsTradeRequest } from './types';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Bybit V5 WebSocket (docs /v5/ws/connect, /v5/websocket/*).
 *
 *   public   wss://stream.bybit.com/v5/public/{spot|linear|inverse}
 *   private  wss://stream.bybit.com/v5/private      (auth op, then subscribe order/execution/position/wallet …)
 *   trade    wss://stream.bybit.com/v5/trade        (auth op, then order.create / amend / cancel / *-batch)
 *   status   wss://stream.bybit.com/v5/public/misc/status  (topic system.status)
 *
 * Heartbeat: send {"op":"ping"} every 20 s (the server drops idle connections after 10 min).
 * Spot accepts at most 10 args per subscribe request (we chunk); all-in-one and categorised private
 * topics cannot be mixed in one request.
 */

/** Public: spot | linear | inverse | option | rfq | event (`/v5/public/{channel}`); private; trade (order entry); status. */
export type BybitWsChannel = 'spot' | 'linear' | 'inverse' | 'option' | 'rfq' | 'event' | 'private' | 'trade' | 'status';

export function bybitWsUrl(env: BybitEnv, channel: BybitWsChannel, opts: { host?: string; maxActiveTime?: string } = {}): string {
  // demo serves private streams only; its public data is mainnet's
  const host = (opts.host ?? (env === 'demo' && channel !== 'private' && channel !== 'trade' ? BYBIT_WS_HOST.mainnet : BYBIT_WS_HOST[env])).replace(/\/+$/, '');
  if (channel === 'status') return `${host}/v5/public/misc/status`;
  if (channel === 'private' || channel === 'trade') {
    const qs = opts.maxActiveTime ? `?max_active_time=${encodeURIComponent(opts.maxActiveTime)}` : '';
    return `${host}/v5/${channel}${qs}`;
  }
  return `${host}/v5/public/${channel}`;
}

export interface BybitWsMessage {
  req_id?: string;
  op: 'auth' | 'subscribe' | 'unsubscribe' | 'ping';
  args?: (string | number)[];
}

export function buildSubscribeMessage(topics: string[], reqId?: string): BybitWsMessage {
  return { op: 'subscribe', args: topics, ...(reqId ? { req_id: reqId } : {}) };
}

export function buildUnsubscribeMessage(topics: string[], reqId?: string): BybitWsMessage {
  return { op: 'unsubscribe', args: topics, ...(reqId ? { req_id: reqId } : {}) };
}

export function buildPingMessage(reqId?: string): BybitWsMessage {
  return { op: 'ping', ...(reqId ? { req_id: reqId } : {}) };
}

/** Pong shapes differ: public `{op:'ping', ret_msg:'pong'}`, private/trade/option `{op:'pong'}`. */
export function isWsPong(message: any): boolean {
  return message?.op === 'pong' || (message?.op === 'ping' && message?.ret_msg === 'pong');
}

/** Auth reply: private `{op:'auth', success}`, trade `{op:'auth', retCode}`. null = not an auth reply. */
export function isWsAuthSuccess(message: any): boolean | null {
  if (message?.op !== 'auth') return null;
  if (typeof message.success === 'boolean') return message.success;
  return message.retCode === 0;
}

/** Subscribe ack: `{op:'subscribe', success}` or option-style `{type:'COMMAND_RESP', success}`. null = not an ack. */
export function isWsSubscribeAck(message: any): boolean | null {
  if (message?.op === 'subscribe' || message?.type === 'COMMAND_RESP') return message.success === true;
  return null;
}

/** True for topic data pushes (anything with a `topic`), false for acks/pongs/auth replies. */
export function isWsDataPush(message: any): boolean {
  return typeof message?.topic === 'string' && message.data !== undefined;
}

/**
 * WS trade request frame. Single ops take exactly one item in args; batch ops take
 * `[{ category, request: [...] }]`. reqId ≤ 36 chars and must be unique per connection (else 20006).
 */
export function buildWsTradeRequest(
  op: BybitWsTradeOp,
  args: Record<string, unknown>[],
  opts: { reqId?: string; timestamp?: number; recvWindow?: number; referer?: string } = {},
): BybitWsTradeRequest {
  if (opts.reqId && opts.reqId.length > 36) throw new Error('reqId must be at most 36 characters');
  if (!op.endsWith('-batch') && args.length !== 1) throw new Error(`${op} takes exactly one order in args`);
  return {
    ...(opts.reqId ? { reqId: opts.reqId } : {}),
    header: {
      'X-BAPI-TIMESTAMP': String(opts.timestamp ?? Date.now()),
      'X-BAPI-RECV-WINDOW': String(opts.recvWindow ?? DEFAULT_RECV_WINDOW),
      ...(opts.referer ? { Referer: opts.referer } : {}),
    },
    op,
    args,
  };
}

export interface BybitWebSocketOptions {
  channel: BybitWsChannel;
  env?: BybitEnv;
  /** Full URL override (wins over env/host). */
  url?: string;
  /** Host override, e.g. wss://stream.bybit.tr */
  host?: string;
  apiKey?: string;
  secretKey?: string;
  signType?: BybitSignType;
  /** private/trade idle disconnect, 30s-600s (e.g. '1m'). */
  maxActiveTime?: string;
  /** default 20000 */
  pingIntervalMs?: number;
  /** Reconnect (re-auth + re-subscribe) on unexpected close. Default true. */
  reconnect?: boolean;
  reconnectDelayMs?: number;
  /** Auth signature validity window (ms). Default 10000. */
  authExpiresInMs?: number;
  timeOffsetMs?: number;
  recvWindow?: number;
  referer?: string;
  /** WS trade reply timeout (ms). Default 10000. */
  requestTimeoutMs?: number;
}

/**
 * Minimal managed connection. Events:
 *   'open' · 'auth' (reply) · 'message' (every parsed frame) · 'data' (topic pushes only)
 *   'error' · 'close' (code, reason) · 'reconnect' (attempt)
 */
export class BybitWebSocket extends EventEmitter {
  readonly url: string;
  private ws?: WebSocket;
  private pingTimer?: NodeJS.Timeout;
  private readonly topics = new Set<string>();
  private closedByUser = false;
  private reconnectAttempt = 0;
  private reqSeq = 0;
  private readonly pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly opts: BybitWebSocketOptions) {
    super();
    hideFromInspection(this, 'opts'); // not listed by console.log / JSON.stringify
    this.url = opts.url ?? bybitWsUrl(opts.env ?? 'mainnet', opts.channel, { host: opts.host, maxActiveTime: opts.maxActiveTime });
  }

  get isPrivate(): boolean {
    return this.opts.channel === 'private' || this.opts.channel === 'trade';
  }

  get readyState(): number {
    return this.ws?.readyState ?? WebSocket.CLOSED;
  }

  /** Open the socket; for private/trade channels also authenticates. Resolves when ready. */
  connect(): Promise<void> {
    this.closedByUser = false;
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      ws.on('open', () => {
        this.reconnectAttempt = 0;
        this.startPing();
        this.emit('open');
        if (this.isPrivate) {
          try {
            this.sendAuth();
          } catch (e) {
            done(e as Error);
          }
        } else {
          this.resubscribe();
          done();
        }
      });

      ws.on('message', guarded((raw: WebSocket.RawData) => {
        let msg: any;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const auth = isWsAuthSuccess(msg);
        if (auth !== null) {
          this.emit('auth', msg);
          if (auth) {
            this.resubscribe();
            done();
          } else {
            // bad key/signature: stop (no reconnect loop with credentials that cannot work)
            this.closedByUser = true;
            ws.close();
            done(new Error(`Bybit WS auth failed: ${msg.ret_msg ?? msg.retMsg ?? JSON.stringify(msg)}`));
          }
        }
        if (msg?.reqId && this.pending.has(msg.reqId)) {
          const p = this.pending.get(msg.reqId)!;
          clearTimeout(p.timer);
          this.pending.delete(msg.reqId);
          p.resolve(msg);
        }
        this.emit('message', msg);
        if (isWsDataPush(msg)) this.emit('data', msg);
      }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));

      ws.on('error', (err: Error) => {
        // an 'error' event without listeners would throw; surface it only when someone listens
        if (this.listenerCount('error') > 0) this.emit('error', err);
        done(err);
      });

      ws.on('close', (code: number, reason: Buffer) => {
        this.stopPing();
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Bybit WS closed before reply'));
          this.pending.delete(id);
        }
        this.emit('close', code, reason.toString());
        done(new Error(`Bybit WS closed (${code})`));
        if (!this.closedByUser && this.opts.reconnect !== false) this.scheduleReconnect();
      });
    });
  }

  /** Subscribe topics (remembered for reconnect). Spot requests are chunked by 10 args. */
  subscribe(topics: string[]): void {
    for (const t of topics) this.topics.add(t);
    if (this.ws?.readyState === WebSocket.OPEN) this.sendTopics('subscribe', topics);
  }

  unsubscribe(topics: string[]): void {
    for (const t of topics) this.topics.delete(t);
    if (this.ws?.readyState === WebSocket.OPEN) this.sendTopics('unsubscribe', topics);
  }

  send(message: unknown): void {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('Bybit WS is not open');
    this.ws.send(JSON.stringify(message));
  }

  /**
   * WS trade (channel 'trade'): send an order op and resolve with the reply matched by reqId.
   * retCode 0 means accepted, not filled — confirm via the order/execution streams.
   */
  tradeRequest(op: BybitWsTradeOp, args: Record<string, unknown>[], reqId?: string): Promise<any> {
    if (this.opts.channel !== 'trade') throw new Error('tradeRequest requires channel "trade"');
    const id = reqId ?? `t${Date.now().toString(36)}${(this.reqSeq++).toString(36)}`;
    const frame = buildWsTradeRequest(op, args, {
      reqId: id,
      timestamp: Date.now() + (this.opts.timeOffsetMs ?? 0),
      recvWindow: this.opts.recvWindow,
      referer: this.opts.referer,
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bybit WS trade reply timeout (${op} ${id})`));
      }, this.opts.requestTimeoutMs ?? 10_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send(frame);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  close(): void {
    this.closedByUser = true;
    dropFurtherFrames(this.ws);
    this.stopPing();
    this.ws?.close();
  }

  private sendAuth(): void {
    const { apiKey, secretKey } = this.opts;
    if (!apiKey || !secretKey) throw new Error('Bybit private WS requires apiKey and secretKey');
    const expires = Date.now() + (this.opts.timeOffsetMs ?? 0) + (this.opts.authExpiresInMs ?? 10_000);
    this.send(buildWsAuthMessage(apiKey, secretKey, expires, { signType: this.opts.signType }));
  }

  private sendTopics(op: 'subscribe' | 'unsubscribe', topics: string[]): void {
    const size = this.opts.channel === 'spot' ? 10 : 200;
    for (let i = 0; i < topics.length; i += size) {
      const chunk = topics.slice(i, i + size);
      this.send(op === 'subscribe' ? buildSubscribeMessage(chunk) : buildUnsubscribeMessage(chunk));
    }
  }

  private resubscribe(): void {
    if (this.topics.size && this.opts.channel !== 'trade') this.sendTopics('subscribe', Array.from(this.topics));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(buildPingMessage()));
    }, this.opts.pingIntervalMs ?? 20_000);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private scheduleReconnect(): void {
    const attempt = ++this.reconnectAttempt;
    const delay = Math.min((this.opts.reconnectDelayMs ?? 1000) * 2 ** (attempt - 1), 30_000);
    setTimeout(() => {
      if (this.closedByUser) return;
      this.emit('reconnect', attempt);
      this.connect().catch(() => undefined);
    }, delay);
  }
}
