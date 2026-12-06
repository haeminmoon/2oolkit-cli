import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { QFEX_ENDPOINTS, type QfexCandleResolution, type QfexMdsChannel } from './constants';
import { QfexDisconnectedError, QfexTimeoutError } from './errors';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';

/**
 * Public market-data WebSocket (wss://mds.qfex.com). No authentication.
 * Docs: https://docs.qfex.com/websocket/mds · AsyncAPI https://docs.qfex.com/websocket/mds.yaml
 *
 *   {"type":"subscribe","channels":["bbo"],"symbols":["AAPL-USD"]}              ("*" = every symbol)
 *   {"type":"subscribe","channels":["candle"],"symbols":["AAPL-USD"],"intervals":["1MIN"]}
 *   {"type":"subscribe","channels":["level2"],"symbols":["AAPL-USD"],"sig_figs":[1]}
 *
 * Messages are flat objects with `type` = channel name (level2, bbo, trade, candle, mark_price, funding, open_interest,
 * minmax_price, underlier, market_stats), `subscribed` acknowledgements, and `{"error_code","message"}` on bad requests.
 * level2/bbo are pulsed every 500 ms; market_stats every 1 s (10 s for "*").
 *
 * Events: 'message' (every data message), one event per message type (e.g. 'bbo'), 'subscribed', 'errorFrame',
 * 'open', 'disconnect' (code, reason), 'reconnecting' ({attempt, delayMs}).
 */
export interface QfexMarketStreamOptions {
  url?: string;
  /** Reconnect and re-subscribe after unexpected closes. Default true. */
  autoReconnect?: boolean;
  connectTimeoutMs?: number;
  /** Force a reconnect after this long without any frame. 0 disables. Default 30 s. */
  staleTimeoutMs?: number;
}

export interface QfexMdsSubscription {
  channels: QfexMdsChannel[];
  /** Symbols or ["*"]. May be omitted for market_stats alone (= all symbols). */
  symbols?: string[];
  /** Required for `candle`. */
  intervals?: QfexCandleResolution[];
  /** level2 aggregation: 0 (none), 1 or 2. */
  sigFigs?: number[];
}

const RESERVED_EVENTS = new Set(['error', 'message', 'open', 'disconnect', 'reconnecting', 'errorFrame', 'newListener', 'removeListener']);

/** Build the subscribe/unsubscribe message (exported for tests). */
export function buildMdsMessage(type: 'subscribe' | 'unsubscribe', sub: QfexMdsSubscription): Record<string, unknown> {
  const msg: Record<string, unknown> = { type, channels: sub.channels };
  if (sub.symbols && sub.symbols.length > 0) msg.symbols = sub.symbols;
  else if (!(sub.channels.length === 1 && sub.channels[0] === 'market_stats')) msg.symbols = ['*'];
  if (sub.intervals && sub.intervals.length > 0) msg.intervals = sub.intervals;
  if (sub.sigFigs && sub.sigFigs.length > 0) msg.sig_figs = sub.sigFigs;
  return msg;
}

export class QfexMarketStream extends EventEmitter {
  private ws?: WebSocket;
  private stopped = true;
  private attempt = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private lastSeenAt = 0;
  private readonly subs = new Map<string, QfexMdsSubscription>();
  private readonly opts: Required<Omit<QfexMarketStreamOptions, 'url'>> & { url: string };

  constructor(opts: QfexMarketStreamOptions = {}) {
    super();
    this.opts = {
      url: opts.url ?? QFEX_ENDPOINTS.prod.mds,
      autoReconnect: opts.autoReconnect ?? true,
      connectTimeoutMs: opts.connectTimeoutMs ?? 15_000,
      staleTimeoutMs: opts.staleTimeoutMs ?? 30_000,
    };
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Open the socket; resolves once connected. Recorded subscriptions are (re)sent on every open. */
  connect(): Promise<void> {
    if (this.isOpen()) return Promise.resolve();
    this.stopped = false;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        this.stopped = true;
        this.ws?.terminate();
        reject(new QfexTimeoutError(`QFEX market-data socket not open within ${this.opts.connectTimeoutMs}ms`));
      }, this.opts.connectTimeoutMs);
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onFail = (code: number, reason: string) => {
        cleanup();
        this.stopped = true; // a failed first connect must not leave a reconnect loop running
        reject(new QfexDisconnectedError(`QFEX market-data connection failed (${code}${reason ? ` ${reason}` : ''})`));
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.off('open', onOpen);
        this.off('disconnect', onFail);
      };
      this.once('open', onOpen);
      this.once('disconnect', onFail);
      this.open();
    });
  }

  /** Subscribe (kept and re-sent after reconnects). Sends immediately when open. */
  subscribe(sub: QfexMdsSubscription): void {
    this.subs.set(JSON.stringify(sub), sub);
    if (this.isOpen()) this.ws!.send(JSON.stringify(buildMdsMessage('subscribe', sub)));
  }

  unsubscribe(sub: QfexMdsSubscription): void {
    this.subs.delete(JSON.stringify(sub));
    if (this.isOpen()) this.ws!.send(JSON.stringify(buildMdsMessage('unsubscribe', sub)));
  }

  /** Close without reconnecting. */
  async close(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    const ws = this.ws;
    if (!ws) return;
    dropFurtherFrames(ws);
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          /* gone */
        }
        resolve();
      }, 1500);
      ws.once('close', () => {
        clearTimeout(force);
        resolve();
      });
      try {
        if (ws.readyState === WebSocket.CLOSED) {
          clearTimeout(force);
          resolve();
        } else ws.close(1000, 'client closing');
      } catch {
        ws.terminate();
      }
    });
  }

  private open(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.opts.url, { handshakeTimeout: this.opts.connectTimeoutMs });
    this.ws = ws;
    this.lastSeenAt = Date.now();
    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastSeenAt = Date.now();
      for (const sub of this.subs.values()) ws.send(JSON.stringify(buildMdsMessage('subscribe', sub)));
      this.startWatchdog(ws);
      this.emit('open');
    });
    ws.on('message', guarded((data) => {
      if (this.ws !== ws) return;
      this.lastSeenAt = Date.now();
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      for (const m of Array.isArray(msg) ? msg : [msg]) this.dispatch(m);
    }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
    ws.on('ping', () => {
      this.lastSeenAt = Date.now();
    });
    ws.on('error', () => {
      /* surfaced through 'close' */
    });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.watchdog) clearInterval(this.watchdog);
      this.emit('disconnect', code, reason.toString());
      if (!this.stopped && this.opts.autoReconnect) {
        const delayMs = Math.min(1000 * 2 ** this.attempt, 30_000) + Math.floor(Math.random() * 500);
        this.attempt++;
        this.emit('reconnecting', { attempt: this.attempt, delayMs });
        this.reconnectTimer = setTimeout(() => this.open(), delayMs);
      }
    });
  }

  private startWatchdog(ws: WebSocket): void {
    if (this.watchdog) clearInterval(this.watchdog);
    const stale = this.opts.staleTimeoutMs;
    if (!stale) return;
    this.watchdog = setInterval(() => {
      if (this.ws === ws && Date.now() - this.lastSeenAt > stale) ws.terminate();
    }, Math.min(5000, stale));
    this.watchdog.unref?.();
  }

  private dispatch(m: any): void {
    if (!m || typeof m !== 'object') return;
    if (typeof m.error_code === 'string' || m.err) {
      this.emit('errorFrame', m.err ?? m);
      return;
    }
    if (m.type === 'subscribed' || m.type === 'unsubscribed') {
      this.emit(m.type, m);
      return;
    }
    this.emit('message', m);
    if (typeof m.type === 'string' && !RESERVED_EVENTS.has(m.type)) this.emit(m.type, m);
  }
}
