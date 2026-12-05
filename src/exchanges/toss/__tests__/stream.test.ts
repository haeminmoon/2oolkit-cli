import { EventEmitter } from 'events';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { buildDeclaration, handshakeStatus, marketSubscriptions, TossStream, type TossWebSocketLike } from '../stream';
import type { TossStreamAck, TossStreamMessage } from '../types';
import { fakeTokens } from './helpers';

class FakeSocket extends EventEmitter implements TossWebSocketLike {
  readyState = 0;
  sent: string[] = [];
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    super();
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.emit('close', code, Buffer.from(reason));
  }
  // test drivers
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  receive(frame: unknown) {
    this.emit('message', Buffer.from(typeof frame === 'string' ? frame : JSON.stringify(frame)));
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.emit('close', code, Buffer.from(''));
  }
  refuse(status: number) {
    this.emit('error', new Error(`Unexpected server response: ${status}`));
    this.drop();
  }
}

function setup(opts: { reconnectBaseMs?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const tokens = fakeTokens();
  const stream = new TossStream({
    tokens,
    url: 'wss://example.test/ws/v1',
    reconnectBaseMs: opts.reconnectBaseMs ?? 10,
    createWebSocket: (url, headers) => {
      const s = new FakeSocket(url, headers);
      sockets.push(s);
      return s;
    },
  });
  return { stream, sockets, tokens };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe('TossStream', () => {
  it('connects with the bearer header, sends the declaration on open, dispatches frames', async () => {
    const { stream, sockets } = setup();
    stream.subscribe([{ type: 'trade:us', codes: ['AAPL'] }], { id: 'req-1' });
    const acks: TossStreamAck[] = [];
    const msgs: TossStreamMessage[] = [];
    stream.on('ack', (a) => acks.push(a));
    stream.on('message', (m) => msgs.push(m));
    const connected = stream.connect();
    await tick();
    expect(sockets[0].url).toBe('wss://example.test/ws/v1');
    expect(sockets[0].headers).toEqual({ Authorization: 'Bearer tok1' });
    sockets[0].open();
    await connected;
    expect(sockets[0].sent).toEqual(['[{"id":"req-1"},{"type":"trade:us","codes":["AAPL"]}]']);

    sockets[0].receive({ type: 'subscriptions', id: 'req-1', subscribed: ['trade:us:AAPL'], rejected: [] });
    sockets[0].receive({ type: 'message', topic: 'trade:us:AAPL', data: { price: '243.26', volume: '8', timestamp: 't', currency: 'USD' } });
    expect(acks[0].subscribed).toEqual(['trade:us:AAPL']);
    expect(msgs[0]).toMatchObject({ topic: 'trade:us:AAPL', data: { price: '243.26' } });

    // a new declaration replaces the old one and is sent immediately
    stream.subscribe([{ type: 'orderbook:kr', codes: ['005930'] }]);
    expect(sockets[0].sent[1]).toBe('[{"type":"orderbook:kr","codes":["005930"]}]');
    stream.unsubscribeAll();
    expect(sockets[0].sent[2]).toBe('[]');
    stream.close();
  });

  it('sends a text PING every interval while open', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const stream = new TossStream({
      tokens: fakeTokens(),
      pingIntervalMs: 60_000,
      createWebSocket: (url, headers) => {
        const s = new FakeSocket(url, headers);
        sockets.push(s);
        return s;
      },
    });
    const p = stream.connect();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].open();
    await p;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets[0].sent).toEqual(['PING', 'PING']);
    const pongs: unknown[] = [];
    stream.on('pong', () => pongs.push(1));
    sockets[0].receive({ type: 'pong' });
    expect(pongs).toHaveLength(1);
    stream.close();
  });

  it('rate-limit-exceeded: the latest declaration is re-sent once after ~1s; a newer declare() supersedes it', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const stream = new TossStream({
      tokens: fakeTokens(),
      pingIntervalMs: 0,
      createWebSocket: (url, headers) => {
        const s = new FakeSocket(url, headers);
        sockets.push(s);
        return s;
      },
    });
    stream.subscribe([{ type: 'trade:kr', codes: ['005930'] }]);
    const p = stream.connect();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].open();
    await p;
    const errors: unknown[] = [];
    stream.on('serverError', (e) => errors.push(e));
    sockets[0].receive({ type: 'error', error: { code: 'rate-limit-exceeded', message: 'declare rate limit exceeded' } });
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets[0].sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets[0].sent).toEqual(['[{"type":"trade:kr","codes":["005930"]}]', '[{"type":"trade:kr","codes":["005930"]}]']);
    // a pending re-send is dropped when the caller declares again
    sockets[0].receive({ type: 'error', error: { code: 'rate-limit-exceeded', message: '' } });
    stream.subscribe([{ type: 'trade:us', codes: ['AAPL'] }]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets[0].sent.slice(2)).toEqual(['[{"type":"trade:us","codes":["AAPL"]}]']);
    // other declaration errors are not re-sent (they would fail the same way)
    sockets[0].receive({ type: 'error', error: { code: 'no-codes', message: '' }, id: 'x' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets[0].sent).toHaveLength(3);
    stream.close();
  });

  it('after auth-revoked + close: reconnects with a refreshed token and re-declares', async () => {
    const { stream, sockets, tokens } = setup();
    stream.subscribe([{ type: 'personal:order', codes: ['3'] }]);
    const p = stream.connect();
    await tick();
    sockets[0].open();
    await p;
    const reconnecting = vi.fn();
    stream.on('reconnecting', reconnecting);
    stream.on('serverError', () => undefined);
    sockets[0].receive({ type: 'error', error: { code: 'auth-revoked', message: 'token is no longer valid' } });
    sockets[0].drop();
    expect(reconnecting).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1 }));
    await new Promise((r) => setTimeout(r, 40));
    expect(tokens.refreshed).toEqual(['tok1']);
    expect(sockets[1].headers.Authorization).toBe('Bearer tok2');
    sockets[1].open();
    expect(sockets[1].sent).toEqual(['[{"type":"personal:order","codes":["3"]}]']);
    stream.close();
  });

  it('a 401 handshake on connect is retried once with a refreshed token; 403 rejects', async () => {
    const { stream, sockets, tokens } = setup();
    const p = stream.connect();
    await tick();
    sockets[0].refuse(401);
    await tick();
    await tick();
    expect(tokens.refreshed).toEqual(['tok1']);
    sockets[1].open();
    await p;
    stream.close();

    const s2 = setup();
    const p2 = s2.stream.connect();
    await tick();
    s2.sockets[0].refuse(403);
    await expect(p2).rejects.toThrow(/403/);
  });

  it('close() stops reconnecting', async () => {
    const { stream, sockets } = setup();
    const p = stream.connect();
    await tick();
    sockets[0].open();
    await p;
    const closes: Array<{ willReconnect: boolean }> = [];
    stream.on('close', (c) => closes.push(c));
    stream.close();
    expect(closes[0].willReconnect).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(sockets).toHaveLength(1);
  });
});

describe('TossStream over a real ws server (local)', () => {
  it('rejects a bad token with 401, refreshes once, then declares and receives data', async () => {
    const seen: string[] = [];
    const wss = new WebSocketServer({
      port: 0,
      verifyClient: (info, cb) => {
        const auth = String(info.req.headers.authorization);
        seen.push(auth);
        cb(auth === 'Bearer tok2', 401);
      },
    });
    wss.on('connection', (sock) => {
      sock.on('message', (raw) => {
        const text = String(raw);
        if (text === 'PING') return sock.send('{"type":"pong"}');
        const decl = JSON.parse(text) as Array<{ type?: string; codes?: string[] }>;
        const topics = decl.filter((d) => d.type).flatMap((d) => d.codes!.map((c) => `${d.type}:${c}`));
        sock.send(JSON.stringify({ type: 'subscriptions', subscribed: topics, rejected: [] }));
        sock.send(JSON.stringify({ type: 'message', topic: topics[0], data: { price: '1', volume: '1', timestamp: 't', currency: 'KRW' } }));
      });
    });
    await new Promise((r) => wss.once('listening', r));
    const tokens = fakeTokens();
    const stream = new TossStream({ tokens, url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/ws/v1` });
    stream.subscribe([{ type: 'trade:kr', codes: ['005930'] }]);
    const got = new Promise<TossStreamMessage>((r) => stream.once('message', r));
    await stream.connect();
    const msg = await got;
    expect(seen).toEqual(['Bearer tok1', 'Bearer tok2']);
    expect(tokens.refreshed).toEqual(['tok1']);
    expect(msg.topic).toBe('trade:kr:005930');
    const pong = new Promise((r) => stream.once('pong', r));
    stream.ping();
    await pong;
    stream.close();
    await new Promise((r) => wss.close(r));
  });
});

describe('stream helpers', () => {
  it('buildDeclaration validates type, codes and the 100-topic cap', () => {
    expect(buildDeclaration([{ type: 'trade:kr', codes: ['005930'] }], 'a')).toEqual([{ id: 'a' }, { type: 'trade:kr', codes: ['005930'] }]);
    expect(() => buildDeclaration([{ type: 'ticker:kr' as never, codes: ['005930'] }])).toThrow(/unknown stream type/);
    expect(() => buildDeclaration([{ type: 'trade:kr', codes: [] }])).toThrow(/non-empty/);
    const many = Array.from({ length: 101 }, (_, i) => `S${i}`);
    expect(() => buildDeclaration([{ type: 'trade:us', codes: many }])).toThrow(/100/);
  });

  it('marketSubscriptions splits KR codes and US tickers, or forces a market', () => {
    expect(marketSubscriptions('trade', ['005930', 'AAPL', '0101N0', 'TSLA'])).toEqual([
      { type: 'trade:kr', codes: ['005930', '0101N0'] },
      { type: 'trade:us', codes: ['AAPL', 'TSLA'] },
    ]);
    expect(marketSubscriptions('orderbook', ['AAPL'], 'us')).toEqual([{ type: 'orderbook:us', codes: ['AAPL'] }]);
  });

  it('handshakeStatus reads the ws error message', () => {
    expect(handshakeStatus(new Error('Unexpected server response: 503'))).toBe(503);
    expect(handshakeStatus(new Error('socket hang up'))).toBeUndefined();
  });
});

describe.skipIf(!process.env.LIVE)('toss stream live (bogus token — no keys involved)', () => {
  it('the real endpoint refuses an invalid bearer token with HTTP 401; connect() refreshes once, then rejects', async () => {
    let refreshed = 0;
    const stream = new TossStream({
      tokens: { getToken: async () => 'not-a-token', refresh: async () => (refreshed++, 'still-not-a-token') },
      reconnect: false,
    });
    const err = await stream.connect().catch((e: Error) => e);
    stream.close();
    expect(handshakeStatus(err)).toBe(401);
    expect(refreshed).toBe(1);
  });
});
