import { verifyTypedData, Wallet } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { ExchangeError } from '../../../core/errors';
import { GrvtOrderCheckError } from '../builders';
import { GrvtClient, toExchangeError } from '../client';
import { registerGrvtCommands } from '../commands';
import { HttpError } from '../../../core/http';
import { grvtDomain, orderTypedData, transferTypedData, vaultBurnTypedData, vaultInvestTypedData, vaultRedeemTypedData, walletLoginTypedData } from '../signing';
import type { GrvtOrder, GrvtSignature } from '../types';

/** Offline: fetch is mocked, nothing leaves the process. */

const KEY = '0xbfe25ff07bd38cb3fbc28a2a296d41aabd68a78c929d257935906489fc9c6d89'; // published GRVT SDK test key
const ADDR = new Wallet(KEY).address.toLowerCase();
const SUB = '8289849667772468';
const MAIN = '0x0c3e7b0a6c8a1b2d3e4f5a6b7c8d9e0f1a2b3c4d';
const BRIDGE = '0x9999999999999999999999999999999999999999';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function loginResponse(body: Record<string, unknown> = {}): Response {
  const expires = new Date(Date.now() + 3600_000).toUTCString();
  return new Response(JSON.stringify({ status: 'success', location: '', funding_account_address: MAIN, ...body }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'set-cookie': `gravity=cookie1; Path=/; Expires=${expires}`, 'x-grvt-account-id': 'ACC1' },
  });
}

function mockFetch(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const call: Call = { url, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const key = Object.keys(routes).find((k) => url.split('?')[0].endsWith(k));
      if (!key) throw new Error(`unmocked ${url}`);
      return routes[key](call);
    }),
  );
  return calls;
}

const BTC = { instrument: 'BTC_USDT_Perp', instrument_hash: '0x030501', base_decimals: 9, quote_decimals: 6, tick_size: '0.1', min_size: '0.001', min_notional: '100.0' };
const CURRENCIES = [
  { id: 2, symbol: 'USDC', balance_decimals: 6 },
  { id: 3, symbol: 'USDT', balance_decimals: 6 },
];
const recover = (typed: { types: Record<string, { name: string; type: string }[]>; message: Record<string, unknown> }, sig: Partial<GrvtSignature>, chainId = 325) =>
  verifyTypedData(grvtDomain(chainId), typed.types, typed.message, { r: sig.r!, s: sig.s!, v: sig.v! }).toLowerCase();

afterEach(() => vi.unstubAllGlobals());

describe('grvt request fields follow contract.json types', () => {
  it('array-typed filters go out as lists (scalars are rejected with 1003)', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/interest_payment_history': () => json({ result: [] }),
      '/full/v1/deposit_history': () => json({ result: [] }),
      '/full/v1/transfer_history': () => json({ result: [] }),
      '/full/v1/withdrawal_history': () => json({ result: [] }),
      '/full/v1/position_history': () => json({ result: [] }),
      '/full/v1/open_algo_orders': () => json({ result: [] }),
      '/full/v1/algo_order_history': () => json({ result: [] }),
    });
    const c = new GrvtClient({ apiKey: 'k', subAccountId: SUB });
    await c.getInterestPaymentHistory({ currency: 'USDT' });
    await c.getDepositHistory({ currency: 'USDT' });
    await c.getTransferHistory({ transferTypes: ['STANDARD'] });
    await c.getWithdrawalHistory();
    await c.getPositionHistory({ status: 'CLOSED', marginType: 'CROSS' });
    await c.getOpenAlgoOrders({ type: 'CHASE', triggerFilter: 'WITH_TRIGGER' });
    await c.getAlgoOrderHistory({ type: 'CHASE', limit: 5 });
    const body = (route: string) => calls.find((x) => x.url.endsWith(route))!.body as Record<string, unknown>;
    expect(body('interest_payment_history')).toEqual({ sub_account_id: SUB, currency: ['USDT'] });
    expect(body('deposit_history')).toEqual({ currency: ['USDT'] });
    expect(body('transfer_history')).toEqual({ currency: [], transfer_types: ['STANDARD'] });
    expect(body('withdrawal_history')).toEqual({ currency: [] });
    expect(body('position_history')).toEqual({ sub_account_id: SUB, status: ['CLOSED'], margin_type: ['CROSS'] });
    expect(body('open_algo_orders')).toEqual({ sub_account_id: SUB, type: ['CHASE'], trigger_filter: 'WITH_TRIGGER' });
    expect(body('algo_order_history')).toEqual({ sub_account_id: SUB, type: ['CHASE'], limit: 5 });
  });

  it('trade sends limit 500 by default (the gateway returns [] without it); rate-limit headers are kept', async () => {
    const calls = mockFetch({ '/full/v1/trade': () => json({ result: [{ trade_id: '1' }] }, 200, { 'x-ratelimit-limit': '1500', 'x-ratelimit-remaining': '1499' }) });
    const c = new GrvtClient();
    expect(await c.getTrades('BTC_USDT_Perp')).toEqual([{ trade_id: '1' }]);
    expect(calls[0].body).toEqual({ instrument: 'BTC_USDT_Perp', limit: 500 });
    expect(c.lastRateLimit).toEqual({ limit: 1500, remaining: 1499 });
  });

  it('cancel ttl above 5000 ms is refused before sending (2301)', async () => {
    const calls = mockFetch({});
    await expect(new GrvtClient({ apiKey: 'k', subAccountId: SUB }).cancelOrder({ clientOrderId: '1', timeToLiveMs: 6000 })).rejects.toThrow(/time_to_live_ms/);
    expect(calls).toHaveLength(0);
  });
});

describe('grvt errors', () => {
  it('gateway and edge error bodies → ExchangeError with the HTTP status', () => {
    const gw = toExchangeError(new HttpError(400, 'POST', 'u', { code: 1003, message: 'malformed', status: 400 })) as ExchangeError;
    expect([gw.code, gw.status]).toEqual([1003, 400]);
    const edge = toExchangeError(new HttpError(410, 'POST', 'u', { code: 'err_withdrawal_quote_expired', message: 'withdrawal quote has expired', params: {} })) as ExchangeError;
    expect([edge.code, edge.status, edge.message]).toEqual(['err_withdrawal_quote_expired', 410, '[grvt] err_withdrawal_quote_expired withdrawal quote has expired (HTTP 410)']);
    const login = toExchangeError(new HttpError(401, 'POST', 'u', { status: 401, message: 'wallet address not registered' })) as ExchangeError;
    expect([login.code, login.status]).toEqual([401, 401]);
    expect(login.message).toMatch(/wallet address not registered/);
    const plain = toExchangeError(new HttpError(401, 'POST', 'u', 'invalid signature')) as ExchangeError;
    expect(plain.message).toMatch(/invalid signature/);
  });
});

describe('grvt sessions', () => {
  it('uses the sub account the API key was created for when none is configured', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse({ sub_account_id: '555' }),
      '/full/v1/open_orders': () => json({ result: [] }),
    });
    const c = new GrvtClient({ apiKey: 'k' });
    await c.login();
    expect(c.subAccountId).toBe('555');
    await c.getOpenOrders();
    expect(calls[1].body).toEqual({ sub_account_id: '555' });
    expect((await c.getSessionInfo()).keySubAccountId).toBe('555');
  });

  it('wallet login: WalletLogin signed by the signing key, expiration from server time (≤ 5 min ahead)', async () => {
    const serverMs = 1_900_000_000_000;
    const calls = mockFetch({
      '/time': () => json({ server_time: serverMs }),
      '/auth/wallet/login': () => loginResponse(),
      '/full/v1/positions': () => json({ result: [] }),
    });
    const c = new GrvtClient({ apiSecret: KEY, subAccountId: SUB }, { loginMethod: 'wallet', env: 'testnet' });
    await c.getPositions();
    const login = calls.find((x) => x.url.endsWith('/auth/wallet/login'))!;
    expect(login.url).toBe('https://edge.testnet.grvt.io/auth/wallet/login');
    const body = login.body as { address: string; signature: GrvtSignature };
    expect(body.address).toBe(ADDR);
    expect(body.signature).toMatchObject({ signer: ADDR, chain_id: '326' });
    expect(BigInt(body.signature.expiration)).toBe(BigInt(serverMs + 4 * 60_000) * 1_000_000n);
    expect(recover(walletLoginTypedData(body), body.signature, 326)).toBe(ADDR);
    expect(calls.at(-1)!.headers.Cookie).toBe('gravity=cookie1');
  });
});

describe('grvt orders: pre-send checks and bulk shapes', () => {
  it('an off-tick price is refused before signing (nothing is sent)', async () => {
    const calls = mockFetch({ '/full/v1/instrument': () => json({ result: BTC }) });
    const c = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB });
    const err = await c.createOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000.03' }).catch((e) => e);
    expect(err).toBeInstanceOf(GrvtOrderCheckError);
    expect(err.rejection).toMatchObject({ server_code: 2064, nearest: ['60000', '60000.1'] });
    expect(calls.map((x) => x.url.split('/').pop())).toEqual(['instrument']);
    // checkOrders: false skips the check (the server decides)
    mockFetch({ '/full/v1/instrument': () => json({ result: BTC }), '/auth/api_key/login': () => loginResponse(), '/full/v1/create_order': () => json({ result: {} }) });
    await new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB }, { checkOrders: false }).createOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000.03' });
  });

  it('bulk create with several ordinary orders and a TP is refused; an OTOCO group is signed per order', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/instrument': () => json({ result: BTC }),
      '/full/v2/bulk_orders': () => json({ orders: [], cancel_acks: [] }),
    });
    const c = new GrvtClient({ apiKey: 'k', apiSecret: KEY, subAccountId: SUB });
    const tp = { instrument: 'BTC_USDT_Perp', side: 'sell' as const, size: '0.01', type: 'market' as const, trigger: { type: 'TAKE_PROFIT' as const, triggerPrice: '65000' } };
    const entry = { instrument: 'BTC_USDT_Perp', side: 'buy' as const, size: '0.01', price: '60000' };
    await expect(c.bulkOrders({ orders: [entry, entry, tp] })).rejects.toThrow(/mix/);
    await c.bulkOrders({ orders: [entry, tp, { ...tp, trigger: { type: 'STOP_LOSS' as const, triggerPrice: '55000' } }] });
    const body = calls.find((x) => x.url.endsWith('/bulk_orders'))!.body as { orders: GrvtOrder[] };
    expect(body.orders).toHaveLength(3);
    for (const o of body.orders) expect(recover(orderTypedData(o, { BTC_USDT_Perp: BTC }), o.signature!)).toBe(ADDR);
  });
});

describe('grvt vaults', () => {
  it('invest / redeem post to v2 and sign over the session main account; burn signs VaultBurnLpToken', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/currency': () => json({ result: CURRENCIES }),
      '/full/v2/vault_invest': () => json({ ack: true, tx_id: '0' }),
      '/full/v2/vault_redeem': () => json({ result: { ack: true } }),
      '/full/v1/vault_burn_tokens': () => json({ result: { ack: true } }),
      '/full/v1/vault_redeem_cancel': () => json({ result: { ack: true } }),
    });
    const c = new GrvtClient({ apiKey: 'k', apiSecret: KEY });
    expect(await c.vaultInvest({ vaultId: '4211543862', amount: '1000.5', currency: 'USDT', toCurrency: 'USDC', exchangeRate: '0.9998' })).toEqual({ ack: true, tx_id: '0' });
    const inv = calls.find((x) => x.url.endsWith('/full/v2/vault_invest'))!.body as Parameters<typeof vaultInvestTypedData>[0];
    expect(inv).toMatchObject({ vault_id: '4211543862', from_sub_account_id: '0', from_wallet_type: 'FUNDING', from_currency: 'USDT', to_currency: 'USDC', exchange_rate: '0.9998' });
    const cur = { USDT: CURRENCIES[1], USDC: CURRENCIES[0] };
    expect(recover(vaultInvestTypedData(inv, cur, MAIN), inv.signature!)).toBe(ADDR);

    await c.vaultRedeem({ vaultId: '4211543862', shares: '12.345678', currency: 'USDC' });
    const red = calls.find((x) => x.url.endsWith('/full/v2/vault_redeem'))!.body as Parameters<typeof vaultRedeemTypedData>[0];
    expect(red).toMatchObject({ from_currency: 'USDC', to_currency: 'USDC', exchange_rate: '1', num_tokens: '12.345678' });
    expect(recover(vaultRedeemTypedData(red, cur, MAIN), red.signature!)).toBe(ADDR);

    await c.vaultBurnTokens({ vaultId: '4211543862', shares: '100.5', currency: 'USDT' });
    const burn = calls.find((x) => x.url.endsWith('/vault_burn_tokens'))!.body as Parameters<typeof vaultBurnTypedData>[0];
    expect(recover(vaultBurnTypedData(burn, MAIN), burn.signature!)).toBe(ADDR);

    await c.vaultRedeemCancel({ vaultId: '4211543862' });
    expect(calls.at(-1)!.body).toEqual({ vault_id: '4211543862' });
  });
});

describe('grvt edge: deposit addresses, bridge withdrawals, builder authorization', () => {
  it('deposit addresses / generate address use the session cookie on the edge host', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/api/v1/deposit/addresses': () => json({ chains: [{ chain: 'BASE', deposit_address: '0xabc' }] }),
      '/api/v1/deposit/generate-address': () => json({ chain: 'SOLANA', deposit_address: 'So1' }),
    });
    const c = new GrvtClient({ apiKey: 'k' }, { env: 'testnet' });
    expect((await c.getDepositAddresses()).chains[0].chain).toBe('BASE');
    expect(calls[1]).toMatchObject({ url: 'https://edge.testnet.grvt.io/api/v1/deposit/addresses', method: 'GET', body: undefined });
    expect(calls[1].headers.Cookie).toBe('gravity=cookie1');
    await c.generateDepositAddress('SOLANA');
    expect(calls[2]).toMatchObject({ method: 'POST', body: { chain: 'SOLANA' } });
  });

  it('bridge withdraw: signs a Transfer main → bridge partner for pay_amount, sends chain_id as a number', async () => {
    const calls = mockFetch({
      '/auth/api_key/login': () => loginResponse(),
      '/full/v1/currency': () => json({ result: CURRENCIES }),
      '/api/v1/bridge/withdraw': () => json({ quote_id: 'q1', tx_id: '9', state: 'SUBMITTED' }, 202),
      '/api/v1/bridge/withdrawal-status': () => json({ state: 'COMPLETED' }),
    });
    const c = new GrvtClient({ apiKey: 'k', apiSecret: KEY }, { env: 'testnet' });
    const transfer = await c.prepareBridgeTransfer({ pay_amount: '100.5' }, BRIDGE);
    expect(transfer).toMatchObject({ from_account_id: MAIN, from_sub_account_id: '0', to_account_id: BRIDGE, to_sub_account_id: '0', currency: 'USDT', num_tokens: '100.5' });
    expect(await c.bridgeWithdraw({ quoteId: 'q1', transfer })).toMatchObject({ state: 'SUBMITTED' });
    const body = calls.find((x) => x.url.endsWith('/bridge/withdraw'))!.body as { quote_id: string; signature: GrvtSignature & { chain_id: number } };
    expect(body.quote_id).toBe('q1');
    expect(body.signature.chain_id).toBe(326);
    const signedTransfer = { ...transfer, signature: { ...body.signature, chain_id: '326' } };
    const typed = transferTypedData(signedTransfer, CURRENCIES[1]);
    expect(typed.primaryType).toBe('Transfer');
    expect(recover(typed, body.signature, 326)).toBe(ADDR);
    await c.getBridgeWithdrawalStatus('q 1');
    expect(calls.at(-1)!.url).toBe('https://edge.testnet.grvt.io/api/v1/bridge/withdrawal-status?quote_id=q%201');
  });

  it('authorize builder with an API key: AddAccountSignerWithBuilder, posted to the edge without a session', async () => {
    const calls = mockFetch({ '/auth/builder/authorize': () => json({ api_key: 'new-key' }) });
    const c = new GrvtClient({ apiSecret: KEY });
    const res = await c.authorizeBuilder({
      builderAccountId: '0x2222222222222222222222222222222222222222',
      maxFuturesFeeRate: '0.1',
      maxSpotFeeRate: '0.05',
      mainAccountId: MAIN,
      apiKeySigner: '0x4444444444444444444444444444444444444444',
      apiKeyPermissions: 'Trade',
      apiKeyLabel: 'bot',
    });
    expect(res).toEqual({ api_key: 'new-key' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://edge.grvt.io/auth/builder/authorize');
    expect(calls[0].headers.Cookie).toBeUndefined();
    expect(calls[0].body).toMatchObject({ builder_api_key_signer: '0x4444444444444444444444444444444444444444', builder_api_key_permissions: 'Trade', builder_api_key_label: 'bot' });
    await expect(c.authorizeBuilder({ builderAccountId: MAIN, maxFuturesFeeRate: '0.1', maxSpotFeeRate: '0', mainAccountId: MAIN, apiKeySigner: MAIN })).rejects.toThrow(/go together/);
  });
});

describe('grvt CLI (offline)', () => {
  function program() {
    const p = new Command('2oolkit').exitOverride();
    registerGrvtCommands(p.command('grvt'));
    return p;
  }

  async function run(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
    const e = vi.spyOn(console, 'error').mockImplementation((m: unknown) => void err.push(String(m)));
    const home = process.env.TOOLKIT_HOME;
    process.env.TOOLKIT_HOME = '/nonexistent-grvt-test-home';
    try {
      await program().parseAsync(['grvt', ...argv], { from: 'user' });
    } catch (x) {
      err.push((x as Error).message);
    } finally {
      log.mockRestore();
      e.mockRestore();
      // put back, not deleted: without it a later test would read the real home folder
      if (home === undefined) delete process.env.TOOLKIT_HOME;
      else process.env.TOOLKIT_HOME = home;
      process.exitCode = 0;
    }
    return { out, err };
  }

  it('order create runs the pre-send check against public instrument data before the preview', async () => {
    const calls = mockFetch({ '/full/v1/instrument': () => json({ result: BTC }) });
    const bad = await run(['order', 'create', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.001', '-p', '60000', '--sub-account', SUB]);
    expect(bad.err.join('\n')).toMatch(/below min_notional 100 \(smallest size at this limit_price: 0.002\)/);
    expect(bad.out).toHaveLength(0);
    const ok = await run(['order', 'create', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.002', '-p', '60000', '--sub-account', SUB, '--json']);
    expect(JSON.parse(ok.out[0])).toMatchObject({ dryRun: true, action: 'order.create' });
    expect(calls.every((x) => x.url.startsWith('https://market-data.grvt.io/full/v1/instrument'))).toBe(true);
  });

  it('bracket / tpsl / batch / chase / vault / builder previews (no network beyond public instrument data)', async () => {
    const calls = mockFetch({ '/full/v1/instrument': () => json({ result: BTC }) });
    const preview = async (argv: string[]) => {
      const r = await run([...argv, '--json']);
      if (!r.out.length) throw new Error(r.err.join('\n'));
      return JSON.parse(r.out[0]);
    };
    const br = await preview(['order', 'bracket', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '60000', '--tp', '65000', '--sl', '55000', '--sub-account', SUB]);
    expect(br.note).toBe('OTOCO group');
    expect(br.request.orders).toHaveLength(3);
    const tp = await preview(['order', 'tpsl', '-s', 'BTC_USDT_Perp', '--side', 'sell', '-q', '0.01', '--sl', '55000', '--sub-account', SUB]);
    expect(tp.note).toBe('standalone SL');
    expect(tp.request.orders[0]).toMatchObject({ reduce_only: true, is_market: true, metadata: { trigger: { trigger_type: 'STOP_LOSS', tpsl: { trigger_price: '55000', close_position: false } } } });
    const batch = await preview([
      'order', 'batch', '--sub-account', SUB, '--orders',
      JSON.stringify([{ symbol: 'BTC_USDT_Perp', side: 'buy', qty: '0.01', price: '60000' }, { symbol: 'BTC_USDT_Perp', side: 'buy', qty: '0.01', price: '59000' }]),
    ]);
    expect(batch.note).toBe('2 orders (ordinary)');
    const chase = await preview(['algo', 'chase', '-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.1', '--max-distance', '50', '--sub-account', SUB]);
    expect(chase.request.order.metadata.chase).toEqual({ chase_price_mode: 'BEST_BID_ASK', max_distance: '50' });
    const inv = await preview(['vault', 'invest', '--vault-id', '42', '--amount', '100', '--currency', 'usdt']);
    expect(inv.request).toMatchObject({ vault_id: '42', from_wallet_type: 'FUNDING', exchange_rate: '1' });
    const auth = await preview(['account', 'authorize-builder', '--builder', '0x2222222222222222222222222222222222222222', '--max-futures-fee', '0.1', '--max-spot-fee', '0.05', '--api-key-signer', '0x4444444444444444444444444444444444444444', '--permissions', 'trade,internal-transfer', '--label', 'bot']);
    expect(auth.request.builder_api_key_permissions).toBe('InternalTransfer&Trade');
    const cancel = await run(['order', 'cancel', '--client-id', '1', '--ttl', '6000', '--sub-account', SUB]);
    expect(cancel.err.join('\n')).toMatch(/0-5000/);
    expect(calls.every((x) => x.url.includes('market-data.grvt.io'))).toBe(true);
  });
});
