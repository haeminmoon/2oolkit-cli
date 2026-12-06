import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { OKX_WS_BUSINESS_CHANNELS, OKX_WS_BUSINESS_LOGIN_CHANNELS, OKX_WS_PRIVATE_CHANNELS } from './constants';
import { okxWsLoginArgs, type OkxAuthCredentials } from './signing';
import type { OkxWsArg } from './types';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Minimal OKX V5 WebSocket client (https://www.okx.com/docs-v5/en/#overview-websocket).
 *
 *   const ws = new OkxWebSocket({ url: client.wsUrl('public') });
 *   ws.on('push', (msg) => …);            // { arg, data, action? } for every channel update
 *   await ws.connect();
 *   await ws.subscribe([{ channel: 'tickers', instId: 'BTC-USDT' }]);
 *
 * - Keepalive: sends the text frame 'ping' after `pingIntervalMs` of silence (server drops idle sockets at 30 s).
 * - login(): `{op:'login'}` with sign = HMAC(timestamp_sec + 'GET' + '/users/self/verify').
 * - request(op, args): WS trading ops correlated by `id` — order, batch-orders, cancel-order, batch-cancel-orders,
 *   amend-order, batch-amend-orders, mass-cancel (private endpoint; order ops take `instIdCode` from Get instruments)
 *   and sprd-order, sprd-amend-order, sprd-cancel-order, sprd-mass-cancel (business endpoint).
 * - No reconnect logic: emits 'close' and lets the owner decide.
 *
 * Events: 'open', 'push' (data message), 'event' (subscribe/unsubscribe/login/error/notice/channel-conn-count…),
 * 'message' (every parsed JSON frame), 'error', 'close' (code, reason).
 */

export interface OkxWebSocketOptions {
  url: string;
  credentials?: OkxAuthCredentials;
  /** Server − local clock (ms), applied to the login timestamp. */
  timeOffsetMs?: number;
  /** Send 'ping' after this much silence. Default 20 s (must be < 30 s). */
  pingIntervalMs?: number;
  /** Timeout for login/subscribe/request acknowledgements. Default 10 s. */
  requestTimeoutMs?: number;
  /** Extra headers on the HTTP upgrade request. */
  headers?: Record<string, string>;
}

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class OkxWsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly data?: unknown,
  ) {
    super(`[okx ws] ${code} ${message}`);
    this.name = 'OkxWsError';
  }
}

/** Which endpoint serves a channel, and whether it needs login. */
export function okxWsRoute(channel: string): { endpoint: 'public' | 'private' | 'business'; login: boolean } {
  if ((OKX_WS_PRIVATE_CHANNELS as readonly string[]).includes(channel)) return { endpoint: 'private', login: true };
  if ((OKX_WS_BUSINESS_LOGIN_CHANNELS as readonly string[]).includes(channel)) return { endpoint: 'business', login: true };
  if (
    (OKX_WS_BUSINESS_CHANNELS as readonly string[]).includes(channel) ||
    channel.startsWith('candle') ||
    channel.startsWith('mark-price-candle') ||
    channel.startsWith('index-candle') ||
    channel.startsWith('sprd-candle')
  ) {
    return { endpoint: 'business', login: false };
  }
  // VIP4+ tick-by-tick books live on the public endpoint but require login
  if (channel === 'books-l2-tbt' || channel === 'books50-l2-tbt') return { endpoint: 'public', login: true };
  return { endpoint: 'public', login: false };
}

export class OkxWebSocket extends EventEmitter {
  private ws?: WebSocket;
  private seq = 0;
  private readonly pending = new Map<string, Pending>();
  private loginWaiter?: Pending;
  private pingTimer?: NodeJS.Timeout;
  private readonly pingIntervalMs: number;
  private readonly requestTimeoutMs: number;

  constructor(private readonly opts: OkxWebSocketOptions) {
    super();
    hideFromInspection(this, 'opts'); // not listed by console.log / JSON.stringify
    this.pingIntervalMs = opts.pingIntervalMs ?? 20_000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 10_000;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url, { headers: this.opts.headers });
      this.ws = ws;
      let opened = false;
      ws.on('open', () => {
        opened = true;
        this.armPing();
        this.emit('open');
        resolve();
      });
      ws.on('message', guarded((raw) => this.onFrame(raw.toString()), (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      ws.on('error', (err) => {
        if (!opened) reject(err);
        else if (this.listenerCount('error') > 0) this.emit('error', err);
      });
      ws.on('close', (code, reason) => {
        this.disarmPing();
        const err = new Error(`OKX WebSocket closed (${code}${reason.length ? ` ${reason.toString()}` : ''})`);
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(err);
        }
        this.pending.clear();
        if (this.loginWaiter) {
          clearTimeout(this.loginWaiter.timer);
          this.loginWaiter.reject(err);
          this.loginWaiter = undefined;
        }
        if (!opened) reject(err);
        this.emit('close', code, reason.toString());
      });
    });
  }

  /** Login for private/business channels. Resolves with the login event. */
  login(): Promise<Record<string, unknown>> {
    const creds = this.opts.credentials;
    if (!creds?.apiKey || !creds.secretKey || !creds.passphrase) {
      return Promise.reject(new Error('OKX WebSocket login needs apiKey, secretKey and passphrase'));
    }
    const ts = ((Date.now() + (this.opts.timeOffsetMs ?? 0)) / 1000).toFixed(3);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.loginWaiter = undefined;
        reject(new Error('OKX WebSocket login timed out'));
      }, this.requestTimeoutMs);
      this.loginWaiter = { resolve, reject, timer };
      this.sendRaw({ op: 'login', args: [okxWsLoginArgs(creds, ts)] });
    });
  }

  /** Subscribe; resolves with the acknowledgement (event "subscribe"), rejects on event "error". */
  subscribe(args: OkxWsArg[]): Promise<Record<string, unknown>> {
    return this.track({ op: 'subscribe', args });
  }

  unsubscribe(args: OkxWsArg[]): Promise<Record<string, unknown>> {
    return this.track({ op: 'unsubscribe', args });
  }

  /** WS trading op (order, cancel-order, amend-order, batch-*, mass-cancel). Resolves with the response frame. */
  request(op: string, args: Record<string, unknown>[], opts: { expTime?: string | number } = {}): Promise<Record<string, unknown>> {
    const msg: Record<string, unknown> = { op, args };
    if (opts.expTime !== undefined) msg.expTime = String(opts.expTime);
    return this.track(msg);
  }

  close(): void {
    dropFurtherFrames(this.ws);
    this.disarmPing();
    this.ws?.close();
  }

  private track(msg: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`OKX WebSocket ${String(msg.op)} timed out — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({ id, ...msg });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  private sendRaw(msg: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('OKX WebSocket is not open');
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    this.armPing();
  }

  private armPing(): void {
    this.disarmPing();
    this.pingTimer = setTimeout(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping');
      this.armPing();
    }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  private disarmPing(): void {
    if (this.pingTimer) clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
  }

  /** Exposed for tests: handle one text frame. */
  onFrame(text: string): void {
    this.armPing();
    if (text === 'pong') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (this.listenerCount('error') > 0) this.emit('error', new Error(`OKX WebSocket: unparsable frame: ${text.slice(0, 200)}`));
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object (null, a number, a string): nothing to act on
    this.emit('message', msg);

    const id = typeof msg.id === 'string' ? msg.id : undefined;
    const event = typeof msg.event === 'string' ? msg.event : undefined;

    if (event === 'login' || (event === 'error' && this.loginWaiter && !id)) {
      const w = this.loginWaiter;
      this.loginWaiter = undefined;
      if (w) {
        clearTimeout(w.timer);
        if (event === 'login' && String(msg.code ?? '0') === '0') w.resolve(msg);
        else w.reject(new OkxWsError(String(msg.code ?? ''), String(msg.msg ?? 'login failed'), msg));
      }
      this.emit('event', msg);
      return;
    }

    if (id && this.pending.has(id)) {
      const p = this.pending.get(id)!;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (event === 'error') p.reject(new OkxWsError(String(msg.code ?? ''), String(msg.msg ?? 'error'), msg));
      else if (!event && msg.code !== undefined && String(msg.code) !== '0' && String(msg.code) !== '2') {
        // trade op failure: lift the first failing row's sCode
        const rows = Array.isArray(msg.data) ? (msg.data as Array<Record<string, unknown>>) : [];
        const failed = rows.find((r) => r && r.sCode !== undefined && r.sCode !== '0' && r.sCode !== '');
        p.reject(new OkxWsError(String(failed?.sCode ?? msg.code), String(failed?.sMsg ?? msg.msg ?? 'error'), msg));
      } else p.resolve(msg);
      if (event) this.emit('event', msg);
      return;
    }

    if (event) {
      this.emit('event', msg);
      return;
    }
    if ('data' in msg) this.emit('push', msg);
  }
}
