import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { ExchangeError } from '../../core/errors';
import { BACKPACK_WS_URL, DEFAULT_WINDOW, MAX_WINDOW, WS_MAX_STREAMS_PER_REQUEST } from './constants';
import { buildWsSigningString, signMessage } from './signing';
import type { BackpackCredentials } from './types';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Backpack WebSocket API (docs → Websocket → Streams).
 *
 * - Connect to wss://ws.backpack.exchange, send `{ method: 'SUBSCRIBE' | 'UNSUBSCRIBE', params: [...streams], id? }`.
 * - Messages arrive as `{ stream, data }` (plus `verifyingKey` on private streams when connected with
 *   `?includeVerifyingKey=true`). Acks are `{ id, error: null }`, errors `{ id, error: { code, message } }`.
 * - Private streams (`account.*`) need `signature: [verifyingKey, signature, timestamp, window]` on SUBSCRIBE, where
 *   the signed string is `instruction=subscribe&timestamp=<ms>&window=<ms>`; UNSUBSCRIBE sends `[verifyingKey]` only.
 * - The server pings every 60 s (the `ws` library answers with pong) and closes idle connections after 120 s.
 *   It sends a Close frame before shutting down; reconnect when that happens (`reconnect: true` does it for you).
 * - The `PING` client method (`WsClientMethod` in the docs) is sent as `{ method: 'PING', params: [] }`. The server
 *   accepts it silently — no acknowledgement even with an `id`, and omitting `params` is a 4002 parse error
 *   (live check 2026-12-05).
 */

export interface BackpackStreamMessage<T = unknown> {
  stream: string;
  data: T;
  verifyingKey?: string;
}

export class BackpackWsError extends ExchangeError {
  constructor(
    code: number | undefined,
    message: string,
    public readonly requestId?: string | null,
  ) {
    super('backpack', code, `websocket: ${message}`);
    this.name = 'BackpackWsError';
  }
}

/** Stream-name builders for every documented stream. */
export const BackpackStreams = {
  // Public
  bookTicker: (symbol: string) => `bookTicker.${symbol}`,
  /** `speed` omitted → realtime; otherwise aggregated over 200/600/1000 ms. */
  depth: (symbol: string, speed?: '200ms' | '600ms' | '1000ms') => (speed ? `depth.${speed}.${symbol}` : `depth.${symbol}`),
  kline: (interval: string, symbol: string) => `kline.${interval}.${symbol}`,
  liquidation: (symbol: string) => `liquidation.${symbol}`,
  markPrice: (symbol: string) => `markPrice.${symbol}`,
  ticker: (symbol: string) => `ticker.${symbol}`,
  externalTicker: (symbol: string) => `externalTicker.${symbol}`,
  /** Bare stock ticker, e.g. `AAPL`, `BRK.B`, `0700.HK`. */
  stockPrice: (ticker: string) => `stockPrice.${ticker}`,
  stockIndicativeQuote: (ticker: string) => `stockIndicativeQuote.${ticker}`,
  openInterest: (symbol: string) => `openInterest.${symbol}`,
  trade: (symbol: string) => `trade.${symbol}`,
  // Private (signed)
  orderUpdate: (symbol?: string) => (symbol ? `account.orderUpdate.${symbol}` : 'account.orderUpdate'),
  positionUpdate: (symbol?: string) => (symbol ? `account.positionUpdate.${symbol}` : 'account.positionUpdate'),
  balanceUpdate: () => 'account.balanceUpdate',
  fundingPayment: (symbol?: string) => (symbol ? `account.fundingPayment.${symbol}` : 'account.fundingPayment'),
  rfqUpdate: (symbol?: string) => (symbol ? `account.rfqUpdate.${symbol}` : 'account.rfqUpdate'),
  /** Quoter feed; needs an account with RFQ quoting enabled (else error 4013). */
  rfq: (symbol?: string) => (symbol ? `account.rfq.${symbol}` : 'account.rfq'),
} as const;

export function isPrivateStream(stream: string): boolean {
  return stream.startsWith('account.');
}

export interface WsSigner {
  apiKey: string;
  secretKey: string;
  window?: number;
  /** Epoch ms; defaults to Date.now(). */
  timestamp?: number;
}

/** Build a SUBSCRIBE / UNSUBSCRIBE frame. Adds the signature when any stream is private. Pure; exported for tests. */
export function buildWsRequest(
  method: 'SUBSCRIBE' | 'UNSUBSCRIBE',
  streams: string[],
  opts: { id?: string; signer?: WsSigner } = {},
): { method: string; params: string[]; id?: string; signature?: string[] } {
  if (streams.length === 0) throw new ExchangeError('backpack', undefined, 'no streams given');
  if (streams.length > WS_MAX_STREAMS_PER_REQUEST) {
    throw new ExchangeError('backpack', undefined, `at most ${WS_MAX_STREAMS_PER_REQUEST} streams per request`);
  }
  const msg: { method: string; params: string[]; id?: string; signature?: string[] } = { method, params: streams };
  if (opts.id !== undefined) msg.id = opts.id;
  if (streams.some(isPrivateStream)) {
    const s = opts.signer;
    if (!s?.apiKey || !s.secretKey) throw new ExchangeError('backpack', undefined, 'private (account.*) streams need apiKey and secretKey');
    if (method === 'UNSUBSCRIBE') {
      msg.signature = [s.apiKey];
    } else {
      const ts = s.timestamp ?? Date.now();
      const window = s.window ?? DEFAULT_WINDOW;
      msg.signature = [s.apiKey, signMessage(buildWsSigningString(ts, window), s.secretKey), String(ts), String(window)];
    }
  }
  return msg;
}

/** Application-level PING frame (`params` is required by the server's parser). Pure; exported for tests. */
export function buildWsPing(id?: string): { method: 'PING'; params: string[]; id?: string } {
  return id === undefined ? { method: 'PING', params: [] } : { method: 'PING', params: [], id };
}

export interface BackpackWebSocketOptions {
  url?: string;
  credentials?: BackpackCredentials;
  /** Signature window for private subscriptions (ms, default 5000). */
  window?: number;
  /** Connect with `?includeVerifyingKey=true` so private messages carry the subscribing key. */
  includeVerifyingKey?: boolean;
  /** Offer permessage-deflate (default true; the server supports it since 2026-08-03). */
  perMessageDeflate?: boolean;
  /** Reconnect and resubscribe after an unexpected close (default false). */
  reconnect?: boolean;
  /** Initial reconnect delay in ms (doubles up to 30 s). Default 1000. */
  reconnectDelayMs?: number;
}

/**
 * Event-based client.
 *   ws.on('message', (m: BackpackStreamMessage) => …)   stream payloads
 *   ws.on('ack', (id) => …)                             accepted requests that had an id
 *   ws.on('error', (err) => …)                          BackpackWsError from the server, or socket errors
 *   ws.on('open' | 'reconnect' | 'close', …)
 */
export class BackpackWebSocket extends EventEmitter {
  private socket?: WebSocket;
  private readonly subscriptions = new Set<string>();
  private nextId = 1;
  private closedByUser = false;
  private reconnectDelay: number;

  constructor(private readonly opts: BackpackWebSocketOptions = {}) {
    super();
    hideFromInspection(this, 'opts'); // not listed by console.log / JSON.stringify
    const window = opts.window ?? DEFAULT_WINDOW;
    if (!Number.isInteger(window) || window <= 0 || window > MAX_WINDOW) {
      throw new ExchangeError('backpack', undefined, `window must be an integer between 1 and ${MAX_WINDOW} ms`);
    }
    this.reconnectDelay = opts.reconnectDelayMs ?? 1000;
  }

  get url(): string {
    const base = this.opts.url ?? BACKPACK_WS_URL;
    return this.opts.includeVerifyingKey ? `${base.replace(/\/?$/, '/')}?includeVerifyingKey=true` : base;
  }

  /** Open the connection; resolves once the socket is open. */
  connect(): Promise<void> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url, { perMessageDeflate: this.opts.perMessageDeflate ?? true });
      this.socket = socket;
      let opened = false;
      socket.on('open', () => {
        opened = true;
        this.reconnectDelay = this.opts.reconnectDelayMs ?? 1000;
        this.emit('open');
        resolve();
      });
      socket.on('message', guarded((raw) => this.handleFrame(raw.toString()), (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      socket.on('error', (err) => {
        if (!opened) reject(err);
        else if (this.listenerCount('error') > 0) this.emit('error', err);
      });
      socket.on('close', (code, reason) => {
        this.emit('close', code, reason.toString());
        if (opened && !this.closedByUser && this.opts.reconnect) this.scheduleReconnect();
      });
    });
  }

  /** Subscribe; returns the request id (acknowledged via the `ack` event). */
  subscribe(streams: string[]): string {
    const id = String(this.nextId++);
    this.send(buildWsRequest('SUBSCRIBE', streams, { id, signer: this.signer() }));
    for (const s of streams) this.subscriptions.add(s);
    return id;
  }

  unsubscribe(streams: string[]): string {
    const id = String(this.nextId++);
    this.send(buildWsRequest('UNSUBSCRIBE', streams, { id, signer: this.signer() }));
    for (const s of streams) this.subscriptions.delete(s);
    return id;
  }

  /**
   * Send the documented `PING` client method. The server sends nothing back; the WebSocket-level Ping/Pong that
   * keeps the connection alive is handled by the `ws` library.
   */
  ping(): void {
    this.send(buildWsPing());
  }

  /** Streams this client will resubscribe to after a reconnect. */
  get activeSubscriptions(): string[] {
    return [...this.subscriptions];
  }

  close(): void {
    this.closedByUser = true;
    dropFurtherFrames(this.socket);
    this.socket?.close();
  }

  private signer(): WsSigner | undefined {
    const c = this.opts.credentials;
    if (!c?.apiKey || !c.secretKey) return undefined;
    return { apiKey: c.apiKey, secretKey: c.secretKey, window: this.opts.window };
  }

  private send(msg: unknown): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new ExchangeError('backpack', undefined, 'websocket is not open');
    this.socket.send(JSON.stringify(msg));
  }

  private handleFrame(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (this.listenerCount('error') > 0) this.emit('error', new BackpackWsError(undefined, `unparseable frame: ${text.slice(0, 200)}`));
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object: nothing to act on
    if (typeof msg.stream === 'string') {
      this.emit('message', msg as unknown as BackpackStreamMessage);
      return;
    }
    if ('error' in msg) {
      const err = msg.error as { code?: number; message?: string } | null;
      if (err) {
        if (this.listenerCount('error') > 0) this.emit('error', new BackpackWsError(err.code, err.message ?? 'request rejected', msg.id as string | null));
      } else this.emit('ack', msg.id);
      return;
    }
    this.emit('unknown', msg);
  }

  private scheduleReconnect(): void {
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
    setTimeout(() => {
      if (this.closedByUser) return;
      this.connect()
        .then(() => {
          const streams = this.activeSubscriptions;
          for (let i = 0; i < streams.length; i += WS_MAX_STREAMS_PER_REQUEST) {
            this.subscribe(streams.slice(i, i + WS_MAX_STREAMS_PER_REQUEST));
          }
          this.emit('reconnect');
        })
        .catch((err) => {
          if (this.listenerCount('error') > 0) this.emit('error', err);
          this.scheduleReconnect();
        });
    }, delay);
  }
}
