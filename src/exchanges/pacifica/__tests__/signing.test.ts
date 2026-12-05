import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import {
  createKeypairSigner,
  keypairFromSecret,
  prepareMessage,
  publicKeyFromSecret,
  signPayload,
  sortJsonKeys,
  verifySignature,
} from '../signing';

// Fixed key: seed = 32 × 0x01.
const SEED = new Uint8Array(32).fill(1);
const KP = nacl.sign.keyPair.fromSeed(SEED);
const SECRET = bs58.encode(KP.secretKey);
const PUB = bs58.encode(KP.publicKey);

/** Independent Ed25519 (OpenSSL via node:crypto) to cross-check tweetnacl. */
function nodeSign(seed: Uint8Array, message: string): string {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed)]);
  const key = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  return bs58.encode(edSign(null, Buffer.from(message, 'utf8'), key));
}
function nodeVerify(pub: Uint8Array, message: string, sig: string): boolean {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]);
  return edVerify(null, Buffer.from(message), createPublicKey({ key: spki, format: 'der', type: 'spki' }), bs58.decode(sig));
}

describe('pacifica message construction (official doc vectors)', () => {
  it('matches the signing guide example (create_order)', () => {
    const data = {
      symbol: 'BTC',
      price: '100000',
      amount: '0.1',
      side: 'bid',
      tif: 'GTC',
      reduce_only: false,
      client_order_id: '12345678-1234-1234-1234-123456789abc',
    };
    expect(prepareMessage('create_order', 1748970123456, 5000, data)).toBe(
      '{"data":{"amount":"0.1","client_order_id":"12345678-1234-1234-1234-123456789abc","price":"100000","reduce_only":false,"side":"bid","symbol":"BTC","tif":"GTC"},"expiry_window":5000,"timestamp":1748970123456,"type":"create_order"}',
    );
  });

  it('sorts nested params (create_order_strategy example)', () => {
    const data = {
      strategy_type: 'conditional',
      params: {
        trigger_symbol: 'BTC',
        trigger_price_type: 'mark',
        trigger_direction: 'gte',
        trigger_price: '66000',
        execution_symbol: 'BTC',
        side: 'bid',
        amount: '0.01',
        order_type: 'market',
        reduce_only: false,
      },
      expires_at: 1716286400000,
    };
    expect(prepareMessage('create_order_strategy', 1716200000000, 30000, data)).toBe(
      '{"data":{"expires_at":1716286400000,"params":{"amount":"0.01","execution_symbol":"BTC","order_type":"market","reduce_only":false,"side":"bid","trigger_direction":"gte","trigger_price":"66000","trigger_price_type":"mark","trigger_symbol":"BTC"},"strategy_type":"conditional"},"expiry_window":30000,"timestamp":1716200000000,"type":"create_order_strategy"}',
    );
  });

  it.each([
    ['two_factor_status', {}, '{"data":{},"expiry_window":30000,"timestamp":1716200000000,"type":"two_factor_status"}'],
    ['begin_totp_enrollment', { label: 'Authenticator app' }, '{"data":{"label":"Authenticator app"},"expiry_window":30000,"timestamp":1716200000000,"type":"begin_totp_enrollment"}'],
    [
      'finish_totp_enrollment',
      { enrollment_id: '8f14e45f-ceea-467a-9575-0b3a8d6c3f1e' },
      '{"data":{"enrollment_id":"8f14e45f-ceea-467a-9575-0b3a8d6c3f1e"},"expiry_window":30000,"timestamp":1716200000000,"type":"finish_totp_enrollment"}',
    ],
    [
      'rename_two_factor_factor',
      { label: 'Phone', factor_id: 'c9f0f895-fb98-4b91-a3b5-6e9e7c2f1d4a' },
      '{"data":{"factor_id":"c9f0f895-fb98-4b91-a3b5-6e9e7c2f1d4a","label":"Phone"},"expiry_window":30000,"timestamp":1716200000000,"type":"rename_two_factor_factor"}',
    ],
  ])('2FA doc example %s', (type, data, expected) => {
    expect(prepareMessage(type, 1716200000000, 30000, data)).toBe(expected);
  });

  it('non-ASCII text stays raw UTF-8 in the signed message (accepted by testnet; the \\u-escaped form was rejected, probes P5/P6 2026-12-05)', () => {
    const msg = prepareMessage('rename_two_factor_factor', 1716200000000, 30000, { factor_id: 'c9f0f895-fb98-4b91-a3b5-6e9e7c2f1d4a', label: 'Café ✓' });
    expect(msg).toBe(
      '{"data":{"factor_id":"c9f0f895-fb98-4b91-a3b5-6e9e7c2f1d4a","label":"Café ✓"},"expiry_window":30000,"timestamp":1716200000000,"type":"rename_two_factor_factor"}',
    );
    expect(msg).not.toContain('\\u');
  });

  it('keeps null (signed) and drops undefined', () => {
    expect(sortJsonKeys({ b: null, a: undefined, c: [{ z: 1, y: 2 }] })).toEqual({ b: null, c: [{ y: 2, z: 1 }] });
  });
});

describe('pacifica signatures', () => {
  const data = {
    symbol: 'BTC',
    price: '100000',
    amount: '0.1',
    side: 'bid',
    tif: 'GTC',
    reduce_only: false,
    client_order_id: '12345678-1234-1234-1234-123456789abc',
  };

  it('matches the fixed signer vector for the same key/timestamp', async () => {
    const r = await signPayload({ type: 'create_order', data, signer: createKeypairSigner(SECRET), timestamp: 1748970123456, expiryWindow: 5000 });
    // Captured signPayload() output with Date.now() = 1748970123456.
    expect(r.signature).toBe('f9oErxpZj3Cwci4Xa57V3ALW9itiP89qUX9xQfyuWQnrBAzwVVBCcQLu87RA2d2QgxppNk9VVct2ZEnK7F3oXnA');
    expect(PUB).toBe('AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9');
    expect(r.body).toEqual({
      account: PUB,
      signature: r.signature,
      timestamp: 1748970123456,
      expiry_window: 5000,
      ...data,
    });
  });

  it('equals an independent Ed25519 implementation (node:crypto)', async () => {
    const r = await signPayload({ type: 'create_order', data, signer: createKeypairSigner(SECRET), timestamp: 1716200000000, expiryWindow: 30000 });
    expect(r.signature).toBe(nodeSign(SEED, r.message));
    expect(nodeVerify(KP.publicKey, r.message, r.signature)).toBe(true);
    expect(verifySignature(r.message, r.signature, PUB)).toBe(true);
  });

  it('agent wallet: account stays the owner, agent_wallet added, signed by the agent key', async () => {
    const agent = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(2));
    const agentSigner = createKeypairSigner(bs58.encode(agent.secretKey));
    const r = await signPayload({
      type: 'cancel_order',
      data: { symbol: 'BTC', order_id: 42 },
      signer: agentSigner,
      account: PUB,
      agentWallet: agentSigner.publicKey,
      timestamp: 1716200000000,
    });
    expect(r.body.account).toBe(PUB);
    expect(r.body.agent_wallet).toBe(agentSigner.publicKey);
    expect(r.body.expiry_window).toBe(30000);
    expect(verifySignature(r.message, r.signature, agentSigner.publicKey)).toBe(true);
    expect(verifySignature(r.message, r.signature, PUB)).toBe(false);
  });
});

describe('pacifica key decoding', () => {
  it('accepts 64-byte secrets, 32-byte seeds and keypair JSON', () => {
    expect(publicKeyFromSecret(SECRET)).toBe(PUB);
    expect(publicKeyFromSecret(bs58.encode(SEED))).toBe(PUB);
    expect(publicKeyFromSecret(JSON.stringify(Array.from(KP.secretKey)))).toBe(PUB);
  });

  it('rejects corrupted keys', () => {
    const bad = new Uint8Array(KP.secretKey);
    bad[40] ^= 0xff;
    expect(() => keypairFromSecret(bs58.encode(bad))).toThrow(/does not match/);
    expect(() => keypairFromSecret('0OIl')).toThrow(/base58/);
    expect(() => keypairFromSecret(bs58.encode(new Uint8Array(10)))).toThrow(/32 or 64/);
  });
});
