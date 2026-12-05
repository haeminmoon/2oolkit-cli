import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { ArcusClient, validateGrouping, withTimestamp } from '../client';
import { resolveTradingKey } from '../key';
import { legacyMessage, signEd25519, verifyEd25519 } from '../signing';
import type { ArcusMarketInfo } from '../types';

/**
 * Request building against a stubbed fetch. Expected bodies/signatures are captured
 * requests for the same inputs (seed = RFC 8032 TEST 1 secret, address of WALLET, accountIndex 2,
 * ct = 1713825891591000000 + n, BTC-USD tick 0.1 / step 1e-8).
 */
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PUB = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const WALLET = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const ADDRESS = '0x2c7536e3605d9c16a7a3d7b1898e529396a65c23';
const GTT = '4102444800000000';
const BTC: ArcusMarketInfo = {
  marketDisplayName: 'BTC-USD',
  marketId: 1,
  status: 'ONLINE',
  baseAsset: 'BTC',
  quoteAsset: 'USD',
  tickSize: '0.1',
  stepSize: '0.00000001',
  tickTiers: [{ upToPrice: '500000', tick: '0.1' }, { tick: '0.2' }],
};

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

let calls: Captured[] = [];
let respond: (c: Captured) => { status: number; body: unknown } = () => ({ status: 202, body: { status: 'ACK' } });

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 202, body: { status: 'ACK' } });
  vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const c: Captured = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(c);
    const r = respond(c);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status, headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => vi.unstubAllGlobals());

function client(accountIndex = 2) {
  const c = new ArcusClient({ secretKey: SEED, address: ADDRESS, accountIndex }, { nowMs: () => 1713825891591 });
  c.primeMarkets([BTC]);
  return c;
}

function advance(c: ArcusClient, n: number) {
  for (let i = 0; i < n; i++) c.nextTimestamp();
}

describe('arcus client signed orders', () => {
  it('placeOrder sends the captured body (int64 timestamp unquoted) and headers', async () => {
    await client().placeOrder({ market: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: '0.001', price: '60000.5', timeInForce: 'GTT', goodTilTimeUs: GTT, clientId: 'my-order-1', reduceOnly: false });
    const c = calls[0];
    expect(c.method).toBe('POST');
    expect(c.url).toBe(`https://api.arcus.xyz/v1/placeOrder?address=${ADDRESS}`);
    expect(c.body).toBe(
      `{"address":"${ADDRESS}","accountIndex":2,"marketId":1,"orderSide":"BUY","orderType":"LIMIT","quantity":"0.001","price":"60000.5","timeInForce":"GTT","goodTilTime":"4102444800000000","timestamp":1713825891591000000,"clientId":"my-order-1","reduceOnly":false}`,
    );
    expect(c.headers['X-API-Key']).toBe(PUB);
    expect(c.headers['X-Timestamp']).toBe('1713825891591000000');
    expect(c.headers['X-Signature']).toBe(
      '599edda82e6842d2b98afe704780c58bcaf75e2fadd355b0111e748d82cc8166873c5d9cb902407260b4dc76a4907f20881609354aae618df9e8673420063007',
    );
  });

  it('market orders default to IOC and reject other TIFs', async () => {
    const cl = client();
    advance(cl, 1);
    await cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '0.25', price: '55000', reduceOnly: true, goodTilTimeUs: GTT });
    expect(calls[0].headers['X-Signature']).toBe(
      'a82201f6855d379b5de8e70af5aa2f9f6f5343955227eb325dab9812284131b54b667789ccd698228df456481b246f98cbcfcc28e83188f149aae8670016b700',
    );
    await expect(cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '0.25', price: '55000', timeInForce: 'GTT' })).rejects.toThrow(/IOC/);
  });

  it('validates TPSL fields (docs: TAKE_PROFIT reduce-only, STOP_LOSS may open; stopPrice required)', async () => {
    const cl = client();
    await expect(cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '1', price: '1', tpslType: 'TAKE_PROFIT', stopPrice: '2' })).rejects.toThrow(/reduceOnly/);
    await expect(cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '1', price: '1', tpslType: 'STOP_LOSS' })).rejects.toThrow(/stopPrice/);
    await expect(cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '1', price: '1', stopPrice: '2' })).rejects.toThrow(/tpslType/);
    await expect(cl.placeOrder({ market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '1', price: '1', timeInForce: 'IOC', tpslType: 'STOP_LOSS', stopPrice: '2', reduceOnly: true })).rejects.toThrow(/GTT/);
    // A stop entry (STOP_LOSS, not reduce-only) is a single placeOrder signed with op 4.
    await cl.placeOrder({ market: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: '0.001', price: '61000', tpslType: 'STOP_LOSS', stopPrice: '60000', goodTilTimeUs: GTT });
    const body = JSON.parse(calls[0].body!);
    expect(body).toMatchObject({ tpslType: 'STOP_LOSS', stopPrice: '60000', timeInForce: 'IOC' });
    const ct = calls[0].headers['X-Timestamp'];
    const payload = `{"ad":"${ADDRESS}","ai":2,"ct":${ct},"g":${GTT}000,"m":1,"op":4,"p":610000,"q":100000,"r":0,"s":0,"t":2,"v":1}`;
    expect(verifyEd25519(PUB, payload, calls[0].headers['X-Signature'])).toBe(true);
  });

  it('cancelOrder by id / client id matches the captured request', async () => {
    const cl = client();
    advance(cl, 2);
    await cl.cancelOrder({ market: 'BTC-USD', orderId: 'a1b2c3d4e5f67890' });
    await cl.cancelOrder({ market: 'BTC-USD', clientId: 'my-order-1' });
    expect(calls[0].body).toBe(`{"address":"${ADDRESS}","accountIndex":2,"marketId":1,"kind":"orderId","timestamp":1713825891591000002,"orderId":"a1b2c3d4e5f67890"}`);
    expect(calls[1].body).toBe(`{"address":"${ADDRESS}","accountIndex":2,"marketId":1,"kind":"clientId","timestamp":1713825891591000003,"clientId":"my-order-1"}`);
    expect(calls[1].headers['X-Signature']).toBe(
      '54185193f386e01bd75e714c695928b3e25d01c880f2acda6f00cd86fee25f27aaf62fba8b1bb599b0a8ae40c6a89333b06ad61e24596a721bed478a33cbea02',
    );
    await expect(cl.cancelOrder({ market: 'BTC-USD', orderId: 'a', clientId: 'b' })).rejects.toThrow(/exactly one/);
  });

  it('modifyOrder sends no timestamp field and signs op 3', async () => {
    const cl = client();
    advance(cl, 4);
    await cl.modifyOrder({ market: 'BTC-USD', orderId: 'a1b2c3d4e5f67890', quantity: '0.002', price: '60100', side: 'BUY', timeInForce: 'ALO', reduceOnly: false, goodTilTimeUs: GTT });
    expect(JSON.parse(calls[0].body!)).toEqual({
      address: ADDRESS,
      accountIndex: 2,
      marketId: 1,
      quantity: '0.002',
      price: '60100',
      side: 'BUY',
      timeInForce: 'ALO',
      reduceOnly: false,
      goodTilTime: GTT,
      orderId: 'a1b2c3d4e5f67890',
    });
    expect(calls[0].headers['X-Signature']).toBe(
      '6e7ddd985420606eae33c16d053417457daabd794841e56fb1ca3b9814d1c7e2ebe2240d6a9b3caf35aafac2b9158c7d05f5f685c1f0daa75cbec9e4df93d401',
    );
  });

  it('batchPlaceOrders (positionTpsl) equals the captured body; X-Signature = first element', async () => {
    const cl = client();
    advance(cl, 5);
    await cl.batchPlaceOrders({
      grouping: 'positionTpsl',
      orders: [
        { market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '0', price: '63000', timeInForce: 'IOC', tpslType: 'TAKE_PROFIT', stopPrice: '70000', reduceOnly: true, goodTilTimeUs: GTT },
        { market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '0', price: '54000', timeInForce: 'GTT', tpslType: 'STOP_LOSS', stopPrice: '55000', reduceOnly: true, goodTilTimeUs: GTT },
      ],
    });
    const sig1 = '926b32e67fa8536936f9be70833e071c6e8055c049c7cfe0c1903eb9e0d88847aa6df3ac0903ba5fcbf1800354326a0e01c10c0b324dd16d6d7bf2832cbf6e08';
    const sig2 = '17957d9f15703f3f685c58aaadd9f948a7841341231da0072e41550ed60534104c94e093afb14ce7ee5a87536e55f76b26742016ec668b57d9befa797057b60f';
    expect(calls[0].body).toBe(
      `{"orders":[{"address":"${ADDRESS}","accountIndex":2,"marketId":1,"orderSide":"SELL","orderType":"MARKET","quantity":"0","price":"63000","timeInForce":"IOC","goodTilTime":"${GTT}","timestamp":1713825891591000005,"reduceOnly":true,"tpslType":"TAKE_PROFIT","stopPrice":"70000","signature":"${sig1}"},{"address":"${ADDRESS}","accountIndex":2,"marketId":1,"orderSide":"SELL","orderType":"LIMIT","quantity":"0","price":"54000","timeInForce":"GTT","goodTilTime":"${GTT}","timestamp":1713825891591000005,"reduceOnly":true,"tpslType":"STOP_LOSS","stopPrice":"55000","signature":"${sig2}"}],"grouping":"positionTpsl"}`,
    );
    expect(calls[0].headers['X-Signature']).toBe(sig1);
  });

  it('batchCancelOrders signs each element with the shared timestamp', async () => {
    const cl = client();
    advance(cl, 6);
    await cl.batchCancelOrders({ cancels: [{ market: 'BTC-USD', orderId: 'aa' }, { market: 'BTC-USD', clientId: 'cid-2' }] });
    const body = JSON.parse(calls[0].body!);
    expect(body.cancels.map((c: { signature: string }) => c.signature)).toEqual([
      '67ebad9edaef57eeecdc7c0430ae47e81b72fef5d41761ed3c514ad241fa46ffd354eb62e91ededddacd116b6aa8ff5f2263ad8e6880a03a547c423057c57705',
      '60582c921e22a680153d074d4e30c02c0249142cd3f5a7d0506ca88a153f340b842bb093979a0a489afdef2341db05fcf48e9582bc0a002a6f9ceceee0265c05',
    ]);
  });

  it('rejects invalid grouping shapes before signing', () => {
    const leg = { market: 'BTC-USD', side: 'SELL' as const, type: 'MARKET' as const, quantity: '0', price: '1', tpslType: 'STOP_LOSS' as const, stopPrice: '2', reduceOnly: true };
    expect(() => validateGrouping([leg], 'na')).toThrow(/plain batch/);
    expect(() => validateGrouping([leg, leg], 'positionTpsl')).toThrow(/one STOP_LOSS and one TAKE_PROFIT/);
    expect(() => validateGrouping([leg], 'entryTpsl')).toThrow(/exactly one entry/);
    expect(() => validateGrouping([{ ...leg, reduceOnly: false }], 'partialTpsl')).toThrow(/reduceOnly/);
  });
});

describe('arcus client legacy (Scheme 2) writes', () => {
  it('cancelAllOrders / setLeverage / adjustIsolatedMargin / scheduleCancel reproduce the captured signatures', async () => {
    const cl = client();
    advance(cl, 7);
    await cl.cancelAllOrders({ market: 'BTC-USD' });
    await cl.cancelAllOrders();
    await cl.setLeverage({ market: 'BTC-USD', leverage: 10, isolated: true });
    await cl.adjustIsolatedMargin({ market: 'BTC-USD', amount: '-40.5' });
    await cl.scheduleCancel({ timeUs: 1734567890123000 });
    expect(calls.map((c) => c.url.replace('https://api.arcus.xyz', ''))).toEqual([
      `/v1/cancelAllOrders?address=${ADDRESS}`,
      `/v1/cancelAllOrders?address=${ADDRESS}`,
      `/v1/setLeverage?address=${ADDRESS}`,
      `/v1/adjustIsolatedMargin?address=${ADDRESS}`,
      `/v1/scheduleCancel?address=${ADDRESS}`,
    ]);
    expect(calls.map((c) => c.headers['X-Signature'].slice(0, 16))).toEqual(['e9492bc844a44d89', 'ef45fa55f6176bb1', '434c12799a4097ca', 'ae5b9fd56a698869', '6d9cf626bf60c850']);
    // Body is the canonical (sorted) JSON that was signed.
    expect(calls[2].body).toBe(`{"accountIndex":2,"address":"${ADDRESS}","isolated":true,"leverage":10,"marketId":1}`);
  });

  it('per-market scheduleCancel adds marketId; disarm omits time', async () => {
    const cl = client();
    await cl.scheduleCancel({ market: 'BTC-USD', timeUs: 1734567890123000 });
    await cl.scheduleCancel({});
    expect(JSON.parse(calls[0].body!)).toEqual({ accountIndex: 2, address: ADDRESS, marketId: 1, time: 1734567890123000 });
    expect(JSON.parse(calls[1].body!)).toEqual({ accountIndex: 2, address: ADDRESS });
  });

  it('returns the 422 REJECTED body for setLeverage instead of throwing', async () => {
    respond = () => ({ status: 422, body: { status: 'REJECTED', rejectReason: 'HAS_OPEN_POSITION' } });
    await expect(client().setLeverage({ market: 'BTC-USD', leverage: 5, isolated: true })).resolves.toEqual({ status: 'REJECTED', rejectReason: 'HAS_OPEN_POSITION' });
  });

  it('settleLoan signs the documented body', async () => {
    const cl = client();
    await cl.settleLoan({ spotAssetId: 1, maxQuantity: '2.5', minPrice: '498.75' });
    const c = calls[0];
    expect(JSON.parse(c.body!)).toEqual({ accountIndex: 2, address: ADDRESS, maxQuantity: '2.5', minPrice: '498.75', spotAssetId: 1 });
    expect(verifyEd25519(PUB, legacyMessage(c.headers['X-Timestamp'], 'settleLoan', JSON.parse(c.body!)), c.headers['X-Signature'])).toBe(true);
  });
});

describe('arcus client wallet-signed requests', () => {
  it('withdraw (wallet) equals the captured request', async () => {
    const cl = new ArcusClient({ walletPrivateKey: WALLET }, { nowMs: () => 1713825891591 });
    await cl.withdraw({ amount: '5000000000', nonce: '1730000000000000000' });
    expect(JSON.parse(calls[0].body!)).toEqual({
      ethereumAddress: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23',
      accountIndex: 0,
      amount: '5000000000',
      nonce: '1730000000000000000',
      signature: { r: '0x5663dd677d9b2c4f3b21398faeb0b36a03d579c0efce0042f63553f27c850c40', s: '0x47d69db0c24441b36f6eeb3df782132c9ef4424d648b6fe1ab7e7e1bc96e2580', v: '0x1b' },
    });
    expect(calls[0].headers['X-API-Key']).toBeUndefined();
  });

  it('withdraw / transfer in API-key mode sign WithdrawV1 / TransferV1 and send no body signature', async () => {
    const cl = client(0);
    await cl.withdraw({ amount: '2000000000000', nonce: '1718644999000', auth: 'apiKey' });
    await cl.transfer({ fromAccountIndex: 0, toAccountIndex: 1, amount: '100000000000', nonce: '1718644999000', auth: 'apiKey' });
    const [w, t] = calls;
    expect(JSON.parse(w.body!)).toEqual({ ethereumAddress: ADDRESS, accountIndex: 0, amount: '2000000000000', nonce: '1718644999000' });
    expect(verifyEd25519(PUB, `{"ad":"${ADDRESS}","ai":0,"ct":${w.headers['X-Timestamp']},"n":"1718644999000","op":5,"q":2000000000000,"v":1}`, w.headers['X-Signature'])).toBe(true);
    expect(verifyEd25519(PUB, `{"ad":"${ADDRESS}","af":0,"at":1,"ct":${t.headers['X-Timestamp']},"n":"1718644999000","op":6,"q":100000000000,"v":1}`, t.headers['X-Signature'])).toBe(true);
  });

  it('transfer (wallet) equals the captured request', async () => {
    const cl = new ArcusClient({ walletPrivateKey: WALLET });
    await cl.transfer({ fromAccountIndex: 0, toAccountIndex: 1, amount: '100000000000', nonce: '1730000000000000000' });
    expect(JSON.parse(calls[0].body!).signature.r).toBe('0xadde6f0bc5062d076d60acac841278e1aaf23360902ee118a34c6648f517aa13');
    await expect(cl.transfer({ fromAccountIndex: 1, toAccountIndex: 1, amount: '1' })).rejects.toThrow(/differ/);
  });

  it('createApiKey: captured body without nonce; nonce + accountIndex sent when replay-protected', async () => {
    const cl = new ArcusClient({ walletPrivateKey: WALLET });
    const pub = 'bf9ffbadbb20f8934d225bada08433174db44dcd1dc5bd5f7b1abc964ac4f857';
    await cl.createApiKey({ publicKey: pub, apiWalletName: '2oolkit', accountIndex: 255, validUntilMs: 1800000000000, nonce: false });
    expect(JSON.parse(calls[0].body!)).toEqual({
      address: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23',
      publicKey: pub,
      apiWalletName: '2oolkit',
      validUntil: 1800000000000,
      accountIndex: 255,
      signature: { r: '0xcf8c7e79719923447d631fb262fa8f62d3f7725f62f0a508cbdfbbc0d62b8431', s: '0x6ead1a64a713a0a35f8a89d346bdd6b2c14a365a7b8f0c9ff9f0ad217128e2d6', v: '0x1b' },
    });
    await cl.createApiKey({ publicKey: pub, accountIndex: 0, validUntilMs: 1800000000000, nonce: '1730000000000000000' });
    expect(JSON.parse(calls[1].body!)).toMatchObject({ nonce: '1730000000000000000', accountIndex: 0, apiWalletName: '2oolkit' });
    // default public key = the wallet-derived trading key
    await cl.createApiKey({ validUntilMs: 1800000000000 });
    expect(JSON.parse(calls[2].body!).publicKey).toBe(pub);
  });

  it('createApiKey defaults validUntil to server time + 179 days', async () => {
    respond = (c) => (c.url.endsWith('/v1/time') ? { status: 200, body: '{"timeNs":1796377326107551794}' } : { status: 202, body: {} });
    const cl = new ArcusClient({ walletPrivateKey: WALLET });
    await cl.createApiKey({});
    const body = JSON.parse(calls[1].body!);
    expect(body.validUntil).toBe(1796377326107 + 179 * 86_400_000);
  });
});

describe('arcus client reads and transport', () => {
  it('reads send address + accountIndex and no auth headers (docs: reads need no auth headers)', async () => {
    respond = () => ({ status: 200, body: { positions: {} } });
    await client().getPositions({ market: 'BTC-USD' });
    expect(calls[0].url).toBe(`https://api.arcus.xyz/v1/positions?address=${ADDRESS}&accountIndex=2&market=BTC-USD`);
    expect(calls[0].headers?.['X-API-Key']).toBeUndefined();
    await new ArcusClient({}).getFills({ address: '0x1111111111111111111111111111111111111111', from: 1785801600123456, role: 'TAKER' });
    expect(calls[1].url).toBe('https://api.arcus.xyz/v1/fills?address=0x1111111111111111111111111111111111111111&accountIndex=0&role=TAKER&from=1785801600123456');
    expect(calls[1].headers?.['X-API-Key']).toBeUndefined();
  });

  it('order status filters are comma-joined', async () => {
    respond = () => ({ status: 200, body: { orders: [] } });
    await client().getOpenOrders({ status: ['OPEN', 'UNTRIGGERED'] });
    expect(calls[0].url).toContain('status=OPEN%2CUNTRIGGERED');
  });

  it('getServerTime keeps all 19 digits', async () => {
    respond = () => ({ status: 200, body: '{"timeNs":1796377326107551794}' });
    await expect(new ArcusClient({}).getServerTime()).resolves.toEqual({ timeNs: '1796377326107551794' });
  });

  it('maps error bodies to ExchangeError with errorType / rejectionReason codes', async () => {
    respond = () => ({ status: 400, body: { error: 'price is not a multiple of tick size', errorSource: 'Order', errorType: 'Tick' } });
    const err = await client().getBbo('BTC-USD').catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe('Tick');
    expect(err.message).toContain('tick size');
    respond = () => ({ status: 429, body: { error: 'rate limited', reason: 'account_empty', retryAfterMs: 850 } });
    const rl = await client().getBbo('BTC-USD').catch((e) => e);
    expect(rl.code).toBe('account_empty');
    expect(rl.message).toContain('850 ms');
  });

  it('getMyReferrer returns null on 404', async () => {
    respond = () => ({ status: 404, body: { error: 'not found' } });
    await expect(client().getMyReferrer()).resolves.toBeNull();
  });

  it('signed affiliate reads sign timestamp + action and add address', async () => {
    respond = () => ({ status: 200, body: {} });
    await client().getInviteCodes({ status: 'available' });
    const c = calls[0];
    expect(c.url).toBe(`https://api.arcus.xyz/v1/affiliate/inviteCodes?address=${ADDRESS}&status=available`);
    expect(c.headers['X-Signature']).toBe(signEd25519(SEED, `${c.headers['X-Timestamp']}inviteCodes`));
  });

  it('rawRequest --private signs Scheme 2 and refuses Scheme 1 endpoints', async () => {
    respond = () => ({ status: 200, body: {} });
    const cl = client();
    await cl.rawRequest('POST', '/v1/affiliate/kickback', { params: { address: ADDRESS, kickbackBps: 10 }, signed: true });
    const c = calls[0];
    expect(c.url).toBe(`https://api.arcus.xyz/v1/affiliate/kickback?address=${ADDRESS}`);
    expect(verifyEd25519(PUB, legacyMessage(c.headers['X-Timestamp'], 'kickback', JSON.parse(c.body!)), c.headers['X-Signature'])).toBe(true);
    await expect(cl.rawRequest('POST', '/v1/placeOrder', { signed: true })).rejects.toThrow(/dedicated/);
    await cl.rawRequest('GET', '/v1/markets', { params: { market: 'BTC-USD' } });
    expect(calls[1].url).toBe('https://api.arcus.xyz/v1/markets?market=BTC-USD');
  });

  it('derives address and trading key from the wallet key; rejects a mismatched address or apiKey', () => {
    const cl = new ArcusClient({ walletPrivateKey: WALLET });
    expect(cl.getAddress()).toBe(ADDRESS);
    expect(cl.getApiKey()).toBe('bf9ffbadbb20f8934d225bada08433174db44dcd1dc5bd5f7b1abc964ac4f857');
    expect(cl.isDerivedKey()).toBe(true);
    expect(() => new ArcusClient({ walletPrivateKey: WALLET, address: '0x1111111111111111111111111111111111111111' }).getAddress()).toThrow(/not the address/);
    expect(() => new ArcusClient({ secretKey: SEED, apiKey: 'bf9ffbadbb20f8934d225bada08433174db44dcd1dc5bd5f7b1abc964ac4f857' }).getApiKey()).toThrow(/not the public key/);
    expect(() => new ArcusClient({ accountIndex: 10 })).toThrow(/0-9/);
  });

  it('testnet env switches host and chain parameters', () => {
    const cl = new ArcusClient({}, { env: 'testnet' });
    expect(cl.baseUrl).toBe('https://api.testnet.arcus.xyz');
    expect(cl.wsUrl).toBe('wss://api.testnet.arcus.xyz/v1/ws');
    expect(cl.chainId).toBe(46630);
    expect(cl.bridgeVault).toBe('0x9a6d3499149fea853efe775a3577701539054eaf');
  });

  it('withTimestamp writes the ns timestamp as a bare integer', () => {
    expect(withTimestamp({ a: 1, timestamp: '__ARCUS_TIMESTAMP_NS__' }, '1713825891591000000')).toBe('{"a":1,"timestamp":1713825891591000000}');
  });
});

describe('arcus WebSocket post builders', () => {
  it('placeOrder / cancelOrder / cancelAllOrders equal the captured WS requests', async () => {
    const cl = client();
    advance(cl, 12);
    const place = await cl.buildWsRequest('placeOrder', { market: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: '0.001', price: '60000.5', timeInForce: 'GTT', goodTilTimeUs: GTT });
    expect(place).toEqual({
      type: 'placeOrder',
      payload: { address: ADDRESS, accountIndex: 2, marketId: 1, orderSide: 'BUY', orderType: 'LIMIT', quantity: '0.001', price: '60000.5', timeInForce: 'GTT', goodTilTime: GTT },
      apiKey: PUB,
      timestamp: '1713825891591000012',
      signature: 'e1a64083d0b24dd980fcfe60c16d89ff4a08d87926bc31a74b36e344e0f509879d35f4f9a4b6c0f14f8e3280bfc49caccf901889163b13d85019f649db9eec00',
    });
    const cancel = await cl.buildWsRequest('cancelOrder', { market: 'BTC-USD', orderId: 'a1b2c3d4e5f67890' });
    expect(cancel.payload).toEqual({ address: ADDRESS, accountIndex: 2, marketId: 1, kind: 'orderId', orderId: 'a1b2c3d4e5f67890' });
    expect(cancel.signature).toBe('4adbf6db958d55e1df97c2b8b34782e92f3a96083d2ce35837d1d35b8a71f5548b375cbc2d03ec5b3761660730b00ad82313260967ce264bd12b89209cd9ec04');
    const all = await cl.buildWsRequest('cancelAllOrders', {});
    expect(all.payload).toEqual({ address: ADDRESS, accountIndex: 2 });
    expect(all.signature).toBe('79abcc3bbd3b87d20343066f7105c8bb58acbcdae9c8c1b729cdb2af173ace28071be050880b31b0f97dbd01ee0a5265fc7ab053cf59e8f621b3e21af88aff04');
  });

  it('batch WS requests carry per-element signatures and no envelope signature or timestamp fields', async () => {
    const cl = client();
    const req = await cl.buildWsRequest('batchPlaceOrders', {
      orders: [
        { market: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: '0.1', price: '49000', clientId: 'bid-1', goodTilTimeUs: GTT },
        { market: 'BTC-USD', side: 'SELL', type: 'LIMIT', quantity: '0.1', price: '51000', clientId: 'ask-1', goodTilTimeUs: GTT },
      ],
    });
    expect(req.signature).toBeUndefined();
    const orders = req.payload.orders as Array<Record<string, unknown>>;
    expect(orders).toHaveLength(2);
    for (const o of orders) {
      expect(o.timestamp).toBeUndefined();
      expect(o.signature).toMatch(/^[0-9a-f]{128}$/);
    }
  });

  it('TPSL placeOrder over WebSocket is allowed (AsyncAPI documents tpslType/stopPrice) and signs op 4', async () => {
    const cl = client();
    const req = await cl.buildWsRequest('placeOrder', { market: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: '0.01', price: '45000', tpslType: 'STOP_LOSS', stopPrice: '47000', reduceOnly: true, goodTilTimeUs: GTT });
    expect(req.payload).toMatchObject({ tpslType: 'STOP_LOSS', stopPrice: '47000', orderType: 'MARKET', timeInForce: 'IOC', reduceOnly: true });
    expect(req.payload.timestamp).toBeUndefined();
    const signed = `{"ad":"${ADDRESS}","ai":2,"ct":${req.timestamp},"g":${GTT}000,"m":1,"op":4,"p":450000,"q":1000000,"r":1,"s":1,"t":2,"v":1}`;
    expect(verifyEd25519(PUB, signed, req.signature!)).toBe(true);
  });

  it('legacy WS methods sign timestamp + type + canonical payload', async () => {
    const cl = client();
    const req = await cl.buildWsRequest('setLeverage', { market: 'BTC-USD', leverage: 3 });
    expect(req.payload).toEqual({ address: ADDRESS, accountIndex: 2, marketId: 1, leverage: 3 });
    expect(verifyEd25519(PUB, legacyMessage(req.timestamp, 'setLeverage', req.payload), req.signature!)).toBe(true);
  });
});

describe('arcus referral writes (Scheme 2, body address = signer)', () => {
  it('createCode / registerAffiliate / redeemInvite / claim / modifyCode / revokeCode / kickback sign ts + action + canonical body', async () => {
    const cl = client();
    await cl.createReferralCode({ code: 'MY_CODE-1', kickbackBps: 1500 });
    await cl.registerAffiliate({ code: 'FRIEND' });
    await cl.redeemInvite({ inviteCode: ' AB12CD ' });
    await cl.claimCommission({ cutoffFillId: 77 });
    await cl.claimCommission();
    await cl.modifyReferralCode({ code: 'NEW_CODE' });
    await cl.revokeReferralCode();
    await cl.updateKickback({ kickbackBps: 0 });
    const expected: Array<[string, string]> = [
      ['createCode', `{"address":"${ADDRESS}","code":"MY_CODE-1","kickbackBps":1500}`],
      ['registerAffiliate', `{"address":"${ADDRESS}","code":"FRIEND"}`],
      ['redeemInvite', `{"address":"${ADDRESS}","inviteCode":"AB12CD"}`],
      ['claim', `{"address":"${ADDRESS}","cutoffFillId":77}`],
      ['claim', `{"address":"${ADDRESS}"}`],
      ['modifyCode', `{"address":"${ADDRESS}","code":"NEW_CODE"}`],
      ['revokeCode', `{"address":"${ADDRESS}"}`],
      ['kickback', `{"address":"${ADDRESS}","kickbackBps":0}`],
    ];
    expected.forEach(([action, body], i) => {
      const c = calls[i];
      expect(c.method).toBe('POST');
      // The referral POSTs document no ?address= query parameter.
      expect(c.url).toBe(`https://api.arcus.xyz/v1/affiliate/${action}`);
      expect(c.body).toBe(body);
      expect(c.headers['X-API-Key']).toBe(PUB);
      expect(verifyEd25519(PUB, c.headers['X-Timestamp'] + action + body, c.headers['X-Signature'])).toBe(true);
    });
  });

  it('validates codes, kickback and invite codes before signing', () => {
    const cl = client();
    expect(() => cl.createReferralCode({ code: 'lower', kickbackBps: 1 })).toThrow(/A-Z/);
    expect(() => cl.createReferralCode({ code: 'X'.repeat(33), kickbackBps: 1 })).toThrow(/1-32/);
    expect(() => cl.createReferralCode({ code: 'OK', kickbackBps: 5001 })).toThrow(/0-5000/);
    expect(() => cl.updateKickback({ kickbackBps: 1.5 })).toThrow(/0-5000/);
    expect(() => cl.redeemInvite({ inviteCode: '  ' })).toThrow(/1-32/);
    expect(() => cl.claimCommission({ amountQuantums: 0 })).toThrow(/positive/);
    expect(calls).toHaveLength(0);
  });
});

describe('arcus withdraw / transfer bounds', () => {
  it('rejects USDG withdrawals outside $1 – $1,000,000 and transfers outside $1 – $20M (docs + probe)', async () => {
    const cl = client(0);
    await expect(cl.withdraw({ amount: '999999999', auth: 'apiKey' })).rejects.toThrow(/between 1000000000 and 1000000000000000/);
    await expect(cl.withdraw({ amount: '1000000000000001', auth: 'apiKey' })).rejects.toThrow(/between/);
    await expect(cl.transfer({ fromAccountIndex: 0, toAccountIndex: 1, amount: '1', auth: 'apiKey' })).rejects.toThrow(/between 1000000000 and 20000000000000000/);
    await expect(cl.transfer({ fromAccountIndex: 0, toAccountIndex: 1, amount: '20000000000000001', auth: 'apiKey' })).rejects.toThrow(/between/);
    await expect(cl.transfer({ fromAccountIndex: 0, toAccountIndex: 1, amount: '1000000000', nonce: 'x'.repeat(65), auth: 'apiKey' })).rejects.toThrow(/1-64/);
    expect(calls).toHaveLength(0);
    // Spot withdrawals are in the asset's base quantums: only positivity / int64 apply.
    await cl.withdraw({ amount: '70000000', spotAssetId: 1, nonce: '1730000000000000000', auth: 'apiKey' });
    expect(JSON.parse(calls[0].body!)).toMatchObject({ amount: '70000000', spotAssetId: 1 });
    expect(verifyEd25519(PUB, `{"ad":"${ADDRESS}","ai":0,"ct":${calls[0].headers['X-Timestamp']},"n":"1730000000000000000","op":5,"q":70000000,"sa":1,"v":1}`, calls[0].headers['X-Signature'])).toBe(true);
  });
});

describe('arcus resolveTradingKey (boot check)', () => {
  it('flags a key that does not cover the traded subaccount and accepts an all-subaccount key', async () => {
    const entry = { apiKey: PUB, address: ADDRESS, accountIndex: 1, status: 'ACTIVE', validUntil: Date.now() + 30 * 86_400_000, createdAt: 1 };
    respond = () => ({ status: 200, body: { apiKeys: [entry] } });
    const bad = await resolveTradingKey(client(0));
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/index 0/);
    respond = () => ({ status: 200, body: { apiKeys: [{ ...entry, accountIndex: undefined, allSubaccounts: true }] } });
    expect((await resolveTradingKey(client(0))).ok).toBe(true);
    respond = () => ({ status: 200, body: { apiKeys: [] } });
    expect((await resolveTradingKey(client(0), { provision: true })).error).toMatch(/not registered/);
  });
});
