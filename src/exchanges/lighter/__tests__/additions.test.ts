/**
 * Audit additions (2026-12-05): ECDSA API keys, staking, binary options (reads, operator txs, events),
 * explorer, pnlLeaderboard, partnerStats v2, BO market resolution, restriction public-key lookup.
 */
import { inspect } from 'util';
import { SigningKey, verifyMessage } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LighterClient } from '../client';
import { eventFields } from '../commands/bo';
import {
  generateLighterApiKey,
  hashLighterTxInfo,
  LighterSigner,
  lighterApiKeyMatches,
  lighterApiKeySlotEmpty,
  lighterEcdsaKeyAddress,
  lighterKeyTypeOf,
  lighterPublicKeyFromPrivateKey,
  parseLighterTxInfo,
  verifyLighterAuthToken,
  verifyLighterSignature,
} from '../signing';
import { LIGHTER_TX_TYPE } from '../types';

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  form?: URLSearchParams;
}
let calls: Call[] = [];
let handler: (c: Call) => unknown;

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
    const body = handler(call);
    if (body === undefined) throw new Error(`unexpected request ${call.method} ${call.url.pathname}`);
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const SCHNORR = generateLighterApiKey('schnorr');
const ECDSA = generateLighterApiKey('ecdsa');
const ETH_WALLET = '0x' + '4c'.repeat(32);
const q = (c: Call) => Object.fromEntries(c.url.searchParams);
const last = () => calls[calls.length - 1];

describe('ECDSA API keys (docs: developers/integration-guides/ecdsa-api-keys)', () => {
  it('generates both key types; the type follows the private key length', () => {
    expect(SCHNORR.privateKey).toMatch(/^0x[0-9a-f]{80}$/);
    expect(SCHNORR.publicKey).toMatch(/^0x[0-9a-f]{80}$/);
    expect(ECDSA.privateKey).toMatch(/^0x[0-9a-f]{64}$/);
    expect(ECDSA.publicKey).toMatch(/^0x0[23][0-9a-f]{64}$/);
    expect(lighterKeyTypeOf(ECDSA.privateKey)).toBe('ecdsa');
    expect(lighterKeyTypeOf(SCHNORR.privateKey)).toBe('schnorr');
    expect('0x' + lighterPublicKeyFromPrivateKey(ECDSA.privateKey)).toBe(ECDSA.publicKey);
    expect(generateLighterApiKey().keyType).toBe('ecdsa'); // what the Lighter apps and SDKs make (lighter-go v1.0.14+)
  });

  it('signs txs with a 64-byte low-s r‖s over personal_sign(hash); tx_info Sig is base64(64 bytes)', () => {
    const s = new LighterSigner({ privateKey: ECDSA.privateKey, chainId: 300, accountIndex: 99, apiKeyIndex: 6 });
    expect(s.keyType).toBe('ecdsa');
    const tx = s.signCancelOrder({ marketIndex: 0, index: 5 }, { nonce: 3, expiredAt: 1796416774873 });
    const sig = Buffer.from(parseLighterTxInfo(tx.txInfo).Sig, 'base64');
    expect(sig.length).toBe(64);
    expect(BigInt('0x' + sig.subarray(32).toString('hex')) <= BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0')).toBe(true);
    expect(verifyLighterSignature(s.publicKey, tx.txHash, sig)).toBe(true);
    // 80-byte form (64 + 16 zero bytes) is also accepted by the server (docs) and by our verifier
    expect(verifyLighterSignature(s.publicKey, tx.txHash, Buffer.concat([sig, Buffer.alloc(16)]))).toBe(true);
    expect(verifyLighterSignature(s.publicKey, tx.txHash, Buffer.concat([sig, Buffer.alloc(16, 1)]))).toBe(false);
    // a different hash does not verify
    expect(verifyLighterSignature(s.publicKey, '00'.repeat(40), sig)).toBe(false);
    expect(hashLighterTxInfo(300, tx.txType, parseLighterTxInfo(tx.txInfo))).toBe(tx.txHash);
  });

  it('auth token: personal_sign of "{deadline}:{account}:{key}", hex r‖s without 0x', () => {
    const s = new LighterSigner({ privateKey: ECDSA.privateKey, chainId: 304, accountIndex: 99, apiKeyIndex: 6 });
    const token = s.createAuthToken(1767225600);
    const [d, a, k, sig] = token.split(':');
    expect([d, a, k]).toEqual(['1767225600', '99', '6']);
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyLighterAuthToken(s.publicKey, token)).toBe(true);
    expect(verifyLighterAuthToken(s.publicKey, token.replace(':6:', ':7:'))).toBe(false);
  });

  it('ChangeECDSAPubKey (54): new key signs, L1 message has expiry + chain id and no footer; ChangePubKey refuses ECDSA', () => {
    const s = new LighterSigner({ privateKey: ECDSA.privateKey, chainId: 304, accountIndex: 99, apiKeyIndex: 6 });
    const tx = s.signChangeECDSAPubKey(s.publicKey, { nonce: 0, expiredAt: 1796416774893 });
    expect(tx.txType).toBe(LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY);
    expect(tx.txInfo).toContain(`"PubKey":[${[...Buffer.from(s.publicKey, 'hex')].join(',')}]`);
    expect(tx.messageToSign).toBe(
      [
        'Register Lighter Account',
        '',
        `pubkey: 0x${s.publicKey}`,
        'nonce: 0x0000000000000000',
        'account index: 0x0000000000000063',
        'api key index: 0x0000000000000006',
        'expired at: 0x000001a242c8a2ed',
        'chainId: 0x0000000000000130',
      ].join('\n'),
    );
    expect(() => s.signChangePubKey(SCHNORR.publicKey, { nonce: 0 })).toThrow(/Schnorr/);
    expect(() => s.signChangeECDSAPubKey('02' + 'ff'.repeat(32), { nonce: 0 })).toThrow(/compressed secp256k1 point/);
    // revoke = 02 ‖ 32 zero bytes (docs: Revoking a key)
    expect(() => s.signChangeECDSAPubKey('02' + '00'.repeat(32), { nonce: 0 })).not.toThrow();
    const schnorr = new LighterSigner({ privateKey: SCHNORR.privateKey, chainId: 304, accountIndex: 99, apiKeyIndex: 6 });
    expect(() => schnorr.signChangeECDSAPubKey(s.publicKey, { nonce: 0 })).toThrow(/ECDSA key/);
  });

  it('never exposes the ECDSA private key', () => {
    const s = new LighterSigner({ privateKey: ECDSA.privateKey, chainId: 304, accountIndex: 99, apiKeyIndex: 6 });
    const secret = ECDSA.privateKey.slice(2);
    expect(JSON.stringify(s)).not.toContain(secret);
    expect(inspect(s, { depth: 8, showHidden: true })).not.toContain(secret);
    expect(JSON.parse(JSON.stringify(s))).toMatchObject({ keyType: 'ecdsa', publicKey: s.publicKey });
  });

  it('registerApiKey picks ChangeECDSAPubKey for a 32-byte key and attaches the L1 signature', async () => {
    const sent: URLSearchParams[] = [];
    handler = (c) => {
      if (c.url.pathname === '/api/v1/nextNonce') return { code: 200, nonce: 0 };
      if (c.url.pathname === '/api/v1/sendTx') return sent.push(c.form as URLSearchParams), { code: 200, tx_hash: 'h' };
      return undefined;
    };
    const c = new LighterClient({ accountIndex: 99, ethPrivateKey: ETH_WALLET }, { env: 'testnet' });
    const res = await c.registerApiKey({ privateKey: ECDSA.privateKey, apiKeyIndex: 6 });
    expect(res).toMatchObject({ key_type: 'ecdsa', public_key: ECDSA.publicKey.slice(2) });
    expect(sent[0].get('tx_type')).toBe('54');
    const info = parseLighterTxInfo(sent[0].get('tx_info') as string);
    const tx = await c.buildRegisterApiKeyTx({ privateKey: ECDSA.privateKey, apiKeyIndex: 6, nonce: 0, expiredAt: info.ExpiredAt });
    expect(verifyMessage(tx.messageToSign as string, info.L1Sig)).toBe(c.l1Address);
    // Schnorr keys still register with ChangePubKey (8)
    await c.registerApiKey({ privateKey: SCHNORR.privateKey, apiKeyIndex: 7 });
    expect(sent[1].get('tx_type')).toBe('8');
  });
});

describe('new endpoints: request building', () => {
  const pub = () => new LighterClient({ accountIndex: 99, apiKeyIndex: 6 });
  const signed = () => new LighterClient({ apiPrivateKey: SCHNORR.privateKey, accountIndex: 99, apiKeyIndex: 6 });

  it('binary options reads', async () => {
    handler = () => ({ code: 200 });
    await pub().getEvents({ marketIds: [14945, 14946], active: true, limit: 5, sort: 'start_at', order: 'asc', eventKind: 'recurrent', tag: 'btc-updown-5m' });
    expect(last().url.pathname).toBe('/api/v1/events');
    expect(q(last())).toEqual({ market_ids: '14945,14946', active: 'true', limit: '5', sort: 'start_at', order: 'asc', event_kind: 'recurrent', tag: 'btc-updown-5m' });
    expect(() => pub().getEvents({ marketIds: [1], eventIds: [2] })).toThrow(/mutually exclusive/);
    await pub().getOperatorMarkets({ limit: 2 });
    expect(q(last())).toEqual({ operator_account_index: '99', limit: '2' });
    await pub().getFeeTiers('bo');
    expect(last().url.pathname + last().url.search).toBe('/api/v1/feeTiers?filter=bo');
    await pub().getUpDownCandles({ symbol: 'btc', duration: '5m', resolution: '30s', startTimestamp: 1792429350, endTimestamp: 1792429950 });
    expect(q(last())).toEqual({ symbol: 'btc', duration: '5m', resolution: '30s', start_timestamp: '1792429350', end_timestamp: '1792429950' });
    expect(last().headers.Authorization).toBeUndefined();
    await signed().getBoPnl({ eventId: 7, limit: 10 });
    expect(last().url.pathname).toBe('/api/v1/portfolio/boPnl');
    expect(q(last())).toEqual({ account_index: '99', event_id: '7', limit: '10' });
    expect(last().headers.Authorization).toMatch(/^\d+:99:6:[0-9a-f]{160}$/);
  });

  it('event writes go as form data with an API-key-signed token (read-only tokens are rejected by the server)', async () => {
    handler = () => ({ code: 200 });
    const c = new LighterClient({ apiPrivateKey: SCHNORR.privateKey, accountIndex: 99, apiKeyIndex: 6, authToken: 'ro:99:single:1999999999:aa' });
    await c.createEvent({ title: 'T', startAt: 1, endAt: 2, tag: 'x', eventKind: 'recurrent', recurrencePeriodSeconds: 300, metadata: { duration: '5m' } });
    expect(last().method).toBe('POST');
    expect(last().url.pathname).toBe('/api/v1/event/create');
    expect(Object.fromEntries(last().form as URLSearchParams)).toEqual({
      account_index: '99',
      title: 'T',
      tag: 'x',
      event_kind: 'recurrent',
      recurrence_period_seconds: '300',
      start_at: '1',
      end_at: '2',
      metadata: '{"duration":"5m"}',
    });
    expect(last().headers.Authorization).not.toMatch(/^ro:/);
    await c.updateEvent({ eventId: 5, title: 'T2', startAt: 1, endAt: 2 });
    expect(last().url.pathname).toBe('/api/v1/event/update');
    expect((last().form as URLSearchParams).get('event_id')).toBe('5');
    await c.registerEventOrderBook({ eventId: 5, marketIndex: 14945 });
    expect(Object.fromEntries(last().form as URLSearchParams)).toEqual({ account_index: '99', event_id: '5', market_index: '14945' });
  });

  it('pnlLeaderboard, partnerStats v2, positionFunding market_id, trades skip ids, unauthenticated apikeys', async () => {
    handler = () => ({ code: 200, api_keys: [] });
    await pub().getPnlLeaderboard({ timeWindow: '7d', sortBy: 'roi', limit: 3, l1Addresses: ['0xa', '0xb'], integratorAccountIndex: 5 });
    expect(q(last())).toEqual({ time_window: '7d', sort_by: 'roi', limit: '3', l1_addresses: '0xa,0xb', integrator_account_index: '5' });
    await pub().getPartnerStatsBatch({ accountIndexes: [1, '2'], period: '7d' });
    expect(last().url.pathname).toBe('/api/v2/partnerStats');
    expect(q(last())).toEqual({ account_indexes: '1,2', period: '7d' });
    expect(() => pub().getPartnerStatsBatch({ accountIndexes: [] })).toThrow(/1-100/);
    await signed().getPositionFunding({ limit: 5, marketId: 3 });
    expect(q(last())).toMatchObject({ market_id: '3', limit: '5' });
    await pub().getTrades({ limit: 5, accountIndex: 99, skipAskOrderId: '1', skipBidOrderId: '2', sortDir: 'desc' });
    expect(q(last())).toMatchObject({ skip_ask_order_id: '1', skip_bid_order_id: '2', sort_dir: 'desc' });
    await signed().getApiKeys({ apiKeyIndex: 6, auth: false });
    expect(last().headers.Authorization).toBeUndefined();
    await signed().getApiKeys({ apiKeyIndex: 6 });
    expect(last().headers.Authorization).toBeDefined();
  });

  it('explorer endpoints hit the explorer base URL', async () => {
    handler = () => ({});
    const c = pub();
    await c.getExplorerBlock(5);
    expect(last().url.href).toBe('https://explorer.elliot.ai/api/blocks/5');
    await c.getExplorerAccountLogs('0xabc', { pubDataType: ['L2Transfer', 'L2CreateOrder'], limit: 5 });
    expect(last().url.pathname).toBe('/api/accounts/0xabc/logs');
    expect(q(last())).toEqual({ pub_data_type: 'L2Transfer,L2CreateOrder', limit: '5' });
    await c.getExplorerMarketLogs('eth-usdc', { offset: 10 });
    expect(last().url.pathname + last().url.search).toBe('/api/markets/eth-usdc/logs?offset=10');
    await c.explorerSearch('12345');
    expect(last().url.search).toBe('?q=12345');
    await c.getExplorerTxStats();
    expect(last().url.search).toBe('?aggregation_period=1h');
    const t = new LighterClient({}, { env: 'testnet' });
    await t.getExplorerTotal();
    expect(last().url.href).toBe('https://explorerapi.testnet.lighter.xyz/api/total');
  });

  it('staking and binary-options operator txs are signed and sent through sendTx', async () => {
    const sent: URLSearchParams[] = [];
    handler = (c) => {
      if (c.url.pathname === '/api/v1/nextNonce') return { code: 200, nonce: 4 };
      if (c.url.pathname === '/api/v1/sendTx') return sent.push(c.form as URLSearchParams), { code: 200, tx_hash: `h${sent.length}` };
      return undefined;
    };
    const c = signed();
    await c.stakeAssets({ stakingPoolIndex: '281474976710001', shareAmount: 10 });
    await c.unstakeAssets({ stakingPoolIndex: '281474976710001', shareAmount: 10 });
    await c.createBinaryOptionsMarket({
      marketSlot: 1500,
      startTimestamp: 1767225600000,
      endTimestamp: 1767225900000,
      settlementCap: 100,
      settlementType: 0,
      defaultPrice: 50,
      takerFee: 500,
      makerFee: 0,
      minBaseAmount: 1,
      minQuoteAmount: 100000,
      orderQuoteLimit: 1000000000,
      openInterestLimit: 100000000000,
      symbol: 'BTC-UPDOWN-5M',
      sizeDecimals: 0,
      priceDecimals: 2,
    });
    await c.settleBinaryOptionsMarket({ marketSlot: 1500, marketIndex: 4096123, settlementPrice: 0, isRefund: true });
    expect(sent.map((f) => f.get('tx_type'))).toEqual(['35', '36', '49', '50']);
    expect(sent.map((f) => parseLighterTxInfo(f.get('tx_info') as string).Nonce)).toEqual([4n, 5n, 6n, 7n]);
  });

  it('binary-options operator validation mirrors lighter-go', () => {
    const s = new LighterSigner({ privateKey: SCHNORR.privateKey, chainId: 304, accountIndex: 99, apiKeyIndex: 6 });
    const base = {
      marketSlot: 1500,
      startTimestamp: 1,
      endTimestamp: 2,
      settlementCap: 100,
      settlementType: 0,
      defaultPrice: 50,
      takerFee: 0,
      makerFee: 0,
      minBaseAmount: 1,
      minQuoteAmount: 1,
      orderQuoteLimit: 1,
      openInterestLimit: 1,
      symbol: 'X',
      sizeDecimals: 4,
      priceDecimals: 2,
    };
    const o = { nonce: 0 };
    expect(() => s.signBinaryOptionsCreateMarket(base, o)).not.toThrow();
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, marketSlot: 999 }, o)).toThrow(/marketSlot/);
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, sizeDecimals: 5, priceDecimals: 2 }, o)).toThrow(/sizeDecimals \+ priceDecimals/);
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, defaultPrice: 101 }, o)).toThrow(/defaultPrice/);
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, startTimestamp: 2 }, o)).toThrow(/before/);
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, orderQuoteLimit: 0, minQuoteAmount: 1 }, o)).toThrow(/orderQuoteLimit/);
    expect(() => s.signBinaryOptionsCreateMarket({ ...base, symbol: 'x'.repeat(32) }, o)).toThrow(/31 bytes/);
    expect(() => s.signBinaryOptionsSettleMarket({ marketSlot: 1500, marketIndex: 1, settlementPrice: 5, isRefund: true }, o)).toThrow(/refund/);
    expect(() => s.signBinaryOptionsUpdateMarket({ ...base, marketIndex: 1, liquidationFee: 1 }, o)).toThrow(/liquidationFee/);
    expect(() => s.signUpdateAccountConfig(2, o)).toThrow(/accountTradingMode/);
    expect(() =>
      s.signApproveIntegrator({ integratorAccountIndex: 5, maxPerpsTakerFee: 1, maxPerpsMakerFee: 0, maxSpotTakerFee: 0, maxSpotMakerFee: 0, approvalExpiry: 0 }, o),
    ).toThrow(/approvalExpiry/);
    expect(() =>
      s.signApproveIntegrator({ integratorAccountIndex: 5, maxPerpsTakerFee: 0, maxPerpsMakerFee: 0, maxSpotTakerFee: 0, maxSpotMakerFee: 0, approvalExpiry: 0 }, o),
    ).not.toThrow();
  });

  it('resolveMarket falls back to orderBooks for binary options markets (supported_* decimals)', async () => {
    handler = (c) => {
      if (c.url.pathname === '/api/v1/orderBookDetails') return { code: 200, order_book_details: [], spot_order_book_details: [] };
      if (c.url.pathname === '/api/v1/orderBooks')
        return {
          code: 200,
          order_books: [
            { symbol: 'BTC-UPDOWN-15M-1', market_id: 14945, market_type: 'binary_options', status: 'active', min_base_amount: '5.0000', min_quote_amount: '0.000001', supported_size_decimals: 4, supported_price_decimals: 2 },
          ],
        };
      return undefined;
    };
    const m = await pub().resolveMarket('14945');
    expect(m).toMatchObject({ marketId: 14945, marketType: 'binary_options', sizeDecimals: 4, priceDecimals: 2 });
  });
});

describe('bo CLI builders', () => {
  it('event fields: metadata object, end after start, recurrent needs a tag', () => {
    expect(eventFields({ title: 'T', start: 1, end: 2, metadata: { a: 1 }, kind: 'recurrent', tag: 'x', recurrence: 60 })).toEqual({
      title: 'T',
      startAt: 1,
      endAt: 2,
      metadata: { a: 1 },
      eventKind: 'recurrent',
      tag: 'x',
      recurrencePeriodSeconds: 60,
    });
    expect(() => eventFields({ title: 'T', start: 2, end: 1 })).toThrow(/after/);
    expect(() => eventFields({ title: 'T', start: 1, end: 2, kind: 'recurrent' })).toThrow(/tag/);
    expect(() => eventFields({ title: 'T', start: 1, end: 2, metadata: [1] })).toThrow(/JSON object/);
  });
});

describe('ECDSA API keys are listed by address (lighter-go v1.0.16, docs: ecdsa-api-keys#how-the-api-shows-ecdsa-keys)', () => {
  // Published vector: lighter-go v1.0.16 signer/ecdsa_key_manager_test.go — private key 1 (the secp256k1 generator)
  const ONE = '0x' + '0'.repeat(63) + '1';
  const ONE_ADDRESS = 'c7cddbf948d1f78144306ac73f197482fe035c2a';
  const G = SigningKey.computePublicKey(ONE, true);

  it('derives the address from the compressed or uncompressed key, EIP-55 with 0x', () => {
    const address = lighterEcdsaKeyAddress(G);
    expect(address.toLowerCase()).toBe('0x' + ONE_ADDRESS);
    expect(address).not.toBe(address.toLowerCase()); // checksummed, as the server returns it
    expect(lighterEcdsaKeyAddress(SigningKey.computePublicKey(ONE, false))).toBe(address);
    expect(lighterEcdsaKeyAddress(G.slice(2))).toBe(address);
    expect(() => lighterEcdsaKeyAddress('02' + '00'.repeat(32))).toThrow(/not a secp256k1 point/);
    expect(() => lighterEcdsaKeyAddress('0x1234')).toThrow(/33 \(compressed\) or 65 bytes/);
  });

  it('matches a registered key by address or by key, and nothing else', () => {
    const ours = lighterPublicKeyFromPrivateKey(ECDSA.privateKey);
    const address = lighterEcdsaKeyAddress(ours);
    expect(lighterApiKeyMatches(address, ours)).toBe(true);
    expect(lighterApiKeyMatches(address.toLowerCase().slice(2), '0x' + ours.toUpperCase())).toBe(true);
    expect(lighterApiKeyMatches(ours, ours)).toBe(true); // what apikeys answered before 2026-12-08
    expect(lighterApiKeyMatches(lighterEcdsaKeyAddress(G), ours)).toBe(false);
    const schnorr = lighterPublicKeyFromPrivateKey(SCHNORR.privateKey);
    expect(lighterApiKeyMatches(schnorr, schnorr)).toBe(true);
    expect(lighterApiKeyMatches(address, schnorr)).toBe(false);
    expect(lighterApiKeyMatches('', ours)).toBe(false);
    // our key given uncompressed matches its address and its compressed form; a 33-byte value off the curve matches nothing
    const uncompressed = SigningKey.computePublicKey('0x' + ours, false);
    expect(lighterApiKeyMatches(address, uncompressed)).toBe(true);
    expect(lighterApiKeyMatches(ours, uncompressed)).toBe(true);
    expect(lighterApiKeyMatches(address, '02' + '00'.repeat(32))).toBe(false);
    expect(lighterApiKeyMatches('0x' + '00'.repeat(20), '02' + '00'.repeat(32))).toBe(false);
  });

  it('the library refuses to register an ECDSA key on Robinhood Chain before it signs or asks anything', async () => {
    for (const env of ['rh', 'rh-testnet'] as const) {
      const c = new LighterClient({ accountIndex: 99, ethPrivateKey: ETH_WALLET }, { env });
      calls = [];
      await expect(c.buildRegisterApiKeyTx({ privateKey: ECDSA.privateKey, apiKeyIndex: 5 })).rejects.toThrow(/Schnorr API keys only/);
      expect(calls).toEqual([]);
    }
  });

  it('an empty slot: zeros, or a revoked ECDSA key with or without 0x', () => {
    expect(lighterApiKeySlotEmpty('0'.repeat(80))).toBe(true);
    expect(lighterApiKeySlotEmpty('02' + '00'.repeat(32))).toBe(true);
    expect(lighterApiKeySlotEmpty('0x02' + '00'.repeat(32))).toBe(true);
    expect(lighterApiKeySlotEmpty(lighterEcdsaKeyAddress(G))).toBe(false);
  });

  it('verifyApiKey accepts the address of its own ECDSA key and refuses another key or a revoked slot', async () => {
    const ours = lighterPublicKeyFromPrivateKey(ECDSA.privateKey);
    const c = new LighterClient({ apiPrivateKey: ECDSA.privateKey, accountIndex: 99, apiKeyIndex: 6 });
    let listed = lighterEcdsaKeyAddress(ours);
    handler = () => ({ code: 200, api_keys: [{ account_index: 99, api_key_index: 6, nonce: 3, key_type: 1, public_key: listed }] });
    await expect(c.verifyApiKey()).resolves.toMatchObject({ api_key_index: 6, key_type: 1 });
    listed = lighterEcdsaKeyAddress(G);
    await expect(c.verifyApiKey()).rejects.toThrow(/does not match API key index 6/);
    listed = '0x02' + '00'.repeat(32);
    await expect(c.verifyApiKey()).rejects.toThrow(/not registered/);
  });

  it('a ChangeECDSAPubKey tx from the server has no key any more: its hash is not recomputed from nothing', () => {
    expect(() => hashLighterTxInfo(304, LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY, { AccountIndex: 1, ApiKeyIndex: 5, PubKey: '' })).toThrow(
      /does not return the public key/,
    );
  });
});
