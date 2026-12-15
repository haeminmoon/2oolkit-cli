import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { QfexClient } from '../client';
import { QfexAuthError, QfexDisconnectedError, QfexTimeoutError, QfexValidationError, QfexWsApiError } from '../errors';
import { classifyTradeFrame, QfexTradeSession, type OrderOutcome, type QfexTradeSessionOptions } from '../trade';

const SECRET = 'test-secret';
const SUB = '11111111-1111-4111-8111-111111111111';

/**
 * Fake trade gateway reproducing the frame shapes measured against production:
 * {"authenticated":bool}, {"subscribed":ch}, {"ack":{incoming_message}}, {"err":{…,incoming_message: object | raw text}},
 * order_response / fill_response / get_order_response / all_orders_response / twap_response.
 */
class FakeTradeServer {
  wss!: WebSocketServer;
  port = 0;
  received: any[] = [];
  urls: string[] = [];
  sockets: WebSocket[] = [];
  open = new Map<string, any>();
  silent = new Set<string>();
  market: 'full' | 'partial' | 'fillsAfterFinal' = 'full';
  /** Delays (ms) for successive get_user_orders replies; default 20. */
  ordersDelays: number[] = [];
  private ordersReplies = 0;
  private n = 0;

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.wss = new WebSocketServer({ port: 0 }, () => {
        this.port = (this.wss.address() as AddressInfo).port;
        resolve();
      });
      this.wss.on('connection', (ws, req) => {
        this.urls.push(req.url ?? '');
        this.sockets.push(ws);
        ws.on('message', (raw) => this.onMessage(ws, raw.toString()));
      });
    });
  }

  stop(): Promise<void> {
    this.sockets.forEach((s) => s.terminate());
    return new Promise((r) => this.wss.close(() => r()));
  }

  dropAll() {
    this.sockets.forEach((s) => s.terminate());
    this.sockets = [];
  }

  url() {
    return `ws://127.0.0.1:${this.port}`;
  }

  sent(type: string) {
    return this.received.filter((m) => m.type === type);
  }

  private send(ws: WebSocket, msg: unknown) {
    ws.send(JSON.stringify(msg));
  }

  private order(p: any, extra: object) {
    return {
      order_id: `oid-${++this.n}`,
      symbol: p.symbol,
      status: 'ACK',
      quantity: p.quantity,
      price: p.price,
      take_profit: 0,
      stop_loss: 0,
      side: p.side,
      type: p.order_type,
      time_in_force: p.order_time_in_force,
      user_id: 'u1',
      client_order_id: p.client_order_id ?? '',
      quantity_remaining: p.quantity,
      trade_id: null,
      ...extra,
    };
  }

  private fill(o: any, qty: number, price: number) {
    return { fill_response: { trade_id: `t-${++this.n}`, order_id: o.order_id, client_order_id: o.client_order_id, symbol: o.symbol, price, quantity: qty, side: o.side, fee: 0.01 } };
  }

  private onMessage(ws: WebSocket, raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    this.received.push(msg);
    const p = msg.params ?? {};
    switch (msg.type) {
      case 'auth': {
        const h = p.hmac ?? {};
        const ok =
          h.signature === createHmac('sha256', SECRET).update(`${h.nonce}:${h.unix_ts}`).digest('hex') && (!p.account_id || p.account_id === SUB);
        return this.send(ws, { authenticated: ok });
      }
      case 'subscribe':
        return p.channels.forEach((c: string) => this.send(ws, { subscribed: c }));
      case 'cancel_on_disconnect':
      case 'set_user_leverage':
      case 'cancel_stop_order':
        return this.send(ws, { ack: { incoming_message: msg } });
      case 'add_order': {
        if (this.silent.has(p.client_order_id)) return;
        if (p.symbol === 'BADSYM-USD') return this.send(ws, { err: { error_code: 'InvalidParameter', message: 'bad symbol', incoming_message: msg } });
        if (p.client_order_id === 'rawerr') return this.send(ws, { err: { error_code: 'InvalidJSONFormat', message: 'x', incoming_message: raw } });
        if (p.order_type === 'LIMIT' && p.price < 200) return this.send(ws, { order_response: this.order(p, { status: 'FAILED_MARGIN_CHECK' }) });
        // stop orders: reply like the docs example (`"client_order_id": ""`, TIF echoed, quantity_remaining = quantity)
        if (p.order_type === 'TAKE_PROFIT' || p.order_type === 'STOP_LOSS') return this.send(ws, { order_response: this.order(p, { client_order_id: '' }) });
        const o = this.order(p, {});
        this.send(ws, { order_response: o });
        if (p.order_type === 'MARKET') {
          const half = p.quantity / 2;
          if (this.market === 'partial') {
            this.send(ws, this.fill(o, half, 100));
            this.send(ws, { order_response: { ...o, status: 'IOC_PARTIALLY_FILLED', quantity_remaining: half } });
          } else if (this.market === 'fillsAfterFinal') {
            this.send(ws, { order_response: { ...o, status: 'FILLED', quantity_remaining: 0 } });
            setTimeout(() => {
              this.send(ws, this.fill(o, half, 100));
              this.send(ws, this.fill(o, half, 102));
            }, 40);
          } else {
            this.send(ws, this.fill(o, half, 100));
            this.send(ws, this.fill(o, half, 102));
            this.send(ws, { order_response: { ...o, status: 'FILLED', quantity_remaining: 0 } });
          }
        } else this.open.set(o.order_id, o);
        return;
      }
      case 'cancel_order': {
        const o = this.open.get(p.order_id);
        if (!o) return this.send(ws, { order_response: { order_id: p.order_id, symbol: p.symbol, status: 'NO_SUCH_ORDER', client_order_id: '' } });
        this.open.delete(p.order_id);
        return this.send(ws, { order_response: { ...o, status: 'CANCELLED' } });
      }
      case 'cancel_all_orders':
        for (const o of [...this.open.values()]) this.send(ws, { order_response: { ...o, status: 'CANCELLED' } });
        this.open.clear();
        return this.send(ws, { ack: { incoming_message: msg } });
      case 'modify_order': {
        const o = this.open.get(p.order_id);
        if (!o) return this.send(ws, { err: { error_code: 'InvalidParameter', message: 'order not found', incoming_message: msg } });
        this.open.delete(p.order_id);
        const next = { ...o, order_id: `oid-${++this.n}`, status: 'MODIFIED', price: p.price, quantity: p.quantity };
        this.open.set(next.order_id, next);
        return this.send(ws, { order_response: next });
      }
      case 'get_order': {
        const o = this.open.get(p.order_id);
        if (!o) return this.send(ws, { err: { error_code: 'InvalidParameter', message: 'order not found', incoming_message: msg } });
        return this.send(ws, { get_order_response: o });
      }
      case 'get_user_orders': {
        const tag = ++this.ordersReplies;
        const delay = this.ordersDelays[tag - 1] ?? 20;
        return setTimeout(() => this.send(ws, { all_orders_response: { orders: [...this.open.values()], twaps: [], tag } }), delay);
      }
      case 'get_user_leverage':
        return this.send(ws, { user_leverage_response: [{ id: 'l1', symbol: 'AAPL-USD', initial_margin: 0.1, maintenance_margin: 0.05, leverage: '10' }] });
      case 'get_user_trades':
        return this.send(ws, { user_trades_response: [] });
      case 'add_twap':
        return this.send(ws, { twap_response: { twap_id: 'tw-1', client_twap_id: p.client_twap_id, symbol: p.symbol, side: p.side, status: 'ACTIVE' } });
      case 'close_position': {
        const o = this.order({ symbol: p.symbol, side: 'SELL', order_type: 'LIMIT', order_time_in_force: 'IOC', quantity: 2, price: 99, client_order_id: p.client_order_id }, { reduce_only: true });
        this.send(ws, { order_response: o });
        this.send(ws, this.fill(o, 2, 99));
        return this.send(ws, { order_response: { ...o, status: 'FILLED', quantity_remaining: 0 } });
      }
      default:
        return;
    }
  }
}

let server: FakeTradeServer;
let sessions: QfexTradeSession[];

beforeEach(async () => {
  server = new FakeTradeServer();
  await server.start();
  sessions = [];
});

afterEach(async () => {
  await Promise.all(sessions.map((s) => s.close()));
  await server.stop();
});

function session(opts: Partial<QfexTradeSessionOptions> = {}) {
  const s = new QfexTradeSession({ apiKey: 'qfex_pub_test', secretKey: SECRET, url: server.url(), requestTimeoutMs: 2000, ...opts });
  sessions.push(s);
  return s;
}

const limit = (extra: object = {}) => ({ symbol: 'AAPL-USD', side: 'BUY' as const, orderType: 'LIMIT' as const, timeInForce: 'GTC' as const, quantity: '1', price: '300', ...extra });

describe('qfex trade session — connection', () => {
  it('connects with ?api_key=, a valid HMAC auth, builder code and account id, then subscribes; no cancel-on-disconnect by default', async () => {
    const s = session({ builderCode: 'bc-uuid', accountId: SUB, channels: ['order_responses', 'fills'] });
    await s.connect();
    expect(s.isReady()).toBe(true);
    expect(server.urls[0]).toBe('/?api_key=qfex_pub_test');
    const auth = server.sent('auth')[0];
    expect(auth.params).toMatchObject({ account_id: SUB, builder_code: 'bc-uuid', hmac: { public_key: 'qfex_pub_test' } });
    expect(server.sent('subscribe')[0].params).toEqual({ channels: ['order_responses', 'fills'] });
    expect(server.sent('cancel_on_disconnect')).toHaveLength(0);
  });

  it('sends no builder code unless one is named: left out, null, or a word that means none', async () => {
    for (const builderCode of [undefined, null, 'none', ' OFF ', '']) {
      const before = server.sent('auth').length;
      await session({ builderCode }).connect();
      const auth = server.sent('auth')[before];
      expect(auth.params, JSON.stringify(builderCode)).not.toHaveProperty('builder_code');
      expect(auth.params).toMatchObject({ hmac: { public_key: 'qfex_pub_test' } });
    }
  });

  it('a session made by a client carries the client\'s builder code, and none when the client has none', async () => {
    const open = async (builderCode?: string) => {
      const before = server.sent('auth').length;
      const client = new QfexClient({ apiKey: 'qfex_pub_test', secretKey: SECRET }, { endpoints: { trade: server.url() }, builderCode });
      const s = client.createTradeSession({ requestTimeoutMs: 2000 });
      sessions.push(s);
      await s.connect();
      return server.sent('auth')[before].params as Record<string, unknown>;
    };
    expect(await open()).not.toHaveProperty('builder_code'); // nothing is attached by default
    expect(await open('none')).not.toHaveProperty('builder_code');
    expect((await open('bc-uuid')).builder_code).toBe('bc-uuid');
  });

  it('arms cancel-on-disconnect only when asked', async () => {
    await session({ cancelOnDisconnect: true }).connect();
    expect(server.sent('cancel_on_disconnect')[0].params).toEqual({ cancel_on_disconnect: true });
  });

  it('authenticated:false rejects with QfexAuthError and does not reconnect', async () => {
    const s = session({ accountId: '22222222-2222-4222-8222-222222222222', autoReconnect: true });
    await expect(s.connect()).rejects.toBeInstanceOf(QfexAuthError);
    await new Promise((r) => setTimeout(r, 100));
    expect(server.sent('auth')).toHaveLength(1);
    expect(s.isReady()).toBe(false);
  });

  it('accepts the documented {"type":"auth","result":"success"} form too', () => {
    expect(classifyTradeFrame({ type: 'auth', result: 'success' })).toMatchObject({ kind: 'auth', data: { ok: true } });
    expect(classifyTradeFrame({ authenticated: false })).toMatchObject({ kind: 'auth', data: { ok: false } });
    expect(classifyTradeFrame({ type: 'Err', error_code: 'RateLimited', message: 'm', incoming_message: {} }).kind).toBe('error');
  });

  it('requests before connect fail fast', async () => {
    await expect(session().placeOrder(limit())).rejects.toBeInstanceOf(QfexDisconnectedError);
  });

  it('close() resolves promptly and fails in-flight requests as disconnected', async () => {
    const s = session();
    await s.connect();
    server.silent.add('ghost');
    const p = s.placeOrder(limit({ clientOrderId: 'ghost' }), { timeoutMs: 5000 });
    const t0 = Date.now();
    await s.close();
    expect(Date.now() - t0).toBeLessThan(1600);
    await expect(p).rejects.toBeInstanceOf(QfexDisconnectedError);
    expect(s.isReady()).toBe(false);
  });

  it('auto-reconnects after a drop and re-subscribes; in-flight requests fail as unknown', async () => {
    const s = session({ autoReconnect: true, channels: ['order_responses'] });
    await s.connect();
    server.silent.add('inflight');
    const p = s.placeOrder(limit({ clientOrderId: 'inflight' }), { timeoutMs: 5000 });
    const ready = new Promise<void>((r) => s.once('ready', () => r()));
    server.dropAll();
    await expect(p).rejects.toBeInstanceOf(QfexDisconnectedError);
    await ready;
    expect(server.sent('auth')).toHaveLength(2);
    expect(server.sent('subscribe')).toHaveLength(2);
    const r = await s.placeOrder(limit());
    expect(r.accepted).toBe(true);
  }, 10_000);
});

describe('qfex trade session — orders', () => {
  it('limit order: ACK correlated by client_order_id; concurrent orders get their own replies', async () => {
    const s = session();
    await s.connect();
    const [a, b] = await Promise.all([s.placeOrder(limit({ clientOrderId: 'a-1', price: '301' })), s.placeOrder(limit({ clientOrderId: 'b-1', price: '302' }))]);
    expect(a).toMatchObject({ accepted: true, clientOrderId: 'a-1', status: 'ACK' });
    expect(a.order?.price).toBe(301);
    expect(b.order?.price).toBe(302);
    expect(server.sent('add_order')[0].params).toMatchObject({ quantity: 1, price: 301, reduce_only: false, client_order_id: 'a-1' });
  });

  it('engine rejection resolves accepted:false (not an exception)', async () => {
    const s = session();
    await s.connect();
    const r = await s.placeOrder(limit({ price: '100' }));
    expect(r).toMatchObject({ accepted: false, rejectReason: 'FAILED_MARGIN_CHECK' });
  });

  it('pre-validation error frames match by client_order_id, also when incoming_message is the raw text', async () => {
    const s = session();
    await s.connect();
    const a = await s.placeOrder(limit({ symbol: 'BADSYM-USD', clientOrderId: 'bad-1' }));
    expect(a).toMatchObject({ accepted: false, rejectReason: 'InvalidParameter: bad symbol' });
    const b = await s.placeOrder(limit({ clientOrderId: 'rawerr' }));
    expect(b.accepted).toBe(false);
    expect(b.error?.error_code).toBe('InvalidJSONFormat');
  });

  it('no reply → QfexTimeoutError (unknown outcome, never disguised as a rejection); duplicate in-flight ids rejected', async () => {
    const s = session();
    await s.connect();
    server.silent.add('ghost');
    const p = s.placeOrder(limit({ clientOrderId: 'ghost' }), { timeoutMs: 150 });
    await expect(s.placeOrder(limit({ clientOrderId: 'ghost' }))).rejects.toBeInstanceOf(QfexValidationError);
    await expect(p).rejects.toBeInstanceOf(QfexTimeoutError);
  });

  it('cancel: CANCELLED, unknown id → NO_SUCH_ORDER', async () => {
    const s = session();
    await s.connect();
    const placed = await s.placeOrder(limit());
    const c = (await s.cancelOrder({ symbol: 'AAPL-USD', id: placed.order!.order_id })) as { status: string };
    expect(c.status).toBe('CANCELLED');
    const n = (await s.cancelOrder({ symbol: 'AAPL-USD', id: 'nope' })) as { status: string };
    expect(n.status).toBe('NO_SUCH_ORDER');
    expect(server.sent('cancel_order')[0].params).toEqual({ order_id: placed.order!.order_id, symbol: 'AAPL-USD', cancel_order_id_type: 'order_id' });
  });

  it('cancel-all: acked, open orders gone', async () => {
    const s = session();
    await s.connect();
    await s.placeOrder(limit());
    await s.placeOrder(limit({ price: '321' }));
    const res = await s.cancelAllOrders('AAPL-USD');
    expect(res.ok).toBe(true);
    expect(server.sent('cancel_all_orders')[0].params).toEqual({ symbol: 'AAPL-USD' });
    expect((await s.getUserOrders()).orders).toHaveLength(0);
  });

  it('modify: MODIFIED with a NEW order id; unknown order → QfexWsApiError', async () => {
    const s = session();
    await s.connect();
    const placed = await s.placeOrder(limit());
    const m = await s.modifyOrder({ orderId: placed.order!.order_id, symbol: 'AAPL-USD', side: 'BUY', orderType: 'LIMIT', reduceOnly: false, quantity: '2', price: '305' });
    expect(m.status).toBe('MODIFIED');
    expect(m.order_id).not.toBe(placed.order!.order_id);
    await expect(
      s.modifyOrder({ orderId: 'missing', symbol: 'AAPL-USD', side: 'BUY', orderType: 'LIMIT', reduceOnly: false, quantity: '1', price: '1' }),
    ).rejects.toBeInstanceOf(QfexWsApiError);
  });

  it('get_order: found (get_order_response) or null on "order not found"', async () => {
    const s = session();
    await s.connect();
    const placed = await s.placeOrder(limit());
    expect((await s.getOrder('AAPL-USD', placed.order!.order_id))?.order_id).toBe(placed.order!.order_id);
    expect(await s.getOrder('AAPL-USD', 'missing')).toBeNull();
  });

  it('queries sharing nothing run concurrently; same-key queries are serialized', async () => {
    const s = session();
    await s.connect();
    await s.placeOrder(limit());
    const [o1, lev, o2] = await Promise.all([s.getUserOrders(), s.getLeverage(), s.getUserOrders({ symbol: 'AAPL-USD' })]);
    expect(o1.orders).toHaveLength(1);
    expect(o2.orders).toHaveLength(1);
    expect(lev[0].leverage).toBe('10');
  });

  it('a late reply to a timed-out query is not handed to the next query of the same kind', async () => {
    server.ordersDelays = [150, 0];
    const s = session({ requestTimeoutMs: 60 });
    await s.connect();
    await expect(s.getUserOrders()).rejects.toBeInstanceOf(QfexTimeoutError);
    const tags: number[] = [];
    s.on('message', (m: any) => m.all_orders_response && tags.push(m.all_orders_response.tag));
    const second = await s.getUserOrders();
    expect(second.orders).toEqual([]);
    // the second request was only sent once the orphaned first reply (tag 1) had arrived and been dropped
    expect(tags).toEqual([1, 2]);
    expect(server.sent('get_user_orders')).toHaveLength(2);
  });

  it('market order: waits for the terminal status and aggregates fills exactly', async () => {
    const s = session({ channels: ['order_responses', 'fills'] });
    await s.connect();
    const r = await s.placeOrderAndWait({ symbol: 'AAPL-USD', side: 'BUY', orderType: 'MARKET', timeInForce: 'IOC', quantity: '2' });
    expect(r).toMatchObject({ accepted: true, finalized: true, status: 'FILLED', fillsComplete: true });
    expect(r.summary).toMatchObject({ fills: 2, filledQuantity: '2', averagePrice: '101' });
  });

  it('GTC order with a short settle window: returns while still resting (finalized:false)', async () => {
    // A 10 s request timeout keeps the "returned after the 100 ms window, not the fallback" check robust under load.
    const s = session({ channels: ['order_responses', 'fills'], requestTimeoutMs: 10_000 });
    await s.connect();
    const t0 = Date.now();
    const r = await s.placeOrderAndWait(limit(), { terminalWaitMs: 100 });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r).toMatchObject({ accepted: true, finalized: false, status: 'ACK' });
    expect(r.summary.fills).toBe(0);
  });

  it('market order: fills arriving after FILLED are still collected', async () => {
    server.market = 'fillsAfterFinal';
    const s = session({ channels: ['order_responses', 'fills'] });
    await s.connect();
    const r = await s.placeOrderAndWait({ symbol: 'AAPL-USD', side: 'SELL', orderType: 'MARKET', timeInForce: 'IOC', quantity: '2' });
    expect(r.summary.filledQuantity).toBe('2');
    expect(r.fillsComplete).toBe(true);
  });

  it('market order: partial IOC fill', async () => {
    server.market = 'partial';
    const s = session({ channels: ['order_responses', 'fills'] });
    await s.connect();
    const r = await s.placeOrderAndWait({ symbol: 'AAPL-USD', side: 'BUY', orderType: 'MARKET', timeInForce: 'IOC', quantity: '2' });
    expect(r.status).toBe('IOC_PARTIALLY_FILLED');
    expect(r.summary.filledQuantity).toBe('1');
  });

  it('close_position with wait: engine IOC correlated by client id, fills summarized', async () => {
    const s = session({ channels: ['order_responses', 'fills'] });
    await s.connect();
    const r = (await s.closePosition('AAPL-USD', { wait: true, clientOrderId: 'close-1' })) as OrderOutcome;
    expect(server.sent('close_position')[0].params).toEqual({ symbol: 'AAPL-USD', client_order_id: 'close-1' });
    expect(r).toMatchObject({ accepted: true, finalized: true, status: 'FILLED' });
    expect(r.summary.filledQuantity).toBe('2');
  });

  it('TWAP, leverage, stop cancel, trades and raw requests', async () => {
    const s = session();
    await s.connect();
    const tw = await s.addTwap({ symbol: 'AAPL-USD', side: 'BUY', totalQuantity: '1', numOrders: 2, orderIntervalSecs: 30, clientTwapId: 'tw-c' });
    expect(tw.twap_id).toBe('tw-1');
    await expect(s.setLeverage('AAPL-USD', '5')).resolves.toBeTruthy();
    expect(server.sent('set_user_leverage')[0].params).toEqual({ symbol: 'AAPL-USD', leverage: 5 });
    await expect(s.cancelStopOrder('stop-1')).resolves.toBeTruthy();
    expect(await s.getUserTrades({ startTs: 1 })).toEqual([]);
    expect(server.sent('get_user_trades')[0].params).toEqual({ start_ts: 1 });
    const raw = (await s.requestRaw('get_user_orders', {})) as Record<string, unknown>;
    expect(raw).toHaveProperty('all_orders_response');
  });

  it('stop order: a reply without client_order_id (docs example) is matched by symbol, side and stop type', async () => {
    const s = session();
    await s.connect();
    const r = await s.placeStopOrder({ symbol: 'AAPL-USD', side: 'SELL', stopType: 'STOP_LOSS', quantity: '1', triggerPrice: '250', clientOrderId: 'sl-x' });
    expect(r).toMatchObject({ accepted: true, clientOrderId: 'sl-x', status: 'ACK' });
    expect(r.order).toMatchObject({ type: 'STOP_LOSS', side: 'SELL', client_order_id: '' });
    expect(server.sent('add_order')[0].params).toEqual({
      symbol: 'AAPL-USD',
      side: 'SELL',
      order_type: 'STOP_LOSS',
      order_time_in_force: 'GTC',
      quantity: 1,
      price: 250,
      client_order_id: 'sl-x',
    });
  });

  it('stop order: an un-tagged reply for another stop (different side) is not taken as ours', async () => {
    const s = session();
    await s.connect();
    server.silent.add('tp-mine');
    const p = s.placeStopOrder({ symbol: 'AAPL-USD', side: 'BUY', stopType: 'TAKE_PROFIT', quantity: '1', triggerPrice: '150', clientOrderId: 'tp-mine' }, { timeoutMs: 200 });
    await new Promise((r) => setTimeout(r, 20));
    server.sockets[0].send(JSON.stringify({ order_response: { order_id: 'x', symbol: 'AAPL-USD', status: 'ACK', side: 'SELL', type: 'TAKE_PROFIT', client_order_id: '' } }));
    await expect(p).rejects.toBeInstanceOf(QfexTimeoutError);
  });

  it('modify_order forwards the optional previous_* fields', async () => {
    const s = session();
    await s.connect();
    const placed = await s.placeOrder(limit());
    await s.modifyOrder({
      orderId: placed.order!.order_id,
      symbol: 'AAPL-USD',
      side: 'BUY',
      orderType: 'LIMIT',
      reduceOnly: false,
      quantity: '1',
      price: '305',
      previousRequestId: 'req-1',
      previousOrderMargin: 100,
    });
    expect(server.sent('modify_order')[0].params).toMatchObject({ previous_request_id: 'req-1', previous_order_margin: 100, reduce_only: false });
  });

  it('an error frame without incoming_message fails the single in-flight request', async () => {
    const s = session();
    await s.connect();
    server.silent.add('rl');
    const p = s.placeOrder(limit({ clientOrderId: 'rl' }), { timeoutMs: 2000 });
    await new Promise((r) => setTimeout(r, 20));
    server.sockets[0].send(JSON.stringify({ type: 'Err', error_code: 'RateLimited', message: 'retry after 1 seconds', incoming_message: {} }));
    await expect(p).rejects.toBeInstanceOf(QfexWsApiError);
  });
});
