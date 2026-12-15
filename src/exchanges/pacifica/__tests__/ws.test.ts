import * as zlib from 'zlib';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { ExchangeError } from '../../../core/errors';
import { PacificaClient } from '../client';
import { prepareMessage, verifySignature } from '../signing';
import { DeflateFrameDecoder, pacificaChannels, PacificaWsClient } from '../ws';

/** Server-side compressor that keeps its window across messages, like Pacifica's `?compress=deflate`. */
function makeCompressor() {
  const deflater = zlib.createDeflateRaw();
  return (text: string) =>
    new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      const onData = (c: Buffer) => chunks.push(c);
      deflater.on('data', onData);
      deflater.write(text);
      deflater.flush(zlib.constants.Z_SYNC_FLUSH, () => {
        deflater.off('data', onData);
        resolve(Buffer.concat(chunks));
      });
    });
}

describe('pacifica deflate frames', () => {
  it('decodes a stream of frames sharing one compression window', async () => {
    const compress = makeCompressor();
    const msgs = Array.from({ length: 5 }, (_, i) => JSON.stringify({ channel: 'bbo', data: { s: 'BTC', b: String(50000 + i) } }));
    const frames: Buffer[] = [];
    for (const m of msgs) frames.push(await compress(m));
    // later frames reference earlier ones, so a fresh inflater per frame would fail
    expect(() => zlib.inflateRawSync(frames[3])).toThrow();
    const dec = new DeflateFrameDecoder();
    const out = await Promise.all(frames.map((f) => dec.decode(f)));
    expect(out).toEqual(msgs);
    dec.close();
  });
});

describe('pacifica websocket client', () => {
  let server: WebSocketServer | undefined;
  afterEach(() => server?.close());

  function startServer(onMessage: (sock: ServerSocket, msg: Record<string, unknown>) => void): Promise<string> {
    return new Promise((resolve) => {
      server = new WebSocketServer({ port: 0 }, () => {
        const addr = server!.address() as { port: number };
        resolve(`ws://127.0.0.1:${addr.port}/ws`);
      });
      server.on('connection', (sock, req) => {
        (sock as unknown as { apiKey?: string }).apiKey = req.headers['pf-api-key'] as string | undefined;
        sock.on('message', (raw) => onMessage(sock, JSON.parse(raw.toString())));
      });
    });
  }

  it('subscribes, emits channel data and sends PF-API-KEY', async () => {
    let apiKey: string | undefined;
    const url = await startServer((sock, msg) => {
      apiKey = (sock as unknown as { apiKey?: string }).apiKey;
      if (msg.method === 'subscribe') {
        sock.send(JSON.stringify({ channel: 'subscribe', data: msg.params }));
        sock.send(JSON.stringify({ channel: 'bbo', data: { s: 'BTC', b: '1', a: '2' } }));
      }
    });
    const ws = new PacificaWsClient({ url, apiKey: 'k1', reconnect: false });
    const got = new Promise((resolve) => ws.on('bbo', resolve));
    ws.subscribe(pacificaChannels.bbo('BTC'));
    await ws.connect();
    expect(await got).toEqual({ s: 'BTC', b: '1', a: '2' });
    expect(apiKey).toBe('k1');
    ws.close();
  });

  it('trading requests resolve by id and reject on err', async () => {
    const received: Record<string, unknown>[] = [];
    const url = await startServer((sock, msg) => {
      received.push(msg);
      const params = msg.params as Record<string, Record<string, unknown>>;
      const type = Object.keys(params)[0];
      if (type === 'cancel_order') {
        sock.send(JSON.stringify({ code: 420, err: 'Order not found', id: msg.id, type, t: 1 }));
      } else {
        sock.send(JSON.stringify({ code: 200, data: { i: 645953, s: 'BTC' }, id: msg.id, type, t: 1, rl: { r: 1, q: 2, t: 3 } }));
      }
    });
    const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
    const client = new PacificaClient({ privateKey: bs58.encode(kp.secretKey) }, { now: () => 1716200000000 });
    const ws = new PacificaWsClient({ url, client, reconnect: false });
    const res = await ws.createMarketOrder({ symbol: 'BTC', side: 'bid', amount: '0.001', slippagePercent: '0.5' });
    expect(res).toMatchObject({ code: 200, data: { i: 645953 }, type: 'create_market_order' });
    const sent = received[0] as { id: string; params: { create_market_order: Record<string, unknown> } };
    expect(sent.id).toMatch(/^[0-9a-f-]{36}$/);
    const body = sent.params.create_market_order;
    const { account, signature, timestamp, expiry_window, ...data } = body;
    expect(account).toBe(bs58.encode(kp.publicKey));
    expect(verifySignature(prepareMessage('create_market_order', timestamp as number, expiry_window as number, data), signature as string, account as string)).toBe(true);

    const err = await ws.cancelOrder({ symbol: 'BTC', orderId: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect((err as ExchangeError).code).toBe(420);

    await ws.batchOrders([{ type: 'Cancel', params: { symbol: 'BTC', orderId: 2 } }]);
    expect(Object.keys((received[2] as { params: object }).params)).toEqual(['batch_orders']);
    ws.close();
  });

  it('WS order creation attaches no builder code when the client names none', async () => {
    const received: Array<{ id: string; params: Record<string, Record<string, unknown>> }> = [];
    const url = await startServer((sock, msg) => {
      received.push(msg as (typeof received)[number]);
      const type = Object.keys(msg.params as object)[0];
      sock.send(JSON.stringify({ code: 200, data: {}, id: msg.id, type, t: 1 }));
    });
    const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
    // no option, and a word that used to switch a default off: neither is a code
    for (const opts of [{}, { builderCode: 'none' }]) {
      const client = new PacificaClient({ privateKey: bs58.encode(kp.secretKey) }, opts);
      const ws = new PacificaWsClient({ url, client, reconnect: false });
      await ws.createLimitOrder({ symbol: 'BTC', side: 'bid', price: '1', amount: '1', tif: 'ALO' });
      await ws.batchOrders([{ type: 'CreateMarket', params: { symbol: 'ETH', side: 'ask', amount: '1' } }]);
      ws.close();
    }
    expect(received).toHaveLength(4);
    for (const frame of received) {
      const data = frame.params.create_order ?? (frame.params.batch_orders.actions as Array<{ data: Record<string, unknown> }>)[0].data;
      expect(data).not.toHaveProperty('builder_code');
      expect(data).not.toHaveProperty('fee_rate');
    }
  });

  it('WS order creation applies the REST client builderCode default like REST does', async () => {
    const received: Array<{ id: string; params: Record<string, Record<string, unknown>> }> = [];
    const url = await startServer((sock, msg) => {
      received.push(msg as (typeof received)[number]);
      const type = Object.keys(msg.params as object)[0];
      sock.send(JSON.stringify({ code: 200, data: {}, id: msg.id, type, t: 1 }));
    });
    const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
    const client = new PacificaClient({ privateKey: bs58.encode(kp.secretKey) }, { builderCode: 'MYCODE' });
    const ws = new PacificaWsClient({ url, client, reconnect: false });
    await ws.createLimitOrder({ symbol: 'BTC', side: 'bid', price: '1', amount: '1', tif: 'ALO' });
    await ws.createMarketOrder({ symbol: 'SOL-USDC', side: 'bid', amount: '1' });
    await ws.batchOrders([{ type: 'CreateMarket', params: { symbol: 'ETH', side: 'ask', amount: '1' } }]);
    expect(received[0].params.create_order.builder_code).toBe('MYCODE');
    expect(received[1].params.create_market_order.builder_code).toBeUndefined();
    const action = (received[2].params.batch_orders.actions as Array<{ data: Record<string, unknown> }>)[0];
    expect(action.data.builder_code).toBe('MYCODE');
    const { account, signature, timestamp, expiry_window, ...data } = received[0].params.create_order;
    expect(verifySignature(prepareMessage('create_order', timestamp as number, expiry_window as number, data), signature as string, account as string)).toBe(true);
    ws.close();
  });
});
