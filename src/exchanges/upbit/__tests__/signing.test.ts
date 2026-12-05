import { describe, expect, it } from 'vitest';
import {
  createUpbitToken,
  encodeUpbitQuery,
  sha512Hex,
  signUpbitJwt,
  upbitBodyHashSource,
  upbitHashSource,
  upbitJwtPayload,
} from '../signing';

/**
 * Fixed vectors. JWTs were cross-checked with `jsonwebtoken@9`
 * via `jwt.sign(payload, 'test-secret-key', { noTimestamp: true, algorithm })`.
 * The header/payload encodings are checked against the example token in https://docs.upbit.com/kr/reference/auth.
 */
const NONCE = '00000000-0000-4000-8000-000000000000';
const ORDER = { market: 'KRW-BTC', side: 'bid', ord_type: 'limit', volume: '0.001', price: '50000000' };

describe('upbit query hash source', () => {
  it('renders body/query pairs unencoded in insertion order', () => {
    expect(upbitHashSource(ORDER)).toBe('market=KRW-BTC&side=bid&ord_type=limit&volume=0.001&price=50000000');
  });

  it('repeats array keys with [] and keeps comma lists as-is (docs example)', () => {
    expect(upbitHashSource({ states: ['wait', 'watch'], page: 1, limit: 10 })).toBe('states[]=wait&states[]=watch&page=1&limit=10');
    expect(upbitHashSource({ pairs: 'KRW-BTC,KRW-ETH' })).toBe('pairs=KRW-BTC,KRW-ETH');
    expect(upbitHashSource({ 'uuids[]': ['a', 'b'] })).toBe('uuids[]=a&uuids[]=b');
  });

  it('skips undefined/null and does not URL-encode the hash source', () => {
    const params = { market: 'KRW-BTC', start_time: '2025-06-24T13:56:53+09:00', state: undefined, x: null };
    expect(upbitHashSource(params)).toBe('market=KRW-BTC&start_time=2025-06-24T13:56:53+09:00');
  });
});

describe('upbit wire query', () => {
  it('percent-encodes values but leaves [] of array keys literal', () => {
    expect(encodeUpbitQuery({ uuids: ['u1', 'u2'], start_time: '2025-06-24T13:56:53+09:00' })).toBe(
      'uuids[]=u1&uuids[]=u2&start_time=2025-06-24T13%3A56%3A53%2B09%3A00',
    );
    expect(encodeUpbitQuery({ markets: 'KRW-BTC,KRW-ETH' })).toBe('markets=KRW-BTC%2CKRW-ETH');
  });
});

describe('upbit JWT', () => {
  it('sha512 of the order body', () => {
    expect(sha512Hex(upbitHashSource(ORDER))).toBe(
      '32f7e4934d36915d15b7287cc6a3fde15a33ea7b49d2c97568c9d661529174bfef09b7cce989eede57c58e3a034ffb2c16ef1b74648dd47b3e31c1905038acde',
    );
  });

  it('HS256 token with query hash matches jsonwebtoken', () => {
    expect(createUpbitToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', params: ORDER, nonce: NONCE })).toBe(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJxdWVyeV9oYXNoIjoiMzJmN2U0OTM0ZDM2OTE1ZDE1YjcyODdjYzZhM2ZkZTE1YTMzZWE3YjQ5ZDJjOTc1NjhjOWQ2NjE1MjkxNzRiZmVmMDliN2NjZTk4OWVlZGU1N2M1OGUzYTAzNGZmYjJjMTZlZjFiNzQ2NDhkZDQ3YjNlMzFjMTkwNTAzOGFjZGUiLCJxdWVyeV9oYXNoX2FsZyI6IlNIQTUxMiJ9.Qwuwe6KxbjDXf4ElVaavwZP79VNojjIDrpgTYOxkmIA',
    );
  });

  it('HS512 token matches jsonwebtoken', () => {
    expect(createUpbitToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', params: ORDER, nonce: NONCE, alg: 'HS512' })).toBe(
      'eyJhbGciOiJIUzUxMiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJxdWVyeV9oYXNoIjoiMzJmN2U0OTM0ZDM2OTE1ZDE1YjcyODdjYzZhM2ZkZTE1YTMzZWE3YjQ5ZDJjOTc1NjhjOWQ2NjE1MjkxNzRiZmVmMDliN2NjZTk4OWVlZGU1N2M1OGUzYTAzNGZmYjJjMTZlZjFiNzQ2NDhkZDQ3YjNlMzFjMTkwNTAzOGFjZGUiLCJxdWVyeV9oYXNoX2FsZyI6IlNIQTUxMiJ9.yqTtyg42jvhkewtRMCNz3koMJrFoEd5yNhLsgDDnjuHZBJc2oM1andwFXVI4T0aVskO5ExhVisc5L7CHBSFOyg',
    );
  });

  it('omits query_hash when there are no params (matches jsonwebtoken)', () => {
    expect(upbitJwtPayload({ accessKey: 'test-access-key', nonce: NONCE, params: {} })).toEqual({ access_key: 'test-access-key', nonce: NONCE });
    expect(createUpbitToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', nonce: NONCE })).toBe(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAifQ.w0bu7uhA5yasCpFIvMLgED2INHqSEGJqCQ4UuVC4JOw',
    );
  });

  it('encodes header and payload exactly like the docs example token', () => {
    const payload = {
      access_key: 'a7Xd92LmQW3vBtRzYpMj5CxNKeT1HuVs0fFgJcAw',
      nonce: 'b2f1e3f8-2dc1-4d6f-a838-c74c49b0e39a',
      query_hash:
        '0b3e884d40cc992a85730cf470b4a3286f13d9c46204279ef32153bcdcd4edb7c12925e7266636e86a6d6ae5804a6bb394e632e4dba9b4045ad470c93720e5e6',
      query_hash_alg: 'SHA512',
    };
    const [h, p] = signUpbitJwt(payload, 'unknown-secret', 'HS512').split('.');
    expect(h).toBe('eyJhbGciOiJIUzUxMiIsInR5cCI6IkpXVCJ9');
    expect(p).toBe(
      'eyJhY2Nlc3Nfa2V5IjoiYTdYZDkyTG1RVzN2QnRSellwTWo1Q3hOS2VUMUh1VnMwZkZnSmNBdyIsIm5vbmNlIjoiYjJmMWUzZjgtMmRjMS00ZDZmLWE4MzgtYzc0YzQ5YjBlMzlhIiwicXVlcnlfaGFzaCI6IjBiM2U4ODRkNDBjYzk5MmE4NTczMGNmNDcwYjRhMzI4NmYxM2Q5YzQ2MjA0Mjc5ZWYzMjE1M2JjZGNkNGVkYjdjMTI5MjVlNzI2NjYzNmU4NmE2ZDZhZTU4MDRhNmJiMzk0ZTYzMmU0ZGJhOWI0MDQ1YWQ0NzBjOTM3MjBlNWU2IiwicXVlcnlfaGFzaF9hbGciOiJTSEE1MTIifQ',
    );
  });
});

/**
 * Documented hash-source examples:
 *  - https://global-docs.upbit.com/reference/auth ("Example — When calling the List Open Orders / Create Order API")
 *  - https://docs.upbit.com/kr/reference/new-lending ("query_hash 생성": array/object values as compact JSON)
 * Expected hashes and JWTs below were computed independently with Python hashlib/hmac/json
 * (json.dumps(separators=(",", ":"))), not with this code.
 */
describe('upbit query_hash — documented examples', () => {
  it('GET /v1/orders/open?market=SGD-BTC&limit=10 hashes "market=SGD-BTC&limit=10"', () => {
    const src = upbitHashSource({ market: 'SGD-BTC', limit: 10 });
    expect(src).toBe('market=SGD-BTC&limit=10');
    expect(sha512Hex(src)).toBe(
      'f4b746d847c3554661b8e63d86e4cce5319be085665baab6ebad7d95f4ec26608573dea1edfe07abcb76aa0ec05ad9c4896d95f753b5cc205fda999d1c17ed11',
    );
  });

  it('array query: states[] repeated, unencoded (market=SGD-BTC&states[]=wait&states[]=watch)', () => {
    const params = { market: 'SGD-BTC', states: ['wait', 'watch'] };
    expect(upbitHashSource(params)).toBe('market=SGD-BTC&states[]=wait&states[]=watch');
    expect(encodeUpbitQuery(params)).toBe('market=SGD-BTC&states[]=wait&states[]=watch');
    expect(upbitJwtPayload({ accessKey: 'test-access-key', nonce: NONCE, params }).query_hash).toBe(
      '25e607bbf2fc5c3c496b3b77cc433b6f8262d14b2a4244235ec1f08048a0e07aa5d59e04f2be3b04e37ddd6d4629293eeb413aeb69ca8a4eaf7820585c386263',
    );
  });

  it('HS512 JWT over the array query matches an independent Python implementation', () => {
    const params = { market: 'SGD-BTC', 'states[]': ['wait', 'watch'] };
    expect(createUpbitToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', params, nonce: NONCE, alg: 'HS512' })).toBe(
      'eyJhbGciOiJIUzUxMiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJxdWVyeV9oYXNoIjoiMjVlNjA3YmJmMmZjNWMzYzQ5NmIzYjc3Y2M0MzNiNmY4MjYyZDE0YjJhNDI0NDIzNWVjMWYwODA0OGEwZTA3YWE1ZDU5ZTA0ZjJiZTNiMDRlMzdkZGQ2ZDQ2MjkyOTNlZWI0MTNhZWI2OWNhOGE0ZWFmNzgyMDU4NWMzODYyNjMiLCJxdWVyeV9oYXNoX2FsZyI6IlNIQTUxMiJ9.GSy7dJDAixmMZBJIpKNCh8NXbuviKzwrpaPhWkRdonQtTWLRf0JzXPUYQS-ncgAgW31SPeUJF-iJ7t-b7DPoHQ',
    );
  });

  it('POST body {"market":"SGD-BTC","side":"bid","volume":"0.01","price":"100.0","ord_type":"limit"}', () => {
    const body = { market: 'SGD-BTC', side: 'bid', volume: '0.01', price: '100.0', ord_type: 'limit' };
    expect(upbitBodyHashSource(body)).toBe('market=SGD-BTC&side=bid&volume=0.01&price=100.0&ord_type=limit');
    expect(upbitJwtPayload({ accessKey: 'a', nonce: NONCE, body }).query_hash).toBe(
      '3221cd540ee8196ccf4bc8179971349f606b7fd5a23eb46a0bb41b92c8c4a9f48e47913d9019a7ebd5510e4aff9c46daf0ec82b366882bb6275e03d2322102c2',
    );
  });

  it('POST body with an array of objects: collaterals serialised as compact JSON (lending docs example)', () => {
    const body = {
      borrow_currency: 'BTC',
      borrow_amount: '0.01000000',
      collaterals: [
        { currency: 'KRW', amount: '1500000' },
        { currency: 'ETH', amount: '0.20000000' },
      ],
      identifier: 'borrow_btc_20260808_001',
    };
    const src = upbitBodyHashSource(body);
    expect(src).toContain('collaterals=[{"currency":"KRW","amount":"1500000"},{"currency":"ETH","amount":"0.20000000"}]');
    expect(src).toBe(
      'borrow_currency=BTC&borrow_amount=0.01000000&collaterals=[{"currency":"KRW","amount":"1500000"},{"currency":"ETH","amount":"0.20000000"}]&identifier=borrow_btc_20260808_001',
    );
    expect(createUpbitToken({ accessKey: 'test-access-key', secretKey: 'test-secret-key', body, nonce: NONCE })).toBe(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2Nlc3Nfa2V5IjoidGVzdC1hY2Nlc3Mta2V5Iiwibm9uY2UiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJxdWVyeV9oYXNoIjoiMjg1NjhlZjlkYzZhOWM4ZGEyMTI0ZGQ0OGFhMGU1MzM5MzY1NTUzNGQ1YTNiZjA0YTQ0OTdmNTYwODRkMjQ0ZWRhYTk5YmYwZDZiM2U1NjM4ZDY1YjMzNTdhYjVmMGY1M2ZiZTRkNWNkMjFjOWJlMWI4Y2E2NzA4ZWZjYmZlNDYiLCJxdWVyeV9oYXNoX2FsZyI6IlNIQTUxMiJ9.ywd9sQ18hYUCnKyAJ9CO704LRO4xdA3xCRwrIITYA1I',
    );
  });

  it('hash source equals decodeURIComponent(sent query), the rule of the official TypeScript SDK', () => {
    // upbit-official/upbit-sdk-typescript src/lib/jwtAuth.ts hashes decodeURIComponent(url.search); its
    // tests/request-signing.test.ts uses a note of '한 글+&%' and uuids ['first','second'].
    const params = { market: 'KRW-BTC', note: '한 글+&%', uuids: ['first', 'second'], start_time: '2025-06-24T13:56:53+09:00' };
    const wire = encodeUpbitQuery(params);
    expect(wire).toBe(
      'market=KRW-BTC&note=%ED%95%9C%20%EA%B8%80%2B%26%25&uuids[]=first&uuids[]=second&start_time=2025-06-24T13%3A56%3A53%2B09%3A00',
    );
    expect(decodeURIComponent(wire)).toBe(upbitHashSource(params));
    expect(upbitHashSource(params)).toBe('market=KRW-BTC&note=한 글+&%&uuids[]=first&uuids[]=second&start_time=2025-06-24T13:56:53+09:00');
  });
});
