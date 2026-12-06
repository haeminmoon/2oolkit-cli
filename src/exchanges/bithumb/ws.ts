import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import { parseJsonLossless } from './json';
import { dropFurtherFrames, guarded } from '../../core/ws-guard';

/**
 * Bithumb WebSocket (https://apidocs.bithumb.com/reference/기본-정보).
 *
 * Request message: [ {ticket}, {type, codes, ...}, ..., {format}? ]
 *   public   wss://ws-api.bithumb.com/websocket/v1          ticker · trade · orderbook (v1 response spec)
 *   private  wss://ws-api.bithumb.com/websocket/v2/private  myOrder · myAsset (JWT header, v2 response spec)
 * Snapshot flags are camelCase here (`isOnlySnapshot`, `isOnlyRealtime`), unlike Upbit.
 * Idle connections close after ~120 s, so the stream sends a PING frame every `pingIntervalMs`.
 * From 2026-12-29 a public session may subscribe to at most 250 codes in total (TOO_MANY_CODES).
 */

export type BithumbWsFormat = 'DEFAULT' | 'SIMPLE';

export interface BithumbWsTypeRequest {
  /** `ticker` · `trade` · `orderbook` · `myOrder` · `myAsset` */
  type: string;
  codes?: string[];
  /** orderbook grouping unit (default 1). */
  level?: number;
  isOnlySnapshot?: boolean;
  isOnlyRealtime?: boolean;
  [key: string]: unknown;
}

/** `[ {ticket}, ...types, {format}? ]` — pure, exported for tests. */
export function buildBithumbSubscription(types: BithumbWsTypeRequest[], opts: { ticket?: string; format?: BithumbWsFormat } = {}): unknown[] {
  const msg: unknown[] = [{ ticket: opts.ticket ?? randomUUID() }];
  for (const t of types) msg.push(Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)));
  if (opts.format) msg.push({ format: opts.format });
  return msg;
}

export interface BithumbStreamHandlers {
  /** Data messages (JSON-parsed). `{status:"UP"}` keep-alives are skipped. */
  onMessage: (msg: unknown) => void;
  /** `{error:{name,message}}` frames, socket errors and handshake failures. */
  onError?: (err: Error) => void;
  onOpen?: () => void;
  onClose?: (code: number, reason: string) => void;
  /** PING interval in ms (default 30 000; 0 disables). */
  pingIntervalMs?: number;
}

export interface BithumbStreamOptions extends BithumbStreamHandlers {
  url: string;
  request: unknown[];
  headers?: Record<string, string>;
}

export interface BithumbStream {
  send(request: unknown[]): void;
  close(): void;
  closed: Promise<void>;
  socket: WebSocket;
}

export class BithumbWsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(`[bithumb ws] ${code}: ${message}`);
    this.name = 'BithumbWsError';
  }
}

export function openBithumbStream(opts: BithumbStreamOptions): BithumbStream {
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
      opts.onError?.(new BithumbWsError(String(err.name), err.message ?? ''));
      return;
    }
    if ((msg as { status?: string } | null)?.status === 'UP') return;
    opts.onMessage(msg);
  }, (err) => opts.onError?.(err)));
  socket.on('unexpected-response', (_req, res) => {
    let body = '';
    res.on('data', (c: Buffer) => (body += c.toString()));
    res.on('end', () => {
      opts.onError?.(new Error(`[bithumb ws] handshake failed: HTTP ${res.statusCode} ${body}`.trim()));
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
