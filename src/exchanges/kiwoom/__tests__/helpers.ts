import { EventEmitter } from 'events';
import { vi } from 'vitest';
import type { WebSocketLike } from '../realtime';

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

export interface FakeReply {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** Replace global fetch; every call is recorded and answered by `handler`. Nothing leaves the process. */
export function mockFetch(handler: (call: FetchCall, index: number) => FakeReply): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: FetchCall = {
        url: String(url),
        method: String(init.method ?? 'GET'),
        headers: { ...(init.headers as Record<string, string>) },
        body: typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const r = handler(call, calls.length - 1);
      return new Response(JSON.stringify(r.body), {
        status: r.status ?? 200,
        headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
      });
    }),
  );
  return calls;
}

export const TOKEN_REPLY = (token = 'TKN1', expires = '20991231235959'): FakeReply => ({
  body: { expires_dt: expires, token_type: 'bearer', token, return_code: 0, return_msg: '정상적으로 처리되었습니다' },
});

export const isTokenCall = (c: FetchCall) => c.url.endsWith('/oauth2/token');

/** Scriptable stand-in for a `ws` socket. */
export class FakeSocket extends EventEmitter implements WebSocketLike {
  readyState = 0;
  sent: any[] = [];
  terminated = false;
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    super();
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  ping() {}
  close() {
    this.terminate();
  }
  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
  /** Simulate the TCP/WS handshake completing. */
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  /** Simulate a server frame. */
  push(msg: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
}

export function socketFactory() {
  const sockets: FakeSocket[] = [];
  const create = (url: string, headers: Record<string, string>) => {
    const s = new FakeSocket(url, headers);
    sockets.push(s);
    return s;
  };
  return { sockets, create };
}

/** Let pending promise callbacks run. */
export const flush = () => new Promise((r) => setImmediate(r));
