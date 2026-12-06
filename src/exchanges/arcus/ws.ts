/**
 * Arcus WebSocket client: channel subscriptions plus `get` / `post` RPCs over one socket.
 * Docs: https://docs.arcus.xyz/api-reference/websocket, /channels, /trading/orderoperations
 *
 * - Subscribing is never authenticated (account channels included); `post` requests carry their own
 *   signature (build them with ArcusClient.buildWsRequest).
 * - RPC ids must be strictly increasing per connection — this client keeps a counter starting at 1.
 * - No heartbeat in the protocol; connections are closed after 24h and slow readers get close code 4408.
 * - No cancel-on-disconnect: arm scheduleCancel if orders must be pulled when the process dies.
 */
import WebSocket from 'ws';
import { ARCUS_WS_URL, type ArcusEnv, type WsChannel, type WsGetType } from './constants';
import type { ArcusWsSignedRequest } from './client';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';

export interface ArcusWsSubscribeOptions {
  /** Price levels per side, 1–100 (l2Orderbook / l2OrderbookUpdates). */
  nLevels?: number;
  /** false = skip the initial snapshot on delta channels. */
  snapshot?: boolean;
  /** l2Orderbook aggregation (2–5 significant figures). */
  sigFigs?: number;
  /** 1 | 2 | 5 — only with sigFigs 5. */
  roundStep?: number;
  /** Subaccount 0–9 on account-scoped channels (default 0). */
  accountIndex?: number;
  /** Closed orders in the `orders` snapshot (default 100). */
  nRecentClosed?: number;
  /** Fills in the `userFills` snapshot (default/max 500). */
  nFills?: number;
  /** Market filter on orders / positions / userFills. */
  market?: string;
  /** bbo / oraclePrices cadence: 100 | 250 | 500 | 1000 | 2000 ms. */
  throttleMs?: number;
}

export interface ArcusWsSubscribeMessage extends ArcusWsSubscribeOptions {
  type: 'subscribe' | 'unsubscribe';
  channel: WsChannel;
  id?: string;
}

export interface ArcusWsRpcResponse<T = unknown> {
  method: string;
  id: number;
  /** 200 final, 202 accepted (not terminal), 4xx/5xx error. */
  status: number;
  result?: T;
  error?: { type?: string; message?: string; field?: string; errorType?: string; errorSource?: string; retryAfterMs?: number };
}

/** `{ type: 'subscribe', channel, id?, ...options }` — undefined options are dropped. */
export function buildSubscribeMessage(channel: WsChannel, id?: string, options: ArcusWsSubscribeOptions = {}): ArcusWsSubscribeMessage {
  return clean({ type: 'subscribe', channel, id, ...options }) as ArcusWsSubscribeMessage;
}

/** Unsubscribe must repeat accountIndex / market / sigFigs / roundStep of the view to remove. */
export function buildUnsubscribeMessage(channel: WsChannel, id?: string, options: ArcusWsSubscribeOptions = {}): ArcusWsSubscribeMessage {
  return clean({ type: 'unsubscribe', channel, id, ...options }) as ArcusWsSubscribeMessage;
}

/** candles channel id = `<market>/<timeframe>`. */
export function candlesChannelId(market: string, timeframe: string): string {
  return `${market}/${timeframe}`;
}

/** `{ type: 'get', id, request: { type, payload? } }` */
export function buildGetMessage(id: number, type: WsGetType | string, payload?: Record<string, unknown>) {
  return { type: 'get' as const, id, request: payload ? { type, payload } : { type } };
}

/** `{ type: 'post', id, request }` around a request from ArcusClient.buildWsRequest. */
export function buildPostMessage(id: number, request: ArcusWsSignedRequest) {
  return { type: 'post' as const, id, request };
}

export interface ArcusWsClientOptions {
  env?: ArcusEnv;
  /** Full URL override. */
  url?: string;
  /** Append ?compression=1 (mainnet only; permessage-deflate). */
  compression?: boolean;
  /** RPC timeout (default 15 s). */
  rpcTimeoutMs?: number;
}

type Pending = { resolve: (r: ArcusWsRpcResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class ArcusWsClient {
  readonly url: string;
  private ws?: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly rpcTimeoutMs: number;
  /** Called for every inbound frame with the parsed object and the raw text (raw keeps int64 ns exact). */
  onMessage?: (msg: Record<string, unknown>, raw: string) => void;
  onClose?: (code: number, reason: string) => void;
  onError?: (err: Error) => void;

  constructor(opts: ArcusWsClientOptions = {}) {
    const base = opts.url ?? ARCUS_WS_URL[opts.env ?? 'mainnet'];
    this.url = opts.compression ? `${base}${base.includes('?') ? '&' : '?'}compression=1` : base;
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? 15_000;
  }

  /** Opens the socket; resolves once connected. */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, { perMessageDeflate: true });
      this.ws = ws;
      let opened = false;
      ws.on('open', () => {
        opened = true;
        resolve();
      });
      ws.on('message', guarded((data) => this.handle(data.toString()), (err) => this.onError?.(err)));
      ws.on('error', (err) => {
        if (!opened) reject(err);
        else this.onError?.(err);
      });
      ws.on('close', (code, reason) => {
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`WebSocket closed (${code}) before the response arrived`));
        }
        this.pending.clear();
        this.onClose?.(code, reason.toString());
      });
    });
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(message: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not connected');
    this.ws.send(JSON.stringify(message));
  }

  subscribe(channel: WsChannel, id?: string, options?: ArcusWsSubscribeOptions): void {
    this.send(buildSubscribeMessage(channel, id, options));
  }

  unsubscribe(channel: WsChannel, id?: string, options?: ArcusWsSubscribeOptions): void {
    this.send(buildUnsubscribeMessage(channel, id, options));
  }

  /** Read RPC (`type: get`). */
  get<T = unknown>(type: WsGetType | string, payload?: Record<string, unknown>): Promise<ArcusWsRpcResponse<T>> {
    const id = this.nextId++;
    return this.rpc(id, buildGetMessage(id, type, payload)) as Promise<ArcusWsRpcResponse<T>>;
  }

  /** Signed write RPC (`type: post`). Order methods answer 202 (accepted, not terminal). */
  post<T = unknown>(request: ArcusWsSignedRequest): Promise<ArcusWsRpcResponse<T>> {
    const id = this.nextId++;
    return this.rpc(id, buildPostMessage(id, request)) as Promise<ArcusWsRpcResponse<T>>;
  }

  close(): void {
    dropFurtherFrames(this.ws);
    this.ws?.close();
  }

  private rpc(id: number, message: unknown): Promise<ArcusWsRpcResponse> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`WebSocket RPC ${id} timed out after ${this.rpcTimeoutMs} ms (an id-less error frame may have been sent) — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`));
      }, this.rpcTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send(message);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  private handle(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object: nothing to act on
    if (typeof msg.id === 'number' && typeof msg.method === 'string') {
      const p = this.pending.get(msg.id);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        p.resolve(msg as unknown as ArcusWsRpcResponse);
      }
    }
    this.onMessage?.(msg, raw);
  }
}

function clean<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}
