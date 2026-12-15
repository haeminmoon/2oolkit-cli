import { createHmac } from 'crypto';
import { describe, expect, it } from 'vitest';
import { qfexRestHeaders, qfexSignature, qfexWsAuthMessage, signQfexAuth } from '../signing';

/**
 * QFEX publishes the algorithm (hex HMAC-SHA256 of `${nonce}:${unix_ts}`) but no numeric example, so the vectors
 * below were computed independently with Python's hmac module.
 */
const VECTORS = [
  {
    secret: 'secret_key',
    nonce: 'c0ffee00112233445566778899aabbcc',
    ts: 1760545414,
    sig: '78e2058ebdafae1ed70fb1c312f39038bda7984aa6464b036232ac51093a002a',
  },
  {
    secret: 'qfex_secret_yyyyyy',
    nonce: '0123456789abcdef0123456789abcdef',
    ts: 1796378585,
    sig: 'd9ee2cd5277682de413ee0d567b29d1cad720a5bca208a6f3958fa038c322f02',
  },
];

describe('qfex signing', () => {
  it.each(VECTORS)('fixed vector $nonce', ({ secret, nonce, ts, sig }) => {
    expect(qfexSignature(secret, nonce, ts)).toBe(sig);
    expect(signQfexAuth(secret, { nonce, nowMs: ts * 1000 + 999 })).toEqual({ nonce, unixTs: ts, signature: sig });
  });

  it('generates a fresh 32-hex nonce and second-resolution timestamp', () => {
    const a = signQfexAuth('s', { nowMs: 1_760_545_414_123 });
    const b = signQfexAuth('s', { nowMs: 1_760_545_414_123 });
    expect(a.unixTs).toBe(1_760_545_414);
    expect(a.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.signature).toBe(createHmac('sha256', 's').update(`${a.nonce}:${a.unixTs}`).digest('hex'));
  });

  it('rejects missing secrets and non-hex nonces', () => {
    expect(() => signQfexAuth('')).toThrow(/secret/);
    expect(() => signQfexAuth('s', { nonce: 'not-hex!' })).toThrow(/hex/);
    expect(() => signQfexAuth('s', { nonce: 'a'.repeat(101) })).toThrow(/100/);
  });

  it('builds the four REST headers, plus the subaccount header when set', () => {
    const v = VECTORS[0];
    const h = qfexRestHeaders('qfex_pub_x', v.secret, { nonce: v.nonce, nowMs: v.ts * 1000 });
    expect(h).toEqual({
      'x-qfex-public-key': 'qfex_pub_x',
      'x-qfex-hmac-signature': v.sig,
      'x-qfex-nonce': v.nonce,
      'x-qfex-timestamp': String(v.ts),
    });
    const sub = qfexRestHeaders('k', 's', { accountId: '11111111-1111-4111-8111-111111111111' });
    expect(sub['x-qfex-requested-account-id']).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('builds the documented trade-WS auth message (hmac block, optional account_id and builder_code)', () => {
    const v = VECTORS[1];
    expect(qfexWsAuthMessage('qfex_pub_xxxxx', v.secret, { nonce: v.nonce, nowMs: v.ts * 1000 })).toEqual({
      type: 'auth',
      params: { hmac: { public_key: 'qfex_pub_xxxxx', nonce: v.nonce, unix_ts: v.ts, signature: v.sig } },
    });
    const full = qfexWsAuthMessage('k', 's', { accountId: 'acc', builderCode: 'bc' });
    expect(full.params.account_id).toBe('acc');
    expect(full.params.builder_code).toBe('bc');
  });

  it('a word that means none is no builder code in the auth message, whoever passed it', () => {
    for (const word of [undefined, null, '', 'none', 'NONE', ' off ', 'false', '0', '-']) {
      expect(qfexWsAuthMessage('k', 's', { builderCode: word }).params, JSON.stringify(word)).not.toHaveProperty('builder_code');
    }
    expect(qfexWsAuthMessage('k', 's', { builderCode: ' bc ' }).params.builder_code).toBe('bc');
  });
});
