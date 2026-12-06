import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { ExchangeError } from '../../core/errors';
import { STREAM_MAX_TOPICS, STREAM_PING_INTERVAL_MS, STREAM_TYPES, TOSS_WS_URL, type TossStreamType } from './constants';
import type {
  TossStreamAck,
  TossStreamDeclaration,
  TossStreamErrorFrame,
  TossStreamFrame,
  TossStreamMessage,
  TossStreamSubscription,
} from './types';
import { isKrSymbol } from './util';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Toss realtime WebSocket (AsyncAPI: https://openapi.tossinvest.com/openapi-docs/latest/asyncapi.json).
 *
 * - One endpoint (`wss://openapi-ws.tossinvest.com/ws/v1`), `Authorization: Bearer <token>` on the handshake.
 * - Declarative subscriptions: the client sends ONE JSON array that is the whole subscription set (full replace,
 *   `[]` = none). The server answers each declaration with a `subscriptions` ack, then pushes `message` frames.
 * - Keepalive: the server closes after 180s without client frames → a text `PING` every 60s (`{"type":"pong"}` back).
 * - A declaration refused with `rate-limit-exceeded` (5 declarations/s) is re-sent once after ~1s, as the AsyncAPI
 *   connection channel prescribes ("약 1초 대기 후 재선언"); the previous subscription set stays active meanwhile.
 * - `auth-revoked` (token expired/re-issued) and `server-shutdown` error frames precede a server close; on any drop the
 *   stream reconnects with exponential backoff (1s → 2s → 4s … + jitter), refreshing the token after auth-revoked,
 *   and re-sends the last declaration. Market data is lossy; personal order events are lossless only within one
 *   connection, so resync via REST after a reconnect.
 *
 * Events: `open` · `ack` (TossStreamAck) · `message` (TossStreamMessage) · `serverError` (TossStreamErrorFrame) ·
 * `pong` · `reconnecting` ({attempt, delayMs}) · `close` ({code, reason, willReconnect}) · `error` (Error).
 */

export interface TossStreamTokenSource {
  getToken(): Promise<string>;
  refresh(rejected?: string): Promise<string>;
}

/** The subset of the `ws` WebSocket the stream uses (injectable for tests). */
export interface TossWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}
export type TossWebSocketFactory = (url: string, headers: Record<string, string>) => TossWebSocketLike;

export interface TossStreamOptions {
  tokens: TossStreamTokenSource;
  url?: string;
  /** Text PING interval (default 60s; must stay below the server's 180s idle timeout). */
  pingIntervalMs?: number;
  /** Reconnect after unexpected drops (default true). */
  reconnect?: boolean;
  reconnectBaseMs?: number;
  maxReconnectDelayMs?: number;
  /** Give up after this many consecutive failed reconnects (default: never). */
  maxReconnectAttempts?: number;
  /** Re-send the latest declaration this long after a `rate-limit-exceeded` error frame (default 1000; 0 = off). */
  redeclareDelayMs?: number;
  /** WebSocket factory override (tests). */
  createWebSocket?: TossWebSocketFactory;
}

const OPEN = 1;
/**
 * Server error codes after which the connection stays usable but the declaration was refused as a whole and will be
 * refused again unchanged. (`rate-limit-exceeded` is also a whole-declaration refusal, but TossStream re-sends it.)
 */
export const STREAM_DECLARATION_ERRORS: ReadonlySet<string> = new Set([
  'wrong-format',
  'no-type',
  'invalid-type',
  'no-codes',
  'too-many-topics',
  'too-many',
]);

export class TossStream extends EventEmitter {
  readonly url: string;
  private readonly tokens: TossStreamTokenSource;
  private readonly createWebSocket: TossWebSocketFactory;
  private readonly pingIntervalMs: number;
  private readonly reconnectEnabled: boolean;
  private readonly reconnectBaseMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly redeclareDelayMs: number;

  private ws?: TossWebSocketLike;
  private redeclareTimer?: NodeJS.Timeout;
  private declaration?: TossStreamDeclaration;
  private pingTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private token?: string;
  private refreshToken = false;
  private closedByUser = false;
  private attempts = 0;

  constructor(opts: TossStreamOptions) {
    super();
    hideFromInspection(this, 'tokens', 'token'); // not listed by console.log / JSON.stringify
    this.url = opts.url ?? TOSS_WS_URL;
    this.tokens = opts.tokens;
    this.pingIntervalMs = opts.pingIntervalMs ?? STREAM_PING_INTERVAL_MS;
    this.reconnectEnabled = opts.reconnect ?? true;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 1000;
    this.maxReconnectDelayMs = opts.maxReconnectDelayMs ?? 30_000;
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? Infinity;
    this.redeclareDelayMs = opts.redeclareDelayMs ?? 1000;
    this.createWebSocket = opts.createWebSocket ?? ((url, headers) => new WebSocket(url, { headers }));
  }

  get connected(): boolean {
    return this.ws?.readyState === OPEN;
  }

  /**
   * Open the connection (resolves on the first `open`). A 401 handshake is retried once with a refreshed token;
   * other handshake failures (403 = IP not allowed, 503) reject.
   */
  async connect(): Promise<void> {
    this.closedByUser = false;
    try {
      await this.open();
    } catch (err) {
      if (this.closedByUser || handshakeStatus(err) !== 401) throw err;
      this.refreshToken = true;
      await this.open();
    }
  }

  /** Declare the complete subscription set (replaces the previous one). Sent now if open, else on connect. */
  subscribe(subscriptions: TossStreamSubscription[], opts: { id?: string } = {}): void {
    this.declare(buildDeclaration(subscriptions, opts.id));
  }

  /** Send a raw declaration array (already in wire format). */
  declare(declaration: TossStreamDeclaration): void {
    this.declaration = declaration;
    this.clearRedeclare();
    if (this.connected) this.ws!.send(JSON.stringify(declaration));
  }

  /** Drop every subscription but keep the connection. */
  unsubscribeAll(): void {
    this.declare([]);
  }

  ping(): void {
    if (this.connected) this.ws!.send('PING');
  }

  /** Close for good (no reconnect). */
  close(): void {
    this.closedByUser = true;
    this.stopPing();
    this.clearRedeclare();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    dropFurtherFrames(ws);
    try {
      ws?.close(1000, 'client close');
    } catch {
      /* already closed */
    }
  }

  private async open(): Promise<void> {
    const token = this.refreshToken ? await this.tokens.refresh(this.token) : await this.tokens.getToken();
    this.refreshToken = false;
    this.token = token;
    if (this.closedByUser) return;

    await new Promise<void>((resolve, reject) => {
      const ws = this.createWebSocket(this.url, { Authorization: `Bearer ${token}` });
      this.ws = ws;
      let opened = false;
      let failure: Error | undefined;

      ws.on('open', () => {
        opened = true;
        this.attempts = 0;
        this.startPing();
        if (this.declaration) ws.send(JSON.stringify(this.declaration));
        this.emit('open');
        resolve();
      });
      ws.on('message', guarded((data: unknown) => this.handle(String(data)), (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      ws.on('error', (err: Error) => {
        failure = err;
        if (opened) this.emitError(err);
      });
      ws.on('close', (code: number, reason: unknown) => {
        if (this.ws === ws) this.ws = undefined;
        this.stopPing();
        const willReconnect = opened && !this.closedByUser && this.reconnectEnabled;
        this.emit('close', { code, reason: String(reason ?? ''), willReconnect });
        if (!opened) {
          reject(failure ?? new ExchangeError('toss', 'stream-closed', `WebSocket closed before open (code ${code})`));
          return;
        }
        if (willReconnect) this.scheduleReconnect();
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer) return;
    if (this.attempts >= this.maxReconnectAttempts) {
      this.emitError(new ExchangeError('toss', 'stream-reconnect-failed', `gave up after ${this.attempts} reconnect attempts`));
      return;
    }
    const delayMs = Math.min(
      this.reconnectBaseMs * 2 ** this.attempts + Math.floor(Math.random() * (this.reconnectBaseMs / 2)),
      this.maxReconnectDelayMs,
    );
    this.attempts++;
    this.emit('reconnecting', { attempt: this.attempts, delayMs });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.open().catch((err) => {
        if (this.closedByUser) return;
        const status = handshakeStatus(err);
        if (status === 401) this.refreshToken = true;
        if (status === 403) {
          this.emitError(err);
          return; // IP not allowed: retrying cannot help
        }
        this.emitError(err);
        this.scheduleReconnect();
      });
    }, delayMs);
  }

  private handle(text: string): void {
    let frame: TossStreamFrame;
    try {
      frame = parseFrame(text);
    } catch (err) {
      this.emitError(err as Error);
      return;
    }
    switch (frame.type) {
      case 'subscriptions':
        this.emit('ack', frame as TossStreamAck);
        break;
      case 'message':
        this.emit('message', frame as TossStreamMessage);
        break;
      case 'error': {
        const e = frame as TossStreamErrorFrame;
        if (e.error?.code === 'auth-revoked') this.refreshToken = true;
        if (e.error?.code === 'rate-limit-exceeded') this.scheduleRedeclare();
        this.emit('serverError', e);
        break;
      }
      case 'pong':
        this.emit('pong');
        break;
      default:
        this.emit('frame', frame);
    }
  }

  /** One pending re-send of the latest declaration (a newer declare() supersedes it). */
  private scheduleRedeclare(): void {
    if (this.redeclareDelayMs <= 0 || this.redeclareTimer || !this.declaration) return;
    this.redeclareTimer = setTimeout(() => {
      this.redeclareTimer = undefined;
      if (this.connected && this.declaration) this.ws!.send(JSON.stringify(this.declaration));
    }, this.redeclareDelayMs);
    this.redeclareTimer.unref?.();
  }

  private clearRedeclare(): void {
    if (this.redeclareTimer) clearTimeout(this.redeclareTimer);
    this.redeclareTimer = undefined;
  }

  private startPing(): void {
    this.stopPing();
    if (this.pingIntervalMs <= 0) return;
    this.pingTimer = setInterval(() => this.ping(), this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private emitError(err: Error): void {
    if (this.listenerCount('error') > 0) this.emit('error', err);
  }
}

/** Build the wire declaration (validates types, non-empty codes and the 100-topic limit). */
export function buildDeclaration(subscriptions: TossStreamSubscription[], id?: string): TossStreamDeclaration {
  let topics = 0;
  for (const s of subscriptions) {
    if (!(STREAM_TYPES as readonly string[]).includes(s.type)) {
      throw new ExchangeError('toss', 'invalid-type', `unknown stream type "${s.type}" (${STREAM_TYPES.join(', ')})`);
    }
    if (!Array.isArray(s.codes) || s.codes.length === 0 || s.codes.some((c) => typeof c !== 'string' || c === '')) {
      throw new ExchangeError('toss', 'no-codes', `stream type ${s.type} needs a non-empty list of string codes`);
    }
    topics += s.codes.length;
  }
  if (topics > STREAM_MAX_TOPICS) {
    throw new ExchangeError('toss', 'too-many-topics', `${topics} topics requested; the limit is ${STREAM_MAX_TOPICS} per connection`);
  }
  const subs = subscriptions.map((s) => ({ type: s.type, codes: [...s.codes] }));
  return id ? [{ id }, ...subs] : subs;
}

/** Group symbols into `trade:kr` / `trade:us` (or orderbook) subscriptions by symbol shape, or force one market. */
export function marketSubscriptions(
  channel: 'trade' | 'orderbook',
  symbols: string[],
  market?: 'kr' | 'us',
): TossStreamSubscription[] {
  const byType = new Map<TossStreamType, string[]>();
  for (const s of symbols) {
    const type = `${channel}:${market ?? (isKrSymbol(s) ? 'kr' : 'us')}` as TossStreamType;
    byType.set(type, [...(byType.get(type) ?? []), s]);
  }
  return [...byType.entries()].map(([type, codes]) => ({ type, codes }));
}

export function parseFrame(text: string): TossStreamFrame {
  const parsed = JSON.parse(text) as TossStreamFrame;
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
    throw new ExchangeError('toss', 'stream-bad-frame', `unexpected frame: ${text.slice(0, 200)}`);
  }
  return parsed;
}

/** HTTP status of a failed handshake (`ws` reports "Unexpected server response: 401"). */
export function handshakeStatus(err: unknown): number | undefined {
  const m = /Unexpected server response: (\d{3})/.exec((err as Error)?.message ?? '');
  return m ? Number(m[1]) : undefined;
}
