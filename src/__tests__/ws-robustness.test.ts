/**
 * A malformed frame, or a frame that arrives after close(), must never crash the host process.
 * EventEmitter throws when 'error' is emitted with no listener, so every WebSocket client only emits
 * 'error' when someone listens. Bots that never attach an error listener must keep running.
 */
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { OkxWebSocket } from '../exchanges/okx';
import { BackpackWebSocket } from '../exchanges/backpack';
import { PacificaWsClient } from '../exchanges/pacifica';

type FrameHandler = { feed: (text: string) => void; on: (ev: 'error', fn: (e: Error) => void) => unknown };

const clients: Array<{ name: string; make: () => FrameHandler }> = [
  { name: 'okx', make: () => { const c = new OkxWebSocket({ url: 'ws://127.0.0.1:1' }); return { feed: (t) => c.onFrame(t), on: (e, f) => c.on(e, f) }; } },
  { name: 'backpack', make: () => { const c = new BackpackWebSocket(); return { feed: (t) => (c as unknown as { handleFrame(t: string): void }).handleFrame(t), on: (e, f) => c.on(e, f) }; } },
  { name: 'pacifica', make: () => { const c = new PacificaWsClient(); return { feed: (t) => (c as unknown as { handleText(t: string): void }).handleText(t), on: (e, f) => c.on(e, f) }; } },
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
