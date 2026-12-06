import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import { parseJsonLossless } from './json';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';

/**
 * Upbit WebSocket (https://docs.upbit.com/kr/reference/websocket-guide).
 *
 * One request message is a JSON array: [ {ticket}, {type, ...}, ..., {format}? ].
 *   public   wss://api.upbit.com/websocket/v1          ticker · trade · orderbook · candle.<interval>
 *   private  wss://api.upbit.com/websocket/v1/private  myOrder · myAsset · announcement   (JWT header)
 *   info     wss://api.upbit.com/websocket/v1/info     indicator · indicator_signal       (JWT header)
 * Frames arrive as binary UTF-8 JSON. The server closes idle connections after 120 s, so the stream
 * sends a PING frame every `pingIntervalMs`.
 */

export type UpbitWsFormat = 'DEFAULT' | 'SIMPLE' | 'JSON_LIST' | 'SIMPLE_LIST';

/** One data-type object of a subscription request. Extra fields are passed through verbatim. */
export interface UpbitWsTypeRequest {
  /** `ticker` · `trade` · `orderbook` · `candle.1m` · `myOrder` · `myAsset` · `announcement` · `indicator` · `indicator_signal` */
  type: string;
  codes?: string[];
  is_only_snapshot?: boolean;
  is_only_realtime?: boolean;
  /** orderbook price grouping (KRW pairs). */
  level?: number | string;
  /** announcement categories. */
  categories?: string[];
  include_body?: boolean;
  /** indicator timeframe: 5m · 15m · 60m · 240m · 1d */
  timeframe?: string;
  indicators?: unknown[];
  [key: string]: unknown;
}

/** Build the request array `[ {ticket}, ...types, {format}? ]`. Pure — exported for tests. */
export function buildUpbitSubscription(
  types: UpbitWsTypeRequest[],
  opts: { ticket?: string; format?: UpbitWsFormat } = {},
): unknown[] {
  const msg: unknown[] = [{ ticket: opts.ticket ?? randomUUID() }];
  for (const t of types) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(t)) if (v !== undefined) clean[k] = v;
    msg.push(clean);
  }
  if (opts.format) msg.push({ format: opts.format });
  return msg;
}

/** `[ {ticket}, {method: 'LIST_SUBSCRIPTIONS'}, {format}? ]` — lists streams subscribed on this connection. */
export function buildUpbitListSubscriptions(opts: { ticket?: string; format?: UpbitWsFormat } = {}): unknown[] {
  const msg: unknown[] = [{ ticket: opts.ticket ?? randomUUID() }, { method: 'LIST_SUBSCRIPTIONS' }];
  if (opts.format) msg.push({ format: opts.format });
  return msg;
}

export interface UpbitStreamHandlers {
  /** Called once per data message (already JSON-parsed). `{status:"UP"}` keep-alives are skipped. */
  onMessage: (msg: unknown) => void;
  /** `{error:{name,message}}` frames from the server, socket errors and handshake failures. */
  onError?: (err: Error) => void;
  onOpen?: () => void;
  onClose?: (code: number, reason: string) => void;
  /** PING interval in ms (default 30 000; 0 disables). */
  pingIntervalMs?: number;
}

export interface UpbitStreamOptions extends UpbitStreamHandlers {
  url: string;
  /** Sent once right after the connection opens. */
  request: unknown[];
  headers?: Record<string, string>;
}

export interface UpbitStream {
  /** Send another request message on the open connection (e.g. LIST_SUBSCRIPTIONS). */
  send(request: unknown[]): void;
  close(): void;
  /** Resolves when the socket is closed. */
  closed: Promise<void>;
  socket: WebSocket;
}

/** Error frame sent by the server (`error.name` is the code to branch on). */
export class UpbitWsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(`[upbit ws] ${code}: ${message}`);
    this.name = 'UpbitWsError';
  }
}

export function openUpbitStream(opts: UpbitStreamOptions): UpbitStream {
  const socket = new WebSocket(opts.url, { headers: opts.headers, perMessageDeflate: true });
  let ping: NodeJS.Timeout | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));

  socket.on('open', () => {
    socket.send(JSON.stringify(opts.request));
    const every = opts.pingIntervalMs ?? 30_000;
    if (every > 0) ping = setInterval(() => socket.readyState === WebSocket.OPEN && socket.ping(), every);
    opts.onOpen?.();
  });
  socket.on('message', guarded((data: WebSocket.RawData) => {
    const text = Array.isArray(data) ? Buffer.concat(data).toString('utf-8') : Buffer.from(data as ArrayBuffer).toString('utf-8');
    let msg: unknown;
    try {
      msg = parseJsonLossless(text);
    } catch {
      msg = text;
    }
    const err = (msg as { error?: { name?: string; message?: string } } | null)?.error;
    if (err && typeof err === 'object') {
      opts.onError?.(new UpbitWsError(String(err.name), err.message ?? ''));
      return;
    }
    if ((msg as { status?: string } | null)?.status === 'UP') return;
    opts.onMessage(msg);
  }, (err) => opts.onError?.(err)));
  socket.on('unexpected-response', (_req, res) => {
    let body = '';
    res.on('data', (c: Buffer) => (body += c.toString()));
    res.on('end', () => {
      opts.onError?.(new Error(`[upbit ws] handshake failed: HTTP ${res.statusCode} ${body}`.trim()));
      socket.terminate();
    });
  });
  socket.on('error', (err) => opts.onError?.(err));
  socket.on('close', (code, reason) => {
    if (ping) clearInterval(ping);
    opts.onClose?.(code, reason.toString());
    resolveClosed();
  });

  return {
    send: (request) => socket.send(JSON.stringify(request)),
    close: () => {
      dropFurtherFrames(socket);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
    },
    closed,
    socket,
  };
}
