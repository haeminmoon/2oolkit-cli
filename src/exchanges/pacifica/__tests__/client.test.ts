import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { isBuilderCodeError, PacificaClient, parseRateLimit, unwrapPacifica } from '../client';
import { prepareMessage, signPayload, createKeypairSigner, verifySignature } from '../signing';

const MAIN = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
const AGENT = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(2));
const SUB = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(3));
const MAIN_SECRET = bs58.encode(MAIN.secretKey);
const MAIN_PUB = bs58.encode(MAIN.publicKey);
const AGENT_PUB = bs58.encode(AGENT.publicKey);
const NOW = 1716200000000;

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

let calls: Captured[] = [];
let nextResponse: { status: number; body: unknown; headers?: Record<string, string> } = { status: 200, body: { success: true, data: [] } };

beforeEach(() => {
  calls = [];
  nextResponse = { status: 200, body: { success: true, data: [] } };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    return new Response(JSON.stringify(nextResponse.body), { status: nextResponse.status, headers: nextResponse.headers });
  });
});
afterEach(() => vi.unstubAllGlobals());

const client = (extra: Partial<ConstructorParameters<typeof PacificaClient>[1]> = {}, creds = {}) =>
  new PacificaClient({ privateKey: MAIN_SECRET, apiKey: 'cfg-key', ...creds }, { now: () => NOW, ...extra });

function checkSignature(body: Record<string, unknown>, type: string, signerPub: string, unsigned: string[] = [], agentIsData = false) {
  const { account, agent_wallet, signature, timestamp, expiry_window, ...rest } = body;
  void account;
  if (agentIsData) rest.agent_wallet = agent_wallet;
  for (const k of unsigned) delete rest[k];
  const msg = prepareMessage(type, timestamp as number, expiry_window as number, rest);
  expect(verifySignature(msg, signature as string, signerPub)).toBe(true);
}

describe('pacifica REST transport', () => {
  it('GET: base URL, query encoding, PF-API-KEY, envelope unwrap', async () => {
    nextResponse = { status: 200, body: { success: true, data: { s: 'BTC' }, error: null, code: null } };
    const res = await client().getOrderbook({ symbol: 'BTC', aggLevel: 10 });
    expect(res).toEqual({ s: 'BTC' });
    expect(calls[0].url).toBe('https://api.pacifica.fi/api/v1/book?symbol=BTC&agg_level=10');
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers['PF-API-KEY']).toBe('cfg-key');
    expect(calls[0].body).toBeUndefined(); // CloudFront rejects GETs with a body
  });

  it('testnet + account default from the private key', async () => {
    await client({ env: 'testnet' }).getPositions();
    expect(calls[0].url).toBe(`https://test-api.pacifica.fi/api/v1/positions?account=${MAIN_PUB}`);
  });

  it('keeps pagination keys next to data', async () => {
    nextResponse = { status: 200, body: { success: true, data: [{ a: 1 }], next_cursor: '111', has_more: true } };
    expect(await client().getTradeHistory({ symbol: 'BTC', limit: 5 })).toEqual({ data: [{ a: 1 }], next_cursor: '111', has_more: true });
    expect(calls[0].url).toContain('/trades/history?account=');
    expect(calls[0].url).toContain('&symbol=BTC&limit=5');
  });

  it('clamps candle limit to 4000', async () => {
    await client().getCandles({ symbol: 'BTC', interval: '1m', startTime: 1, limit: 99999 });
    expect(calls[0].url).toBe('https://api.pacifica.fi/api/v1/kline?symbol=BTC&interval=1m&start_time=1&limit=4000');
  });

  it('maps 4xx JSON and success:false to ExchangeError', async () => {
    nextResponse = { status: 422, body: { success: false, data: null, error: 'Insufficient balance', code: 5 } };
    const e1 = (await client().getPrices().catch((e) => e)) as ExchangeError;
    expect(e1).toBeInstanceOf(ExchangeError);
    expect(e1.code).toBe(5);
    expect(e1.message).toContain('Insufficient balance');

    nextResponse = { status: 400, body: { success: false, error: 'Invalid message: signature expired', code: 400, error_id: 'signature_expired' } };
    const e2 = (await client().getPrices().catch((e) => e)) as ExchangeError;
    expect(e2.code).toBe('signature_expired');

    nextResponse = { status: 200, body: { success: false, data: null, error: 'nope', code: 2 } };
    await expect(client().getPrices()).rejects.toThrow(/nope/);
  });

  it('live error shapes (testnet probes 2026-12-05): error_id "unspecified" falls back to the numeric code; builder rejections are recognised', async () => {
    // P3: create_market_order with a builder code from an account that never approved it
    nextResponse = {
      status: 400,
      body: { success: false, data: null, error: 'Account G4Kt… has not approved builder code MYCODE', code: 400, error_id: 'unspecified' },
    };
    const e = await client().createMarketOrder({ symbol: 'BTC', side: 'bid', amount: '0.001', builderCode: 'MYCODE' }).catch((x) => x);
    expect(e).toBeInstanceOf(ExchangeError);
    expect(e.code).toBe(400);
    expect(e.status).toBe(400);
    expect(e.message).toBe('[pacifica] 400 Account G4Kt… has not approved builder code MYCODE');
    expect(isBuilderCodeError(e)).toBe(true);
    // P1: unregistered account → not a builder problem
    nextResponse = {
      status: 403,
      body: { success: false, data: null, error: 'Invalid account. Account must have registered with platform by completing their first deposit.', code: 403, error_id: 'unspecified' },
    };
    const e2 = (await client().updateLeverage({ symbol: 'BTC', leverage: 2 }).catch((x) => x)) as ExchangeError;
    expect([e2.code, e2.status, isBuilderCodeError(e2)]).toEqual([403, 403, false]);
    // business error 50 (INVALID_BUILDER_CODE) without the word "builder"
    expect(isBuilderCodeError(new ExchangeError('pacifica', 50, 'rejected', { success: false, error: 'rejected', code: 50 }))).toBe(true);
    expect(isBuilderCodeError(new ExchangeError('other', 50, 'builder'))).toBe(false);
  });

  it('records rate-limit headers', async () => {
    nextResponse = { status: 200, body: { success: true }, headers: { ratelimit: '"credits";r=1200;t=32', 'ratelimit-policy': '"credits";q=1250;w=60' } };
    const c = client();
    expect(await c.updateLeverage({ symbol: 'BTC', leverage: 5 })).toEqual({ success: true });
    expect(c.lastRateLimit).toEqual({ remaining: 1200, resetSeconds: 32, quota: 1250, window: 60 });
  });

  it('unwrap helper edge cases', () => {
    expect(unwrapPacifica({ success: true, data: null })).toEqual({ success: true });
    expect(unwrapPacifica({ order_id: 12345 })).toEqual({ order_id: 12345 });
    expect(unwrapPacifica([1])).toEqual([1]);
    expect(() => unwrapPacifica({ error: 'Invalid leverage', code: 400 })).toThrow(/Invalid leverage/);
    expect(parseRateLimit(new Headers())).toBeUndefined();
  });
});

describe('pacifica signed requests', () => {
  it('limit order: exact body, default builder code from options, verifiable signature', async () => {
    // without the option nothing is attached; a word that means none is not a code either
    for (const opts of [{}, { builderCode: 'none' }, { builderCode: ' Off ' }, { builderCode: '' }]) {
      const before = calls.length;
      await client(opts).createLimitOrder({ symbol: 'BTC', side: 'bid', price: '50000', amount: '0.1' });
      expect(calls[before].body, JSON.stringify(opts)).not.toHaveProperty('builder_code');
      expect(calls[before].body, JSON.stringify(opts)).not.toHaveProperty('fee_rate');
    }
    calls.length = 0;
    await client({ builderCode: 'MYCODE' }).createLimitOrder({ symbol: 'BTC', side: 'bid', price: '50000', amount: '0.1' });
    const c = calls[0];
    expect(c.method).toBe('POST');
    expect(c.url).toBe('https://api.pacifica.fi/api/v1/orders/create');
    expect(c.headers['Content-Type']).toBe('application/json');
    expect(c.body).toEqual({
      account: MAIN_PUB,
      signature: c.body!.signature,
      timestamp: NOW,
      expiry_window: 30000,
      symbol: 'BTC',
      price: '50000',
      amount: '0.1',
      side: 'bid',
      tif: 'GTC',
      reduce_only: false,
      builder_code: 'MYCODE',
    });
    checkSignature(c.body!, 'create_order', MAIN_PUB);
  });

  it('default builder code is skipped for spot symbols and when the call passes null', async () => {
    const c = client({ builderCode: 'MYCODE' });
    await c.createMarketOrder({ symbol: 'SOL-USDC', side: 'bid', amount: '1' });
    await c.createMarketOrder({ symbol: 'BTC', side: 'bid', amount: '1', builderCode: null });
    expect(calls[0].body!.builder_code).toBeUndefined();
    expect(calls[1].body!.builder_code).toBeUndefined();
  });

  it('agent wallet signs on behalf of the account', async () => {
    const c = new PacificaClient({ account: MAIN_PUB, agentPrivateKey: bs58.encode(AGENT.secretKey) }, { now: () => NOW });
    expect(c.agentWallet).toBe(AGENT_PUB);
    await c.cancelOrder({ symbol: 'BTC', orderId: 7 });
    expect(calls[0].body).toMatchObject({ account: MAIN_PUB, agent_wallet: AGENT_PUB, symbol: 'BTC', order_id: 7 });
    checkSignature(calls[0].body!, 'cancel_order', AGENT_PUB);
  });

  it('agent binding always uses the main key', async () => {
    const c = new PacificaClient({ privateKey: MAIN_SECRET, agentPrivateKey: bs58.encode(AGENT.secretKey) }, { now: () => NOW });
    await c.bindAgentWallet(AGENT_PUB);
    expect(calls[0].body!.agent_wallet).toBe(AGENT_PUB); // the payload field, not the header
    checkSignature(calls[0].body!, 'bind_agent_wallet', MAIN_PUB, [], true);
    const agentOnly = new PacificaClient({ account: MAIN_PUB, agentPrivateKey: bs58.encode(AGENT.secretKey) });
    await expect(agentOnly.bindAgentWallet(AGENT_PUB)).rejects.toThrow(/private key/);
  });

  it('withdraw sends the 2FA proof outside the signature', async () => {
    await client().withdraw({ amount: '10', idempotencyKey: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', twoFactor: { type: 'totp', code: '123456' } });
    expect(calls[0].body!.two_factor).toEqual({ type: 'totp', code: '123456' });
    checkSignature(calls[0].body!, 'withdraw', MAIN_PUB, ['two_factor']);
  });

  it('batch: each action signed with its own operation type', async () => {
    await client().batchOrders([
      { type: 'Create', params: { symbol: 'BTC', side: 'bid', price: '1', amount: '1', tif: 'ALO' } },
      { type: 'Cancel', params: { symbol: 'BTC', orderId: 9 } },
    ]);
    const actions = calls[0].body!.actions as Array<{ type: string; data: Record<string, unknown> }>;
    expect(calls[0].url).toMatch(/\/orders\/batch$/);
    expect(actions.map((a) => a.type)).toEqual(['Create', 'Cancel']);
    checkSignature(actions[0].data, 'create_order', MAIN_PUB);
    checkSignature(actions[1].data, 'cancel_order', MAIN_PUB);
  });

  it('subaccount creation is cross-signed with one timestamp', async () => {
    const body = await client().buildCreateSubaccountBody({ subPrivateKey: bs58.encode(SUB.secretKey), timestamp: NOW });
    const subPub = bs58.encode(SUB.publicKey);
    expect(body).toMatchObject({ main_account: MAIN_PUB, subaccount: subPub, timestamp: NOW, expiry_window: 30000 });
    const subMsg = prepareMessage('subaccount_initiate', NOW, 30000, { account: MAIN_PUB });
    const mainMsg = prepareMessage('subaccount_confirm', NOW, 30000, { signature: body.sub_signature });
    expect(verifySignature(subMsg, body.sub_signature, subPub)).toBe(true);
    expect(verifySignature(mainMsg, body.main_signature, MAIN_PUB)).toBe(true);
  });

  it('requires keys for signing and an account for reads', async () => {
    await expect(new PacificaClient().cancelAllOrders()).rejects.toThrow(/private key or agent/);
    await expect(new PacificaClient().getPositions()).rejects.toThrow(/account address/);
  });

  it('agent revoke and IP-whitelist changes are signed by the account key even with an agent configured', async () => {
    const TARGET = bs58.encode(SUB.publicKey);
    const c = new PacificaClient({ privateKey: MAIN_SECRET, agentPrivateKey: bs58.encode(AGENT.secretKey) }, { now: () => NOW });
    await c.revokeAgentWallet(TARGET);
    await c.addAgentWhitelistedIp(TARGET, '1.2.3.4');
    await c.setAgentIpWhitelistEnabled(TARGET, true);
    expect(calls.map((x) => x.url.replace(/.*\/api\/v1/, ''))).toEqual(['/agent/revoke', '/agent/ip_whitelist/add', '/agent/ip_whitelist/toggle']);
    // SDK api_agent_keys_detailed.py: `agent_wallet` in the body is the target agent (payload overrides the None header)
    expect(calls[0].body).toEqual({ account: MAIN_PUB, signature: calls[0].body!.signature, timestamp: NOW, expiry_window: 30000, agent_wallet: TARGET });
    checkSignature(calls[0].body!, 'revoke_agent_wallet', MAIN_PUB, [], true);
    checkSignature(calls[1].body!, 'add_agent_whitelisted_ip', MAIN_PUB, [], true);
    checkSignature(calls[2].body!, 'set_agent_ip_whitelist_enabled', MAIN_PUB, [], true);
    // trading still goes through the agent
    await c.cancelOrder({ symbol: 'BTC', orderId: 1 });
    expect(calls[3].body!.agent_wallet).toBe(AGENT_PUB);
    // with only an agent key these operations fail before sending
    const agentOnly = new PacificaClient({ account: MAIN_PUB, agentPrivateKey: bs58.encode(AGENT.secretKey) });
    await expect(agentOnly.revokeAgentWallet(TARGET)).rejects.toThrow(/private key/);
    expect(calls).toHaveLength(4);
  });

  it('signPayload refuses an agent signer for data that carries agent_wallet (flat body collision)', async () => {
    await expect(
      signPayload({ type: 'revoke_agent_wallet', data: { agent_wallet: 'TARGET' }, signer: createKeypairSigner(bs58.encode(AGENT.secretKey)), account: MAIN_PUB, agentWallet: AGENT_PUB }),
    ).rejects.toThrow(/account key/);
  });

  it('print order: /game/deposit body, signature, default builder code', async () => {
    await client({ builderCode: 'MYCODE' }).createPrintOrder({ game: 'BTC_24H', depositAmount: '100', direction: 'short', strikePrice: '150000', leverage: '2' });
    expect(calls[0].url).toBe('https://api.pacifica.fi/api/v1/game/deposit');
    expect(calls[0].body).toMatchObject({ game: 'BTC_24H', deposit_amount: '100', direction: 1, strike_price: '150000', leverage: '2', builder_code: 'MYCODE' });
    checkSignature(calls[0].body!, 'deposit_to_game', MAIN_PUB);
  });

  it('batch: the default builder code is added to native Create/CreateMarket/SetPositionTpsl data, not to cancels or spot', async () => {
    await client({ builderCode: 'MYCODE', builderFeeRate: '0.0001' }).batchOrders([
      { type: 'Create', data: { symbol: 'BTC', price: '1', amount: '1', side: 'bid', tif: 'ALO', reduce_only: false } },
      { type: 'CreateMarket', data: { symbol: 'SOL-USDC', amount: '1', side: 'bid', slippage_percent: '0.5', reduce_only: false } },
      { type: 'Cancel', data: { symbol: 'BTC', order_id: 1 } },
      { type: 'SetPositionTpsl', data: { symbol: 'ETH', side: 'ask', take_profit: { stop_price: '5000' }, builder_code: 'OTHER' } },
    ]);
    const actions = calls[0].body!.actions as Array<{ type: string; data: Record<string, unknown> }>;
    expect(actions[0].data).toMatchObject({ builder_code: 'MYCODE', fee_rate: '0.0001' });
    expect(actions[1].data.builder_code).toBeUndefined();
    expect(actions[2].data.builder_code).toBeUndefined();
    expect(actions[3].data.builder_code).toBe('OTHER');
    checkSignature(actions[0].data, 'create_order', MAIN_PUB);
  });

  it('trade history: account is optional with a builder code (docs), required otherwise', async () => {
    await new PacificaClient().getTradeHistory({ builderCode: 'MYCODE', limit: 2 });
    expect(calls[0].url).toBe('https://api.pacifica.fi/api/v1/trades/history?builder_code=MYCODE&limit=2');
    await expect(new PacificaClient().getTradeHistory({})).rejects.toThrow(/account address/);
  });

  it('builds deposit instructions without network access', () => {
    const { baseUnits, accounts, instructions } = client().depositInstructions(MAIN_PUB, { amount: '12.5', computeUnitPrice: 1000n });
    expect(baseUnits).toBe(12_500_000n);
    expect(accounts.centralState).toBe('9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY');
    expect(instructions).toHaveLength(2);
    expect(() => client().depositInstructions(MAIN_PUB, { amount: '1.0000001' })).toThrow(/decimals/);
  });
});
