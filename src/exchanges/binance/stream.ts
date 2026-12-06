import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import { binanceHosts, type BinanceEnv } from './constants';
import { canonicalFilter, signWsParams, type BinanceSigner } from './signing';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';
import { quoteUnsafeIntegers } from './lossless-json';

/**
 * Binance WebSocket helpers.
 *
 * Market streams (always opened in combined mode, so every message is `{"stream": "...", "data": {...}}`):
 *   spot     wss://stream.binance.com:9443/stream?streams=a/b
 *   USDⓈ-M   wss://fstream.binance.com/public/stream?streams=…   book ticker / depth / rpiDepth
 *            wss://fstream.binance.com/market/stream?streams=…   everything else (aggTrade, markPrice, kline, ticker, …)
 *            Legacy un-routed URLs were decommissioned 2026-04-23; streams on the wrong route receive nothing.
 *   COIN-M   wss://dstream.binance.com/stream?streams=…
 * User data:
 *   USDⓈ-M   wss://fstream.binance.com/private/ws/<listenKey>  (or /private/ws?listenKey=…&events=A/B)
 *   COIN-M   wss://dstream.binance.com/ws/<listenKey>
 *   spot     WebSocket API `userDataStream.subscribe.signature` (listenKey REST endpoints retired 2026-02-20)
 * Servers send ping frames (spot 20 s, futures 3 min); `ws` answers with pong automatically.
 * Connections are valid for 24 h.
 */

export type BinanceStreamProduct = 'spot' | 'futures' | 'coinm';

/** Lowercase the symbol part (before the first `@`) as required; `!…` all-market names and intervals like `1M` are kept. */
export function normalizeStreamName(name: string): string {
  const s = name.trim();
  const at = s.indexOf('@');
  if (at <= 0 || s.startsWith('!')) return s;
  return s.slice(0, at).toLowerCase() + s.slice(at);
}

/** USDⓈ-M routing: high-frequency book data → `public`, the rest → `market`. */
export function umStreamRoute(name: string): 'public' | 'market' {
  const s = normalizeStreamName(name);
  if (s === '!bookTicker') return 'public';
  const channel = s.includes('@') ? s.slice(s.indexOf('@') + 1) : s;
  return /^(bookTicker|depth|rpiDepth)/.test(channel) ? 'public' : 'market';
}

export interface StreamTarget {
  url: string;
  streams: string[];
}

/** A single connection can listen to at most 1024 streams (spot and futures "WebSocket Limits"). */
export const MAX_STREAMS_PER_CONNECTION = 1024;

export interface MarketStreamOptions {
  /** Spot only: `MICROSECOND` → `&timeUnit=MICROSECOND` (time fields in µs). */
  timeUnit?: 'MILLISECOND' | 'MICROSECOND';
}

/**
 * Build the combined-stream URL(s) for market streams; USDⓈ-M may need one connection per route, and lists longer
 * than 1024 streams are split across connections.
 */
export function marketStreamTargets(product: BinanceStreamProduct, streams: string[], env: BinanceEnv = 'prod', opts: MarketStreamOptions = {}): StreamTarget[] {
  const names = streams.map(normalizeStreamName).filter(Boolean);
  if (names.length === 0) throw new Error('binance: at least one stream name is required');
  const h = binanceHosts(env);
  const suffix = product === 'spot' && opts.timeUnit ? `&timeUnit=${opts.timeUnit}` : '';
  const combined = (root: string, list: string[]): StreamTarget[] => {
    const out: StreamTarget[] = [];
    for (let i = 0; i < list.length; i += MAX_STREAMS_PER_CONNECTION) {
      const chunk = list.slice(i, i + MAX_STREAMS_PER_CONNECTION);
      out.push({ url: `${root}/stream?streams=${chunk.join('/')}${suffix}`, streams: chunk });
    }
    return out;
  };
  if (product === 'spot') return combined(h.spotStream, names);
  if (product === 'coinm') return combined(h.cmStream, names);
  const groups: Record<'public' | 'market', string[]> = { public: [], market: [] };
  for (const n of names) groups[umStreamRoute(n)].push(n);
  return (['public', 'market'] as const).filter((r) => groups[r].length > 0).flatMap((r) => combined(`${h.umStream}/${r}`, groups[r]));
}

/** User data stream URL for a futures listenKey. `events` (USDⓈ-M only) filters event types, e.g. ['ORDER_TRADE_UPDATE']. */
export function userStreamUrl(product: 'futures' | 'coinm', listenKey: string, env: BinanceEnv = 'prod', events?: string[]): string {
  const h = binanceHosts(env);
  if (product === 'coinm') return `${h.cmStream}/ws/${listenKey}`;
  if (events && events.length > 0) return `${h.umStream}/private/ws?listenKey=${encodeURIComponent(listenKey)}&events=${events.join('/')}`;
  return `${h.umStream}/private/ws/${listenKey}`;
}

export interface SpotUserDataSubscribeOptions {
  apiKey: string;
  timestamp: number;
  recvWindow?: number;
  /** Event filter, e.g. `{ e: ['executionReport'], s: ['BTCUSDT'] }` (keys a, e, s, x). */
  filter?: Record<string, string[]>;
  id?: string;
}

/**
 * The `userDataStream.subscribe.signature` request for the spot WebSocket API. The signature covers
 * apiKey, timestamp, recvWindow and filter (sorted keys, compact JSON).
 */
export function buildSpotUserDataSubscribe(signer: BinanceSigner, o: SpotUserDataSubscribeOptions) {
  const params: Record<string, unknown> = { apiKey: o.apiKey, timestamp: o.timestamp };
  if (o.recvWindow !== undefined) params.recvWindow = o.recvWindow;
  if (o.filter) params.filter = canonicalFilter(o.filter);
  return { id: o.id ?? randomUUID(), method: 'userDataStream.subscribe.signature', params: signWsParams(signer, params) };
}

export interface BinanceStreamHandlers {
  /** One parsed JSON message. */
  onMessage: (msg: unknown, url: string) => void;
  onOpen?: (url: string) => void;
  onError?: (err: Error, url: string) => void;
  onClose?: (code: number, reason: string, url: string) => void;
}

export interface BinanceStream {
  socket: WebSocket;
  send(msg: unknown): void;
  close(): void;
  closed: Promise<void>;
}

/** Open one WebSocket and forward parsed JSON messages. */
export function openBinanceStream(url: string, handlers: BinanceStreamHandlers, onOpenSend?: unknown): BinanceStream {
  const socket = new WebSocket(url);
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));
  socket.on('open', () => {
    if (onOpenSend !== undefined) socket.send(JSON.stringify(onOpenSend));
    handlers.onOpen?.(url);
  });
  socket.on('message', guarded((data: WebSocket.RawData) => {
    const text = Array.isArray(data) ? Buffer.concat(data).toString('utf-8') : Buffer.from(data as ArrayBuffer).toString('utf-8');
    let msg: unknown;
    try {
      msg = JSON.parse(quoteUnsafeIntegers(text)); // ids beyond 2^53 stay exact (as strings)
    } catch {
      msg = text;
    }
    handlers.onMessage(msg, url);
  }, (err) => handlers.onError?.(err, url)));
  socket.on('error', (err) => handlers.onError?.(err, url));
  socket.on('close', (code, reason) => {
    handlers.onClose?.(code, reason.toString(), url);
    resolveClosed();
  });
  return {
    socket,
    send: (msg) => socket.send(JSON.stringify(msg)),
    close: () => {
      dropFurtherFrames(socket);
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) socket.close();
    },
    closed,
  };
}

/** Open combined market streams (several sockets for mixed USDⓈ-M routes). */
export function openMarketStreams(product: BinanceStreamProduct, streams: string[], handlers: BinanceStreamHandlers, env: BinanceEnv = 'prod', opts: MarketStreamOptions = {}): BinanceStream[] {
  return marketStreamTargets(product, streams, env, opts).map((t) => openBinanceStream(t.url, handlers));
}

export interface SpotUserDataStreamOptions extends Omit<SpotUserDataSubscribeOptions, 'timestamp' | 'id'> {
  signer: BinanceSigner;
  env?: BinanceEnv;
  /** Timestamp source (default Date.now). */
  now?: () => number;
  /** Called with each account event (`executionReport`, `outboundAccountPosition`, `balanceUpdate`, …). */
  onEvent: (event: unknown, subscriptionId: number) => void;
  onSubscribed?: (subscriptionId: number) => void;
  onError?: (err: Error) => void;
  onClose?: (code: number, reason: string) => void;
}

/** Subscribe to the spot user data stream over the WebSocket API with a signed request (HMAC, RSA or Ed25519). */
export function openSpotUserDataStream(o: SpotUserDataStreamOptions): BinanceStream {
  const url = binanceHosts(o.env ?? 'prod').spotWsApi;
  const request = buildSpotUserDataSubscribe(o.signer, { apiKey: o.apiKey, timestamp: (o.now ?? Date.now)(), recvWindow: o.recvWindow, filter: o.filter });
  return openBinanceStream(
    url,
    {
      onMessage: (msg) => {
        const m = msg as { id?: string; status?: number; result?: { subscriptionId?: number }; error?: { code?: number; msg?: string }; subscriptionId?: number; event?: unknown };
        if (m && m.event !== undefined) return o.onEvent(m.event, m.subscriptionId ?? 0);
        if (m && m.id === request.id) {
          if (m.status === 200) o.onSubscribed?.(m.result?.subscriptionId ?? 0);
          else o.onError?.(new Error(`[binance ws-api] ${m.error?.code ?? m.status}: ${m.error?.msg ?? 'subscription failed'}`));
        }
      },
      onError: (err) => o.onError?.(err),
      onClose: (code, reason) => o.onClose?.(code, reason),
    },
    request,
  );
}
