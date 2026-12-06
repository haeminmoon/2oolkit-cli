/**
 * Kiwoom WebSocket client: realtime feeds (REG/REMOVE) and condition search (CNSR*).
 *
 * Protocol (docs: 국내주식 > 실시간시세 / 조건검색, 미국주식 > 실시간시세 / 조건검색):
 *   connect wss://api.kiwoom.com:10000/api/websocket   (domestic and US; legacy /api/dostk|us/websocket still answer)
 *   → {"trnm":"LOGIN","token":"<access token>"}             ← {"trnm":"LOGIN","return_code":0}
 *   ← {"trnm":"PING"}                                        → echo the same object back
 *   → {"trnm":"REG","grp_no":"1","refresh":"1","data":[{"item":["005930"],"type":["0B"]}]}
 *   ← {"trnm":"REG","return_code":0}   then  {"trnm":"REAL","data":[{type,name,item,values:{fid:value}}]}
 *   → {"trnm":"REMOVE","grp_no":"1","data":[{item,type}]}
 *   → {"trnm":"CNSRLST"} / {"trnm":"CNSRREQ",seq,search_type,stex_tp,…} / {"trnm":"CNSRCLR",seq}
 *     (US: GCNSRLST / GCNSRREQ / GCNSRCLR, no stex_tp; US items are {"jmcode":"NVDA","stex_tp":"ND"})
 *
 * Responses carry no request id, so pending requests are matched FIFO by `trnm`.
 * With `reconnect` (default) the client re-logs-in and restores every registration and
 * condition watch after a drop.
 */
import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { ExchangeError } from '../../core/errors';
import { AUTH_RETRY_CODES } from './constants';
import { findRealtimeType } from './endpoints';
import type { KiwoomPayload } from './types';
import { guarded } from '../../core/ws-guard';

export type RealtimeItem = string | { jmcode: string; stex_tp: string };

export interface RealtimeEvent {
  /** Realtime type, e.g. `0B` (주식체결), `00` (주문체결), `02` (조건검색 편입/이탈). */
  type: string;
  name?: string;
  item: string;
  /** FID → value, exactly as received. */
  values: Record<string, string>;
  /** Korean field name → value (from the spec), when `decode` is on. */
  fields?: Record<string, string>;
  /** US feeds (FE, FT, S2): the entry's exchange code (`stexTp`), as received. */
  stexTp?: string;
}

/** Minimal surface of the `ws` WebSocket used here (injectable for tests). */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  ping(): void;
  close(): void;
  terminate(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeAllListeners(): unknown;
}
export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocketLike;

export interface KiwoomRealtimeOptions {
  /** Full URL including the path, e.g. wss://api.kiwoom.com:10000/api/websocket. */
  url: string;
  market?: 'domestic' | 'us';
  getToken: () => Promise<string>;
  /** Called when LOGIN is refused for an expired/invalid token, before one retry with a fresh token. */
  onAuthFailure?: () => Promise<void> | void;
  /** Reconnect and restore registrations after a drop (default true). */
  reconnect?: boolean;
  reconnectDelayMs?: number;
  /** Timeout for LOGIN and each request/response pair (default 15 s). */
  requestTimeoutMs?: number;
  /** Native ping interval; 0 disables (default 20 s). */
  heartbeatMs?: number;
  /** Treat the socket as dead after this long without any frame; 0 disables (default 60 s). */
  staleMs?: number;
  /** Add Korean field names (`fields`) to realtime events. */
  decode?: boolean;
  createSocket?: WebSocketFactory;
}

const OPEN = 1;
const AUTH_MSG_RE = /\[(\d{3,5}):|CODE=(\d{3,5})/;

interface Pending {
  trnm: string;
  resolve: (msg: KiwoomPayload) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface Registration {
  items: RealtimeItem[];
  types: string[];
}

export class KiwoomRealtime extends EventEmitter {
  readonly market: 'domestic' | 'us';
  private ws: WebSocketLike | null = null;
  private loggedIn = false;
  private closedByUser = false;
  private connecting: Promise<void> | null = null;
  private pending: Pending[] = [];
  private registrations = new Map<string, Registration[]>();
  private watchedConditions = new Map<string, Record<string, string>>();
  private timers: NodeJS.Timeout[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private lastFrameAt = 0;
  private loginFailures = 0;
  /** CNSRLST already answered on the current connection (Kiwoom requires it before any CNSRREQ). */
  private conditionListed = false;
  private readonly opts: Required<Omit<KiwoomRealtimeOptions, 'onAuthFailure' | 'createSocket'>> &
    Pick<KiwoomRealtimeOptions, 'onAuthFailure' | 'createSocket'>;

  constructor(options: KiwoomRealtimeOptions) {
    super();
    this.opts = {
      market: 'domestic',
      reconnect: true,
      reconnectDelayMs: 3_000,
      requestTimeoutMs: 15_000,
      heartbeatMs: 20_000,
      staleMs: 60_000,
      decode: false,
      ...options,
    };
    this.market = this.opts.market;
    // An 'error' event with no listener would crash the process; callers opt in by listening.
    this.on('error', () => undefined);
  }

  get connected(): boolean {
    return this.loggedIn && this.ws?.readyState === OPEN;
  }

  /** Open the socket and LOGIN. Resolves once the server accepts the token. */
  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.closedByUser = false;
    this.connecting = this.open(true).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /** Send a packet and wait for the response with the same `trnm`. */
  async request(packet: { trnm: string; [k: string]: unknown }): Promise<KiwoomPayload> {
    await this.connect();
    return this.sendAndWait(packet);
  }

  /** REG: subscribe `types` for `items` in a group. `refresh: false` replaces the group's previous registrations. */
  async register(items: RealtimeItem[], types: string[], opts: { group?: string; refresh?: boolean } = {}): Promise<KiwoomPayload> {
    const packet = buildRegPacket(items, types, opts);
    const res = await this.request(packet);
    const group = packet.grp_no;
    const list = opts.refresh === false ? [] : (this.registrations.get(group) ?? []);
    list.push({ items, types });
    this.registrations.set(group, list);
    return res;
  }

  /** REMOVE: unsubscribe `types` for `items` from a group. */
  async unregister(items: RealtimeItem[], types: string[], opts: { group?: string } = {}): Promise<KiwoomPayload> {
    const packet = buildRemovePacket(items, types, opts);
    const res = await this.request(packet);
    const group = packet.grp_no;
    const key = (r: Registration) => JSON.stringify([r.items, r.types]);
    const left = (this.registrations.get(group) ?? []).filter((r) => key(r) !== key({ items, types }));
    if (left.length) this.registrations.set(group, left);
    else this.registrations.delete(group);
    return res;
  }

  /** ka10171 / usa20280: list saved condition formulas (`data`: [[seq, name], …]). */
  async conditionList(): Promise<KiwoomPayload> {
    const res = await this.request({ trnm: this.cnsr('LST') });
    this.conditionListed = true;
    return res;
  }

  /**
   * The guide (ka10172 / ka10173): "조건검색 조회는 시스템 내부구조상 조건검색 목록조회(ka10171)를 먼저 진행한 후에 …" —
   * a CNSRREQ needs a CNSRLST earlier on the same connection. Sends one when this connection has not listed yet.
   */
  async ensureConditionList(): Promise<void> {
    await this.connect();
    if (!this.conditionListed) await this.conditionList();
  }

  /** ka10172 / usa20281: one-shot condition search (search_type 0). Page with contYn/nextKey. Lists first when needed. */
  async conditionSearch(seq: string, opts: { stexTp?: string; contYn?: 'Y' | 'N'; nextKey?: string } = {}): Promise<KiwoomPayload> {
    await this.ensureConditionList();
    return this.request(this.conditionPacket(seq, '0', opts));
  }

  /**
   * ka10173 / usa20290: condition search + realtime (search_type 1). Resolves with the initial match list;
   * later 편입/이탈 arrive as `real` events of type `02` (US: `S2`; FID 843: I insert, D delete).
   * Lists first when this connection has not (required by Kiwoom).
   */
  async conditionWatch(seq: string, opts: { stexTp?: string } = {}): Promise<KiwoomPayload> {
    await this.ensureConditionList();
    const packet = this.conditionPacket(seq, '1', opts);
    const res = await this.request(packet);
    this.watchedConditions.set(String(seq), packet);
    return res;
  }

  /** ka10174 / usa20291: stop a realtime condition watch. */
  async conditionStop(seq: string): Promise<KiwoomPayload> {
    const res = await this.request({ trnm: this.cnsr('CLR'), seq: String(seq) });
    this.watchedConditions.delete(String(seq));
    return res;
  }

  /** Send a raw packet without waiting for a reply. */
  send(packet: unknown): void {
    if (!this.ws || this.ws.readyState !== OPEN) throw new Error('Kiwoom WebSocket is not connected');
    this.ws.send(typeof packet === 'string' ? packet : JSON.stringify(packet));
  }

  /** Close for good (no reconnect). */
  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.teardown(new Error('Kiwoom WebSocket closed'));
  }

  // ─── internals ──────────────────────────────────────────────────────

  private cnsr(suffix: 'LST' | 'REQ' | 'CLR'): string {
    return `${this.market === 'us' ? 'G' : ''}CNSR${suffix}`;
  }

  private conditionPacket(seq: string, searchType: '0' | '1', opts: { stexTp?: string; contYn?: string; nextKey?: string }) {
    const packet: Record<string, string> = { trnm: this.cnsr('REQ'), seq: String(seq), search_type: searchType };
    if (this.market === 'domestic') packet.stex_tp = opts.stexTp ?? 'K';
    if (searchType === '0') {
      packet.cont_yn = opts.contYn ?? 'N';
      packet.next_key = opts.nextKey ?? '';
    }
    return packet as { trnm: string } & Record<string, string>;
  }

  private async open(allowAuthRetry: boolean): Promise<void> {
    const token = await this.opts.getToken();
    await new Promise<void>((resolve, reject) => {
      const factory: WebSocketFactory =
        this.opts.createSocket ?? ((url, headers) => new WebSocket(url, { headers }) as unknown as WebSocketLike);
      const ws = factory(this.opts.url, { authorization: `Bearer ${token}` });
      this.ws = ws;
      this.loggedIn = false;
      this.conditionListed = false;
      this.lastFrameAt = Date.now();
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(loginTimer);
        reject(err);
      };
      const loginTimer = setTimeout(() => {
        fail(new Error(`Kiwoom WebSocket LOGIN timed out after ${this.opts.requestTimeoutMs}ms`));
        this.dropSocket();
      }, this.opts.requestTimeoutMs);

      ws.on('open', () => {
        this.emit('open');
        ws.send(JSON.stringify({ trnm: 'LOGIN', token }));
      });
      ws.on('message', guarded((raw: unknown) => {
        this.lastFrameAt = Date.now();
        const msg = parseFrame(raw);
        if (msg === undefined) return;
        if (!settled && isTrnm(msg, 'LOGIN')) {
          const code = returnCode(msg);
          if (code === 0) {
            settled = true;
            clearTimeout(loginTimer);
            this.loggedIn = true;
            this.loginFailures = 0;
            this.startHeartbeat();
            this.emit('login', msg);
            resolve();
          } else {
            this.loginFailures += 1;
            const err = new ExchangeError('kiwoom', code, `WebSocket LOGIN failed: ${String((msg as KiwoomPayload).return_msg ?? '')}`, msg);
            this.dropSocket();
            if (allowAuthRetry && isAuthFailure(code, (msg as KiwoomPayload).return_msg)) {
              settled = true;
              clearTimeout(loginTimer);
              Promise.resolve(this.opts.onAuthFailure?.())
                .then(() => this.open(false))
                .then(resolve, reject);
            } else {
              fail(err);
            }
          }
          return;
        }
        this.handleMessage(msg);
      }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      ws.on('error', (err: Error) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
        fail(err);
      });
      ws.on('close', (code: number, reason: unknown) => {
        const wasLoggedIn = this.loggedIn;
        this.loggedIn = false;
        fail(new Error(`Kiwoom WebSocket closed before LOGIN (code ${code})`));
        if (this.ws !== ws) return; // a replaced socket
        this.ws = null;
        this.teardownTimers();
        this.rejectPending(new Error(`Kiwoom WebSocket closed (code ${code})`));
        this.emit('close', code, String(reason ?? ''));
        if (wasLoggedIn) this.scheduleReconnect();
      });
      ws.on('pong', () => {
        this.lastFrameAt = Date.now();
      });
    });
  }

  private handleMessage(msg: unknown): void {
    this.emit('message', msg);
    if (!msg || typeof msg !== 'object') return;
    const m = msg as KiwoomPayload & { trnm?: string; data?: unknown };
    const trnm = String(m.trnm ?? '').toUpperCase();
    if (trnm === 'PING') {
      this.ws?.send(JSON.stringify(m));
      return;
    }
    if (trnm === 'REAL') {
      for (const entry of Array.isArray(m.data) ? m.data : []) {
        if (!entry || typeof entry !== 'object') continue;
        this.emit('real', this.toEvent(entry as Record<string, unknown>));
      }
      return;
    }
    if (trnm === 'SYSTEM') {
      this.emit('system', m);
      return;
    }
    const idx = this.pending.findIndex((p) => p.trnm === trnm);
    if (idx >= 0) {
      const [p] = this.pending.splice(idx, 1);
      clearTimeout(p.timer);
      const code = returnCode(m);
      if (code !== undefined && code !== 0) p.reject(new ExchangeError('kiwoom', code, String(m.return_msg ?? `${trnm} failed`), m));
      else p.resolve(m);
    }
  }

  private toEvent(entry: Record<string, unknown>): RealtimeEvent {
    const values = (entry.values && typeof entry.values === 'object' ? entry.values : {}) as Record<string, string>;
    const ev: RealtimeEvent = { type: String(entry.type ?? ''), item: String(entry.item ?? ''), values };
    if (entry.name !== undefined) ev.name = String(entry.name);
    if (entry.stexTp !== undefined) ev.stexTp = String(entry.stexTp);
    if (this.opts.decode) ev.fields = decodeRealtimeValues(ev.type, values);
    return ev;
  }

  private sendAndWait(packet: { trnm: string }): Promise<KiwoomPayload> {
    return new Promise((resolve, reject) => {
      const trnm = packet.trnm.toUpperCase();
      const timer = setTimeout(() => {
        this.pending = this.pending.filter((p) => p !== entry);
        reject(new Error(`Kiwoom WebSocket ${trnm} timed out after ${this.opts.requestTimeoutMs}ms`));
      }, this.opts.requestTimeoutMs);
      const entry: Pending = { trnm, resolve, reject, timer };
      this.pending.push(entry);
      try {
        this.send(packet);
      } catch (err) {
        clearTimeout(timer);
        this.pending = this.pending.filter((p) => p !== entry);
        reject(err as Error);
      }
    });
  }

  private startHeartbeat(): void {
    this.teardownTimers();
    if (this.opts.heartbeatMs > 0) {
      this.timers.push(
        setInterval(() => {
          try {
            if (this.ws?.readyState === OPEN) this.ws.ping();
          } catch {
            /* the stale check below handles a dead socket */
          }
        }, this.opts.heartbeatMs),
      );
    }
    if (this.opts.staleMs > 0) {
      this.timers.push(
        setInterval(() => {
          if (Date.now() - this.lastFrameAt > this.opts.staleMs) {
            if (this.listenerCount('error') > 0) this.emit('error', new Error(`Kiwoom WebSocket silent for ${Math.round((Date.now() - this.lastFrameAt) / 1000)}s`));
            this.ws?.terminate();
          }
        }, Math.min(5_000, this.opts.staleMs)),
      );
    }
    for (const t of this.timers) t.unref?.();
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || !this.opts.reconnect || this.reconnectTimer) return;
    const delay = this.opts.reconnectDelayMs * Math.min(10, Math.max(1, this.loginFailures));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect()
        .then(() => this.restore())
        .then(() => this.emit('reconnect'))
        .catch((err: Error) => {
          if (this.listenerCount('error') > 0) this.emit('error', err);
          this.scheduleReconnect();
        });
    }, delay);
  }

  /** Re-send every registration and condition watch after a reconnect. */
  private async restore(): Promise<void> {
    for (const [group, regs] of this.registrations) {
      for (const r of regs) await this.sendAndWait(buildRegPacket(r.items, r.types, { group, refresh: true }));
    }
    if (this.watchedConditions.size) {
      await this.sendAndWait({ trnm: this.cnsr('LST') });
      this.conditionListed = true;
      for (const packet of this.watchedConditions.values()) await this.sendAndWait(packet as { trnm: string });
    }
  }

  private teardownTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private rejectPending(err: Error): void {
    const pending = this.pending;
    this.pending = [];
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
  }

  private dropSocket(): void {
    const ws = this.ws;
    this.ws = null;
    this.loggedIn = false;
    if (!ws) return;
    try {
      ws.removeAllListeners();
      ws.on('error', () => undefined);
      ws.terminate();
    } catch {
      /* already gone */
    }
  }

  private teardown(err: Error): void {
    this.teardownTimers();
    this.rejectPending(err);
    this.dropSocket();
  }
}

/** REG packet (docs: trnm, grp_no, refresh, data[{item[], type[]}]). */
export function buildRegPacket(items: RealtimeItem[], types: string[], opts: { group?: string; refresh?: boolean } = {}) {
  if (!types.length) throw new Error('at least one realtime type is required');
  return { trnm: 'REG', grp_no: opts.group ?? '1', refresh: opts.refresh === false ? '0' : '1', data: [{ item: items, type: types }] };
}

/** REMOVE packet. */
export function buildRemovePacket(items: RealtimeItem[], types: string[], opts: { group?: string } = {}) {
  if (!types.length) throw new Error('at least one realtime type is required');
  return { trnm: 'REMOVE', grp_no: opts.group ?? '1', data: [{ item: items, type: types }] };
}

/** FID-keyed values → Korean field names from the spec; unknown FIDs pass through. */
export function decodeRealtimeValues(type: string, values: Record<string, string>): Record<string, string> {
  const spec = findRealtimeType(type);
  const out: Record<string, string> = {};
  for (const [fid, v] of Object.entries(values)) out[spec?.fields[fid] ?? fid] = v;
  return out;
}

function parseFrame(raw: unknown): unknown {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf-8') : Array.isArray(raw) ? Buffer.concat(raw as Buffer[]).toString('utf-8') : String(raw);
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed.toUpperCase() === 'PING' ? { trnm: 'PING' } : { trnm: 'RAW', message: trimmed };
  }
}

function isTrnm(msg: unknown, trnm: string): boolean {
  return !!msg && typeof msg === 'object' && String((msg as { trnm?: unknown }).trnm ?? '').toUpperCase() === trnm;
}

function returnCode(msg: unknown): number | undefined {
  const v = (msg as KiwoomPayload | undefined)?.return_code;
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function isAuthFailure(code: number | undefined, msg: unknown): boolean {
  if (code !== undefined && AUTH_RETRY_CODES.has(code)) return true;
  const m = AUTH_MSG_RE.exec(String(msg ?? ''));
  return !!m && AUTH_RETRY_CODES.has(Number(m[1] ?? m[2]));
}
