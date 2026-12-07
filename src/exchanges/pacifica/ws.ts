import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as zlib from 'zlib';
import WebSocket from 'ws';
import { ExchangeError } from '../../core/errors';
import { PACIFICA_WS_URLS, type PacificaCandleInterval, type PacificaEnv } from './constants';
import type { PacificaClient } from './client';
import * as R from './requests';
import { guarded, isObject } from '../../core/ws-guard';
import { hideFromInspection } from '../../core/inspect';

/**
 * Pacifica WebSocket client: public/account subscriptions and WS trading requests.
 * Docs: https://docs.pacifica.fi/api-documentation/api/websocket
 *
 *   subscribe   {"method":"subscribe","params":{"source":"book","symbol":"BTC","agg_level":1}}
 *   heartbeat   {"method":"ping"} → {"channel":"pong"}   (idle connections close after 60 s)
 *   trading     {"id":"<uuid4>","params":{"create_order":{...signed body...}}}
 *               → {"code":200,"data":{...},"id":"<uuid4>","type":"create_order","rl":{...}} or {..."err":"..."}
 *   compression `?compress=deflate`: data frames arrive as raw DEFLATE with one inflater per connection.
 *
 * Events: `open`, `message` (every parsed frame), `<channel>` (data of channel frames, e.g. `bbo`),
 * `error`, `close`, `reconnect`.
 */

export interface PacificaWsOptions {
  env?: PacificaEnv;
  url?: string;
  /** API config key → `PF-API-KEY` header (rate limits; required by account_liquidations). */
  apiKey?: string;
  /** Use `?compress=deflate` (binary raw-DEFLATE frames). */
  compress?: boolean;
  /** Heartbeat interval (default 30 s; the server drops connections silent for 60 s). */
  pingIntervalMs?: number;
  /** Reconnect and resubscribe after an unexpected close (default true). */
  reconnect?: boolean;
  reconnectDelayMs?: number;
  /** Timeout for trading requests (default 15 s). */
  requestTimeoutMs?: number;
  /** REST client used to sign trading requests. */
  client?: PacificaClient;
}

export type PacificaSubscription = { source: string } & Record<string, unknown>;

export interface PacificaWsResponse {
  code: number;
  data?: unknown;
  err?: string;
  id?: string;
  t?: number;
  type?: string;
  rl?: { r: number; q: number; t: number } | null;
}

/** Subscription params for each documented channel. */
export const pacificaChannels = {
  prices: (): PacificaSubscription => ({ source: 'prices' }),
  book: (symbol: string, aggLevel = 1): PacificaSubscription => ({ source: 'book', symbol, agg_level: aggLevel }),
  bbo: (symbol: string): PacificaSubscription => ({ source: 'bbo', symbol }),
  trades: (symbol: string): PacificaSubscription => ({ source: 'trades', symbol }),
  candle: (symbol: string, interval: PacificaCandleInterval): PacificaSubscription => ({ source: 'candle', symbol, interval }),
  markPriceCandle: (symbol: string, interval: PacificaCandleInterval): PacificaSubscription => ({
    source: 'mark_price_candle',
    symbol,
    interval,
  }),
  accountMargin: (account: string): PacificaSubscription => ({ source: 'account_margin', account }),
  accountLeverage: (account: string): PacificaSubscription => ({ source: 'account_leverage', account }),
  accountInfo: (account: string, full?: boolean): PacificaSubscription =>
    full ? { source: 'account_info', account, full: true } : { source: 'account_info', account },
  accountPositions: (account: string): PacificaSubscription => ({ source: 'account_positions', account }),
  accountOrderUpdates: (account: string): PacificaSubscription => ({ source: 'account_order_updates', account }),
  accountOrderStrategyUpdates: (account: string): PacificaSubscription => ({ source: 'account_order_strategy_updates', account }),
  accountTwapOrders: (account: string): PacificaSubscription => ({ source: 'account_twap_orders', account }),
  accountTwapOrderUpdates: (account: string): PacificaSubscription => ({ source: 'account_twap_order_updates', account }),
  accountTrades: (account: string): PacificaSubscription => ({ source: 'account_trades', account }),
  accountTransfers: (account: string): PacificaSubscription => ({ source: 'account_transfers', account }),
  /** Needs `apiKey` belonging to the account. */
  accountLiquidations: (account: string): PacificaSubscription => ({ source: 'account_liquidations', account }),
};

/**
 * Stateful raw-DEFLATE decoder (one per connection; the server keeps the compression window across
 * messages). Messages are decoded strictly in order.
 */
export class DeflateFrameDecoder {
  private inflater = zlib.createInflateRaw();
  private queue: Promise<unknown> = Promise.resolve();

  decode(frame: Buffer): Promise<string> {
    const run = () =>
      new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const onData = (c: Buffer) => chunks.push(c);
        const onError = (e: Error) => {
          this.inflater.off('data', onData);
          reject(e);
        };
        this.inflater.on('data', onData);
        this.inflater.once('error', onError);
        this.inflater.write(frame);
        this.inflater.flush(zlib.constants.Z_SYNC_FLUSH, () => {
          this.inflater.off('data', onData);
          this.inflater.off('error', onError);
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
      });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  close(): void {
    this.inflater.close();
  }
}

/** Events this client emits about itself; a frame's channel name never becomes one of them. */
const OWN_EVENTS = new Set(['open', 'close', 'reconnect', 'message', 'error', 'newListener', 'removeListener']);

export class PacificaWsClient extends EventEmitter {
  readonly url: string;
  private ws?: WebSocket;
  private decoder?: DeflateFrameDecoder;
  private subs = new Map<string, PacificaSubscription>();
  private pending = new Map<string, { resolve: (v: PacificaWsResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private pingTimer?: NodeJS.Timeout;
  private closedByUser = false;
  private connecting?: Promise<void>;

  constructor(private readonly opts: PacificaWsOptions = {}) {
    super();
    hideFromInspection(this, 'opts'); // it carries the API key: not listed by console.log / JSON.stringify
    const base = opts.url ?? PACIFICA_WS_URLS[opts.env ?? 'mainnet'];
    this.url = opts.compress ? `${base}${base.includes('?') ? '&' : '?'}compress=deflate` : base;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.closedByUser = false;
    this.connecting = new Promise<void>((resolve, reject) => {
      const headers: Record<string, string> = {};
      if (this.opts.apiKey) headers['PF-API-KEY'] = this.opts.apiKey;
      const ws = new WebSocket(this.url, { headers });
      this.ws = ws;
      this.decoder?.close();
      this.decoder = this.opts.compress ? new DeflateFrameDecoder() : undefined;
      let opened = false;
      ws.on('open', () => {
        opened = true;
        this.connecting = undefined;
        this.startPing();
        for (const s of this.subs.values()) this.sendJson({ method: 'subscribe', params: s });
        this.emit('open');
        resolve();
      });
      ws.on('message', guarded((data: WebSocket.RawData, isBinary: boolean) => {
        // Frames still in flight after close() (or from a replaced socket) are dropped: the inflater is gone and
        // decoding them as text would only produce garbage.
        if (this.closedByUser || ws !== this.ws) return;
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
        if (isBinary && this.decoder) {
          const report = (e: Error) => {
            if (!this.closedByUser && this.listenerCount('error') > 0) this.emit('error', e);
          };
          this.decoder.decode(buf).then(
            // decoded later, outside the socket callback: guarded again, or a throw would be an unhandled rejection
            guarded((text: string) => {
              if (!this.closedByUser) this.handleText(text);
            }, report),
            (e: Error) => {
              report(e);
              // The decompressor keeps state from frame to frame: after one frame it could not read, every later one
              // fails too. Drop the connection; the reconnect starts with a fresh one.
              if (!this.closedByUser && ws === this.ws) ws.terminate();
            },
          );
        } else if (isBinary && this.opts.compress) {
          return; // compressed frame without a decoder (connection closing)
        } else this.handleText(buf.toString('utf8'));
      }, (err) => {
        if (this.listenerCount('error') > 0) this.emit('error', err);
      }));
      ws.on('error', (err) => {
        if (!opened) {
          this.connecting = undefined;
          reject(err);
        }
        if (this.listenerCount('error') > 0) this.emit('error', err);
      });
      ws.on('close', (code, reason) => {
        this.stopPing();
        this.connecting = undefined;
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`WebSocket closed before response to ${id}`));
        }
        this.pending.clear();
        this.emit('close', code, reason.toString());
        if (!opened) reject(new Error(`WebSocket closed during connect (${code})`));
        if (!this.closedByUser && (this.opts.reconnect ?? true) && opened) this.scheduleReconnect(0);
      });
    });
    return this.connecting;
  }

  /** Subscribe (remembered and replayed on reconnect). */
  subscribe(params: PacificaSubscription): void {
    this.subs.set(subKey(params), params);
    if (this.connected) this.sendJson({ method: 'subscribe', params });
  }

  unsubscribe(params: PacificaSubscription): void {
    this.subs.delete(subKey(params));
    if (this.connected) this.sendJson({ method: 'unsubscribe', params });
  }

  ping(): void {
    if (this.connected) this.sendJson({ method: 'ping' });
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    this.ws?.close();
    this.decoder?.close();
    this.decoder = undefined;
  }

  // ─── Trading over WebSocket ─────────────────────────────────────────

  /** Send `{id, params: {[type]: body}}` and resolve with the matching response (rejects on `err`/code ≠ 200). */
  async request(type: string, body: Record<string, unknown>): Promise<PacificaWsResponse> {
    await this.connect();
    const id = randomUUID();
    return new Promise<PacificaWsResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pacifica WS request ${type} timed out — its outcome is unknown: an order or a cancel in it may have taken effect. Check open orders and positions before sending it again`));
      }, this.opts.requestTimeoutMs ?? 15_000);
      this.pending.set(id, { resolve, reject, timer });
      this.sendJson({ id, params: { [type]: body } });
    });
  }

  /** Sign a spec with the REST client and send it as a WS trading request. */
  async execute(spec: R.PacificaRequestSpec): Promise<PacificaWsResponse> {
    return this.request(spec.type, await this.signer().signRequest(spec));
  }

  /** `create_order`; the REST client's `builderCode` option applies as on REST. */
  createLimitOrder(p: R.PacificaLimitOrderParams) {
    return this.execute(R.limitOrderRequest(this.signer().applyBuilderDefault(p)));
  }
  /** `create_market_order`; the REST client's `builderCode` option applies as on REST. */
  createMarketOrder(p: R.PacificaMarketOrderParams) {
    return this.execute(R.marketOrderRequest(this.signer().applyBuilderDefault(p)));
  }
  editOrder(p: R.PacificaEditOrderParams) {
    return this.execute(R.editOrderRequest(p));
  }
  cancelOrder(p: R.PacificaOrderRef) {
    return this.execute(R.cancelOrderRequest(p));
  }
  cancelAllOrders(p: R.PacificaCancelAllParams = {}) {
    return this.execute(R.cancelAllOrdersRequest(p));
  }
  async batchOrders(actions: R.PacificaBatchActionInput[]) {
    const client = this.signer();
    return this.request('batch_orders', { actions: await client.signBatch(R.batchSpecs(client.applyBatchBuilderDefault(actions))) });
  }

  // ─── internals ──────────────────────────────────────────────────────

  private signer(): PacificaClient {
    if (!this.opts.client) throw new Error('PacificaWsClient needs `client` (a PacificaClient with keys) for trading requests');
    return this.opts.client;
  }

  private handleText(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (this.listenerCount('error') > 0) this.emit('error', new Error(`Unparseable WS frame: ${text.slice(0, 200)}`));
      return;
    }
    if (!isObject(msg)) return; // valid JSON that is not an object: nothing to act on
    const id = typeof msg.id === 'string' ? msg.id : undefined;
    if (id && this.pending.has(id)) {
      const p = this.pending.get(id)!;
      this.pending.delete(id);
      clearTimeout(p.timer);
      const res = msg as unknown as PacificaWsResponse;
      if (res.err || (typeof res.code === 'number' && res.code !== 200)) {
        p.reject(new ExchangeError('pacifica', res.code, res.err ?? 'request failed', res));
      } else p.resolve(res);
    }
    this.emit('message', msg);
    if (typeof msg.channel !== 'string') return;
    // The channel name comes from the exchange and is used as the event name. The names this client uses for its own
    // events are not channels: `error` in particular would throw when nobody listens for it.
    if (msg.channel === 'error') {
      if (this.listenerCount('error') > 0) this.emit('error', new ExchangeError('pacifica', undefined, typeof msg.data === 'string' ? msg.data : 'error frame', msg));
    } else if (!OWN_EVENTS.has(msg.channel)) this.emit(msg.channel, msg.data, msg);
  }

  /** Reconnect after a pause, and keep trying — more slowly each time — when an attempt fails. */
  private scheduleReconnect(attempt: number): void {
    const delay = Math.min(30_000, (this.opts.reconnectDelayMs ?? 3000) * 2 ** attempt);
    const timer = setTimeout(() => {
      if (this.closedByUser) return;
      this.emit('reconnect');
      this.connect().catch((e) => {
        if (this.listenerCount('error') > 0) this.emit('error', e);
        if (!this.closedByUser) this.scheduleReconnect(attempt + 1); // one failed attempt is not the last one
      });
    }, delay);
    timer.unref?.();
  }

  private sendJson(obj: unknown): void {
    this.ws?.send(JSON.stringify(obj));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => this.ping(), this.opts.pingIntervalMs ?? 30_000);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }
}

function subKey(p: PacificaSubscription): string {
  return JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]));
}
