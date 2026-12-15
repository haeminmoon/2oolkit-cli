import { EventEmitter } from 'events';
import Decimal from 'decimal.js';
import WebSocket from 'ws';
import { isQfexRejectedStatus, QFEX_ENDPOINTS, type QfexTradeChannel } from './constants';
import { QfexAuthError, QfexDisconnectedError, QfexTimeoutError, QfexValidationError, QfexWsApiError } from './errors';
import {
  buildAddOrderParams,
  buildCancelOrderParams,
  buildLeverageParams,
  buildModifyOrderParams,
  buildModifyStopOrderParams,
  buildStopOrderParams,
  buildTwapParams,
  newClientId,
  summarizeFills,
  type FillSummary,
  type WireParams,
} from './orders';
import { qfexWsAuthMessage } from './signing';
import type {
  Decimalish,
  QfexAddOrderParams,
  QfexBalance,
  QfexCancelOrderParams,
  QfexFill,
  QfexLeverageLevel,
  QfexModifyOrderParams,
  QfexModifyStopOrderParams,
  QfexOrderResponse,
  QfexPosition,
  QfexStopOrderParams,
  QfexTwapParams,
  QfexTwapResponse,
  QfexWsError,
} from './types';
import { stringifyWire } from './wire';
import { namedCode } from '../../core/codes';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Authenticated trade WebSocket (wss://trade.qfex.com) — the only way to place, modify and cancel orders on QFEX.
 * Docs: https://docs.qfex.com/websocket/main · AsyncAPI https://docs.qfex.com/websocket/trade.yaml
 *
 * Lifecycle: connect (`?api_key=`) → `auth` (HMAC, within 1 min) → subscribe channels → optional cancel_on_disconnect → ready.
 *
 * Responses carry no request id, so each request registers a matcher:
 *   add_order / close_position → order_response by client_order_id (we always send one)
 *   cancel_order               → order_response CANCELLED/rejection by id (or ack / twap_response for TWAP ids)
 *   modify_order               → MODIFIED (a successful modify issues a new order_id) or a rejection on the old id
 *   stop orders                → ack / order_response / stop_order_response by stop_order_id
 *   add_twap                   → twap_response by client_twap_id
 *   queries (get_*)            → their *_response key, serialized per key (FIFO) with late-reply ("orphan") protection
 *   error frames               → matched through `incoming_message` (object, or the raw text on InvalidJSONFormat)
 *
 * Production observation: auth answers `{"authenticated":true|false}` (docs show
 * `{"type":"auth","result":"success"}` — both accepted); a bad account_id answers false and keeps the socket open;
 * get_order answers `get_order_response` with a single order; LIMIT/MARKET replies are ~500 ms late (speed bump);
 * a crossing ALO is ACKed then CANCELLED ~1 ms later.
 *
 * Events: 'order' (QfexOrderResponse), 'fill' (QfexFill), 'position', 'balance', 'twap', 'stopOrder',
 * 'errorFrame' (unmatched error frames), 'message' (every parsed frame), 'ready', 'disconnect' (code, reason),
 * 'reconnecting' ({attempt, delayMs}), 'authRejected' (Error).
 */
export interface QfexTradeSessionOptions {
  apiKey: string;
  secretKey: string;
  /** Default wss://trade.qfex.com */
  url?: string;
  /** Subaccount UUID (auth `account_id`). Omit for the primary account. */
  accountId?: string;
  /** Builder code UUID (auth `builder_code`), attributes every order on the connection. Left out, null or a word that means none (`namedCode`) → none. */
  builderCode?: string | null;
  /** Channels subscribed after auth and re-subscribed after reconnects. Default none. */
  channels?: QfexTradeChannel[];
  /**
   * Arm cancel-on-disconnect after auth (and after every reconnect). When armed, the engine cancels EVERY open order of
   * the account if this connection drops. Default false — never enable it for one-shot sessions.
   */
  cancelOnDisconnect?: boolean;
  /** Reconnect with backoff after an unexpected close (only after the first successful connect). Default false. */
  autoReconnect?: boolean;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Force a reconnect when no frame (incl. server pings, ~10 s apart) arrives for this long. 0 disables. Default 45 s. */
  staleTimeoutMs?: number;
}

export interface QfexWaitOptions {
  /** Timeout for the first reply (default: requestTimeoutMs). */
  timeoutMs?: number;
  /** How long to wait for a terminal status after the first reply (default: timeoutMs). Short values suit GTC orders. */
  terminalWaitMs?: number;
  /** Extra wait for fills that trail the terminal status (default 1500 ms). */
  fillGraceMs?: number;
}

export interface PlaceOrderResult {
  /** false = rejected (engine status or pre-validation error frame). Accepted ≠ filled. */
  accepted: boolean;
  clientOrderId: string;
  status?: string;
  rejectReason?: string;
  /** First order_response (ACK or rejection). */
  order?: QfexOrderResponse;
  error?: QfexWsError;
}

export interface OrderOutcome extends PlaceOrderResult {
  /** A terminal status arrived (false → timed out or disconnected: reconcile via open orders / positions). */
  finalized: boolean;
  final?: QfexOrderResponse;
  updates: QfexOrderResponse[];
  fills: QfexFill[];
  summary: FillSummary;
  /** Fills received account for the filled quantity the terminal status claims. */
  fillsComplete: boolean;
}

export type TradeFrameKind =
  | 'auth'
  | 'subscribed'
  | 'unsubscribed'
  | 'order'
  | 'fill'
  | 'position'
  | 'balance'
  | 'twap'
  | 'stop_order'
  | 'get_order'
  | 'all_orders'
  | 'user_trades'
  | 'user_leverage'
  | 'available_leverage'
  | 'ack'
  | 'error'
  | 'unknown';

export interface TradeFrame {
  kind: TradeFrameKind;
  /** The unwrapped payload (e.g. the object under `order_response`). For 'error': QfexWsError; for 'ack': the ack object. */
  data: any;
  /** Parsed `incoming_message` for 'error' and 'ack' frames. */
  incoming?: { type?: string; params?: Record<string, any> } | null;
  raw: any;
}

/** Classify one trade-WebSocket message (exported for tests and raw tooling). */
export function classifyTradeFrame(msg: any): TradeFrame {
  if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
    if ('authenticated' in msg) return { kind: 'auth', data: { ok: msg.authenticated === true }, raw: msg };
    if (msg.type === 'auth') return { kind: 'auth', data: { ok: msg.result === 'success' }, raw: msg };
    if (msg.err && typeof msg.err === 'object') return errorFrame(msg.err, msg);
    if ((msg.type === 'Err' || msg.type === 'error' || msg.type === 'err') && msg.error_code) return errorFrame(msg, msg);
    if (typeof msg.error_code === 'string') return errorFrame(msg, msg);
    if (typeof msg.subscribed === 'string') return { kind: 'subscribed', data: msg.subscribed, raw: msg };
    if (typeof msg.unsubscribed === 'string') return { kind: 'unsubscribed', data: msg.unsubscribed, raw: msg };
    const keyed: [string, TradeFrameKind][] = [
      ['order_response', 'order'],
      ['fill_response', 'fill'],
      ['position_response', 'position'],
      ['balance_response', 'balance'],
      ['twap_response', 'twap'],
      ['stop_order_response', 'stop_order'],
      ['get_order_response', 'get_order'],
      ['all_orders_response', 'all_orders'],
      ['user_trades_response', 'user_trades'],
      ['user_trades', 'user_trades'],
      ['user_leverage_response', 'user_leverage'],
      ['available_leverage_levels_response', 'available_leverage'],
    ];
    for (const [key, kind] of keyed) if (key in msg) return { kind, data: msg[key], raw: msg };
    if (msg.ack !== undefined) {
      const ack = msg.ack;
      return { kind: 'ack', data: ack, incoming: parseIncoming(ack && typeof ack === 'object' ? ack.incoming_message : undefined), raw: msg };
    }
    if ('ack_response' in msg) return { kind: 'ack', data: msg, incoming: null, raw: msg };
  }
  return { kind: 'unknown', data: msg, raw: msg };
}

function errorFrame(err: any, raw: any): TradeFrame {
  const data: QfexWsError = {
    error_code: String(err.error_code ?? 'Unknown'),
    message: err.message ?? null,
    incoming_message: err.incoming_message ?? null,
  };
  return { kind: 'error', data, incoming: parseIncoming(err.incoming_message), raw };
}

/** `incoming_message` is the echoed request object, or its raw text when it failed schema validation. */
export function parseIncoming(incoming: unknown): { type?: string; params?: Record<string, any> } | null {
  if (!incoming) return null;
  if (typeof incoming === 'string') {
    try {
      const parsed = JSON.parse(incoming);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof incoming === 'object' ? (incoming as { type?: string; params?: Record<string, any> }) : null;
}

/** Terminal for an order's lifecycle (no further updates expected). */
export function isTerminalOrderStatus(o: Pick<QfexOrderResponse, 'status' | 'quantity_remaining'>): boolean {
  if (isQfexRejectedStatus(o.status)) return true;
  if (['IOC_CANCELLED', 'IOC_PARTIALLY_FILLED', 'CANCELLED', 'CANCELLED_STP', 'EXPIRED'].includes(o.status)) return true;
  return o.status === 'FILLED' && Number(o.quantity_remaining) === 0;
}

type Outcome = { value: unknown } | { error: Error } | undefined;

interface PendingRequest {
  label: string;
  match: (frame: TradeFrame) => Outcome;
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  orphanKind?: TradeFrameKind;
}

const QUERY_KINDS = new Set<TradeFrameKind>(['get_order', 'all_orders', 'user_trades', 'user_leverage', 'available_leverage']);
const ORPHAN_WAIT_MS = 15_000;

/** Frame kinds `requestRaw` waits for, per request type. */
export const QFEX_RAW_EXPECT: Record<string, TradeFrameKind[]> = {
  add_order: ['order', 'stop_order'],
  cancel_order: ['order', 'ack', 'twap'],
  modify_order: ['order'],
  cancel_all_orders: ['ack'],
  close_position: ['order'],
  add_twap: ['twap'],
  cancel_stop_order: ['ack', 'order', 'stop_order'],
  modify_stop_order: ['ack', 'order', 'stop_order'],
  set_user_leverage: ['ack'],
  cancel_on_disconnect: ['ack'],
  get_order: ['get_order'],
  get_user_orders: ['all_orders'],
  get_user_trades: ['user_trades'],
  get_user_leverage: ['user_leverage'],
  get_available_leverage_levels: ['available_leverage'],
  subscribe: ['subscribed'],
  unsubscribe: ['unsubscribed'],
};

type State = 'idle' | 'connecting' | 'authenticating' | 'bootstrapping' | 'ready' | 'closed';

export class QfexTradeSession extends EventEmitter {
  private ws?: WebSocket;
  private state: State = 'idle';
  private stopped = false;
  private hasBeenReady = false;
  private attempt = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private lastSeenAt = 0;
  private lastSocketError?: Error;
  private connecting?: Promise<void>;
  private firstReady?: { resolve: () => void; reject: (e: Error) => void };
  private pending: PendingRequest[] = [];
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly orphans = new Map<TradeFrameKind, { count: number; until: number }>();
  private readonly inflightClientIds = new Set<string>();
  private readonly channels: Set<QfexTradeChannel>;
  private codArmed: boolean;
  private readonly opts: Required<Pick<QfexTradeSessionOptions, 'connectTimeoutMs' | 'requestTimeoutMs' | 'staleTimeoutMs' | 'autoReconnect'>> &
    QfexTradeSessionOptions;

  constructor(opts: QfexTradeSessionOptions) {
    super();
    hideFromInspection(this, 'opts'); // not listed by console.log / JSON.stringify
    if (!opts.apiKey || !opts.secretKey) throw new QfexValidationError('QFEX apiKey and secretKey are required for the trade WebSocket');
    this.opts = { connectTimeoutMs: 20_000, requestTimeoutMs: 15_000, staleTimeoutMs: 45_000, autoReconnect: false, ...opts };
    this.channels = new Set(opts.channels ?? []);
    this.codArmed = opts.cancelOnDisconnect === true;
  }

  get url(): string {
    return this.opts.url ?? QFEX_ENDPOINTS.prod.trade;
  }

  isReady(): boolean {
    return this.state === 'ready' && this.ws?.readyState === WebSocket.OPEN;
  }

  get subscribedChannels(): QfexTradeChannel[] {
    return [...this.channels];
  }

  // ─── Connection ─────────────────────────────────────────────────────

  /** Connect, authenticate, subscribe the configured channels and arm cancel-on-disconnect if requested. */
  connect(): Promise<void> {
    if (this.isReady()) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.stopped = false;
    this.connecting = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const fr = this.firstReady;
        this.firstReady = undefined;
        fr?.reject(new QfexTimeoutError(`QFEX trade session not ready within ${this.opts.connectTimeoutMs}ms`));
        this.stopped = true;
        this.teardownSocket();
      }, this.opts.connectTimeoutMs);
      this.firstReady = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.open();
    }).finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  /** Close cleanly (no reconnect). In-flight requests fail with QfexDisconnectedError. */
  async close(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const ws = this.ws;
    if (!ws) {
      this.state = 'closed';
      return;
    }
    dropFurtherFrames(ws);
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(force);
        resolve();
      };
      // ws waits up to 30 s for the server's close frame; do not keep the process alive for that.
      const force = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          /* already gone */
        }
        resolve();
      }, 1500);
      ws.once('close', done);
      try {
        if (ws.readyState === WebSocket.CLOSED) done();
        else ws.close(1000, 'client closing');
      } catch {
        ws.terminate();
      }
    });
    this.state = 'closed';
  }

  private open(): void {
    if (this.stopped) return;
    this.state = 'connecting';
    this.lastSocketError = undefined;
    const sep = this.url.includes('?') ? '&' : '?';
    const ws = new WebSocket(`${this.url}${sep}api_key=${encodeURIComponent(this.opts.apiKey)}`, { handshakeTimeout: this.opts.connectTimeoutMs });
    this.ws = ws;
    this.lastSeenAt = Date.now();

    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.lastSeenAt = Date.now();
      this.state = 'authenticating';
      const auth = qfexWsAuthMessage(this.opts.apiKey, this.opts.secretKey, {
        accountId: this.opts.accountId,
        builderCode: namedCode(this.opts.builderCode),
      });
      ws.send(JSON.stringify(auth));
      this.startWatchdog(ws);
    });
    ws.on('message', guarded((data) => {
      if (this.ws !== ws) return;
      this.lastSeenAt = Date.now();
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return; // non-JSON frame
      }
      this.dispatch(msg);
    }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
    ws.on('ping', () => {
      this.lastSeenAt = Date.now();
    });
    ws.on('pong', () => {
      this.lastSeenAt = Date.now();
    });
    ws.on('error', (err) => {
      this.lastSocketError = err;
    });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.onClosed(code, reason.toString());
    });
  }

  private teardownSocket(): void {
    const ws = this.ws;
    if (!ws) return;
    try {
      ws.terminate();
    } catch {
      /* already gone */
    }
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

  private onClosed(code: number, reason: string): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = undefined;
    const wasReady = this.state === 'ready';
    this.ws = undefined;
    this.state = this.stopped ? 'closed' : 'idle';
    this.failAllPending(
      new QfexDisconnectedError(
        this.stopped
          ? 'QFEX trade session closed by client'
          : `QFEX trade socket closed (${code}${reason ? ` ${reason}` : ''}) — outcome of in-flight requests is unknown; reconcile open orders/positions`,
      ),
    );
    if (this.firstReady) {
      const fr = this.firstReady;
      this.firstReady = undefined;
      const why = this.lastSocketError?.message ?? `socket closed (${code}${reason ? ` ${reason}` : ''})`;
      fr.reject(new QfexDisconnectedError(`QFEX trade connection failed: ${why}`));
    }
    if (wasReady || code !== 1000) this.emit('disconnect', code, reason);
    if (!this.stopped && this.opts.autoReconnect && this.hasBeenReady) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const delayMs = Math.min(1000 * 2 ** this.attempt, 30_000) + Math.floor(Math.random() * 500);
    this.attempt++;
    this.emit('reconnecting', { attempt: this.attempt, delayMs });
    this.reconnectTimer = setTimeout(() => this.open(), delayMs);
  }

  private onAuth(ok: boolean): void {
    if (this.state !== 'authenticating') return;
    if (!ok) {
      const err = new QfexAuthError('trade WebSocket authentication rejected — check API key/secret, the key account scope and account_id');
      const fr = this.firstReady;
      this.firstReady = undefined;
      this.stopped = true; // credentials will not fix themselves; do not reconnect-loop
      fr?.reject(err);
      if (this.listenerCount('authRejected') > 0) this.emit('authRejected', err);
      this.teardownSocket();
      return;
    }
    this.state = 'bootstrapping';
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    const ws = this.ws;
    try {
      const channels = [...this.channels];
      if (channels.length > 0) await this.sendSubscribe('subscribe', channels);
      if (this.codArmed) await this.sendCancelOnDisconnect(true);
      if (this.ws !== ws) return;
      this.state = 'ready';
      this.hasBeenReady = true;
      this.attempt = 0;
      const fr = this.firstReady;
      this.firstReady = undefined;
      fr?.resolve();
      this.emit('ready');
    } catch (err) {
      if (this.ws !== ws) return;
      const fr = this.firstReady;
      if (fr) {
        this.firstReady = undefined;
        this.stopped = true;
        fr.reject(err as Error);
      }
      this.teardownSocket();
    }
  }

  // ─── Dispatch ───────────────────────────────────────────────────────

  private dispatch(msg: any): void {
    this.emit('message', msg);
    const frame = classifyTradeFrame(msg);
    if (frame.kind === 'auth') {
      this.onAuth(frame.data.ok);
      return;
    }
    if (QUERY_KINDS.has(frame.kind) && this.consumeOrphan(frame.kind)) return;

    const consumed = this.matchPending(frame);
    // Listeners (this class's own order tracking among them) read fields of what they are given.
    if (frame.kind !== 'error' && !isObject(frame.data)) return;
    switch (frame.kind) {
      case 'order':
        this.emit('order', frame.data as QfexOrderResponse);
        break;
      case 'fill':
        this.emit('fill', frame.data as QfexFill);
        break;
      case 'position':
        this.emit('position', frame.data as QfexPosition);
        break;
      case 'balance':
        this.emit('balance', frame.data as QfexBalance);
        break;
      case 'twap':
        this.emit('twap', frame.data as QfexTwapResponse);
        break;
      case 'stop_order':
        this.emit('stopOrder', frame.data);
        break;
      case 'error':
        if (!consumed) this.emit('errorFrame', frame.data as QfexWsError);
        break;
      default:
        break;
    }
  }

  private matchPending(frame: TradeFrame): boolean {
    for (const p of this.pending) {
      let out: Outcome;
      try {
        out = p.match(frame);
      } catch (err) {
        out = { error: err as Error };
      }
      if (out) {
        this.settle(p, out);
        return true;
      }
    }
    // An error frame that cannot be correlated (no incoming_message, e.g. some RateLimited frames) belongs to the
    // only request in flight, if there is exactly one.
    if (frame.kind === 'error' && !frame.incoming?.type && this.pending.length === 1) {
      this.settle(this.pending[0], { error: new QfexWsApiError(frame.data) });
      return true;
    }
    return false;
  }

  private settle(p: PendingRequest, out: NonNullable<Outcome>): void {
    this.pending = this.pending.filter((x) => x !== p);
    clearTimeout(p.timer);
    if ('error' in out) p.reject(out.error);
    else p.resolve(out.value);
  }

  private failAllPending(err: Error): void {
    const all = this.pending;
    this.pending = [];
    for (const p of all) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.orphans.clear();
    this.inflightClientIds.clear();
  }

  // ─── Request plumbing ───────────────────────────────────────────────

  private requireReady(): void {
    if (!this.isReady()) throw new QfexDisconnectedError('QFEX trade session is not ready (call connect() first, or it is reconnecting/closed)');
  }

  private sendFrame(type: string, params: unknown): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new QfexDisconnectedError('QFEX trade socket is not open');
    ws.send(stringifyWire({ type, params }));
  }

  /** Register a matcher, send, and resolve with the matched value. */
  private pend<T>(
    label: string,
    type: string,
    params: unknown,
    match: (frame: TradeFrame) => Outcome,
    opts: { timeoutMs?: number; orphanKind?: TradeFrameKind } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? this.opts.requestTimeoutMs;
      const entry: PendingRequest = {
        label,
        match,
        resolve,
        reject,
        orphanKind: opts.orphanKind,
        timer: setTimeout(() => {
          this.pending = this.pending.filter((x) => x !== entry);
          if (entry.orphanKind) this.markOrphan(entry.orphanKind);
          reject(new QfexTimeoutError(`no response to ${label} within ${timeoutMs}ms — its outcome is unknown; reconcile before retrying`));
        }, timeoutMs),
      };
      this.pending.push(entry);
      try {
        this.sendFrame(type, params);
      } catch (err) {
        clearTimeout(entry.timer);
        this.pending = this.pending.filter((x) => x !== entry);
        reject(err as Error);
      }
    });
  }

  /** Run `fn` after the previous call with the same key settled (responses without ids → one in flight per key). */
  private serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  private markOrphan(kind: TradeFrameKind): void {
    const o = this.orphans.get(kind) ?? { count: 0, until: 0 };
    o.count++;
    o.until = Date.now() + ORPHAN_WAIT_MS;
    this.orphans.set(kind, o);
  }

  private consumeOrphan(kind: TradeFrameKind): boolean {
    const o = this.orphans.get(kind);
    if (!o || o.count <= 0) return false;
    o.count--;
    if (o.count === 0) this.orphans.delete(kind);
    return true;
  }

  private async waitOrphans(kind: TradeFrameKind): Promise<void> {
    for (;;) {
      const o = this.orphans.get(kind);
      if (!o || o.count <= 0) return;
      if (Date.now() >= o.until) {
        this.orphans.delete(kind);
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private query<T>(type: string, params: Record<string, unknown>, kind: TradeFrameKind, timeoutMs?: number): Promise<T> {
    return this.serialize(`query:${kind}`, async () => {
      await this.waitOrphans(kind);
      this.requireReady();
      return this.pend<T>(
        type,
        type,
        params,
        (f) => {
          if (f.kind === kind) return { value: f.data };
          if (f.kind === 'error' && f.incoming?.type === type) return { error: new QfexWsApiError(f.data) };
          return undefined;
        },
        { timeoutMs, orphanKind: kind },
      );
    });
  }

  private sendSubscribe(type: 'subscribe' | 'unsubscribe', channels: string[]): Promise<void> {
    const want = new Set(channels);
    const ackKind: TradeFrameKind = type === 'subscribe' ? 'subscribed' : 'unsubscribed';
    return this.pend<void>(`${type} ${channels.join(',')}`, type, { channels }, (f) => {
      if (f.kind === ackKind && want.has(f.data)) {
        want.delete(f.data);
        return want.size === 0 ? { value: undefined } : undefined;
      }
      if (f.kind === 'error' && f.incoming?.type === type) return { error: new QfexWsApiError(f.data) };
      return undefined;
    });
  }

  private sendCancelOnDisconnect(enabled: boolean): Promise<unknown> {
    return this.pend('cancel_on_disconnect', 'cancel_on_disconnect', { cancel_on_disconnect: enabled }, (f) => {
      if (f.kind === 'ack' && f.incoming?.type === 'cancel_on_disconnect') return { value: f.data };
      if (f.kind === 'error' && f.incoming?.type === 'cancel_on_disconnect') return { error: new QfexWsApiError(f.data) };
      return undefined;
    });
  }

  // ─── Subscriptions ──────────────────────────────────────────────────

  /** Subscribe account channels (kept across reconnects). Updates arrive as events. */
  async subscribe(channels: QfexTradeChannel[]): Promise<void> {
    this.requireReady();
    const fresh = channels.filter((c) => !this.channels.has(c));
    if (fresh.length === 0) return;
    await this.sendSubscribe('subscribe', fresh);
    fresh.forEach((c) => this.channels.add(c));
  }

  async unsubscribe(channels: QfexTradeChannel[]): Promise<void> {
    this.requireReady();
    const known = channels.filter((c) => this.channels.has(c));
    if (known.length === 0) return;
    await this.sendSubscribe('unsubscribe', known);
    known.forEach((c) => this.channels.delete(c));
  }

  /**
   * Arm/disarm cancel-on-disconnect for this connection (re-armed automatically after reconnects while enabled).
   * When armed, a dropped connection cancels every open order of the account.
   */
  async setCancelOnDisconnect(enabled: boolean): Promise<unknown> {
    this.requireReady();
    const ack = await this.sendCancelOnDisconnect(enabled);
    this.codArmed = enabled;
    return ack;
  }

  // ─── Orders ─────────────────────────────────────────────────────────

  /**
   * add_order → first response (ACK or rejection). Rejections resolve with `accepted: false` (not an exception);
   * exceptions mean the outcome is unknown (QfexTimeoutError / QfexDisconnectedError) — reconcile before retrying.
   */
  placeOrder(req: QfexAddOrderParams, opts: { timeoutMs?: number } = {}): Promise<PlaceOrderResult> {
    return this.sendAddOrder(buildAddOrderParams(req), opts.timeoutMs);
  }

  /** Standalone TAKE_PROFIT / STOP_LOSS order (triggers a STOP_MARKET order). */
  placeStopOrder(req: QfexStopOrderParams, opts: { timeoutMs?: number } = {}): Promise<PlaceOrderResult> {
    return this.sendAddOrder(buildStopOrderParams(req), opts.timeoutMs);
  }

  /** Send pre-built add_order params (from buildAddOrderParams / buildStopOrderParams). */
  sendAddOrder(params: WireParams, timeoutMs?: number): Promise<PlaceOrderResult> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    const cid = String(params.client_order_id);
    if (this.inflightClientIds.has(cid)) return Promise.reject(new QfexValidationError(`client_order_id already in flight: ${cid}`));
    this.inflightClientIds.add(cid);
    const isStop = params.order_type === 'TAKE_PROFIT' || params.order_type === 'STOP_LOSS';
    // The stop-order pages document no client_order_id and their example replies carry `"client_order_id": ""`;
    // accept an un-tagged reply describing this very stop order (same symbol, side and stop type).
    const sameStop = (d: Record<string, unknown>) =>
      isStop &&
      !d.client_order_id &&
      d.symbol === params.symbol &&
      (d.type ?? d.stop_order_type) === params.order_type &&
      (d.side ?? d.direction) === params.side;
    return this.pend<PlaceOrderResult>(
      `add_order ${cid}`,
      'add_order',
      params,
      (f) => {
        if ((f.kind === 'order' || f.kind === 'stop_order') && f.data && (f.data.client_order_id === cid || sameStop(f.data))) {
          const o = f.data as QfexOrderResponse;
          const rejected = typeof o.status === 'string' && isQfexRejectedStatus(o.status);
          return { value: { accepted: !rejected, clientOrderId: cid, status: o.status, rejectReason: rejected ? o.status : undefined, order: o } };
        }
        if (f.kind === 'error' && f.incoming?.type === 'add_order' && f.incoming.params?.client_order_id === cid) {
          const e = f.data as QfexWsError;
          return { value: { accepted: false, clientOrderId: cid, rejectReason: `${e.error_code}${e.message ? `: ${e.message}` : ''}`, error: e } };
        }
        return undefined;
      },
      { timeoutMs },
    ).finally(() => this.inflightClientIds.delete(cid));
  }

  /**
   * Place an order and wait for its terminal status, aggregating fills (for IOC / FOK / MARKET orders).
   * A resting GTC order is returned with `finalized: false` after `timeoutMs`.
   */
  placeOrderAndWait(req: QfexAddOrderParams, opts: QfexWaitOptions = {}): Promise<OrderOutcome> {
    return this.sendAddOrderAndWait(buildAddOrderParams(req), opts);
  }

  /** placeOrderAndWait with pre-built add_order params. */
  async sendAddOrderAndWait(params: WireParams, opts: QfexWaitOptions = {}): Promise<OrderOutcome> {
    const cid = String(params.client_order_id);
    const tracker = this.track({ clientOrderId: cid });
    try {
      const first = await this.sendAddOrder(params, opts.timeoutMs);
      if (first.order?.order_id) tracker.addOrderId(first.order.order_id);
      if (!first.accepted) return tracker.outcome(first, String(params.quantity), true);
      await tracker.waitTerminal(opts.terminalWaitMs ?? opts.timeoutMs ?? this.opts.requestTimeoutMs);
      await tracker.waitFills(String(params.quantity), opts.fillGraceMs ?? 1500);
      return tracker.outcome(first, String(params.quantity));
    } finally {
      tracker.dispose();
    }
  }

  /**
   * close_position — the engine sends a reduce-only LIMIT IOC on the opposite side, sized to the whole position and
   * pegged near the mark price. Rejected when there is no position. `wait` also collects the terminal status and fills.
   */
  async closePosition(
    symbol: string,
    opts: { clientOrderId?: string; wait?: boolean; timeoutMs?: number } = {},
  ): Promise<PlaceOrderResult | OrderOutcome> {
    this.requireReady();
    const cid = opts.clientOrderId ?? newClientId();
    const tracker = opts.wait ? this.track({ clientOrderId: cid }) : undefined;
    try {
      const order = await this.pend<QfexOrderResponse>(
        `close_position ${symbol}`,
        'close_position',
        { symbol, client_order_id: cid },
        (f) => {
          if (f.kind === 'order') {
            const o = f.data as QfexOrderResponse;
            // client_order_id is in the AsyncAPI schema but not on the docs page; fall back to the generated IOC order.
            if (o.client_order_id === cid) return { value: o };
            if (!o.client_order_id && o.symbol === symbol && o.time_in_force === 'IOC') return { value: o };
          }
          if (f.kind === 'error' && f.incoming?.type === 'close_position' && (f.incoming.params?.symbol ?? symbol) === symbol) {
            return { error: new QfexWsApiError(f.data) };
          }
          return undefined;
        },
        { timeoutMs: opts.timeoutMs },
      );
      const rejected = isQfexRejectedStatus(order.status);
      const first: PlaceOrderResult = { accepted: !rejected, clientOrderId: cid, status: order.status, rejectReason: rejected ? order.status : undefined, order };
      if (!tracker) return first;
      tracker.addOrderId(order.order_id);
      if (rejected) return tracker.outcome(first, String(order.quantity), true);
      await tracker.waitTerminal(opts.timeoutMs ?? this.opts.requestTimeoutMs);
      await tracker.waitFills(String(order.quantity), 1500);
      return tracker.outcome(first, String(order.quantity));
    } finally {
      tracker?.dispose();
    }
  }

  /**
   * cancel_order by order_id (one order), client_order_id (every order of the symbol with that id),
   * twap_id or client_twap_id (a TWAP). Resolves with the order_response (CANCELLED / NO_SUCH_ORDER / …),
   * the twap_response, or the ack.
   */
  cancelOrder(req: QfexCancelOrderParams, opts: { timeoutMs?: number } = {}): Promise<QfexOrderResponse | Record<string, unknown>> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    const params = buildCancelOrderParams(req);
    const id = String(params.order_id);
    const idType = params.cancel_order_id_type;
    const isTwap = idType === 'twap_id' || idType === 'client_twap_id';
    return this.pend(
      `cancel_order ${idType}=${id}`,
      'cancel_order',
      params,
      (f) => {
        if (f.kind === 'order') {
          const o = f.data as QfexOrderResponse;
          const sameId = idType === 'client_order_id' ? o.client_order_id === id : o.order_id === id;
          if (sameId && (o.status === 'CANCELLED' || isQfexRejectedStatus(o.status))) return { value: o };
        }
        if (isTwap && f.kind === 'twap') {
          const t = f.data as QfexTwapResponse;
          if ((idType === 'twap_id' ? t.twap_id : t.client_twap_id) === id) return { value: t };
        }
        if (f.kind === 'ack' && f.incoming?.type === 'cancel_order' && f.incoming.params?.order_id === id) return { value: f.data };
        if (f.kind === 'error' && f.incoming?.type === 'cancel_order' && f.incoming.params?.order_id === id) {
          return { error: new QfexWsApiError(f.data) };
        }
        return undefined;
      },
      opts,
    );
  }

  /**
   * cancel_all_orders — every open order of the account (or of `symbol`). Individual CANCELLED updates arrive as
   * 'order' events. If no ack arrives in time, open orders are re-read and an empty book counts as success.
   */
  async cancelAllOrders(symbol?: string, opts: { timeoutMs?: number } = {}): Promise<{ ok: true; ack?: unknown; verifiedBy?: string }> {
    this.requireReady();
    const params = symbol ? { symbol } : {};
    try {
      const ack = await this.serialize('cancel_all_orders', () =>
        this.pend(
          'cancel_all_orders',
          'cancel_all_orders',
          params,
          (f) => {
            if (f.kind === 'ack' && f.incoming?.type === 'cancel_all_orders') return { value: f.data };
            if (f.kind === 'error' && f.incoming?.type === 'cancel_all_orders') return { error: new QfexWsApiError(f.data) };
            return undefined;
          },
          opts,
        ),
      );
      return { ok: true, ack };
    } catch (err) {
      if (!(err instanceof QfexTimeoutError)) throw err;
      const left = await this.getUserOrders(symbol ? { symbol } : {});
      if ((left.orders ?? []).length > 0) throw err;
      return { ok: true, verifiedBy: 'no open orders remain (ack not received)' };
    }
  }

  /**
   * modify_order — price/quantity/attached TP-SL of a resting order. side, order_type and reduce_only must match the
   * order. ⚠ Success (MODIFIED) carries a new order_id: use it for later requests. Rejections resolve with their status.
   */
  modifyOrder(req: QfexModifyOrderParams, opts: { timeoutMs?: number } = {}): Promise<QfexOrderResponse> {
    const params = buildModifyOrderParams(req);
    const oldId = req.orderId;
    return this.serialize(`modify:${params.symbol}:${params.side}`, async () => {
      this.requireReady();
      return this.pend<QfexOrderResponse>(
        `modify_order ${oldId}`,
        'modify_order',
        params,
        (f) => {
          if (f.kind === 'order') {
            const o = f.data as QfexOrderResponse;
            if (o.status === 'MODIFIED' && o.order_origin !== 'SET_REDUCE_ONLY_ALL') {
              if (o.order_id === oldId || (o.symbol === params.symbol && o.side === params.side)) return { value: o };
            }
            if (o.order_id === oldId && isQfexRejectedStatus(o.status)) return { value: o };
          }
          if (f.kind === 'error' && f.incoming?.type === 'modify_order' && f.incoming.params?.order_id === oldId) {
            return { error: new QfexWsApiError(f.data) };
          }
          return undefined;
        },
        opts,
      );
    });
  }

  /** modify_stop_order — new trigger price / quantity of a stop order. */
  modifyStopOrder(req: QfexModifyStopOrderParams, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    return this.stopRequest('modify_stop_order', buildModifyStopOrderParams(req), req.stopOrderId, opts.timeoutMs);
  }

  /** cancel_stop_order */
  cancelStopOrder(stopOrderId: string, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    if (!stopOrderId) return Promise.reject(new QfexValidationError('stop_order_id is required'));
    return this.stopRequest('cancel_stop_order', { stop_order_id: stopOrderId }, stopOrderId, opts.timeoutMs);
  }

  private stopRequest(type: string, params: WireParams, id: string, timeoutMs?: number): Promise<unknown> {
    return this.pend(
      `${type} ${id}`,
      type,
      params,
      (f) => {
        if (f.kind === 'ack' && f.incoming?.type === type && (f.incoming.params?.stop_order_id ?? id) === id) return { value: f.data };
        if (f.kind === 'order' && f.data?.order_id === id && f.data?.status !== 'ACK') return { value: f.data };
        if (f.kind === 'stop_order' && f.data?.stop_order_id === id) return { value: f.data };
        if (f.kind === 'error' && f.incoming?.type === type && (f.incoming.params?.stop_order_id ?? id) === id) {
          return { error: new QfexWsApiError(f.data) };
        }
        return undefined;
      },
      { timeoutMs },
    );
  }

  /** add_twap → twap_response. Cancel with cancelOrder({idType: 'twap_id' | 'client_twap_id'}). */
  addTwap(req: QfexTwapParams, opts: { timeoutMs?: number } = {}): Promise<QfexTwapResponse> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    const params = buildTwapParams(req);
    const cid = String(params.client_twap_id);
    return this.pend<QfexTwapResponse>(
      `add_twap ${cid}`,
      'add_twap',
      params,
      (f) => {
        if (f.kind === 'twap') {
          const t = f.data as QfexTwapResponse;
          if (t.client_twap_id === cid) return { value: t };
          if (!t.client_twap_id && t.symbol === params.symbol && t.side === params.side) return { value: t };
        }
        if (f.kind === 'error' && f.incoming?.type === 'add_twap') {
          const p = f.incoming.params ?? {};
          if (p.client_twap_id === undefined || p.client_twap_id === cid) return { error: new QfexWsApiError(f.data) };
        }
        return undefined;
      },
      opts,
    );
  }

  // ─── Leverage ───────────────────────────────────────────────────────

  /** set_user_leverage (WS). Also available over REST: QfexClient.setLeverage. Rejected with a position or open orders. */
  setLeverage(symbol: string, leverage: Decimalish, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    const params = buildLeverageParams(symbol, leverage);
    return this.serialize('set_user_leverage', async () => {
      this.requireReady();
      return this.pend(
        `set_user_leverage ${symbol}`,
        'set_user_leverage',
        params,
        (f) => {
          if (f.kind === 'ack' && (f.incoming === null || f.incoming?.type === 'set_user_leverage')) return { value: f.data };
          if (f.kind === 'error' && f.incoming?.type === 'set_user_leverage') return { error: new QfexWsApiError(f.data) };
          return undefined;
        },
        opts,
      );
    });
  }

  /** get_user_leverage — leverage applied per symbol. */
  getLeverage(q: { limit?: number; offset?: number } = {}): Promise<QfexLeverageLevel[]> {
    return this.query<QfexLeverageLevel[] | null>('get_user_leverage', compactParams(q), 'user_leverage').then((r) => r ?? []);
  }

  /** get_available_leverage_levels — selectable leverage levels with margins and max notional. */
  getAvailableLeverageLevels(q: { limit?: number; offset?: number } = {}): Promise<QfexLeverageLevel[]> {
    return this.query<QfexLeverageLevel[] | null>('get_available_leverage_levels', compactParams(q), 'available_leverage').then((r) => r ?? []);
  }

  // ─── Queries ────────────────────────────────────────────────────────

  /** get_order — one ACTIVE order (filled/cancelled orders are not returned → null). */
  async getOrder(symbol: string, orderId: string): Promise<QfexOrderResponse | null> {
    try {
      const res = await this.query<any>('get_order', { symbol, order_id: orderId }, 'get_order');
      const found: QfexOrderResponse | null = res?.order_id ? res : (res?.orders?.[0] ?? null);
      if (found && found.order_id !== orderId) {
        throw new QfexValidationError(`get_order response mismatch: asked ${orderId}, got ${found.order_id}`);
      }
      return found;
    } catch (err) {
      if (err instanceof QfexWsApiError && /not found/i.test(err.frame.message ?? '')) return null;
      throw err;
    }
  }

  /** get_user_orders — active orders (incl. partially filled) and active TWAPs. */
  async getUserOrders(q: { symbol?: string; limit?: number; offset?: number } = {}): Promise<{ orders: QfexOrderResponse[]; twaps: QfexTwapResponse[] }> {
    const res = await this.query<{ orders?: QfexOrderResponse[] | null; twaps?: QfexTwapResponse[] | null } | null>(
      'get_user_orders',
      compactParams(q),
      'all_orders',
    );
    return { orders: res?.orders ?? [], twaps: res?.twaps ?? [] };
  }

  /** get_user_trades — execution history. start/end are unix seconds. */
  async getUserTrades(q: { limit?: number; offset?: number; orderId?: string; startTs?: number; endTs?: number } = {}): Promise<unknown[]> {
    const res = await this.query<unknown>(
      'get_user_trades',
      compactParams({ limit: q.limit, offset: q.offset, order_id: q.orderId, start_ts: q.startTs, end_ts: q.endTs }),
      'user_trades',
    );
    return Array.isArray(res) ? res : ((res as { user_trades?: unknown[] } | null)?.user_trades ?? []);
  }

  // ─── Raw ────────────────────────────────────────────────────────────

  /**
   * Send any trade message and resolve with the first matching reply (raw message). `expect` defaults per type
   * (QFEX_RAW_EXPECT); pass `[]` to send without waiting.
   */
  requestRaw(type: string, params: Record<string, unknown> = {}, opts: { expect?: TradeFrameKind[]; timeoutMs?: number } = {}): Promise<unknown> {
    try {
      this.requireReady();
    } catch (err) {
      return Promise.reject(err);
    }
    const expect = opts.expect ?? QFEX_RAW_EXPECT[type] ?? [];
    if (expect.length === 0) {
      this.sendFrame(type, params);
      return Promise.resolve({ sent: true });
    }
    return this.pend(
      `raw ${type}`,
      type,
      params,
      (f) => {
        if (f.kind === 'error' && (f.incoming?.type === type || !f.incoming?.type)) return { error: new QfexWsApiError(f.data) };
        if (!expect.includes(f.kind)) return undefined;
        if (f.kind === 'ack' && f.incoming?.type && f.incoming.type !== type) return undefined;
        return { value: f.raw };
      },
      { timeoutMs: opts.timeoutMs },
    );
  }

  // ─── Order tracking ─────────────────────────────────────────────────

  private track(key: { clientOrderId: string }) {
    const orders: QfexOrderResponse[] = [];
    const fills: QfexFill[] = [];
    const orderIds = new Set<string>();
    let wake: (() => void) | undefined;
    const mine = (cid: string | undefined, oid: string | undefined) => (!!cid && cid === key.clientOrderId) || (!!oid && orderIds.has(oid));
    const onOrder = (o: QfexOrderResponse) => {
      orders.push(o);
      if (mine(o.client_order_id, o.order_id)) {
        if (o.order_id) orderIds.add(o.order_id);
        wake?.();
      }
    };
    const onFill = (f: QfexFill) => {
      fills.push(f);
      if (mine(f.client_order_id, f.order_id)) wake?.();
    };
    const onDisconnect = () => wake?.();
    this.on('order', onOrder);
    this.on('fill', onFill);
    this.on('disconnect', onDisconnect);

    const myOrders = () => orders.filter((o) => mine(o.client_order_id, o.order_id));
    const myFills = () => fills.filter((f) => mine(f.client_order_id, f.order_id));
    const final = () => myOrders().find((o) => isTerminalOrderStatus(o));
    const sleepUntil = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          wake = undefined;
          resolve();
        }, ms);
        wake = () => {
          clearTimeout(t);
          wake = undefined;
          resolve();
        };
      });

    return {
      addOrderId: (id: string) => orderIds.add(id),
      waitTerminal: async (timeoutMs: number) => {
        const deadline = Date.now() + timeoutMs;
        while (!final() && this.isReady() && Date.now() < deadline) await sleepUntil(deadline - Date.now());
      },
      /** Terminal replies can precede their fills — wait until fills cover the claimed quantity or go quiet. */
      waitFills: async (quantity: string, graceMs: number) => {
        const fin = final();
        if (!fin) return;
        const claimsFill = fin.status === 'FILLED' || fin.status === 'IOC_PARTIALLY_FILLED' || myOrders().some((o) => o.status === 'FILLED');
        if (!claimsFill) return;
        const target = fin.status === 'FILLED' && Number(fin.quantity_remaining) === 0 ? new Decimal(quantity) : undefined;
        const end = Date.now() + graceMs;
        let lastCount = -1;
        let lastChange = Date.now();
        while (Date.now() < end && this.isReady()) {
          const fs = myFills();
          if (fs.length !== lastCount) {
            lastCount = fs.length;
            lastChange = Date.now();
          }
          const filled = new Decimal(summarizeFills(fs).filledQuantity);
          if (target && filled.gte(target)) return;
          if (!target && fs.length > 0 && Date.now() - lastChange >= 300) return;
          await sleepUntil(50);
        }
      },
      outcome: (first: PlaceOrderResult, quantity: string, rejected = false): OrderOutcome => {
        const fin = final();
        const fs = myFills();
        const summary = summarizeFills(fs);
        let fillsComplete = true;
        if (!rejected) {
          if (!fin) fillsComplete = false;
          else if (fin.status === 'FILLED' && Number(fin.quantity_remaining) === 0) fillsComplete = new Decimal(summary.filledQuantity).gte(quantity);
          else if (fin.status === 'IOC_PARTIALLY_FILLED' || myOrders().some((o) => o.status === 'FILLED')) fillsComplete = fs.length > 0;
        }
        // An order can be ACKed and then rejected (e.g. by a later risk check): report the final verdict.
        const finalRejected = !!fin && isQfexRejectedStatus(fin.status);
        return {
          ...first,
          accepted: first.accepted && !finalRejected,
          rejectReason: first.rejectReason ?? (finalRejected ? fin!.status : undefined),
          finalized: rejected || !!fin,
          final: fin,
          status: fin?.status ?? first.status,
          updates: myOrders(),
          fills: fs,
          summary,
          fillsComplete,
        };
      },
      dispose: () => {
        this.off('order', onOrder);
        this.off('fill', onFill);
        this.off('disconnect', onDisconnect);
      },
    };
  }
}

function compactParams(q: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}
