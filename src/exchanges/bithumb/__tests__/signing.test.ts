import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  bithumbHashSource,
  bithumbJwtPayload,
  bithumbLegacyBody,
  bithumbLegacyHeaders,
  bithumbLegacySign,
  bithumbLegacySignString,
  createBithumbToken,
  encodeBithumbQuery,
  sha512Hex,
} from '../signing';

/**
 * Fixed vectors. JWTs cross-checked with `jsonwebtoken@9`
 * (`jwt.sign(payload, 'test-secret-key', { noTimestamp: true })`); the legacy Api-Sign with crypto-js
 * `HmacSHA512(...).toString()` → base64. Query strings
 * and the legacy sign string are the examples from apidocs.bithumb.com.
 */
const NONCE = '00000000-0000-4000-8000-000000000000';
const TS = 1712230310689; // docs example timestamp

describe('bithumb query hash source (docs rules)', () => {
  it('POST body → key=value in body order', () => {
    const body = { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '80000000', volume: '0.001' };
    expect(bithumbHashSource(body)).toBe('market=KRW-BTC&side=bid&order_type=limit&price=80000000&volume=0.001');
  });

  it('POST /v2/orders docs sample (time_in_force + client_order_id, numbers rendered as written)', () => {
    const body = { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: 84000000, volume: 0.001, time_in_force: 'ioc', client_order_id: 'my-order-001' };
    const expected = 'market=KRW-BTC&side=bid&order_type=limit&price=84000000&volume=0.001&time_in_force=ioc&client_order_id=my-order-001';
    expect(bithumbHashSource(body)).toBe(expected);
    // independently computed: sha512 of the docs' query string
    expect(sha512Hex(expected)).toBe(createHash('sha512').update(expected, 'utf-8').digest('hex'));
  });

  it('GET /v1/orders docs sample: scalars then uuids[] then client_order_ids[]', () => {
    const p = { market: 'KRW-XRP', limit: 100, page: 1, order_by: 'desc', uuids: ['C0106000032400700021', 'C0106000043000097801'], client_order_ids: ['my-order-001'] };
    expect(bithumbHashSource(p)).toBe(
      'market=KRW-XRP&limit=100&page=1&order_by=desc&uuids[]=C0106000032400700021&uuids[]=C0106000043000097801&client_order_ids[]=my-order-001',
    );
    expect(encodeBithumbQuery(p)).toBe(bithumbHashSource(p));
  });

  it('scalar arrays → key[]=v (never comma lists)', () => {
    expect(bithumbHashSource({ order_ids: ['id1', 'id2', 'id3'] })).toBe('order_ids[]=id1&order_ids[]=id2&order_ids[]=id3');
    expect(bithumbHashSource({ order_ids: ['a'], order_by: 'desc' })).toBe('order_ids[]=a&order_by=desc');
  });

  it('object arrays → key[i][field]=v (batch orders example)', () => {
    const batch = {
      batch_orders: [
        { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '84000000', volume: '0.001', time_in_force: 'ioc', client_order_id: '20260508-test00' },
        { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '83000000', volume: '0.001', client_order_id: '20260508-test01' },
      ],
    };
    const source = bithumbHashSource(batch);
    expect(source.startsWith('batch_orders[0][market]=KRW-BTC&batch_orders[0][side]=bid')).toBe(true);
    expect(sha512Hex(source)).toBe(
      '03e6f3d95dca5c1df7ddbeea3001b18521b7ab7effda28ecf7d2339dd0e462cc710cfffb3756ffb907bddc957a0031e43a6de2aa7092aae2ac4b5729e6c5a606',
    );
  });

  it('hash source stays raw while the wire query is encoded (history example)', () => {
    const p = { market: 'KRW-BTC', start_time: '2026-04-06T00:00:00+09:00', states: ['done', 'cancel'] };
    expect(bithumbHashSource(p)).toBe('market=KRW-BTC&start_time=2026-04-06T00:00:00+09:00&states[]=done&states[]=cancel');
    expect(encodeBithumbQuery(p)).toBe('market=KRW-BTC&start_time=2026-04-06T00%3A00%3A00%2B09%3A00&states[]=done&states[]=cancel');
  });
});

describe('bithumb JWT', () => {
  it('payload has access_key, nonce, timestamp; query_hash only with params', () => {
    expect(bithumbJwtPayload({ accessKey: 'k', nonce: NONCE, timestamp: TS })).toEqual({ access_key: 'k', nonce: NONCE, timestamp: TS });
    expect(bithumbJwtPayload({ accessKey: 'k', nonce: NONCE, timestamp: TS, params: { market: 'KRW-BTC' } })).toMatchObject({
      query_hash:
        'b749dfc2e17f75e5b46c8161f97fe7c9298ed4167ea21c5c94d16573efd8a801351470c0ff1a9a3f1e763f8249968218c04c571c8b45aa80cd4588e6c4be0738',
      query_hash_alg: 'SHA512',
    });
  });

  it('GET /v1/orders/chance?market=KRW-BTC token matches jsonwebtoken', () => {
    expect(
      createBithumbToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', params: { market: 'KRW-BTC' }, nonce: NONCE, timestamp: TS }),
    ).toBe(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJ0aW1lc3RhbXAiOjE3MTIyMzAzMTA2ODksInF1ZXJ5X2hhc2giOiJiNzQ5ZGZjMmUxN2Y3NWU1YjQ2YzgxNjFmOTdmZTdjOTI5OGVkNDE2N2VhMjFjNWM5NGQxNjU3M2VmZDhhODAxMzUxNDcwYzBmZjFhOWEzZjFlNzYzZjgyNDk5NjgyMThjMDRjNTcxYzhiNDVhYTgwY2Q0NTg4ZTZjNGJlMDczOCIsInF1ZXJ5X2hhc2hfYWxnIjoiU0hBNTEyIn0.hhVYIAnJ9haVzzb27Qr8_CwJMjs-P7EJ_tBCr956nbo',
    );
  });

  it('token without params matches jsonwebtoken', () => {
    expect(createBithumbToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', nonce: NONCE, timestamp: TS })).toBe(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJ0aW1lc3RhbXAiOjE3MTIyMzAzMTA2ODl9.1U8oKzWtyzdN4Fl_goR63vj35u2ZiGOtehhUcI3EUlE',
    );
  });
});

describe('bithumb legacy HMAC (API 1.0)', () => {
  it('form body and sign string match the docs example', () => {
    const body = bithumbLegacyBody('/info/balance', { order_currency: 'BTC', payment_currency: 'KRW', skip: undefined });
    expect(body).toBe('endpoint=%2Finfo%2Fbalance&order_currency=BTC&payment_currency=KRW');
    expect(bithumbLegacySignString('/info/balance', body, '1655283111604')).toBe(
      '/info/balance;endpoint=%2Finfo%2Fbalance&order_currency=BTC&payment_currency=KRW;1655283111604',
    );
  });

  it('Api-Sign = base64(hex(HMAC-SHA512)) — matches crypto-js', () => {
    const body = 'endpoint=%2Finfo%2Fbalance&order_currency=BTC&payment_currency=KRW';
    const expected =
      'MDJhYmU1OTZmYTZmM2QyYjU1NzYxMzFlYWI2YWM3ZTI5OTI3M2Q4YzJlMWQwNDk4ZWYzZGIzMWU5MjYzM2QyYWYzOTQyMTM2MmIwNTgzYjljNmM5NTZlZGI1Y2IyMThmOWNkYjQ1YjQwZjgxM2EwZjRhOGZkOGM5MTJkNmNkZDM=';
    expect(bithumbLegacySign('/info/balance', body, '1655283111604', 'test-secret-key')).toBe(expected);
    expect(
      bithumbLegacyHeaders({ accessKey: 'ak', secretKey: 'test-secret-key', endpoint: '/info/balance', body, nonce: '1655283111604' }),
    ).toEqual({ 'api-client-type': '2', 'Api-Key': 'ak', 'Api-Nonce': '1655283111604', 'Api-Sign': expected });
  });
});
