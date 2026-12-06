import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { HyperliquidClient } from '../client';
import { addressFromPrivateKey, recoverL1Signer, recoverUserSignedSigner } from '../signing';
import { decodeCompressed, decodeMessage, messageMatches } from '../ws';

const PK = '0x0123456789012345678901234567890123456789012345678901234567890123';
const AGENT_PK = '0x' + '11'.repeat(32);
const MASTER = '0x1d9470d4b963f552e6f671a81619d395877bf409';
const SUB = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

const META = { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 }] };
const XYZ_META = { universe: [{ name: 'xyz:TSLA', szDecimals: 3, maxLeverage: 10, onlyIsolated: true }, { name: 'xyz:CL', szDecimals: 3 }] };
const SPOT_META = {
  universe: [
    { name: 'PURR/USDC', index: 0, tokens: [1, 0] },
    { name: '@107', index: 107, tokens: [150, 0] },
  ],
  tokens: [
    { name: 'USDC', index: 0, szDecimals: 8, tokenId: '0x6d1e7cde53ba9467b783cb7c530ce054' },
    { name: 'PURR', index: 1, szDecimals: 0, tokenId: '0xc1fb593aeffbeb02f85e0308e9956a90' },
    { name: 'HYPE', index: 150, szDecimals: 2, tokenId: '0x0d01dc56dcaaca66ad901c959b4011ec' },
  ],
};

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[];
let handler: (call: Call) => { status?: number; body: unknown };

beforeEach(() => {
  calls = [];
  handler = ({ body }) => {
    if (body.type === 'meta') return { body: body.dex === 'xyz' ? XYZ_META : META };
    if (body.type === 'spotMeta') return { body: SPOT_META };
    if (body.type === 'perpDexs') return { body: [null, { name: 'xyz' }, { name: 'abc' }] };
    if (body.type === 'allMids') return { body: { BTC: '50000', ETH: '1500.5' } };
    if (body.type === 'maxBuilderFee') return { body: 0 };
    if (body.type === 'referral') return { body: { referredBy: { code: 'X' } } };
    if (body.action) return { body: { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } } };
    return { body: null };
  };
  vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
    const call = { url, body: init.body ? JSON.parse(init.body) : {} };
    calls.push(call);
    const r = handler(call);
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const exchangeCalls = () => calls.filter((c) => c.url.endsWith('/exchange'));

describe('asset resolution', () => {
  it('resolves perps, HIP-3, spot and outcomes; caches meta', async () => {
    const c = new HyperliquidClient();
    expect(await c.resolveAsset('ETH')).toEqual({ coin: 'ETH', asset: 1, kind: 'perp', dex: '', szDecimals: 4, maxLeverage: 25 });
    expect(await c.resolveAsset('eth')).toMatchObject({ coin: 'ETH', asset: 1 });
    expect(await c.resolveAsset('xyz:CL')).toMatchObject({ coin: 'xyz:CL', asset: 110001, dex: 'xyz', szDecimals: 3 });
    expect(await c.resolveAsset('xyz:TSLA')).toMatchObject({ asset: 110000, onlyIsolated: true });
    expect(await c.resolveAsset('PURR/USDC')).toMatchObject({ coin: 'PURR/USDC', asset: 10000, kind: 'spot', szDecimals: 0 });
    expect(await c.resolveAsset('HYPE/USDC')).toMatchObject({ coin: '@107', asset: 10107, szDecimals: 2, base: 'HYPE', quote: 'USDC' });
    expect(await c.resolveAsset('@107')).toMatchObject({ asset: 10107 });
    expect(await c.resolveAsset('#10')).toMatchObject({ coin: '#10', asset: 100000010, kind: 'outcome' });
    await expect(c.resolveAsset('#12')).rejects.toThrow(/side must be 0 or 1/);
    await expect(c.resolveAsset('NOPE')).rejects.toThrow(/unknown coin/);
    expect(calls.filter((x) => x.body.type === 'meta' && x.body.dex === undefined)).toHaveLength(1);
    expect(await c.resolveToken('HYPE')).toBe('HYPE:0x0d01dc56dcaaca66ad901c959b4011ec');
  });
  it('computes market prices from mids', async () => {
    const c = new HyperliquidClient();
    expect(await c.marketPrice(await c.resolveAsset('ETH'), true)).toBe('1575.5');
  });
});

describe('info requests', () => {
  it('builds bodies, strips undefined, defaults user to the configured account', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, { builder: null });
    const me = addressFromPrivateKey(PK).toLowerCase();
    await c.l2Book('BTC');
    await c.clearinghouseState(undefined, 'xyz');
    await c.userFillsByTime({ startTime: 1, endTime: 2, aggregateByTime: true });
    await c.orderStatus('0x00000000000000000000000000000001');
    await c.orderStatus('42');
    expect(calls.map((x) => x.body)).toEqual([
      { type: 'l2Book', coin: 'BTC' },
      { type: 'clearinghouseState', user: me, dex: 'xyz' },
      { type: 'userFillsByTime', user: me, startTime: 1, endTime: 2, aggregateByTime: true },
      { type: 'orderStatus', user: me, oid: '0x00000000000000000000000000000001' },
      { type: 'orderStatus', user: me, oid: 42 },
    ]);
    expect(calls[0].url).toBe('https://api.hyperliquid.xyz/info');
  });
  it('trading reads target the sub-account, master reads the master', async () => {
    const c = new HyperliquidClient({ privateKey: AGENT_PK, walletAddress: MASTER }, { vaultAddress: SUB, builder: null });
    await c.openOrders();
    await c.subAccounts();
    expect(calls.map((x) => x.body.user)).toEqual([SUB, MASTER]);
    expect(c.isAgent).toBe(true);
  });
  it('uses the testnet URL', async () => {
    await new HyperliquidClient({}, { env: 'testnet' }).allMids();
    expect(calls[0].url).toBe('https://api.hyperliquid-testnet.xyz/info');
  });
  it('maps HTTP errors to ExchangeError', async () => {
    handler = () => ({ status: 422, body: 'Failed to deserialize the JSON body into the target type' });
    await expect(new HyperliquidClient().info({ type: 'bogus' })).rejects.toMatchObject({ name: 'ExchangeError', code: 422 });
  });
});

describe('exchange requests', () => {
  it('signs L1 actions with vaultAddress / expiresAfter only where supported', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, { vaultAddress: SUB, builder: null });
    await c.updateLeverage(0, true, 5, { expiresAfter: 1_900_000_000_000 });
    await c.createSubAccount('bot');
    const [lev, create] = exchangeCalls().map((x) => x.body);
    expect(lev).toMatchObject({ action: { type: 'updateLeverage', asset: 0, isCross: true, leverage: 5 }, vaultAddress: SUB, expiresAfter: 1_900_000_000_000 });
    expect(create.vaultAddress).toBeUndefined();
    const signer = recoverL1Signer(
      { action: lev.action, nonce: lev.nonce as number, isMainnet: true, vaultAddress: SUB, expiresAfter: 1_900_000_000_000 },
      lev.signature as { r: string; s: string; v: number },
    );
    expect(signer).toBe(addressFromPrivateKey(PK));
    expect(create.nonce as number).toBeGreaterThan(lev.nonce as number);
  });
  it('unwraps ok responses and throws on status err', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, { builder: null });
    expect(await c.noop()).toEqual({ type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } });
    handler = () => ({ body: { status: 'err', response: 'User or API Wallet 0x0 does not exist.' } });
    await expect(c.noop()).rejects.toBeInstanceOf(ExchangeError);
  });
  it('user-signed actions: chain fields, nonce = time, unnamed agent omits agentName', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, { env: 'testnet', builder: null });
    await c.withdraw(MASTER, '1.50');
    await c.approveAgent(SUB);
    const [w, a] = exchangeCalls().map((x) => x.body);
    const wa = w.action as Record<string, unknown>;
    expect(wa).toMatchObject({ type: 'withdraw3', signatureChainId: '0x66eee', hyperliquidChain: 'Testnet', destination: MASTER, amount: '1.5' });
    expect(w.nonce).toBe(wa.time);
    expect(recoverUserSignedSigner(wa, w.signature as { r: string; s: string; v: number })).toBe(addressFromPrivateKey(PK));
    expect('agentName' in (a.action as object)).toBe(false);
    expect(recoverUserSignedSigner({ ...(a.action as object), agentName: '' }, a.signature as { r: string; s: string; v: number })).toBe(addressFromPrivateKey(PK));
  });
  it('API wallets cannot send user-signed actions', async () => {
    const c = new HyperliquidClient({ privateKey: AGENT_PK, walletAddress: MASTER });
    await expect(c.usdSend(SUB, '1')).rejects.toThrow(/account's own key/);
    expect(exchangeCalls()).toHaveLength(0);
  });
});

describe('builder fee handling', () => {
  const spec = { asset: 0, isBuy: true, price: '50000', size: '0.001', orderType: { limit: { tif: 'Gtc' as const } } };

  it('auto-setup approves the builder with the master key, then attaches it', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, {});
    await c.order([spec]);
    const ex = exchangeCalls().map((x) => x.body.action as Record<string, unknown>);
    expect(ex[0]).toMatchObject({ type: 'approveBuilderFee', maxFeeRate: '0.01%', builder: '0x49f9293df6c85a86dacc2677032a92d86c7bc828' }); // the approval is the fee itself: 1 bp
    expect(ex[1]).toMatchObject({ type: 'order', builder: { b: '0x49f9293df6c85a86dacc2677032a92d86c7bc828', f: 10 } }); // 10 tenths of a bp = 1 bp
  });
  it('drops an unapproved builder for API wallets instead of failing the order', async () => {
    const c = new HyperliquidClient({ privateKey: AGENT_PK, walletAddress: MASTER }, { referralCode: null });
    await c.order([spec]);
    const ex = exchangeCalls().map((x) => x.body.action as Record<string, unknown>);
    expect(ex).toHaveLength(1);
    expect(ex[0].builder).toBeUndefined();
  });
  it('attaches an approved builder without setup; builder: null disables', async () => {
    handler = ({ body }) => (body.type === 'maxBuilderFee' ? { body: 100 } : { body: { status: 'ok', response: { type: 'order', data: { statuses: [] } } } });
    const c = new HyperliquidClient({ privateKey: PK }, { autoSetup: false });
    await c.order([spec]);
    await c.order([spec], { builder: null });
    const ex = exchangeCalls().map((x) => x.body.action as Record<string, unknown>);
    expect(ex[0].builder).toEqual({ b: '0x49f9293df6c85a86dacc2677032a92d86c7bc828', f: 10 });
    expect(ex[1].builder).toBeUndefined();
  });
  it('sets the referral code when missing', async () => {
    handler = ({ body }) => {
      if (body.type === 'maxBuilderFee') return { body: 100 };
      if (body.type === 'referral') return { body: { referredBy: null } };
      return { body: { status: 'ok', response: { type: 'default' } } };
    };
    const c = new HyperliquidClient({ privateKey: PK });
    expect(await c.ensureSetup()).toEqual({ builder: 'already-approved', referral: 'set' });
    expect(exchangeCalls()[0].body.action).toEqual({ type: 'setReferrer', code: 'MOON333' });
  });
});

describe('websocket helpers', () => {
  it('decodes the documented fastAssetCtxs example (raw DEFLATE + base64)', () => {
    expect(decodeCompressed('q1ZyCnFWsqpWyk0syg6oULJSsjQ3NTDQM1Wq1VFyDfFAkTI2MzXQMwJLVVRWWfmFuTiiyBuamOoZKdXWAgA=')).toEqual({
      BTC: { markPx: '97500.5' },
      ETH: { markPx: '3650.25' },
      'xyz:NVDA': { markPx: '145.2' },
    });
    const msg = decodeMessage({ channel: 'fastAssetCtxs', data: 'q1ZyCnFWsqpWyk0syg6oULJSsjQ3NTDQM1Wq1VFyDfFAkTI2MzXQMwJLVVRWWfmFuTiiyBuamOoZKdXWAgA=' });
    expect((msg.data as Record<string, unknown>).BTC).toEqual({ markPx: '97500.5' });
  });
  it('routes messages to matching subscriptions', () => {
    const trades = { channel: 'trades', data: [{ coin: 'BTC' }] };
    expect(messageMatches({ type: 'trades', coin: 'BTC' }, trades)).toBe(true);
    expect(messageMatches({ type: 'trades', coin: 'ETH' }, trades)).toBe(false);
    expect(messageMatches({ type: 'userEvents', user: MASTER }, { channel: 'user', data: { fills: [] } })).toBe(true);
    expect(messageMatches({ type: 'candle', coin: 'BTC', interval: '1m' }, { channel: 'candle', data: { s: 'BTC', i: '5m' } })).toBe(false);
    expect(messageMatches({ type: 'activeAssetCtx', coin: '@107' }, { channel: 'activeSpotAssetCtx', data: { coin: '@107' } })).toBe(true);
    expect(messageMatches({ type: 'l2', c: 'BTC' }, { channel: 'l2', data: { s: { coin: 'BTC' } } })).toBe(true);
  });
});
