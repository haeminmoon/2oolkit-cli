import { EventEmitter } from 'events';
import { createPrivateKey, createPublicKey, verify } from 'crypto';
import { describe, expect, it } from 'vitest';
import { BinanceApiError } from '../base';
import { BinanceClient } from '../client';
import { BinanceSigner, wsSignaturePayload } from '../signing';
import { BinanceCoinmWsApi, BinanceFuturesWsApi, BinanceSpotWsApi, CM_WS_METHODS, SPOT_WS_METHODS, UM_WS_METHODS, wsApiUrl, type WsApiSocket } from '../wsapi';

/** Official vectors: Spot WebSocket API "SIGNED request example (HMAC)"; FIX API Ed25519 example key. */
const DOC_SECRET = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j';
const DOC_API_KEY = 'vmPUZE6mv9SD5VNHk4HlWFsOr6aKE2zvsw0MuIgwCIPy6utIco14y7Ju91duEh8A';
const FIX_ED25519 = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIIJEYWtGBrhACmb9Dvy+qa8WEf0lQOl1s4CLIAB9m89u\n-----END PRIVATE KEY-----';

class FakeSocket extends EventEmitter implements WsApiSocket {
  readyState = 0;
  sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
  /** Reply automatically (default: status 200 echoing the method). */
  reply?: (req: { id: string; method: string; params: Record<string, unknown> }) => unknown;
  constructor(readonly url: string) {
    super();
    setTimeout(() => {
      this.readyState = 1;
      this.emit('open');
    }, 0);
  }
  send(data: string) {
    const req = JSON.parse(data);
    this.sent.push(req);
    const res = this.reply ? this.reply(req) : { id: req.id, status: 200, result: { method: req.method } };
    if (res !== undefined) setTimeout(() => this.emit('message', Buffer.from(JSON.stringify(res))), 0);
  }
  push(msg: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
  close() {
    this.readyState = 3;
    this.emit('close', 1000, Buffer.from('bye'));
  }
}

function fake() {
  const sockets: FakeSocket[] = [];
  return { sockets, socketFactory: (url: string) => (sockets.push(new FakeSocket(url)), sockets[sockets.length - 1]) };
}

describe('binance WebSocket API: request building (signing)', () => {
  it('SIGNED: matches the official HMAC example (params sorted, unencoded, apiKey + timestamp added)', () => {
    const api = new BinanceSpotWsApi({ apiKey: DOC_API_KEY, secretKey: DOC_SECRET }, { now: () => 1645423376532 });
    const frame = api.buildRequest('order.place', { symbol: 'BTCUSDT', side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.01000000', price: '52000.00', recvWindow: 100 }, undefined, 'x');
    expect(frame.method).toBe('order.place');
    expect(frame.params).toMatchObject({ apiKey: DOC_API_KEY, timestamp: 1645423376532, recvWindow: 100 });
    expect(frame.params.signature).toBe('aa1b5712c094bc4e57c05a1a5c1fd8d88dcd628338ea863fec7b88e59fe2db24');
  });

  it('SIGNED with an Ed25519 key: base64 signature over the sorted payload verifies with the public key', () => {
    const api = new BinanceSpotWsApi({ apiKey: 'k', privateKey: FIX_ED25519 }, { now: () => 1700000000000, recvWindow: 5000 });
    const frame = api.buildRequest('account.status', { omitZeroBalances: true });
    expect(wsSignaturePayload(frame.params)).toBe('apiKey=k&omitZeroBalances=true&recvWindow=5000&timestamp=1700000000000');
    const pub = createPublicKey(createPrivateKey(FIX_ED25519));
    expect(verify(null, Buffer.from(wsSignaturePayload(frame.params)), pub, Buffer.from(String(frame.params.signature), 'base64'))).toBe(true);
  });

  it('NONE sends params only; KEY (futures USER_STREAM) adds apiKey without a signature', () => {
    const spot = new BinanceSpotWsApi({ apiKey: 'k', secretKey: 's' });
    expect(spot.buildRequest('depth', { symbol: 'BTCUSDT', limit: 5, skip: undefined }).params).toEqual({ symbol: 'BTCUSDT', limit: 5 });
    const um = new BinanceFuturesWsApi({ apiKey: 'k' });
    expect(um.buildRequest('userDataStream.start').params).toEqual({ apiKey: 'k' });
    expect(() => new BinanceFuturesWsApi({}).buildRequest('userDataStream.ping')).toThrow(/apiKey/);
  });

  it('user data filter is canonicalised (sorted keys) before signing', () => {
    const api = new BinanceSpotWsApi({ apiKey: 'k', secretKey: 's' }, { now: () => 1 });
    const frame = api.buildRequest('userDataStream.subscribe.signature', { filter: { s: ['BTCUSDT'], e: ['executionReport'] } });
    expect(wsSignaturePayload(frame.params)).toBe('apiKey=k&filter={"e":["executionReport"],"s":["BTCUSDT"]}&timestamp=1');
    expect(frame.params.signature).toBe(new BinanceSigner({ secretKey: 's' }).sign(wsSignaturePayload(frame.params)));
  });

  it('session.logon requires an Ed25519 key; after logon signed requests omit apiKey/signature but keep timestamp', async () => {
    expect(() => new BinanceSpotWsApi({ apiKey: 'k', secretKey: 's' }).buildRequest('session.logon')).toThrow(/Ed25519/);
    const f = fake();
    const api = new BinanceSpotWsApi({ apiKey: 'k', privateKey: FIX_ED25519 }, { now: () => 42, socketFactory: f.socketFactory });
    await api.sessionLogon();
    expect(f.sockets[0].sent[0].params).toMatchObject({ apiKey: 'k', timestamp: 42 });
    expect(api.sessionAuthenticated).toBe(true);
    await api.orderStatus({ symbol: 'BTCUSDT', orderId: 1 });
    expect(f.sockets[0].sent[1].params).toEqual({ symbol: 'BTCUSDT', orderId: 1, timestamp: 42 });
    await api.sessionLogout();
    expect(api.sessionAuthenticated).toBe(false);
    api.close();
  });
});

describe('binance WebSocket API: transport', () => {
  it('resolves result, keeps rateLimits, rejects error responses with BinanceApiError', async () => {
    const f = fake();
    const api = new BinanceFuturesWsApi({}, { socketFactory: f.socketFactory });
    const pending = api.depth({ symbol: 'BTCUSDT', limit: 5 });
    await new Promise((r) => setTimeout(r, 5));
    const s = f.sockets[0];
    s.reply = (req) => (req.method === 'ticker.price' ? { id: req.id, status: 400, error: { code: -1121, msg: 'Invalid symbol.' } } : undefined);
    expect(await pending).toEqual({ method: 'depth' });
    const err = (await api.tickerPrice({ symbol: 'NOPE' }).catch((e: unknown) => e)) as BinanceApiError;
    expect(err).toBeInstanceOf(BinanceApiError);
    expect([err.code, err.status]).toEqual([-1121, 400]);
    s.reply = (req) => ({ id: req.id, status: 200, result: { ok: 1 }, rateLimits: [{ rateLimitType: 'REQUEST_WEIGHT', count: 7 }] });
    await api.tickerBook();
    expect(api.lastRateLimits).toEqual([{ rateLimitType: 'REQUEST_WEIGHT', count: 7 }]);
    expect(f.sockets).toHaveLength(1);
    api.close();
  });

  it('routes pushed events and id-less errors; close rejects pending requests', async () => {
    const f = fake();
    const events: unknown[] = [];
    const errors: Error[] = [];
    const api = new BinanceSpotWsApi({}, { socketFactory: f.socketFactory, onEvent: (e) => events.push(e), onError: (e) => errors.push(e) });
    await api.connect();
    const s = f.sockets[0];
    s.push({ subscriptionId: 0, event: { e: 'executionReport', s: 'BTCUSDT' } });
    s.push({ id: null, status: 401, error: { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' } });
    expect(events).toEqual([{ subscriptionId: 0, event: { e: 'executionReport', s: 'BTCUSDT' } }]);
    expect(errors[0].message).toMatch(/-?Invalid API-key/);
    s.reply = () => undefined; // never answers
    const p = api.ping();
    await new Promise((r) => setTimeout(r, 5));
    s.close();
    await expect(p).rejects.toThrow(/closed/);
  });

  it('times out requests without a response', async () => {
    const f = fake();
    const api = new BinanceSpotWsApi({}, { socketFactory: f.socketFactory, timeoutMs: 20 });
    await api.connect();
    f.sockets[0].reply = () => undefined;
    await expect(api.time()).rejects.toThrow(/timed out: time/);
  });

  it('URLs per product/env and returnRateLimits=false', () => {
    expect(wsApiUrl('spot')).toBe('wss://ws-api.binance.com:443/ws-api/v3');
    expect(wsApiUrl('futures')).toBe('wss://ws-fapi.binance.com/ws-fapi/v1');
    expect(wsApiUrl('coinm')).toBe('wss://ws-dapi.binance.com/ws-dapi/v1');
    expect(wsApiUrl('spot', 'testnet')).toBe('wss://ws-api.testnet.binance.vision/ws-api/v3');
    expect(wsApiUrl('spot', 'demo')).toBe('wss://demo-ws-api.binance.com/ws-api/v3');
    expect(wsApiUrl('futures', 'testnet')).toBe('wss://testnet.binancefuture.com/ws-fapi/v1');
    expect(new BinanceCoinmWsApi({}, { returnRateLimits: false }).url).toBe('wss://ws-dapi.binance.com/ws-dapi/v1?returnRateLimits=false');
  });
});

describe('binance WebSocket API: typed methods send their documented method name and security', () => {
  async function sweep(api: BinanceSpotWsApi | BinanceFuturesWsApi | BinanceCoinmWsApi, table: Record<string, { security: string }>, f: ReturnType<typeof fake>) {
    const skip = new Set(['constructor', 'connect', 'request', 'call', 'close', 'buildRequest', 'securityOf', 'timestamp', 'requireApiKey', 'onMessage']);
    const proto = Object.getPrototypeOf(api);
    const names = [...Object.getOwnPropertyNames(proto), ...Object.getOwnPropertyNames(Object.getPrototypeOf(proto))].filter((n) => !skip.has(n) && typeof (api as never)[n] === 'function');
    const seen = new Set<string>();
    for (const n of names) {
      api.sessionAuthenticated = false;
      await (api as unknown as Record<string, (p?: unknown) => Promise<unknown>>)[n]({ symbol: 'BTCUSDT' });
      const req = f.sockets[0].sent[f.sockets[0].sent.length - 1];
      seen.add(req.method);
      const sec = table[req.method].security;
      expect({ n, signed: 'signature' in req.params, key: 'apiKey' in req.params }).toEqual({ n, signed: sec === 'SIGNED', key: sec !== 'NONE' });
    }
    api.close();
    return seen;
  }
  const creds = { apiKey: 'k', privateKey: FIX_ED25519 };

  it('spot: one typed method per documented method', async () => {
    const f = fake();
    const seen = await sweep(new BinanceSpotWsApi(creds, { socketFactory: f.socketFactory }), SPOT_WS_METHODS, f);
    expect([...seen].sort()).toEqual(Object.keys(SPOT_WS_METHODS).sort());
  });
  it('USDⓈ-M', async () => {
    const f = fake();
    const seen = await sweep(new BinanceFuturesWsApi(creds, { socketFactory: f.socketFactory }), UM_WS_METHODS, f);
    expect([...seen].sort()).toEqual(Object.keys(UM_WS_METHODS).sort());
  });
  it('COIN-M', async () => {
    const f = fake();
    const seen = await sweep(new BinanceCoinmWsApi(creds, { socketFactory: f.socketFactory }), CM_WS_METHODS, f);
    expect([...seen].sort()).toEqual(Object.keys(CM_WS_METHODS).sort());
  });

  it('BinanceClient.wsApi shares credentials/env and uses the futures key override for futures', () => {
    const bn = new BinanceClient({ apiKey: 'spotKey', secretKey: 's', futures: { apiKey: 'futKey', secretKey: 'f' } }, { env: 'testnet', now: () => 1 });
    const spot = bn.wsApi('spot');
    const um = bn.wsApi('futures');
    expect(spot.url).toBe('wss://ws-api.testnet.binance.vision/ws-api/v3');
    expect(spot.buildRequest('account.status').params.apiKey).toBe('spotKey');
    expect(um.buildRequest('account.status').params.apiKey).toBe('futKey');
    expect(um.buildRequest('account.status').params.signature).toBe(new BinanceSigner({ secretKey: 'f' }).sign('apiKey=futKey&timestamp=1'));
  });
});
