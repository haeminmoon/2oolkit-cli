import { createHash, createHmac } from 'crypto';
import { describe, expect, it } from 'vitest';
import { UpbitClient } from '../client';
import { buildUpbitOrder, parseUpbitInterval } from '../commands';

function decode(jwt: string) {
  const [h, p, s] = jwt.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url').toString()), payload: JSON.parse(Buffer.from(p, 'base64url').toString()), h, p, s };
}

describe('upbit auth', () => {
  const client = new UpbitClient({ accessKey: 'ak', secretKey: 'sk' });

  it('signs HS256 with access_key and nonce, no query hash when no params', () => {
    const { header, payload, h, p, s } = decode(client.authHeader().replace('Bearer ', ''));
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload.access_key).toBe('ak');
    expect(payload.nonce).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload.query_hash).toBeUndefined();
    expect(s).toBe(createHmac('sha256', 'sk').update(`${h}.${p}`).digest('base64url'));
  });

  it('hashes the unencoded query with array brackets', () => {
    const { payload } = decode(client.authHeader({ market: 'KRW-BTC', states: ['wait', 'watch'] }).replace('Bearer ', ''));
    const expected = createHash('sha512').update('market=KRW-BTC&states[]=wait&states[]=watch').digest('hex');
    expect(payload.query_hash).toBe(expected);
    expect(payload.query_hash_alg).toBe('SHA512');
  });
});

describe('upbit order builder', () => {
  it('maps market buy to ord_type price with amount', () => {
    expect(buildUpbitOrder({ market: 'KRW-BTC', side: 'buy', type: 'market', amount: '10000' })).toMatchObject({ side: 'bid', ord_type: 'price', price: '10000' });
  });
  it('maps market sell to ord_type market with volume', () => {
    expect(buildUpbitOrder({ market: 'KRW-BTC', side: 'sell', type: 'market', qty: '0.1' })).toMatchObject({ side: 'ask', ord_type: 'market', volume: '0.1' });
  });
  it('requires tif for best orders', () => {
    expect(() => buildUpbitOrder({ market: 'KRW-BTC', side: 'sell', type: 'best', qty: '1' })).toThrow(/tif/);
  });
  it('parses intervals', () => {
    expect(parseUpbitInterval('240m')).toEqual({ unit: 'minutes', minutes: 240 });
    expect(parseUpbitInterval('1M')).toEqual({ unit: 'months' });
    expect(() => parseUpbitInterval('2m')).toThrow();
  });
});

describe.skipIf(!process.env.LIVE)('upbit live (public)', () => {
  it('fetches ticker', async () => {
    const data = (await new UpbitClient().getTicker(['KRW-BTC'])) as Array<{ market: string; trade_price: number }>;
    expect(data[0].market).toBe('KRW-BTC');
    expect(data[0].trade_price).toBeGreaterThan(0);
  });
});
