/**
 * A malformed frame, or a frame that arrives after close(), must never crash the host process.
 * EventEmitter throws when 'error' is emitted with no listener, so every WebSocket client only emits
 * 'error' when someone listens. Bots that never attach an error listener must keep running.
 */
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import type { AddressInfo } from 'net';
import * as path from 'path';
import { dropFurtherFrames, guarded } from '../core/ws-guard';
import { ArcusWsClient } from '../exchanges/arcus/ws';
import { BackpackWebSocket } from '../exchanges/backpack';
import { GrvtWsClient } from '../exchanges/grvt/ws';
import { HyperliquidWsClient } from '../exchanges/hyperliquid/ws';
import { LighterWsClient } from '../exchanges/lighter/ws';
import { OkxWebSocket } from '../exchanges/okx';
import { PacificaWsClient } from '../exchanges/pacifica';
import { QfexTradeSession } from '../exchanges/qfex/trade';
import { VariationalPriceStream } from '../exchanges/variational';

type FrameHandler = { feed: (text: string) => void; on: (ev: 'error', fn: (e: Error) => void) => unknown };

const clients: Array<{ name: string; make: () => FrameHandler }> = [
  { name: 'okx', make: () => { const c = new OkxWebSocket({ url: 'ws://127.0.0.1:1' }); return { feed: (t) => c.onFrame(t), on: (e, f) => c.on(e, f) }; } },
  { name: 'backpack', make: () => { const c = new BackpackWebSocket(); return { feed: (t) => (c as unknown as { handleFrame(t: string): void }).handleFrame(t), on: (e, f) => c.on(e, f) }; } },
  { name: 'pacifica', make: () => { const c = new PacificaWsClient(); return { feed: (t) => (c as unknown as { handleText(t: string): void }).handleText(t), on: (e, f) => c.on(e, f) }; } },
  { name: 'variational-prices', make: () => { const c = new VariationalPriceStream(); return { feed: (t) => (c as unknown as { handle(t: string): void }).handle(t), on: (e, f) => c.on(e, f) }; } },
];

describe('WebSocket clients survive malformed frames', () => {
  for (const { name, make } of clients) {
    it(`${name}: no error listener → the frame is dropped, nothing throws`, () => {
      expect(() => make().feed('\u0000ÿ not json')).not.toThrow();
    });
    it(`${name}: with an error listener → the error is reported`, () => {
      const c = make();
      const errors: Error[] = [];
      c.on('error', (e) => errors.push(e));
      c.feed('\u0000ÿ not json');
      expect(errors).toHaveLength(1);
    });
  }
});

/**
 * Valid JSON is not the same as a frame a handler can reach into. Each of these once ended the process when it
 * arrived on a socket nobody had attached an error listener to.
 */
const HOSTILE_FRAMES = ['null', '1', '"x"', 'true', '[]', '{}', '{"channel":"error","data":"boom"}', '{"channel":"open"}', '{"channel":"post"}', '{"channel":"post","data":null}', '{"id":null,"event":"error"}', '{"error":null}', '{"order_response":null}', '{"type":null}'];

describe('WebSocket clients survive valid JSON they did not expect', () => {
  const feeders: Array<{ name: string; feed: (text: string) => void }> = [
    ...clients.map(({ name, make }) => ({ name, feed: (t: string) => make().feed(t) })),
    { name: 'arcus', feed: (t) => (new ArcusWsClient() as unknown as { handle(t: string): void }).handle(t) },
    { name: 'grvt', feed: (t) => (new GrvtWsClient({} as ConstructorParameters<typeof GrvtWsClient>[0]) as unknown as { handle(t: string): void }).handle(t) },
    { name: 'lighter', feed: (t) => (new LighterWsClient({} as ConstructorParameters<typeof LighterWsClient>[0]) as unknown as { onRaw(t: string): void }).onRaw(t) },
    { name: 'hyperliquid', feed: (t) => (new HyperliquidWsClient() as unknown as { handleRaw(t: string): void }).handleRaw(t) },
    {
      name: 'qfex',
      feed: (t) => {
        // made-up keys: nothing connects; a listener that reads its argument stands for the session's own order tracking
        const session = new QfexTradeSession({ apiKey: 'made-up-key-id', secretKey: 'made-up-secret-value' });
        session.on('order', (o: { order_id: string }) => void o.order_id);
        session.on('fill', (f: { order_id: string }) => void f.order_id);
        (session as unknown as { dispatch(m: unknown): void }).dispatch(JSON.parse(t));
      },
    },
  ];
  for (const { name, feed } of feeders) {
    it(`${name}: no error listener, ${HOSTILE_FRAMES.length} frames, nothing throws`, () => {
      for (const frame of HOSTILE_FRAMES) expect(() => feed(frame), frame).not.toThrow();
    });
  }

  it('pacifica: a channel named like one of the client’s own events does not become that event', () => {
    const c = new PacificaWsClient();
    const got: unknown[] = [];
    c.on('close', (...a: unknown[]) => got.push(['close', a]));
    c.on('error', (e: Error) => got.push(['error', e.message]));
    const feed = (t: string) => (c as unknown as { handleText(t: string): void }).handleText(t);
    feed('{"channel":"close","data":1000}');
    feed('{"channel":"error","data":"rate limited"}');
    expect(got).toEqual([['error', '[pacifica] rate limited']]);
  });
});

describe('every socket hands its frames to a guarded handler', () => {
  it('guarded: a handler that throws does not throw out of the callback; the problem is reported, also when reporting throws', () => {
    const reported: string[] = [];
    const h = guarded(
      (x: number) => {
        if (x > 1) throw new Error(`boom ${x}`);
      },
      (e) => {
        reported.push(e.message);
        if (e.message === 'boom 3') throw new Error('the listener is broken too');
      },
    );
    expect(() => [1, 2, 3].forEach((x) => h(x))).not.toThrow();
    expect(reported).toEqual(['boom 2', 'boom 3']);
    const strings = guarded(
      () => {
        throw 'not an Error'; // eslint-disable-line @typescript-eslint/only-throw-error
      },
      (e) => reported.push(e.message),
    );
    strings();
    expect(reported[2]).toBe('not an Error');
  });

  it('no exchange client registers a raw frame handler without it', () => {
    const root = path.resolve(__dirname, '../exchanges');
    const bare: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // command code listens to the clients' own events, which are emitted from inside a guarded handler
          if (entry.name !== '__tests__' && entry.name !== 'commands') walk(file);
        } else if (entry.name.endsWith('.ts') && !entry.name.startsWith('commands')) {
          fs.readFileSync(file, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (/^\s*(\*|\/\/)/.test(line)) return;
              if (/\b(ws|socket)\.on\('message',/.test(line) && !line.includes("on('message', guarded(")) bare.push(`${path.relative(root, file)}:${i + 1}`);
            });
        }
      }
    };
    walk(root);
    expect(bare).toEqual([]);
  });
});

describe('a client that was closed handles no further frame', () => {
  it('guarded: as a listener of a socket, it drops what the socket still delivers after dropFurtherFrames', () => {
    const socket = new EventEmitter();
    const other = new EventEmitter();
    const seen: string[] = [];
    socket.on('message', guarded((text: string) => void seen.push(`a:${text}`), () => undefined));
    other.on('message', guarded((text: string) => void seen.push(`b:${text}`), () => undefined));
    socket.emit('message', 'one');
    dropFurtherFrames(socket);
    socket.emit('message', 'two'); // on its way when the client was closed
    other.emit('message', 'three'); // another socket is not affected
    dropFurtherFrames(undefined);
    expect(seen).toEqual(['a:one', 'b:three']);
  });

  it('real clients against a local server: a frame delivered after close() reaches no handler', async () => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const made: Array<{ name: string; client: { connect(): Promise<void>; close(): void }; socket: () => EventEmitter | undefined; method: string }> = [
        (() => { const c = new OkxWebSocket({ url }); return { name: 'okx', client: c, socket: () => (c as unknown as { ws?: EventEmitter }).ws, method: 'onFrame' }; })(),
        (() => { const c = new ArcusWsClient({ url }); return { name: 'arcus', client: c, socket: () => (c as unknown as { ws?: EventEmitter }).ws, method: 'handle' }; })(),
        (() => { const c = new HyperliquidWsClient({ url, reconnect: false }); return { name: 'hyperliquid', client: c, socket: () => (c as unknown as { ws?: EventEmitter }).ws, method: 'handleRaw' }; })(),
        (() => { const c = new VariationalPriceStream({ url }); return { name: 'variational-prices', client: c, socket: () => (c as unknown as { ws?: EventEmitter }).ws, method: 'handle' }; })(),
      ];
      for (const { name, client, socket, method } of made) {
        await client.connect();
        const ws = socket()!;
        expect(ws, name).toBeDefined();
        const handled: string[] = [];
        const target = client as unknown as Record<string, (text: string) => void>;
        const original = target[method].bind(client);
        target[method] = (text: string) => {
          handled.push(text);
          original(text);
        };
        ws.emit('message', Buffer.from('{"before":1}'));
        client.close();
        ws.emit('message', Buffer.from('{"after":1}')); // already on its way when close() was called
        expect(handled, name).toEqual(['{"before":1}']);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('every client that registers a frame handler ends it in close(): by the guard, or by removing its listeners', () => {
    const root = path.resolve(__dirname, '../exchanges');
    const missing: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'commands') walk(file);
        } else if (entry.name.endsWith('.ts')) {
          const text = fs.readFileSync(file, 'utf8');
          if (!text.includes("on('message', guarded(")) continue;
          // pacifica checks `closedByUser` in the handler itself (its frames are decoded asynchronously)
          const ends = text.includes('dropFurtherFrames(') || text.includes('removeAllListeners()') || /if \(this\.closedByUser \|\| ws !== this\.ws\) return;/.test(text);
          if (!ends) missing.push(path.relative(root, file));
        }
      }
    };
    walk(root);
    expect(missing).toEqual([]);
  });
});

describe('pacifica compressed stream: frames after close() are ignored', () => {
  let server: WebSocketServer | undefined;
  afterEach(() => server?.close());

  it('binary frames still in flight when close() is called do not surface as garbage or errors', async () => {
    server = new WebSocketServer({ port: 0 });
    const port = (server.address() as { port: number }).port;
    server.on('connection', (sock) => {
      // Raw bytes that are not valid DEFLATE output and not JSON, sent continuously as binary frames.
      const t = setInterval(() => sock.readyState === sock.OPEN && sock.send(Buffer.from([0x8f, 0x29, 0x66, 0x66, 0xa5, 0xe3, 0x4e]), { binary: true }), 2);
      sock.on('close', () => clearInterval(t));
    });
    const ws = new PacificaWsClient({ url: `ws://127.0.0.1:${port}`, compress: true, reconnect: false });
    const seen: string[] = [];
    const errors: Error[] = [];
    ws.on('message', (m) => seen.push(JSON.stringify(m)));
    ws.on('error', (e) => errors.push(e));
    await ws.connect();
    const socket = (ws as unknown as { ws: import('ws').WebSocket }).ws;
    ws.close();
    // Deterministically deliver a compressed frame after close(), as the network does while the close handshake runs.
    socket.emit('message', Buffer.from([0x8f, 0x29, 0x66, 0x66, 0xa5, 0xe3, 0x4e]), true);
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([]);
    expect(errors).toEqual([]); // before the fix: "Unparseable WS frame: �)ff…"
  });
});
