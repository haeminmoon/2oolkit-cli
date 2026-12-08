import WebSocket from 'ws';
import Decimal from 'decimal.js';
import type { LighterSignedTx } from './types';
import { guarded, isObject } from '../../core/ws-guard';

/**
 * Lighter WebSocket client (https://docs.lighter.xyz/api/websocket).
 *
 * Protocol:
 *   - the server greets with {"type":"connected"}; subscribe after it
 *   - subscribe channels use slashes (order_book/0); response `channel` uses colons (order_book:0)
 *   - responses: "subscribed/<channel>" (snapshot) then "update/<channel>"; errors {"error":{code,message}}
 *   - keepalive: at least one frame every 2 minutes — WS ping frames (not counted in the 200 msg/min limit)
 *   - deploys: {"type":"shutdown","close_in_ms"} then close 1012 → open a new connection and resubscribe
 *   - private channels take "auth": <token> in the subscribe message; the connection itself can be
 *     authenticated (mainnet tier limits) with {"type":"auth","auth":<token>}
 *   - transactions: {"type":"jsonapi/sendtx","data":{id,tx_type,tx_info}} / jsonapi/sendtxbatch (≤ 50, 64 KB)
 */

export interface LighterWsSubscription {
  /** slash form, e.g. "order_book/0", "market_stats/all", "account_all_orders/123" */
  channel: string;
  /** add the auth token to the subscribe message (private channels) */
  auth?: boolean;
  /** extra subscribe fields, e.g. { market_ids: [0,1] } or { partial: true } */
  params?: Record<string, unknown>;
}

export interface LighterWsOptions {
  url: string;
  /** token provider for private channels / connection auth (called per subscribe) */
  authToken?: () => string;
  /**
   * Authenticate the connection (Lighter mainnet tier WebSocket limits). 'header' (default for `true`)
   * sends `Authorization` at connect time — no message-budget cost, an invalid token rejects the connection;
   * 'message' sends {"type":"auth"} after "connected" (the server answers {"type":"authenticated"}).
   */
  authenticateConnection?: boolean | 'header' | 'message';
  /** `?readonly=true` — read-only connection for restricted regions (docs: WebSocket → Connection) */
  readonly?: boolean;
  onMessage?: (msg: Record<string, unknown>) => void;
  /** control frames that are not data: authenticated, shutdown (default: ignored) */
  onControl?: (msg: Record<string, unknown>) => void;
  /** server error frames and socket errors */
  onError?: (err: { code?: number; message: string; raw?: unknown }) => void;
  onOpen?: () => void;
  onClose?: (code: number) => void;
  /** reconnect + resubscribe after drops and deploys (default true) */
  reconnect?: boolean;
  pingIntervalMs?: number;
}

const SESSION_FALLBACK_MS = 3000;
/** documented caps: 50 txs per sendtxbatch; 1000 subscriptions per connection (500 on Robinhood Chain) */
export const LIGHTER_WS_MAX_BATCH = 50;
export const LIGHTER_WS_MAX_SUBSCRIPTIONS = 1000;
export const LIGHTER_WS_MAX_MARKET_IDS = 500;

const responseChannel = (channel: string) => channel.replace(/\//g, ':');
/** subscribe channel (slashes) for a subscribed/<x> acknowledgement or response channel (colons) */
const ackChannel = (msg: Record<string, unknown>): string | undefined => {
  const type = String(msg.type ?? '');
  return type.startsWith('subscribed/') && typeof msg.channel === 'string' ? msg.channel : undefined;
};

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class LighterWsClient {
  private ws?: WebSocket;
  private stopped = true;
  private ready = false;
  private attempt = 0;
  private pingTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private fallbackTimer?: NodeJS.Timeout;
  private readonly subs = new Map<string, LighterWsSubscription>();
  private readonly pending = new Map<string, Pending>();
  /** socket draining after a `shutdown` notice: still forwarded until the new one has its snapshots */
  private draining?: { ws: WebSocket; waiting: Set<string>; timer?: NodeJS.Timeout };
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private seq = 0;

  constructor(private readonly opts: LighterWsOptions) {}

  /** Opens the socket; resolves once the server says "connected". */
  connect(): Promise<void> {
    if (!this.stopped) return this.ready ? Promise.resolve() : this.waitReady();
    this.stopped = false;
    const p = this.waitReady();
    this.open();
    return p;
  }

  private waitReady(): Promise<void> {
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  isReady(): boolean {
    return this.ready;
  }

  private connectUrl(): string {
    if (!this.opts.readonly) return this.opts.url;
    return `${this.opts.url}${this.opts.url.includes('?') ? '&' : '?'}readonly=true`;
  }

  private open(): void {
    this.ready = false;
    const headerAuth = this.opts.authToken && (this.opts.authenticateConnection === true || this.opts.authenticateConnection === 'header');
    const ws = new WebSocket(this.connectUrl(), {
      perMessageDeflate: true,
      ...(headerAuth ? { headers: { Authorization: (this.opts.authToken as () => string)() } } : {}),
    });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0;
      this.opts.onOpen?.();
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, this.opts.pingIntervalMs ?? 30_000);
      // subscribe anyway if "connected" never arrives (protocol drift must not hang silently)
      this.fallbackTimer = setTimeout(() => this.onSession(), SESSION_FALLBACK_MS);
    });
    ws.on('message', guarded((data) => {
      if (this.ws === ws) this.onRaw(data.toString());
      else if (this.draining?.ws === ws) this.onDrainingRaw(data.toString());
    }, (err) => this.opts.onError?.({ message: err.message })));
    ws.on('error', (err) => {
      if (this.ws !== ws) return;
      this.opts.onError?.({ message: err.message });
      if (!this.ready) this.rejectReady(err);
    });
    ws.on('close', (code) => {
      if (this.draining?.ws === ws) {
        this.finishDrain();
        return;
      }
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ready = false;
      this.opts.onClose?.(code);
      this.rejectPending(`Lighter WebSocket closed (${code}) before a reply`);
      if (!this.stopped && this.opts.reconnect !== false) this.scheduleReconnect();
    });
  }

  private rejectPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      // docs (Graceful Shutdown / Retrying safely): the tx may have been accepted — check its nonce first
      p.reject(new Error(`${reason} to ${id} — check the API key's nonce (nextNonce / tx by hash) before resending`));
    }
    this.pending.clear();
  }

  private rejectReady(err: Error): void {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    if (this.opts.reconnect === false) for (const w of waiters) w.reject(err);
    else this.readyWaiters = waiters; // keep waiting: the reconnect may succeed
  }

  /** When the server last announced a shutdown (within the last minute): a streak of them slows reconnecting down. */
  private shutdownNotices: number[] = [];

  private scheduleReconnect(fast = false): void {
    if (this.reconnectTimer) return;
    let delay = fast ? 0 : Math.min(30_000, 1000 * 2 ** this.attempt++);
    if (fast) {
      // "Reconnect at once" is right for one planned shutdown. A server that announces one on every new connection
      // would otherwise be reconnected to hundreds of times a second.
      const now = Date.now();
      this.shutdownNotices = [...this.shutdownNotices.filter((t) => now - t < 60_000), now];
      const streak = this.shutdownNotices.length;
      if (streak > 1) delay = Math.min(30_000, 500 * 2 ** (streak - 1));
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.stopped) this.open();
    }, delay);
  }

  private onSession(): void {
    if (this.ready || !this.ws) return;
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = undefined;
    this.ready = true;
    if (this.opts.authenticateConnection === 'message' && this.opts.authToken) {
      this.send({ type: 'auth', auth: this.opts.authToken() });
    }
    for (const sub of this.subs.values()) this.sendSubscribe(sub);
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const w of waiters) w.resolve();
  }

  private onRaw(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      this.opts.onError?.({ message: 'non-JSON frame', raw: text });
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object: nothing to act on
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'connected') {
      this.onSession();
      return;
    }
    if (type === 'ping') {
      // not in the docs (only client→server ping is); production observation
      this.send({ type: 'pong' });
      return;
    }
    if (type === 'authenticated') {
      this.opts.onControl?.(msg);
      return;
    }
    if (type === 'shutdown') {
      this.opts.onControl?.(msg);
      this.drainAndReconnect(Number(msg.close_in_ms ?? 15_000));
      return;
    }
    if (this.draining) {
      const ch = ackChannel(msg);
      if (ch !== undefined) this.draining.waiting.delete(ch);
      if (this.draining.waiting.size === 0) this.finishDrain();
    }
    const id = (msg.id ?? (msg.data as { id?: unknown } | undefined)?.id) as string | undefined;
    // an error frame "need not contain a type field; an optional id identifies the request" (docs): with one
    // request in flight and no id/channel, it can only be that request's
    const lone = id === undefined && msg.error && !msg.channel && this.pending.size === 1 ? [...this.pending.keys()][0] : undefined;
    const key = id !== undefined && this.pending.has(String(id)) ? String(id) : lone;
    if (key !== undefined) {
      const p = this.pending.get(key) as Pending;
      this.pending.delete(key);
      clearTimeout(p.timer);
      if (msg.error) {
        const e = msg.error as { code?: number; message?: string };
        p.reject(Object.assign(new Error(`[lighter] ${e.code ?? ''} ${e.message ?? 'ws request failed'}`), { code: e.code, data: msg }));
      } else p.resolve(msg);
      return;
    }
    if (msg.error) {
      const e = msg.error as { code?: number; message?: string };
      this.opts.onError?.({ code: e.code, message: e.message ?? 'error', raw: msg });
    }
    this.opts.onMessage?.(msg);
  }

  /**
   * Graceful shutdown (docs: WebSocket → Graceful Shutdown): open a new connection and resubscribe, keep
   * forwarding the old connection until every subscription has its `subscribed/…` snapshot on the new one
   * (or the old one closes), then close the old one. A channel switches over as soon as its new snapshot
   * arrives, so updates are not delivered twice.
   */
  private drainAndReconnect(closeInMs: number): void {
    const old = this.ws;
    if (!old || this.draining) {
      this.cycle();
      return;
    }
    this.clearTimers();
    const waiting = new Set([...this.subs.values()].map((sub) => responseChannel(sub.channel)));
    this.draining = { ws: old, waiting };
    this.draining.timer = setTimeout(() => this.finishDrain(), Math.max(1000, closeInMs + 2000));
    this.ready = false;
    this.ws = undefined;
    // requests sent on the old socket still get their replies there until it closes
    this.scheduleReconnect(true);
  }

  private onDrainingRaw(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'connected' || type === 'shutdown' || type === 'ping' || type === 'pong') return;
    const id = (msg.id ?? (msg.data as { id?: unknown } | undefined)?.id) as string | undefined;
    if (id !== undefined && this.pending.has(String(id))) {
      this.onRaw(text); // a tx reply that arrived on the old socket
      return;
    }
    // channels that already switched to the new connection are skipped (no duplicates)
    const ch = typeof msg.channel === 'string' ? msg.channel : undefined;
    if (ch !== undefined && this.draining && !this.draining.waiting.has(ch)) return;
    this.opts.onMessage?.(msg);
  }

  private finishDrain(): void {
    const d = this.draining;
    if (!d) return;
    this.draining = undefined;
    if (d.timer) clearTimeout(d.timer);
    d.ws.removeAllListeners();
    d.ws.on('error', () => undefined);
    try {
      d.ws.close();
    } catch {
      /* already closed */
    }
  }

  /** Drop the socket and reconnect immediately (auth refresh, or a second shutdown while draining). */
  cycle(): void {
    const ws = this.ws;
    if (!ws) return;
    ws.removeAllListeners('close');
    ws.on('close', () => undefined);
    ws.on('error', () => undefined);
    this.clearTimers();
    this.ready = false;
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    this.ws = undefined;
    this.scheduleReconnect(true);
  }

  private send(obj: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
  }

  private sendSubscribe(sub: LighterWsSubscription): void {
    const msg: Record<string, unknown> = { type: 'subscribe', channel: sub.channel, ...(sub.params ?? {}) };
    if (sub.auth) {
      if (!this.opts.authToken) {
        this.opts.onError?.({ message: `cannot subscribe ${sub.channel}: no auth token configured` });
        return;
      }
      msg.auth = this.opts.authToken();
    }
    this.send(msg);
  }

  private key(sub: LighterWsSubscription): string {
    return sub.params ? `${sub.channel}|${JSON.stringify(sub.params)}` : sub.channel;
  }

  /** Subscribe now (or after connect/reconnect). */
  subscribe(sub: LighterWsSubscription): void {
    if (!this.subs.has(this.key(sub)) && this.subs.size >= LIGHTER_WS_MAX_SUBSCRIPTIONS) {
      throw new Error(`Lighter WebSocket allows at most ${LIGHTER_WS_MAX_SUBSCRIPTIONS} subscriptions per connection (500 on Robinhood Chain)`);
    }
    const ids = sub.params?.market_ids;
    if (Array.isArray(ids) && new Set(ids).size > LIGHTER_WS_MAX_MARKET_IDS) {
      throw new Error(`Lighter ${sub.channel} takes at most ${LIGHTER_WS_MAX_MARKET_IDS} market_ids per subscription`);
    }
    this.subs.set(this.key(sub), sub);
    if (this.ready) this.sendSubscribe(sub);
  }

  /**
   * Unsubscribe a channel, or only some markets of a bare market_stats / spot_market_stats subscription
   * (params.market_ids) — the remaining markets stay saved for resubscription after a reconnect.
   */
  unsubscribe(channel: string, params?: Record<string, unknown>): void {
    const drop = Array.isArray(params?.market_ids) ? new Set((params.market_ids as unknown[]).map(Number)) : undefined;
    for (const [k, s] of [...this.subs]) {
      if (s.channel !== channel) continue;
      this.subs.delete(k);
      if (drop && Array.isArray(s.params?.market_ids)) {
        const left = (s.params.market_ids as unknown[]).map(Number).filter((id) => !drop.has(id));
        if (left.length) {
          const next = { ...s, params: { ...s.params, market_ids: left } };
          this.subs.set(this.key(next), next);
        }
      }
    }
    this.send({ type: 'unsubscribe', channel, ...(params ?? {}) });
  }

  /** Saved subscriptions (re-sent after every reconnect). */
  subscriptions(): LighterWsSubscription[] {
    return [...this.subs.values()];
  }

  /** Re-subscribe one channel to get a fresh snapshot (e.g. after an order book nonce gap). */
  resubscribe(channel: string): void {
    const subs = [...this.subs.values()].filter((s) => s.channel === channel);
    if (!subs.length || !this.ready) return;
    this.send({ type: 'unsubscribe', channel });
    for (const s of subs) this.sendSubscribe(s);
  }

  private request(type: string, data: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.ready) return Promise.reject(new Error('Lighter WebSocket is not connected'));
    const id = String(data.id ?? `req-${Date.now()}-${++this.seq}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Lighter WebSocket ${type} ${id} timed out — check the API key's nonce (nextNonce / tx by hash) before resending`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      // tx_info carries 64-bit integers: splice the signer's JSON in verbatim, never re-parse it
      const rest = Object.entries({ ...data, id })
        .filter(([k]) => k !== 'tx_info' && k !== 'tx_infos')
        .map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
      if (data.tx_info !== undefined) rest.push(`"tx_info":${data.tx_info as string}`);
      if (data.tx_infos !== undefined) rest.push(`"tx_infos":${JSON.stringify(data.tx_infos)}`);
      this.send(`{"type":${JSON.stringify(type)},"data":{${rest.join(',')}}}`);
    });
  }

  /** jsonapi/sendtx — same limits as REST sendTx, lower latency. */
  sendTx(tx: Pick<LighterSignedTx, 'txType' | 'txInfo'>, id?: string, timeoutMs = 10_000): Promise<unknown> {
    return this.request('jsonapi/sendtx', { id, tx_type: tx.txType, tx_info: tx.txInfo }, timeoutMs);
  }

  /** jsonapi/sendtxbatch — ≤ 50 txs (64 KB message limit). */
  sendTxBatch(txs: Pick<LighterSignedTx, 'txType' | 'txInfo'>[], id?: string, timeoutMs = 10_000): Promise<unknown> {
    if (txs.length === 0 || txs.length > LIGHTER_WS_MAX_BATCH) return Promise.reject(new Error(`Lighter batch size must be 1-${LIGHTER_WS_MAX_BATCH}`));
    return this.request(
      'jsonapi/sendtxbatch',
      { id, tx_types: JSON.stringify(txs.map((t) => t.txType)), tx_infos: JSON.stringify(txs.map((t) => t.txInfo)) },
      timeoutMs,
    );
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.pingTimer = undefined;
    this.fallbackTimer = undefined;
  }

  close(): void {
    this.stopped = true;
    this.ready = false;
    this.finishDrain();
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => undefined);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          /* gone */
        }
      }, 500).unref?.();
    }
  }
}

/** The JSON message a WS subscribe sends (exposed for tests and hand-rolled sockets). */
export function buildSubscribeMessage(sub: LighterWsSubscription, authToken?: string): Record<string, unknown> {
  return { type: 'subscribe', channel: sub.channel, ...(sub.params ?? {}), ...(sub.auth && authToken ? { auth: authToken } : {}) };
}

/** Is a message for this subscription? (response channels use colons) */
export function isMessageFor(msg: Record<string, unknown>, channel: string): boolean {
  if (msg.channel === responseChannel(channel) || msg.channel === channel) return true;
  // docs: account_orders/{MARKET_INDEX}/{ACCOUNT_ID} answers on channel "account_orders:{MARKET_INDEX}"
  const m = /^account_orders\/(\d+)\/\d+$/.exec(channel);
  return !!m && msg.channel === `account_orders:${m[1]}`;
}

interface Level {
  price: string;
  size: string;
}

/**
 * Local order book from the order_book channel: full snapshot on subscribe, then changed levels
 * ("0" size removes a level). Continuity: begin_nonce must equal the previous nonce, else resubscribe.
 */
export class LighterOrderBookState {
  private readonly bidsMap = new Map<string, string>();
  private readonly asksMap = new Map<string, string>();
  nonce = -1;

  /** Apply a subscribed/update order_book message. Returns 'gap' when a resubscribe is needed. */
  apply(msg: Record<string, unknown>): 'ok' | 'gap' | 'ignored' {
    const type = String(msg.type ?? '');
    const ob = msg.order_book as { asks?: Level[]; bids?: Level[]; nonce?: number; begin_nonce?: number } | undefined;
    if (!ob) return 'ignored';
    if (type.startsWith('subscribed/')) {
      this.bidsMap.clear();
      this.asksMap.clear();
      this.merge(ob);
      this.nonce = Number(ob.nonce ?? -1);
      return 'ok';
    }
    if (this.nonce < 0) return 'ignored';
    if (ob.begin_nonce !== undefined && Number(ob.begin_nonce) !== this.nonce) {
      this.nonce = -1;
      return 'gap';
    }
    this.merge(ob);
    this.nonce = Number(ob.nonce ?? this.nonce);
    return 'ok';
  }

  private merge(ob: { asks?: Level[]; bids?: Level[] }): void {
    for (const [side, levels] of [
      [this.asksMap, ob.asks ?? []],
      [this.bidsMap, ob.bids ?? []],
    ] as const) {
      for (const { price, size } of levels) {
        if (new Decimal(size).isZero()) side.delete(price);
        else side.set(price, size);
      }
    }
  }

  /** Top levels: bids high→low, asks low→high. */
  snapshot(depth = 20): { bids: Level[]; asks: Level[]; nonce: number } {
    const sort = (m: Map<string, string>, desc: boolean) =>
      [...m.entries()]
        .sort((a, b) => (desc ? new Decimal(b[0]).cmp(a[0]) : new Decimal(a[0]).cmp(b[0])))
        .slice(0, depth)
        .map(([price, size]) => ({ price, size }));
    return { bids: sort(this.bidsMap, true), asks: sort(this.asksMap, false), nonce: this.nonce };
  }
}
