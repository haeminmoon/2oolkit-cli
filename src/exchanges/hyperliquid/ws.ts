import { inflateRawSync } from 'zlib';
import WebSocket from 'ws';
import { HYPERLIQUID_WS_URLS, type HyperliquidEnv } from './constants';
import type { ExchangeRequestBody } from './types';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';

/**
 * Hyperliquid WebSocket client (docs: Websocket → Subscriptions, Post requests, Timeouts and heartbeats).
 *
 *   const ws = new HyperliquidWsClient({ env: 'mainnet' });
 *   const off = ws.subscribe({ type: 'trades', coin: 'BTC' }, (msg) => console.log(msg.data));
 *   const book = await ws.postInfo({ type: 'l2Book', coin: 'ETH' });
 *
 * - Sends `{"method":"ping"}` every 50s (server drops connections idle for 60s).
 * - Reconnects with backoff and re-subscribes; snapshot acks after reconnect carry missed data.
 * - Compressed channels (fastAssetCtxs, pac, sac and `c` diffs on l2) are raw-DEFLATE + base64; they are
 *   decoded to JSON in place unless `decode: false`.
 */

export type HyperliquidSubscription = { type: string } & Record<string, unknown>;

export interface HyperliquidWsMessage {
  channel: string;
  data: unknown;
}

export interface HyperliquidWsOptions {
  env?: HyperliquidEnv;
  url?: string;
  pingIntervalMs?: number;
  reconnect?: boolean;
  maxReconnectDelayMs?: number;
  /** Decode compressed payloads (default true). */
  decode?: boolean;
  postTimeoutMs?: number;
}

type Handler = (msg: HyperliquidWsMessage) => void;

interface ActiveSub {
  subscription: HyperliquidSubscription;
  handler: Handler;
}

/** Channels whose `data` is a base64 raw-DEFLATE JSON string. */
const COMPRESSED_CHANNELS = new Set(['fastAssetCtxs', 'pac', 'sac']);

/** Subscription type → channel name(s) of its data messages. */
export function channelsFor(type: string): string[] {
  if (type === 'userEvents') return ['user'];
  if (type === 'activeAssetCtx') return ['activeAssetCtx', 'activeSpotAssetCtx'];
  return [type];
}

/** Decode a base64 raw-DEFLATE (RFC 1951) JSON payload. */
export function decodeCompressed(b64: string): unknown {
  return JSON.parse(inflateRawSync(Buffer.from(b64, 'base64')).toString('utf8'));
}

/** Decode compressed parts of a message in place (fastAssetCtxs/pac/sac data, l2 `c`). */
export function decodeMessage(msg: HyperliquidWsMessage): HyperliquidWsMessage {
  if (COMPRESSED_CHANNELS.has(msg.channel) && typeof msg.data === 'string') return { channel: msg.channel, data: decodeCompressed(msg.data) };
  if (msg.channel === 'l2' && msg.data && typeof (msg.data as { c?: unknown }).c === 'string') {
    return { channel: msg.channel, data: { ...(msg.data as object), c: decodeCompressed((msg.data as { c: string }).c) } };
  }
  return msg;
}

/** Best-effort routing: channel must match; coin/user/interval/dex must match when the message exposes them. */
export function messageMatches(sub: HyperliquidSubscription, msg: HyperliquidWsMessage): boolean {
  if (!channelsFor(sub.type).includes(msg.channel)) return false;
  const data = msg.data as Record<string, unknown> | unknown[] | null;
  if (!data || typeof data !== 'object') return true;
  const first = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : data;
  if (!first || typeof first !== 'object') return true;
  const nested = (first.s && typeof first.s === 'object' ? first.s : first.c && typeof first.c === 'object' ? first.c : undefined) as
    | Record<string, unknown>
    | undefined;
  const fields: Record<string, unknown> = {
    coin: first.coin ?? (typeof first.s === 'string' && msg.channel === 'candle' ? first.s : undefined) ?? nested?.coin ?? nested?.c,
    user: first.user,
    interval: msg.channel === 'candle' ? first.i : undefined,
    dex: first.dex,
  };
  const want: Record<string, unknown> = { coin: sub.coin ?? sub.c, user: sub.user, interval: sub.interval, dex: sub.dex };
  for (const key of Object.keys(want)) {
    const w = want[key];
    const got = fields[key];
    if (w === undefined || w === null || got === undefined || got === null) continue;
    if (String(w).toLowerCase() !== String(got).toLowerCase()) return false;
  }
  return true;
}

export class HyperliquidWsClient {
  readonly url: string;
  private ws?: WebSocket;
  private readonly opts: HyperliquidWsOptions;
  private subs: ActiveSub[] = [];
  private listeners: Handler[] = [];
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 1;
  private pingTimer?: NodeJS.Timeout;
  private connecting?: Promise<void>;
  private closedByUser = false;
  private attempts = 0;

  constructor(opts: HyperliquidWsOptions = {}) {
    this.opts = opts;
    this.url = opts.url ?? HYPERLIQUID_WS_URLS[opts.env ?? 'mainnet'];
  }

  /** Open the connection (idempotent). Resolves once open. */
  connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.closedByUser = false;
    this.connecting = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.on('open', () => {
        this.connecting = undefined;
        this.attempts = 0;
        this.startPing();
        for (const s of this.subs) this.send({ method: 'subscribe', subscription: s.subscription });
        resolve();
      });
      ws.on('message', guarded((raw) => this.handleRaw(raw.toString()), () => undefined));
      ws.on('error', (err) => {
        if (this.connecting) {
          this.connecting = undefined;
          reject(err);
        }
      });
      ws.on('close', () => {
        this.stopPing();
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('websocket closed'));
        }
        this.pending.clear();
        if (!this.closedByUser && (this.opts.reconnect ?? true)) this.scheduleReconnect();
      });
    });
    return this.connecting;
  }

  /** Listen to every data message (after decoding). Returns a remover. */
  onMessage(listener: Handler): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private handleRaw(raw: string): void {
    let msg: HyperliquidWsMessage;
    try {
      msg = JSON.parse(raw) as HyperliquidWsMessage;
    } catch {
      return; // e.g. "Websocket connection established."
    }
    if (!msg || typeof msg !== 'object' || msg.channel === 'pong' || msg.channel === 'subscriptionResponse') return;
    if (msg.channel === 'post') {
      const d = msg.data as { id: number; response: { type: string; payload: unknown } };
      if (!isObject(d) || !isObject(d.response)) return; // a `post` frame without its payload: nothing to match
      const p = this.pending.get(d.id);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(d.id);
        if (d.response.type === 'error') p.reject(new Error(String(d.response.payload)));
        else p.resolve(d.response.payload);
      }
      return;
    }
    if (this.opts.decode ?? true) {
      try {
        msg = decodeMessage(msg);
      } catch {
        /* keep the raw payload */
      }
    }
    for (const l of this.listeners) l(msg);
    for (const s of this.subs) if (messageMatches(s.subscription, msg)) s.handler(msg);
  }

  /** Subscribe; returns an unsubscribe function. Connects if needed. */
  subscribe(subscription: HyperliquidSubscription, handler: Handler): () => void {
    const entry: ActiveSub = { subscription, handler };
    this.subs.push(entry);
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ method: 'subscribe', subscription });
    else void this.connect().catch(() => undefined);
    return () => this.unsubscribe(entry);
  }

  private unsubscribe(entry: ActiveSub): void {
    this.subs = this.subs.filter((s) => s !== entry);
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ method: 'unsubscribe', subscription: entry.subscription });
  }

  /** Post an info request or a signed action over the socket; resolves with the response payload. */
  async post(type: 'info' | 'action', payload: unknown): Promise<unknown> {
    await this.connect();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`websocket post ${id} timed out — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`));
      }, this.opts.postTimeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ method: 'post', id, request: { type, payload } });
    });
  }

  /** Info request over the socket; returns `payload.data`. */
  async postInfo(payload: Record<string, unknown>): Promise<unknown> {
    const res = (await this.post('info', payload)) as { data?: unknown };
    return res && typeof res === 'object' && 'data' in res ? res.data : res;
  }

  /** Signed action over the socket (body from HyperliquidClient.signL1 / signUserSigned). */
  postAction(body: ExchangeRequestBody): Promise<unknown> {
    return this.post('action', body);
  }

  close(): void {
    this.closedByUser = true;
    dropFurtherFrames(this.ws);
    this.stopPing();
    this.ws?.close();
  }

  private send(obj: unknown): void {
    this.ws?.send(JSON.stringify(obj));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => this.send({ method: 'ping' }), this.opts.pingIntervalMs ?? 50_000);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private scheduleReconnect(): void {
    const delay = Math.min(1000 * 2 ** this.attempts++, this.opts.maxReconnectDelayMs ?? 30_000);
    setTimeout(() => {
      if (!this.closedByUser) void this.connect().catch(() => undefined); // a failed attempt closes → schedules the next
    }, delay);
  }
}
