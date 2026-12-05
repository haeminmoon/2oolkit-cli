import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { generateLighterApiKey, LighterSigner } from '../signing';
import { buildSubscribeMessage, isMessageFor, LighterOrderBookState, LighterWsClient } from '../ws';

let server: WebSocketServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function startServer(onText: (ws: WebSocket, text: string, connIndex: number) => void) {
  const conns: WebSocket[] = [];
  server = new WebSocketServer({ port: 0 });
  server.on('connection', (ws) => {
    const idx = conns.push(ws) - 1;
    ws.send(JSON.stringify({ type: 'connected', session_id: String(idx) }));
    ws.on('message', (d) => onText(ws, d.toString(), idx));
  });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, conns };
}

describe('LighterWsClient', () => {
  it('subscribes after "connected", adds auth to private channels, delivers messages', async () => {
    const received: Record<string, unknown>[] = [];
    const { url } = startServer((ws, text) => {
      const m = JSON.parse(text);
      received.push(m);
      if (m.type === 'subscribe') ws.send(JSON.stringify({ type: `subscribed/${m.channel.split('/')[0]}`, channel: m.channel.replace(/\//g, ':') }));
    });
    const msgs: Record<string, unknown>[] = [];
    const c = new LighterWsClient({ url, authToken: () => 'tok', onMessage: (m) => msgs.push(m), reconnect: false });
    c.subscribe({ channel: 'ticker/0' });
    c.subscribe({ channel: 'account_all_orders/7', auth: true });
    c.subscribe({ channel: 'market_stats', params: { market_ids: [0, 1] } });
    await c.connect();
    await until(() => msgs.length === 3);
    expect(received).toEqual([
      { type: 'subscribe', channel: 'ticker/0' },
      { type: 'subscribe', channel: 'account_all_orders/7', auth: 'tok' },
      { type: 'subscribe', channel: 'market_stats', market_ids: [0, 1] },
    ]);
    expect(isMessageFor(msgs[0], 'ticker/0')).toBe(true);
    c.close();
  });

  it('sends transactions with tx_info spliced verbatim (64-bit integers intact) and resolves by id', async () => {
    let raw = '';
    const { url } = startServer((ws, text) => {
      raw = text;
      const m = JSON.parse(text);
      if (m.type === 'jsonapi/sendtx') ws.send(JSON.stringify({ type: 'jsonapi/sendtx', data: { id: m.data.id, code: 200, tx_hash: 'abc' } }));
      if (m.type === 'jsonapi/sendtxbatch') ws.send(JSON.stringify({ id: m.data.id, error: { code: 21514, message: 'maximum 50 transactions allowed per batch' } }));
    });
    const c = new LighterWsClient({ url, reconnect: false });
    await c.connect();
    const signer = new LighterSigner({ privateKey: generateLighterApiKey().privateKey, chainId: 304, accountIndex: 1, apiKeyIndex: 4 });
    const tx = signer.signCancelOrder({ marketIndex: 0, index: '34058472731072770' }, { nonce: 1 });
    const res = (await c.sendTx(tx, 'r1')) as { data: { tx_hash: string } };
    expect(res.data.tx_hash).toBe('abc');
    expect(raw).toContain(`"tx_info":${tx.txInfo}`);
    expect(raw).toContain('"Index":34058472731072770,');
    expect(raw.startsWith('{"type":"jsonapi/sendtx","data":{"id":"r1","tx_type":15,')).toBe(true);
    await expect(c.sendTxBatch([tx], 'b1')).rejects.toThrow(/21514/);
    expect(JSON.parse(raw).data.tx_infos).toBe(JSON.stringify([tx.txInfo]));
    c.close();
  });

  it('reconnects and resubscribes on a shutdown notice', async () => {
    const subsPerConn: string[][] = [];
    const { url, conns } = startServer((ws, text, idx) => {
      const m = JSON.parse(text);
      if (m.type === 'subscribe') (subsPerConn[idx] ??= []).push(m.channel);
    });
    const c = new LighterWsClient({ url });
    c.subscribe({ channel: 'trade/1' });
    await c.connect();
    await until(() => subsPerConn[0]?.length === 1);
    conns[0].send(JSON.stringify({ type: 'shutdown', close_in_ms: 5000 }));
    await until(() => subsPerConn[1]?.length === 1);
    expect(subsPerConn[1]).toEqual(['trade/1']);
    c.close();
  });

  it('graceful shutdown: keeps forwarding the old connection until the new snapshot, then closes it (no duplicates)', async () => {
    const { url, conns } = startServer((ws, text, idx) => {
      const m = JSON.parse(text);
      if (m.type !== 'subscribe') return;
      // the new connection answers with the snapshot only when told to (below)
      if (idx === 0) ws.send(JSON.stringify({ type: 'subscribed/trade', channel: 'trade:1', seq: 'old-snap' }));
    });
    const got: string[] = [];
    const control: string[] = [];
    const c = new LighterWsClient({ url, onMessage: (m) => got.push(String(m.seq)), onControl: (m) => control.push(String(m.type)) });
    c.subscribe({ channel: 'trade/1' });
    await c.connect();
    await until(() => got.length === 1);
    conns[0].send(JSON.stringify({ type: 'shutdown', close_in_ms: 5000 }));
    await until(() => conns.length === 2 && conns[1].readyState === 1);
    await until(() => c.isReady());
    conns[0].send(JSON.stringify({ type: 'update/trade', channel: 'trade:1', seq: 'old-1' })); // still forwarded
    await until(() => got.includes('old-1'));
    conns[1].send(JSON.stringify({ type: 'subscribed/trade', channel: 'trade:1', seq: 'new-snap' })); // switch over
    await until(() => got.includes('new-snap'));
    conns[0].send(JSON.stringify({ type: 'update/trade', channel: 'trade:1', seq: 'old-2' })); // must be skipped
    conns[1].send(JSON.stringify({ type: 'update/trade', channel: 'trade:1', seq: 'new-1' }));
    await until(() => got.includes('new-1'));
    await until(() => conns[0].readyState === 3); // old connection closed by the client
    expect(got).toEqual(['old-snap', 'old-1', 'new-snap', 'new-1']);
    expect(control).toEqual(['shutdown']);
    c.close();
  });

  it('control frames (authenticated) are not data; header connection auth; ?readonly=true', async () => {
    let headers: Record<string, unknown> = {};
    let path = '';
    server = new WebSocketServer({ port: 0 });
    server.on('connection', (ws, req) => {
      headers = req.headers;
      path = req.url ?? '';
      ws.send(JSON.stringify({ type: 'connected' }));
      ws.send(JSON.stringify({ type: 'authenticated' }));
    });
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/stream`;
    const data: unknown[] = [];
    const control: unknown[] = [];
    const c = new LighterWsClient({ url, authToken: () => 'tok', authenticateConnection: true, readonly: true, reconnect: false, onMessage: (m) => data.push(m), onControl: (m) => control.push(m) });
    await c.connect();
    await until(() => control.length === 1);
    expect(headers.authorization).toBe('tok');
    expect(path).toBe('/stream?readonly=true');
    expect(data).toEqual([]);
    c.close();
  });

  it('message connection auth sends {"type":"auth"} after connected', async () => {
    const msgs: Record<string, unknown>[] = [];
    const { url } = startServer((_ws, text) => msgs.push(JSON.parse(text)));
    const c = new LighterWsClient({ url, authToken: () => 'tok', authenticateConnection: 'message', reconnect: false });
    await c.connect();
    await until(() => msgs.length === 1);
    expect(msgs[0]).toEqual({ type: 'auth', auth: 'tok' });
    c.close();
  });

  it('partial unsubscribe keeps the remaining market_ids for resubscription; caps are enforced', async () => {
    const { url } = startServer(() => undefined);
    const c = new LighterWsClient({ url, reconnect: false });
    c.subscribe({ channel: 'market_stats', params: { market_ids: [0, 1, 2] } });
    c.unsubscribe('market_stats', { market_ids: [1] });
    expect(c.subscriptions()).toEqual([{ channel: 'market_stats', params: { market_ids: [0, 2] } }]);
    c.unsubscribe('market_stats', { market_ids: [0, 2] });
    expect(c.subscriptions()).toEqual([]);
    expect(() => c.subscribe({ channel: 'market_stats', params: { market_ids: Array.from({ length: 501 }, (_, i) => i) } })).toThrow(/500/);
    await expect(c.sendTxBatch(Array.from({ length: 51 }, () => ({ txType: 15, txInfo: '{}' })))).rejects.toThrow(/1-50/);
    c.close();
  });

  it('an error frame without id rejects the single in-flight request (not a 10 s timeout)', async () => {
    const { url } = startServer((ws, text) => {
      const m = JSON.parse(text);
      if (m.type === 'jsonapi/sendtx') ws.send(JSON.stringify({ error: { code: 21120, message: 'invalid signature' } }));
    });
    const c = new LighterWsClient({ url, reconnect: false });
    await c.connect();
    const t0 = Date.now();
    await expect(c.sendTx({ txType: 15, txInfo: '{}' }, 'x1')).rejects.toThrow(/21120/);
    expect(Date.now() - t0).toBeLessThan(2000);
    c.close();
  });

  it('account_orders answers on "account_orders:{MARKET_INDEX}" (docs)', () => {
    expect(isMessageFor({ channel: 'account_orders:0' }, 'account_orders/0/123')).toBe(true);
    expect(isMessageFor({ channel: 'account_orders:1' }, 'account_orders/0/123')).toBe(false);
    expect(isMessageFor({ channel: 'order_book:0' }, 'order_book/0')).toBe(true);
  });

  it('builds subscribe messages', () => {
    expect(buildSubscribeMessage({ channel: 'account_tx/5', auth: true }, 't')).toEqual({ type: 'subscribe', channel: 'account_tx/5', auth: 't' });
    expect(buildSubscribeMessage({ channel: 'market_stats/all', params: { partial: true } })).toEqual({ type: 'subscribe', channel: 'market_stats/all', partial: true });
  });
});

describe('LighterOrderBookState', () => {
  it('applies the snapshot and deltas, removes zero levels, detects nonce gaps', () => {
    const b = new LighterOrderBookState();
    expect(b.apply({ type: 'update/order_book', order_book: { asks: [], bids: [], nonce: 5, begin_nonce: 4 } })).toBe('ignored');
    b.apply({
      type: 'subscribed/order_book',
      order_book: { asks: [{ price: '101', size: '1' }, { price: '100.5', size: '2' }], bids: [{ price: '99', size: '3' }, { price: '100', size: '1' }], nonce: 10 },
    });
    expect(b.snapshot(1)).toEqual({ asks: [{ price: '100.5', size: '2' }], bids: [{ price: '100', size: '1' }], nonce: 10 });
    expect(b.apply({ type: 'update/order_book', order_book: { asks: [{ price: '100.5', size: '0' }], bids: [{ price: '100', size: '4' }], nonce: 12, begin_nonce: 10 } })).toBe('ok');
    expect(b.snapshot(2)).toEqual({ asks: [{ price: '101', size: '1' }], bids: [{ price: '100', size: '4' }, { price: '99', size: '3' }], nonce: 12 });
    expect(b.apply({ type: 'update/order_book', order_book: { asks: [], bids: [], nonce: 20, begin_nonce: 15 } })).toBe('gap');
    expect(b.nonce).toBe(-1);
  });
});
