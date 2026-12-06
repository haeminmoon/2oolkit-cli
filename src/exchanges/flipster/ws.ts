import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { ActionableError } from '../../core/errors';
import { DEFAULT_EXPIRES_OFFSET_SEC, FLIPSTER_WS_PATH, FLIPSTER_WS_URL, KLINE_INTERVALS } from './constants';
import { flipsterAuthHeaders } from './signing';
import type { FlipsterCredentials, KlineInterval, StreamMessage } from './types';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Flipster WebSocket client (wss://trading-api.flipster.io/api/v1/stream).
 *
 * - The handshake is authenticated for every topic (public market topics included): headers
 *   api-key / api-expires / api-signature over `GET/api/v1/stream<expires>`.
 * - `{"op":"subscribe","args":[topic]}` / `{"op":"unsubscribe","args":[topic]}`.
 * - Messages: `{ topic, ts, data: [{ actionType, rows: [...] }] }`; rows match the REST schemas.
 *
 * Heartbeat (production settings: ping 20 s, pong 10 s, open 15 s,
 * reconnect 3 s, "no message for 30 s" → reconnect): native ping every `pingIntervalMs`; no pong within
 * `pongTimeoutMs` → terminate. `staleTimeoutMs` (off by default — account topics can be quiet for long
 * stretches) terminates when no frame arrived for that long. With `reconnect: true` the client reconnects
 * (fresh signature) and resubscribes every active topic.
 *
 * Ticker frames come as SNAPSHOT then UPDATE `actionType`s and an UPDATE row may carry only the changed
 * fields (production observation) — fold rows with `mergeStreamRow` instead of replacing the previous row.
 *
 * Events: 'open', 'message' (parsed JSON), 'error', 'close' (code, reason), 'reconnect' (attempt).
 */
export interface FlipsterStreamOptions {
  url?: string;
  expiresOffsetSec?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  /** Terminate (and reconnect, if enabled) when no frame arrived for this long. 0 = off (default). */
  staleTimeoutMs?: number;
  /** Reconnect after an unexpected close/heartbeat failure (default false). */
  reconnect?: boolean;
  reconnectDelayMs?: number;
  /** Handshake timeout (default 15 s). */
  openTimeoutMs?: number;
}

export const topics = {
  ticker: (symbol: string) => `ticker.${symbol}`,
  kline: (interval: KlineInterval, symbol: string) => `kline.${interval}.${symbol}`,
  orderbook: (symbol: string) => `orderbook.${symbol}`,
  account: () => 'account',
  margin: () => 'account.margin',
  balance: () => 'account.balance',
  position: () => 'account.position',
};

/** Validate a topic name against the documented patterns (unknown topics are allowed through `raw`). */
export function isDocumentedTopic(topic: string): boolean {
  if (/^ticker\.[A-Z0-9]+(\.[A-Z0-9]+)?$/.test(topic)) return true;
  if (/^orderbook\.[A-Z0-9]+(\.[A-Z0-9]+)?$/.test(topic)) return true;
  const k = /^kline\.([^.]+)\.[A-Z0-9]+(\.[A-Z0-9]+)?$/.exec(topic);
  if (k) return (KLINE_INTERVALS as readonly string[]).includes(k[1]);
  return ['account', 'account.margin', 'account.balance', 'account.position'].includes(topic);
}

/**
 * Fold a stream row into the previous one: fields that are absent, null or '' in `next` keep their previous
 * value. Ticker UPDATE frames carry only the changed fields, and overwriting with blanks corrupts prices
 * (production observation). Returns a new object; `prev` may be undefined for the first (SNAPSHOT) row.
 */
export function mergeStreamRow<T extends Record<string, unknown>>(prev: T | undefined, next: Partial<T>): T {
  const out: Record<string, unknown> = { ...(prev ?? {}) };
  for (const [k, v] of Object.entries(next)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out as T;
}

export class FlipsterStream extends EventEmitter {
  private ws: WebSocket | null = null;
  private readonly active = new Set<string>();
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private staleTimer: NodeJS.Timeout | null = null;
  private lastFrameAt = 0;
  private closedByUser = false;
  private attempts = 0;
  private readonly opts: Required<FlipsterStreamOptions>;

  constructor(
    private readonly creds: FlipsterCredentials,
    opts: FlipsterStreamOptions = {},
  ) {
    super();
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    this.opts = {
      url: opts.url ?? FLIPSTER_WS_URL,
      expiresOffsetSec: opts.expiresOffsetSec ?? DEFAULT_EXPIRES_OFFSET_SEC,
      pingIntervalMs: opts.pingIntervalMs ?? 20_000,
      pongTimeoutMs: opts.pongTimeoutMs ?? 10_000,
      staleTimeoutMs: opts.staleTimeoutMs ?? 0,
      reconnect: opts.reconnect ?? false,
      reconnectDelayMs: opts.reconnectDelayMs ?? 3_000,
      openTimeoutMs: opts.openTimeoutMs ?? 15_000,
    };
  }

  /** Handshake headers (fresh `api-expires` each time). */
  authHeaders(nowMs = Date.now()): Record<string, string> {
    const { apiKey, secretKey } = this.creds;
    if (!apiKey || !secretKey) {
      throw new ActionableError(
        'flipster: the WebSocket handshake requires apiKey and secretKey (public topics too)',
        '2oolkit config set flipster apiKey  /  2oolkit config set flipster secretKey',
      );
    }
    return flipsterAuthHeaders(apiKey, secretKey, 'GET', FLIPSTER_WS_PATH, '', {
      nowMs,
      expiresOffsetSec: this.opts.expiresOffsetSec,
    });
  }

  /** Open the connection; resolves on 'open', rejects on handshake failure (e.g. HTTP 401). */
  connect(): Promise<void> {
    this.closedByUser = false;
    const headers = this.authHeaders();
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.opts.url, { headers, handshakeTimeout: this.opts.openTimeoutMs });
      this.ws = ws;
      let opened = false;

      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString()));
        res.on('end', () => {
          const err = new Error(`WebSocket handshake failed: HTTP ${res.statusCode} ${body}`.trim());
          if (!opened) reject(err);
          else if (this.listenerCount('error') > 0) this.emit('error', err);
          ws.terminate();
        });
      });
      ws.on('open', () => {
        opened = true;
        this.attempts = 0;
        this.startHeartbeat();
        if (this.active.size > 0) this.send('subscribe', [...this.active]);
        this.emit('open');
        resolve();
      });
      ws.on('pong', () => {
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
      });
      ws.on('message', guarded((data: WebSocket.RawData) => {
        this.lastFrameAt = Date.now();
        const text = data.toString();
        let msg: unknown;
        try {
          msg = JSON.parse(text);
        } catch {
          msg = text;
        }
        this.emit('message', msg);
      }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      ws.on('error', (err: Error) => {
        if (!opened) reject(err);
        else if (this.listenerCount('error') > 0) this.emit('error', err);
      });
      ws.on('close', (code: number, reason: Buffer) => {
        this.stopHeartbeat();
        this.emit('close', code, reason.toString());
        if (opened && !this.closedByUser && this.opts.reconnect) this.scheduleReconnect();
      });
    });
  }

  subscribe(topicList: string[]): void {
    for (const t of topicList) this.active.add(t);
    if (this.ws?.readyState === WebSocket.OPEN) this.send('subscribe', topicList);
  }

  unsubscribe(topicList: string[]): void {
    for (const t of topicList) this.active.delete(t);
    if (this.ws?.readyState === WebSocket.OPEN) this.send('unsubscribe', topicList);
  }

  get subscriptions(): string[] {
    return [...this.active];
  }

  close(): void {
    this.closedByUser = true;
    dropFurtherFrames(this.ws);
    this.stopHeartbeat();
    this.ws?.close();
  }

  private send(op: 'subscribe' | 'unsubscribe', args: string[]): void {
    this.ws?.send(JSON.stringify({ op, args }));
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastFrameAt = Date.now();
    const stale = this.opts.staleTimeoutMs;
    if (stale > 0) {
      this.staleTimer = setInterval(() => {
        if (Date.now() - this.lastFrameAt > stale) this.ws?.terminate();
      }, Math.min(5_000, Math.max(10, Math.floor(stale / 2))));
    }
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.ping();
      } catch {
        ws.terminate();
        return;
      }
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => ws.terminate(), this.opts.pongTimeoutMs);
    }, this.opts.pingIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    if (this.staleTimer) clearInterval(this.staleTimer);
    this.pingTimer = null;
    this.pongTimer = null;
    this.staleTimer = null;
  }

  private scheduleReconnect(): void {
    this.attempts += 1;
    const attempt = this.attempts;
    setTimeout(() => {
      if (this.closedByUser) return;
      this.emit('reconnect', attempt);
      this.connect().catch((err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
        if (!this.closedByUser) this.scheduleReconnect();
      });
    }, this.opts.reconnectDelayMs);
  }
}

export type { StreamMessage };
