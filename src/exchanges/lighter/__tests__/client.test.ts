import { verifyMessage } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../../core/http';
import { checkScheduleWindow, LighterApiError, LighterClient, LighterUnknownOutcomeError } from '../client';
import { generateLighterApiKey, hashLighterTxInfo, parseLighterTxInfo, verifyLighterSignature } from '../signing';

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  form?: URLSearchParams;
}

type Handler = (call: Call) => { status?: number; body: unknown } | Error | undefined;

let calls: Call[] = [];
let handler: Handler;

const json = (body: unknown, status = 200) => ({ status, body });

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url: new URL(input),
      headers: (init.headers ?? {}) as Record<string, string>,
      form: typeof init.body === 'string' ? new URLSearchParams(init.body) : undefined,
    };
    calls.push(call);
    const r = handler(call);
    if (r instanceof Error) throw r;
    if (!r) throw new Error(`unexpected request ${call.method} ${call.url.pathname}`);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const KEY = generateLighterApiKey('schnorr');
const ETH_KEY = '0x' + '4c'.repeat(32);
const client = (extra: Record<string, unknown> = {}) =>
  new LighterClient({ apiPrivateKey: KEY.privateKey, accountIndex: 12345, apiKeyIndex: 5, ...extra });

const ETH_DETAIL = {
  symbol: 'ETH',
  market_id: 0,
  market_type: 'perp',
  status: 'active',
  size_decimals: 4,
  price_decimals: 2,
  min_base_amount: '0.0020',
  min_quote_amount: '10.000000',
  min_initial_margin_fraction: 200,
};

/** Routes most tests need: nonce, sendTx, market metadata. */
function standardRoutes(state: { nonce: number; sent: URLSearchParams[]; sendResults?: (ReturnType<Handler>)[] }): Handler {
  return (c) => {
    const p = c.url.pathname;
    if (p === '/api/v1/nextNonce') return json({ code: 200, nonce: state.nonce });
    if (p === '/api/v1/sendTx') {
      state.sent.push(c.form as URLSearchParams);
      const next = state.sendResults?.shift();
      return next ?? json({ code: 200, tx_hash: `h${state.sent.length}`, predicted_execution_time_ms: 1 });
    }
    if (p === '/api/v1/orderBooks') return json({ code: 200, order_books: [{ symbol: 'ETH', market_id: 0, market_type: 'perp', status: 'active' }, { symbol: 'OLD', market_id: 9, status: 'inactive' }, { symbol: 'DUP', market_id: 10, status: 'active' }, { symbol: 'DUP', market_id: 11, status: 'active' }] });
    if (p === '/api/v1/orderBookDetails') return json({ code: 200, order_book_details: [ETH_DETAIL], spot_order_book_details: [] });
    return undefined;
  };
}

describe('transport and errors', () => {
  it('sends transactions as form data, unparsed', async () => {
    const state = { nonce: 7, sent: [] as URLSearchParams[] };
    handler = standardRoutes(state);
    const res = await client().cancelOrder({ marketIndex: 0, index: '34058472731072770' });
    expect(res).toMatchObject({ code: 200, tx_hash: 'h1', nonce: '7', tx_type: 15 });
    const send = calls.find((c) => c.url.pathname === '/api/v1/sendTx') as Call;
    expect(send.method).toBe('POST');
    expect(send.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(send.form?.get('tx_type')).toBe('15');
    const txInfo = send.form?.get('tx_info') as string;
    expect(txInfo).toContain('"Index":34058472731072770,'); // 64-bit index kept exact
    const info = parseLighterTxInfo(txInfo);
    const hash = hashLighterTxInfo(304, 15, info);
    expect(verifyLighterSignature(client().signer?.publicKey as string, hash, Buffer.from(String(info.Sig), 'base64'))).toBe(true);
    // nextNonce called with the configured identity
    const nn = calls.find((c) => c.url.pathname === '/api/v1/nextNonce') as Call;
    expect(nn.url.searchParams.get('account_index')).toBe('12345');
    expect(nn.url.searchParams.get('api_key_index')).toBe('5');
  });

  it('maps HTTP 400 {code,message} and 200 with code≠200 to LighterApiError; non-JSON stays HttpError', async () => {
    handler = () => json({ code: 21100, message: 'account not found' }, 400);
    const e1 = await client().getAccountLimits().catch((e) => e);
    expect(e1).toBeInstanceOf(LighterApiError);
    expect(e1).toMatchObject({ code: 21100, httpStatus: 400, exchange: 'lighter' });
    handler = () => json({ code: 20001, message: 'invalid param' });
    const e2 = await client().getStatus().catch((e) => e);
    expect(e2).toMatchObject({ code: 20001, httpStatus: 200 });
    handler = () => ({ status: 403, body: '<html>blocked</html>' });
    const e3 = await client().getStatus().catch((e) => e);
    expect(e3).toBeInstanceOf(HttpError);
    handler = () => json({ code: 23000, message: 'Too Many Requests!' }, 429);
    const e4 = (await client().getStatus().catch((e) => e)) as LighterApiError;
    expect(e4.isRateLimited()).toBe(true);
  });

  it('private reads use the read-only token when configured, else an API-key auth token', async () => {
    handler = () => json({ code: 200, orders: [] });
    await new LighterClient({ accountIndex: 12345, authToken: 'ro:12345:single:1999999999:abcd' }).getActiveOrders({ marketId: 0 });
    expect(calls[0].headers.Authorization).toBe('ro:12345:single:1999999999:abcd');
    expect(calls[0].url.searchParams.get('account_index')).toBe('12345');
    expect(calls[0].url.searchParams.get('market_id')).toBe('0');
    await client().getActiveOrders();
    const token = calls[1].headers.Authorization;
    const [deadline, account, keyIndex, sig] = token.split(':');
    expect([account, keyIndex]).toEqual(['12345', '5']);
    expect(Number(deadline)).toBeGreaterThan(Date.now() / 1000);
    expect(sig).toMatch(/^[0-9a-f]{160}$/);
    // public reads send no Authorization; reads that need it fail clearly without credentials
    await new LighterClient().getStatus();
    expect(calls[2].headers.Authorization).toBeUndefined();
    await expect(new LighterClient({ accountIndex: 1 }).getActiveOrders()).rejects.toThrow(/auth token/);
  });

  it('writes that need an API-key token refuse a read-only token', async () => {
    handler = () => json({ code: 200 });
    await expect(new LighterClient({ accountIndex: 1, authToken: 'ro:1:single:1:ab' }).changeAccountTier('plus')).rejects.toThrow(/apiPrivateKey/);
    await client().changeAccountTier('plus');
    expect(calls[0].form?.get('new_tier')).toBe('plus');
    expect(calls[0].form?.get('account_index')).toBe('12345');
    expect(calls[0].headers.Authorization).toMatch(/^\d+:12345:5:/);
  });

  it('getTxByHash returns null for unknown hashes only', async () => {
    handler = () => json({ code: 21500, message: 'transaction not found' }, 400);
    expect(await client().getTxByHash('ab')).toBeNull();
    handler = () => json({ code: 23000, message: 'Too Many Requests!' }, 429);
    await expect(client().getTxByHash('ab')).rejects.toBeInstanceOf(LighterApiError);
  });

  it('waitTx reports executed no-ops (app error)', async () => {
    handler = () => json({ code: 200, hash: 'h', status: 2, event_info: '{"ae":"invalid reduce only direction"}' });
    expect(await client().waitTx('h', 100, 10)).toMatchObject({ executed: true, failed: true, appError: 'invalid reduce only direction' });
  });

  it('never leaks secrets through serialization', () => {
    const c = client({ ethPrivateKey: ETH_KEY });
    expect(JSON.stringify(c)).not.toContain(KEY.privateKey.slice(2));
    expect(JSON.stringify(c)).not.toContain(ETH_KEY.slice(2));
    expect(JSON.parse(JSON.stringify(c))).toMatchObject({ env: 'mainnet', chainId: 304, accountIndex: '12345', apiKeyIndex: 5 });
  });

  it('environments carry their own chain id and URLs', () => {
    expect(new LighterClient({}, { env: 'testnet' })).toMatchObject({ chainId: 300, baseUrl: 'https://api.testnet.lighter.xyz' });
    expect(new LighterClient({}, { env: 'rh' })).toMatchObject({ chainId: 466324, wsUrl: 'wss://api.rh.lighter.xyz/stream' });
    expect(() => new LighterClient({ apiPrivateKey: KEY.privateKey })).toThrow(/accountIndex and apiKeyIndex/);
    expect(() => new LighterClient({ accountIndex: 'abc' })).toThrow(/positive integer/);
  });
});

describe('market resolution', () => {
  it('resolves symbols to the active market and reads decimals from orderBookDetails', async () => {
    handler = standardRoutes({ nonce: 0, sent: [] });
    const c = client();
    const m = await c.resolveMarket('eth');
    expect(m).toMatchObject({ marketId: 0, sizeDecimals: 4, priceDecimals: 2, maxLeverage: 50 });
    expect(calls.map((x) => x.url.pathname)).toEqual(['/api/v1/orderBooks', '/api/v1/orderBookDetails']);
    expect(calls[1].url.searchParams.get('market_id')).toBe('0');
    await c.resolveMarket('ETH'); // cached
    expect(calls).toHaveLength(2);
    await expect(c.resolveMarket('OLD')).rejects.toThrow(/not active/);
    await expect(c.resolveMarket('DUP')).rejects.toThrow(/ambiguous/);
    await expect(c.resolveMarket('NOPE')).rejects.toThrow(/not found/);
  });
});

describe('nonce management', () => {
  it('serializes concurrent sends into consecutive nonces with one nextNonce read', async () => {
    const state = { nonce: 100, sent: [] as URLSearchParams[] };
    handler = standardRoutes(state);
    const c = client();
    await Promise.all([0, 1, 2].map((i) => c.cancelOrder({ marketIndex: 0, index: i + 1 })));
    expect(state.sent.map((f) => parseLighterTxInfo(f.get('tx_info') as string).Nonce)).toEqual([100n, 101n, 102n]);
    expect(calls.filter((x) => x.url.pathname === '/api/v1/nextNonce')).toHaveLength(1);
  });

  it('a definite rejection keeps the nonce; 21104 resyncs once; a lost response is an unknown outcome', async () => {
    const state = { nonce: 50, sent: [] as URLSearchParams[], sendResults: [json({ code: 21739, message: 'not enough margin' }, 400)] as ReturnType<Handler>[] };
    handler = standardRoutes(state);
    const c = client();
    await expect(c.cancelOrder({ marketIndex: 0, index: 1 })).rejects.toMatchObject({ code: 21739 });
    await c.cancelOrder({ marketIndex: 0, index: 1 });
    expect(state.sent.map((f) => parseLighterTxInfo(f.get('tx_info') as string).Nonce)).toEqual([50n, 50n]);

    // invalid nonce → re-read nextNonce and retry once
    state.nonce = 80;
    state.sendResults = [json({ code: 21104, message: 'invalid nonce' }, 400)];
    await c.cancelOrder({ marketIndex: 0, index: 1 });
    expect(state.sent.slice(-2).map((f) => parseLighterTxInfo(f.get('tx_info') as string).Nonce)).toEqual([51n, 80n]);

    // network failure → unknown outcome, no automatic re-sign, nonce re-read next time
    state.nonce = 90;
    state.sendResults = [new Error('socket hang up') as unknown as ReturnType<Handler>];
    const sentBefore = state.sent.length;
    const err = await c.cancelOrder({ marketIndex: 0, index: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(LighterUnknownOutcomeError);
    expect(state.sent.length).toBe(sentBefore + 1);
    await c.cancelOrder({ marketIndex: 0, index: 1 });
    expect(parseLighterTxInfo(state.sent.at(-1)?.get('tx_info') as string).Nonce).toBe(90n);
  });

  it('explicit nonce bypasses the manager', async () => {
    const state = { nonce: 1, sent: [] as URLSearchParams[] };
    handler = standardRoutes(state);
    await client().cancelOrder({ marketIndex: 0, index: 1 }, { nonce: 999, skipNonce: true });
    const info = parseLighterTxInfo(state.sent[0].get('tx_info') as string);
    expect(info.Nonce).toBe(999n);
    expect(info.L2TxAttributes).toEqual({ '4': 1n });
    expect(calls.some((x) => x.url.pathname === '/api/v1/nextNonce')).toBe(false);
  });

  it('batches sign consecutive nonces and send tx_types/tx_infos as JSON strings', async () => {
    let batch: URLSearchParams | undefined;
    handler = (c) => {
      if (c.url.pathname === '/api/v1/nextNonce') return json({ code: 200, nonce: 10 });
      if (c.url.pathname === '/api/v1/sendTxBatch') {
        batch = c.form;
        return json({ code: 200, tx_hash: ['a', 'b'] });
      }
      return undefined;
    };
    const c = client();
    const s = c.requireSigner();
    const res = await c.sendBatch([(n) => s.signCancelOrder({ marketIndex: 0, index: 1 }, { nonce: n }), (n) => s.signCancelOrder({ marketIndex: 0, index: 2 }, { nonce: n })]);
    expect(res.nonces).toEqual(['10', '11']);
    expect(JSON.parse(batch?.get('tx_types') as string)).toEqual([15, 15]);
    const infos = JSON.parse(batch?.get('tx_infos') as string) as string[];
    expect(infos.map((i) => parseLighterTxInfo(i).Index)).toEqual([1n, 2n]);
  });
});

describe('L1-signed flows', () => {
  const accounts = (to: string) => (c: Call) => {
    if (c.url.pathname === '/api/v1/account') {
      const v = c.url.searchParams.get('value');
      return json({ code: 200, accounts: [{ index: Number(v), l1_address: v === '12345' ? '0xMine' : to }] });
    }
    if (c.url.pathname === '/api/v1/transferFeeInfo') return json({ code: 200, transfer_fee_usdc: 3000 });
    return undefined;
  };

  it('transfer to the same owner: fee signed exactly, no L1 signature', async () => {
    const state = { nonce: 5, sent: [] as URLSearchParams[] };
    const std = standardRoutes(state);
    handler = (c) => accounts('0xmine')(c) ?? std(c);
    await client().transfer({ toAccountIndex: 777, amount: 1_000_000n });
    const info = parseLighterTxInfo(state.sent[0].get('tx_info') as string);
    expect(info).toMatchObject({ ToAccountIndex: 777n, AssetIndex: 3n, Amount: 1000000n, USDCFee: 3000n, L1Sig: '' });
  });

  it('transfer to another owner needs and attaches the L1 wallet signature', async () => {
    const state = { nonce: 5, sent: [] as URLSearchParams[] };
    const std = standardRoutes(state);
    handler = (c) => accounts('0xOther')(c) ?? std(c);
    await expect(client().transfer({ toAccountIndex: 777, amount: 1n })).rejects.toThrow(/ethPrivateKey/);
    const c = client({ ethPrivateKey: ETH_KEY });
    await c.transfer({ toAccountIndex: 777, amount: 1_000_000n });
    const signed = state.sent[0].get('tx_info') as string;
    const l1Sig = String(parseLighterTxInfo(signed).L1Sig);
    expect(l1Sig).toMatch(/^0x[0-9a-f]{130}$/);
    const s = c.requireSigner();
    const msg = s.signTransfer(
      { toAccountIndex: 777, assetIndex: 3, fromRouteType: 0, toRouteType: 0, amount: 1_000_000n, usdcFee: 3000 },
      { nonce: 5, expiredAt: parseLighterTxInfo(signed).ExpiredAt },
    ).messageToSign as string;
    expect(verifyMessage(msg, l1Sig)).toBe(c.l1Address);
  });

  it('fast withdrawal: transfer to the pool with the address memo, posted to /fastwithdraw', async () => {
    let posted: Call | undefined;
    handler = (c) => {
      const p = c.url.pathname;
      if (p === '/api/v1/fastwithdraw/info') return json({ code: 200, to_account_index: 4242, withdraw_limit: '100000' });
      if (p === '/api/v1/transferFeeInfo') return json({ code: 200, transfer_fee_usdc: 0 });
      if (p === '/api/v1/nextNonce') return json({ code: 200, nonce: 3 });
      if (p === '/api/v1/fastwithdraw') {
        posted = c;
        return json({ code: 200, tx_hash: 'fw' });
      }
      return undefined;
    };
    const addr = '0x00000000000000000000000000000000000000Ab';
    const res = await client({ ethPrivateKey: ETH_KEY }).fastWithdraw({ toAddress: addr, amount: 5_000_000n });
    expect(res).toMatchObject({ tx_hash: 'fw', nonce: '3' });
    expect(posted?.headers.Authorization).toMatch(/:12345:5:/);
    expect(posted?.form?.get('to_address')).toBe(addr);
    const info = parseLighterTxInfo(posted?.form?.get('tx_info') as string);
    expect(info.ToAccountIndex).toBe(4242n);
    expect((info.Memo as bigint[]).slice(18, 20)).toEqual([0n, 171n]);
    expect(String(info.L1Sig)).toMatch(/^0x[0-9a-f]{130}$/);
  });

  it('fast withdrawal: the pool account can be pinned and the fee bounded — anything else signs and sends nothing', async () => {
    let posts = 0;
    let fee = 0;
    handler = (c) => {
      const p = c.url.pathname;
      if (p === '/api/v1/fastwithdraw/info') return json({ code: 200, to_account_index: 4242, withdraw_limit: '100000' });
      if (p === '/api/v1/transferFeeInfo') return json({ code: 200, transfer_fee_usdc: fee });
      if (p === '/api/v1/nextNonce') return json({ code: 200, nonce: 3 });
      if (p === '/api/v1/fastwithdraw') {
        posts += 1;
        return json({ code: 200, tx_hash: 'fw' });
      }
      return undefined;
    };
    const addr = '0x00000000000000000000000000000000000000Ab';
    const c = client({ ethPrivateKey: ETH_KEY });
    // the exchange names another pool than the caller expects
    await expect(c.fastWithdraw({ toAddress: addr, amount: 5_000_000n, expectedPool: 999 })).rejects.toThrow(/pool account is 4242, not the expected 999; nothing was signed/);
    // the fee is above what the caller accepts
    fee = 2_000_000;
    await expect(c.fastWithdraw({ toAddress: addr, amount: 5_000_000n, expectedPool: 4242, maxFeeUsdc: 1_000_000n })).rejects.toThrow(/transfer fee is 2000000 USDC units, above the accepted 1000000/);
    expect(posts).toBe(0);
    // both as expected
    await c.fastWithdraw({ toAddress: addr, amount: 5_000_000n, expectedPool: '4242', maxFeeUsdc: 2_000_000n });
    expect(posts).toBe(1);
  });

  it('registerApiKey signs ChangePubKey with the new key and the L1 wallet', async () => {
    let sent: URLSearchParams | undefined;
    handler = (c) => {
      if (c.url.pathname === '/api/v1/nextNonce') return json({ code: 200, nonce: 0 });
      if (c.url.pathname === '/api/v1/sendTx') {
        sent = c.form;
        return json({ code: 200, tx_hash: 'x' });
      }
      return undefined;
    };
    const fresh = generateLighterApiKey('schnorr');
    const c = new LighterClient({ accountIndex: 12345, ethPrivateKey: ETH_KEY });
    const res = await c.registerApiKey({ privateKey: fresh.privateKey, apiKeyIndex: 9 });
    expect(res.public_key).toBe(fresh.publicKey.slice(2));
    expect(calls[0].url.searchParams.get('api_key_index')).toBe('9');
    const info = parseLighterTxInfo(sent?.get('tx_info') as string);
    expect(info).toMatchObject({ AccountIndex: 12345n, ApiKeyIndex: 9n });
    const message = ['Register Lighter Account', '', `pubkey: ${fresh.publicKey}`, 'nonce: 0x0000000000000000', 'account index: 0x0000000000003039', 'api key index: 0x0000000000000009', 'Only sign this message for a trusted client!'].join('\n');
    expect(verifyMessage(message, String(info.L1Sig))).toBe(c.l1Address);
    await expect(c.registerApiKey({ privateKey: fresh.privateKey, apiKeyIndex: 2 })).rejects.toThrow(/reserved/);
  });

  it('setApiKeyRestrictions sends form data signed by the wallet', async () => {
    handler = () => json({ code: 200 });
    const c = client({ ethPrivateKey: ETH_KEY });
    await c.setApiKeyRestrictions({ apiKeyIndex: 5, publicKey: '0xAB', marketIds: [0, 1], allowedIps: ['203.0.113.7'], validUntil: 1767139200, timestamp: 1767000000 });
    const f = calls[0].form as URLSearchParams;
    expect(Object.fromEntries(f)).toMatchObject({ account_index: '12345', api_key_index: '5', public_key: 'ab', market_ids: '[0,1]', series: '[]', allowed_ips: '["203.0.113.7"]', valid_until: '1767139200', timestamp: '1767000000' });
    const { message } = c.buildApiKeyRestrictions({ apiKeyIndex: 5, publicKey: '0xAB', marketIds: [0, 1], allowedIps: ['203.0.113.7'], validUntil: 1767139200, timestamp: 1767000000 });
    expect(verifyMessage(message, f.get('signature') as string)).toBe(c.l1Address);
  });
});

describe('dead man\'s switch window', () => {
  it('accepts 5 min … 15 days ahead only', () => {
    const now = 1_796_000_000_000;
    expect(() => checkScheduleWindow(now + 10 * 60_000, now)).not.toThrow();
    expect(() => checkScheduleWindow(now + 60_000, now)).toThrow(/5 minutes/);
    expect(() => checkScheduleWindow(now + 16 * 86_400_000, now)).toThrow(/15 days/);
  });
});
