import WebSocket from 'ws';
import { ExchangeError } from '../../core/errors';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * GRVT WebSocket (JSON-RPC 2.0 over `wss://<gateway>/ws/full`; docs: WebSocket guide).
 *
 *   → {"jsonrpc":"2.0","method":"subscribe","params":{"stream":"v1.ticker.s","selectors":["BTC_USDT_Perp@500"],"use_global_sequence_number":true},"id":1}
 *   ← {"jsonrpc":"2.0","result":{"stream":"v1.ticker.s","subs":[…],"unsubs":[],"num_snapshots":[…],"first_sequence_number":[…],"latest_sequence_number":[…]},"id":1,"method":"subscribe"}
 *   ← {"stream":"v1.ticker.s","selector":"BTC_USDT_Perp@500","sequence_number":"…","prev_sequence_number":"…","feed":{…}}
 *
 * `use_global_sequence_number: true` is what the docs recommend (numbers unique across the exchange; gap
 * detection via prev_sequence_number). Sequence numbers are uint64 decimal strings: compare them as BigInt.
 *
 * Every REST RPC is also callable over the socket (`call('v1/create_order', params)`).
 * Trading streams/RPCs need the session cookie and X-Grvt-Account-Id on the upgrade request
 * (pass them as `headers`; `GrvtClient.openStream('trades')` does this).
 */

export interface GrvtFeedMessage<T = unknown> {
  stream: string;
  selector: string;
  sequence_number: string;
  prev_sequence_number?: string;
  feed: T;
}

export interface GrvtSubscribeResult {
  stream: string;
  subs?: string[];
  unsubs?: string[];
  num_snapshots?: number[];
  first_sequence_number?: string[] | number[];
  latest_sequence_number?: string[] | number[];
}

export interface GrvtSubscribeOptions {
  /** Default true (docs recommendation). */
  useGlobalSequenceNumber?: boolean;
}

export interface GrvtWsOptions {
  url: string;
  headers?: Record<string, string>;
  /** Client ping interval (default 10s; the server drops idle sockets). */
  pingIntervalMs?: number;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** WSSubscribeParams / WSUnsubscribeParams. */
export function subscribeParams(stream: string, selectors: string[], opts: GrvtSubscribeOptions = {}) {
  return { stream, selectors, use_global_sequence_number: opts.useGlobalSequenceNumber ?? true };
}

export class GrvtWsClient {
  private ws?: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly feedListeners = new Set<(msg: GrvtFeedMessage) => void>();
  private readonly closeListeners = new Set<(code: number, reason: string) => void>();
  private pingTimer?: NodeJS.Timeout;

  constructor(private readonly opts: GrvtWsOptions) {
    hideFromInspection(this, 'opts'); // its headers carry the session cookie: not listed by console.log / JSON.stringify
  }

  get url(): string {
    return this.opts.url;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url, { headers: this.opts.headers });
      this.ws = ws;
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`WebSocket connect timed out: ${this.opts.url}`));
      }, this.opts.connectTimeoutMs ?? 10_000);
      ws.once('open', () => {
        clearTimeout(timer);
        this.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.ping();
        }, this.opts.pingIntervalMs ?? 10_000);
        resolve();
      });
      ws.once('unexpected-response', (req, res) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket handshake failed: HTTP ${res.statusCode} ${this.opts.url}`));
        res.resume();
        req.destroy();
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
        this.failPending(err);
      });
      ws.on('message', guarded((data) => this.handle(data.toString()), () => undefined));
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.failPending(new Error(`WebSocket closed (${code})`));
        for (const l of this.closeListeners) l(code, reason.toString());
      });
    });
  }

  /** Feed messages (subscription data). Returns an unsubscribe function for the listener. */
  onMessage(listener: (msg: GrvtFeedMessage) => void): () => void {
    this.feedListeners.add(listener);
    return () => this.feedListeners.delete(listener);
  }

  onClose(listener: (code: number, reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  subscribe(stream: string, selectors: string[], opts: GrvtSubscribeOptions = {}): Promise<GrvtSubscribeResult> {
    return this.call('subscribe', subscribeParams(stream, selectors, opts)) as Promise<GrvtSubscribeResult>;
  }

  unsubscribe(stream: string, selectors: string[], opts: GrvtSubscribeOptions = {}): Promise<GrvtSubscribeResult> {
    return this.call('unsubscribe', subscribeParams(stream, selectors, opts)) as Promise<GrvtSubscribeResult>;
  }

  /** JSON-RPC request; resolves with `result`, rejects with ExchangeError on `error`. */
  async call(method: string, params: unknown): Promise<unknown> {
    await this.connect();
    const id = this.nextId++;
    const ws = this.ws!;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`WebSocket request timed out: ${method} — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`));
      }, this.opts.requestTimeoutMs ?? 10_000);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ jsonrpc: '2.0', method, params, id }));
    });
  }

  close(): void {
    dropFurtherFrames(this.ws);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
  }

  private handle(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object: nothing to act on
    const id = typeof msg.id === 'number' ? msg.id : undefined;
    if (id !== undefined && this.pending.has(id)) {
      const p = this.pending.get(id)!;
      this.pending.delete(id);
      clearTimeout(p.timer);
      const err = msg.error as { code?: number; message?: string } | undefined;
      if (err) p.reject(new ExchangeError('grvt', err.code, err.message ?? 'WebSocket error', msg));
      else p.resolve(msg.result);
      return;
    }
    if (typeof msg.stream === 'string' && 'feed' in msg) {
      for (const l of this.feedListeners) l(msg as unknown as GrvtFeedMessage);
    }
  }

  private failPending(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}
