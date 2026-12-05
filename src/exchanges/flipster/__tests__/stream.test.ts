import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { runStream } from '../commands/stream';
import { signFlipster } from '../signing';
import { FlipsterStream } from '../ws';

const SECRET = 'test-secret-key';

/** Local stand-in for wss://trading-api.flipster.io/api/v1/stream: verifies the signed handshake. */
function startServer(onSubscribe: (ws: WebSocket, args: string[]) => void): Promise<{ url: string; server: WebSocketServer; seen: unknown[] }> {
  const seen: unknown[] = [];
  return new Promise((resolve) => {
    const server = new WebSocketServer({
      port: 0,
      verifyClient: (info, cb) => {
        const h = info.req.headers;
        const expected = signFlipster(SECRET, 'GET', '/api/v1/stream', String(h['api-expires']));
        if (h['api-key'] !== '3|key' || h['api-signature'] !== expected || info.req.url !== '/api/v1/stream') cb(false, 401, 'Unauthorized');
        else cb(true);
      },
    });
    server.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        seen.push(msg);
        if (msg.op === 'subscribe') onSubscribe(ws, msg.args);
      });
    });
    server.on('listening', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `ws://127.0.0.1:${port}/api/v1/stream`, server, seen });
    });
  });
}

describe('flipster stream (local server)', () => {
  let server: WebSocketServer | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it('authenticates, subscribes and stops after --count data messages', async () => {
    const started = await startServer((ws, args) => {
      ws.send(JSON.stringify({ op: 'subscribe', success: true }));
      for (let i = 0; i < 3; i++) {
        ws.send(JSON.stringify({ topic: args[0], ts: '1', data: [{ actionType: 'UPDATE', rows: [{ symbol: 'BTCUSDT.PERP', bidPrice: String(i) }] }] }));
      }
    });
    server = started.server;
    const lines: string[] = [];
    const stream = new FlipsterStream({ apiKey: '3|key', secretKey: SECRET }, { url: started.url });
    await runStream(['ticker.BTCUSDT.PERP'], { count: 2 }, { stream, write: (l) => lines.push(l) });
    expect(started.seen[0]).toEqual({ op: 'subscribe', args: ['ticker.BTCUSDT.PERP'] });
    const data = lines.map((l) => JSON.parse(l)).filter((m) => m.topic);
    expect(data).toHaveLength(2);
    expect(data[1].data[0].rows[0].bidPrice).toBe('1');
  });

  it('rejects when the handshake is refused', async () => {
    const started = await startServer(() => {});
    server = started.server;
    const stream = new FlipsterStream({ apiKey: '3|wrong', secretKey: SECRET }, { url: started.url });
    await expect(stream.connect()).rejects.toThrow(/401/);
  });

  it('resubscribes active topics after a reconnect', async () => {
    let connections = 0;
    const started = await startServer((ws) => {
      connections += 1;
      if (connections === 1) ws.terminate();
    });
    server = started.server;
    const stream = new FlipsterStream({ apiKey: '3|key', secretKey: SECRET }, { url: started.url, reconnect: true, reconnectDelayMs: 10 });
    stream.on('error', () => {});
    await stream.connect();
    const reconnected = new Promise<void>((r) => stream.once('open', () => r()));
    stream.subscribe(['account.position']);
    await reconnected;
    await new Promise((r) => setTimeout(r, 50));
    stream.close();
    expect(started.seen.filter((m) => (m as { op: string }).op === 'subscribe')).toEqual([
      { op: 'subscribe', args: ['account.position'] },
      { op: 'subscribe', args: ['account.position'] },
    ]);
  });
});
