import { createPrivateKey, createPublicKey, verify } from 'crypto';
import { describe, expect, it } from 'vitest';
import { buildSpotUserDataSubscribe } from '../stream';
import { BinanceSigner, encodeParams, signQuery, signQueryAndBody, signWsParams, wsSignaturePayload } from '../signing';

/**
 * Fixed vectors:
 * - HMAC: official examples — Spot REST "SIGNED Endpoint Examples for POST /api/v3/order", USDⓈ-M
 *   "SIGNED Endpoint Examples for POST /fapi/v1/order", Spot WebSocket API "SIGNED request example (HMAC)".
 *   (The COIN-M page's published output does not match its own openssl command, so it is not used.)
 * - RSA: the docs publish outputs but not the private key, so a throwaway test key (below, bare base64
 *   PKCS#8 — NOT a credential) was signed with the exact documented command:
 *     echo -n "$payload" | openssl dgst -sha256 -sign rsa-test.pem | openssl enc -base64 -A
 * - Ed25519: the official Binance example key + signature published in the Spot FIX API docs ("Logon <A>" signature
 *   example — the only Binance doc that publishes an Ed25519 private key), RFC 8032 §7.1 test vectors, and the RFC
 *   key over a Binance payload signed with
 *     openssl pkeyutl -sign -inkey ed.pem -rawin -in payload.txt | openssl enc -base64 -A
 *   (The REST/WS docs' Ed25519 examples cannot be reproduced: no private key is published, and the REST "Ed25519"
 *   example output is a 256-byte RSA signature — a docs error.)
 * - Mixed query string + body: USDⓈ-M "SIGNED Endpoint Examples … Example 3" (official HMAC vector).
 */

const SPOT_SECRET = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j';
const SPOT_API_KEY = 'vmPUZE6mv9SD5VNHk4HlWFsOr6aKE2zvsw0MuIgwCIPy6utIco14y7Ju91duEh8A';
const UM_SECRET = '2b5eb11e18796d12d88f13dc27dbbd02c2cc51ff7059765ed9821957d82bb4d9';

const RSA_TEST_KEY_B64 = 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCW9WW54MXrynV/S4NzoPngPNJ/J/YqAWUtctnKZYQKIv2RbYnCvAdWHMvjyefdtHTjv15EHYUDA6aKzEXh3Ba6+BzfIEMG5SBda4IPXchcAK39banHwbS/MKybWUfBv9F8VzGyONWtEAcEk5kGSIqTMaU7zr8WTFjLPE4rjbvJBdZ+JNNma4lQWfkrn6V9BRd02NnylfkSC/2Y+Ct52zXP5SqK3KJOKyx8VTUMWE4arCZkdjb7vQggvW8Uqlv4P96Bx2BSSgEyqVMdXC7WpPB5zVuUDCYXYxpoRU0PNbH9jPgCRC4xDb3MRQwnOgYzCi8dvauc3Bogd62tcfEPVU5zAgMBAAECggEAJ48LJ1ilxRJ7E+6f9e8bTA3kQ3ofYgaXkv9j30wW++kLdc60qRlI+uH09C522nxtnTkK5OKvdojAXeMF9RgNxNU8C6SSq/3jK1f+7zPuS13KOn1AXp5+VRPWR6dvzHAN332iAkguhnmKvUJIeYMM/WGnITMelCNRqYCWI4eyzAyajWBFnB5z4u1YgmMC8QjNaGsPytRc7azsfN5NC+vuZSC6xl3ZCuhfuXeTR8E/QuWhb4X1ggFcBgV84U1uys41d9BJXPp1JnHEjTUU9pViHk2xPTBV8DXAMBXVNoLOfVdOt7w2ssALg8dZTNjA3UuGqpCRdJtBD9+/6OXYlh1QQQKBgQDGmvo45XP6dSTmXyhya4BzJUsw6Y9M7+pqO0FKDXM4Ez/pH/H2usc0rUzxE4xNNoSQxYwM/jn+Evr5FqQKkwbU2ioBHHulVEC6cnrMwrgmatcBaBbTghwiafY3jdaQNx2JwCRu6/XA4ZuIXLVbqRvieC3mRBArKq6egCj2SLjZMQKBgQDClXZ2L7J7fMXSUXdjbHM5iLJqfYBPn+Hsa0wQSRBWcXEOJ1KLuYeGX98z2nCc7YChJBigWLIF+omvOHPZAko8RqsJzu0BE4VSHdfH7B6+nXgLICisOJ/kvKlWQMSCZTCdZ/jV2nkc97yrDR5anFli8fPhiDAbwGEL8o7eKAo44wKBgQCbF2cTi0tYaKZaKDFDuONkB9mB5sH7CNd8Aa3okDxLq+yatlGTpSPu5O5SzDsiCNLY4wuNEfJjkJrgbWfIwivxiDSJDZ8Y6oRplQCEagK4LXKdLJW2scIatbiKhX7qu7+bVKqe3DDbYNK+V/dgDt0xqzvct4YQz5HxQI+8U+nV4QKBgQCB01Mce6pr9c3PC4fKkDs4sdnIbz/C4HvOT7CKVRVPd5TkypuqmfiwURsM77ufGF9wJDNCGKt+jbB7dgDlUz/Qg53uh19eDnYvWbX0r7e7mjjTw3sfnRAhfzbEU6ZJEdajzxEZLhEMoMYColgUQKjq+V+spD7k5TBa1lU4KCLZ3QKBgAyG8ntKIqjba29/aYKBWt3zYbkZEgTgUs98uouvu9zzxgRHrZkc+chqDqR8w+MwP2SURim5UPnH8XDhgitk05GtBY4V+7Jv2wkr5teHozOPJ74CrLUxfGyqYRY1a+c0drnBbB5qpb6kXvcWDtI6FcRPX9joW+BB5Da/YnbSJRJm';

function ed25519Pem(seedHex: string): string {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seedHex, 'hex')]);
  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64')}\n-----END PRIVATE KEY-----`;
}

describe('binance HMAC signing (official doc vectors)', () => {
  const spot = new BinanceSigner({ secretKey: SPOT_SECRET });

  it('spot REST, ASCII payload', () => {
    const params = { symbol: 'LTCBTC', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '1', price: '0.1', recvWindow: 5000, timestamp: 1499827319559 };
    const payload = encodeParams(params);
    expect(payload).toBe('symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559');
    expect(spot.keyType).toBe('hmac');
    expect(spot.sign(payload)).toBe('c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71');
    expect(signQuery(spot, params)).toBe(`${payload}&signature=c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71`);
  });

  it('spot REST, non-ASCII symbol is percent-encoded before signing', () => {
    const params = { symbol: '１２３４５６', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '1', price: '0.1', recvWindow: 5000, timestamp: 1499827319559 };
    const payload = encodeParams(params);
    expect(payload).toBe('symbol=%EF%BC%91%EF%BC%92%EF%BC%93%EF%BC%94%EF%BC%95%EF%BC%96&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559');
    expect(spot.sign(payload)).toBe('e1353ec6b14d888f1164ae9af8228a3dbd508bc82eb867db8ab6046442f33ef3');
  });

  it('USDⓈ-M REST example', () => {
    const um = new BinanceSigner({ secretKey: UM_SECRET });
    const payload = encodeParams({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: 1, price: 9000, timeInForce: 'GTC', recvWindow: 5000, timestamp: 1591702613943 });
    expect(um.sign(payload)).toBe('3c661234138461fcc7a7d8746c6558c9842d4e10870d2ecbedf7777cad694af9');
  });

  it('WebSocket API: params sorted, not percent-encoded', () => {
    const ascii = { symbol: 'BTCUSDT', side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.01000000', price: '52000.00', recvWindow: 100, timestamp: 1645423376532, apiKey: SPOT_API_KEY };
    expect(wsSignaturePayload(ascii)).toBe(
      `apiKey=${SPOT_API_KEY}&price=52000.00&quantity=0.01000000&recvWindow=100&side=SELL&symbol=BTCUSDT&timeInForce=GTC&timestamp=1645423376532&type=LIMIT`,
    );
    expect(signWsParams(spot, ascii).signature).toBe('aa1b5712c094bc4e57c05a1a5c1fd8d88dcd628338ea863fec7b88e59fe2db24');
    const unicode = { symbol: '１２３４５６', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '1.00000000', price: '0.10000000', recvWindow: 5000, timestamp: 1645423376532, apiKey: SPOT_API_KEY };
    expect(signWsParams(spot, unicode).signature).toBe('b33892ae8e687c939f4468c6268ddd4c40ac1af18ad19a064864c47bae0752cd');
  });

  it('mixed query string + request body: payload = query + body without a separator (USDⓈ-M Example 3)', () => {
    const um = new BinanceSigner({ secretKey: UM_SECRET });
    // the docs' requestBody literally contains "timestamp= 1591702613943" (with the space) — reproduced as published
    const { query, body } = signQueryAndBody(um, 'symbol=BTCUSDT&side=BUY&type=LIMIT&timeInForce=GTC', 'quantity=1&price=9000&recvWindow=5000&timestamp= 1591702613943');
    expect(query).toBe('symbol=BTCUSDT&side=BUY&type=LIMIT&timeInForce=GTC');
    expect(body).toBe('quantity=1&price=9000&recvWindow=5000&timestamp= 1591702613943&signature=f9d0ae5e813ef6ccf15c2b5a434047a0181cb5a342b903b367ca6d27a66e36f2');
    // Example 2 (all params in the body) signs the same string as Example 1
    expect(signQueryAndBody(um, '', 'symbol=BTCUSDT&side=BUY&type=LIMIT&quantity=1&price=9000&timeInForce=GTC&recvWindow=5000&timestamp=1591702613943').body).toMatch(/signature=3c661234138461fcc7a7d8746c6558c9842d4e10870d2ecbedf7777cad694af9$/);
  });

  it('arrays and objects are sent as compact JSON', () => {
    expect(encodeParams({ symbols: ['BTCUSDT', 'BNBBTC'] })).toBe('symbols=%5B%22BTCUSDT%22%2C%22BNBBTC%22%5D');
    expect(encodeParams({ orderIdList: [1, 2], skip: undefined, flag: true })).toBe('orderIdList=%5B1%2C2%5D&flag=true');
  });
});

describe('binance RSA signing', () => {
  const payload = 'symbol=BTCUSDT&side=SELL&type=LIMIT&timeInForce=GTC&quantity=1&price=0.2&timestamp=1668481559918&recvWindow=5000';
  const signer = new BinanceSigner({ privateKey: RSA_TEST_KEY_B64 });

  it('matches openssl dgst -sha256 -sign (RSASSA-PKCS1-v1_5)', () => {
    expect(signer.keyType).toBe('rsa');
    expect(signer.sign(payload)).toBe('Z4JQbHvxbqAr3sL5iYFO5v0aJE3N6axAZafjCew5DrCjBzG8L/L9bz9lyv4AoDsKwsVQoFYAB9T/nSwHxLJWWenX4fB3Yved/iqmbmaGNP8LfZQvG1k+eVmqc628dzil8C9rHiucLEKk6xwEF4uOypmz6Sk1/VNR/x5kaEPNPgIFbFy+V4yluAJgo2wJa75Rxpe8BaBIadRI5gLKlnIbS7fvv5i0qkxbAg74e2lalhzkPs2sqT/Ne0OLB8Q6CFO8yIIFeHpXJ0yl7WSbyfnnDAQd8IcnLJscJ6D8HjdTOZOTjwqepgIhkI0cM1rAAYhEo0q2l1rSfWsCak6nCcGnmg==');
  });

  it('non-ASCII payload (percent-encoded before signing) matches openssl', () => {
    const params = { symbol: '１２３４５６', side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: '1', price: '0.2', timestamp: 1668481559918, recvWindow: 5000 };
    expect(encodeParams(params)).toBe('symbol=%EF%BC%91%EF%BC%92%EF%BC%93%EF%BC%94%EF%BC%95%EF%BC%96&side=SELL&type=LIMIT&timeInForce=GTC&quantity=1&price=0.2&timestamp=1668481559918&recvWindow=5000');
    // echo -n '<payload>' | openssl dgst -sha256 -sign rsa-test.pem | openssl enc -base64 -A   (OpenSSL 3.6.2)
    expect(signer.sign(encodeParams(params))).toBe('dJRWfuqLTDssD3+X/k4RoiZRHPp7RxUqdWPnhKPwSKGm0UDKOO/NLRIwiqUcJ0HBpgLMJCsGmKwwqK7gt+91SCfEPznTDlDAJdS/H7c7K49DgMHwsPnyFiHVSzWJHefb3Cvvq+l4H1ApZuzX64/4vQWtDm7bu4fIyIpV13gvefYfXowC8wRo8CKfmKR7zzNMuvVES18sNtu5sEOnhky+tkyWfkEWIwyfZEngUwyMkxhJkRwJn6C5+VwJiW0xhnlh28Z1lVdk0TWwCnxr58jnj8Aco4Zg257MuVasoaIPAR1BxpAkO5C9bUgQCcAyWUj6cQt2T9WdycRUZgid28scAg==');
  });

  it('WebSocket API: RSA signs the sorted unencoded payload (verifies with the public key)', () => {
    const p = signWsParams(signer, { symbol: 'BTCUSDT', apiKey: 'k', timestamp: 1 });
    expect(wsSignaturePayload(p)).toBe('apiKey=k&symbol=BTCUSDT&timestamp=1');
    const pub = createPublicKey(createPrivateKey({ key: Buffer.from(RSA_TEST_KEY_B64, 'base64'), format: 'der', type: 'pkcs8' }));
    expect(verify('sha256', Buffer.from('apiKey=k&symbol=BTCUSDT&timestamp=1'), pub, Buffer.from(String(p.signature), 'base64'))).toBe(true);
  });

  it('percent-encodes the base64 signature in the query', () => {
    const q = signQuery(signer, { symbol: 'BTCUSDT', side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: '1', price: '0.2', timestamp: 1668481559918, recvWindow: 5000 });
    expect(q.startsWith(payload + '&signature=')).toBe(true);
    const sig = decodeURIComponent(q.slice(payload.length + '&signature='.length));
    expect(sig).toBe('Z4JQbHvxbqAr3sL5iYFO5v0aJE3N6axAZafjCew5DrCjBzG8L/L9bz9lyv4AoDsKwsVQoFYAB9T/nSwHxLJWWenX4fB3Yved/iqmbmaGNP8LfZQvG1k+eVmqc628dzil8C9rHiucLEKk6xwEF4uOypmz6Sk1/VNR/x5kaEPNPgIFbFy+V4yluAJgo2wJa75Rxpe8BaBIadRI5gLKlnIbS7fvv5i0qkxbAg74e2lalhzkPs2sqT/Ne0OLB8Q6CFO8yIIFeHpXJ0yl7WSbyfnnDAQd8IcnLJscJ6D8HjdTOZOTjwqepgIhkI0cM1rAAYhEo0q2l1rSfWsCak6nCcGnmg==');
    expect(q).not.toMatch(/signature=.*[+/=]/);
  });
});

describe('binance Ed25519 signing', () => {
  it('official Binance vector: FIX API docs example key and Logon signature', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIIJEYWtGBrhACmb9Dvy+qa8WEf0lQOl1s4CLIAB9m89u\n-----END PRIVATE KEY-----';
    const signer = new BinanceSigner({ privateKey: pem });
    expect(signer.keyType).toBe('ed25519');
    // payload = MsgType, SenderCompID, TargetCompID, MsgSeqNum, SendingTime joined by SOH (fix-api.md)
    const payload = ['A', 'EXAMPLE', 'SPOT', '1', '20240627-11:17:25.223'].join('\x01');
    expect(signer.sign(payload)).toBe('4MHXelVVcpkdwuLbl6n73HQUXUf1dse2PCgT1DYqW9w8AVZ1RACFGM+5UdlGPrQHrgtS3CvsRURC1oj73j8gCA==');
    // same key, bare base64 PKCS#8 body (env-var style) parses to the same signer
    expect(new BinanceSigner({ privateKey: 'MC4CAQAwBQYDK2VwBCIEIIJEYWtGBrhACmb9Dvy+qa8WEf0lQOl1s4CLIAB9m89u' }).sign(payload)).toBe(signer.sign(payload));
  });

  it('RFC 8032 test 1 (empty message) and test 2', () => {
    const t1 = new BinanceSigner({ privateKey: ed25519Pem('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60') });
    expect(t1.keyType).toBe('ed25519');
    expect(Buffer.from(t1.sign(''), 'base64').toString('hex')).toBe(
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    );
    const t2 = new BinanceSigner({ privateKey: ed25519Pem('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb') });
    expect(Buffer.from(t2.sign('\x72'), 'base64').toString('hex')).toBe(
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    );
  });

  it('matches openssl pkeyutl over a Binance payload', () => {
    const pem = ed25519Pem('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
    const signer = new BinanceSigner({ privateKey: pem });
    const payload = 'symbol=BTCUSDT&side=SELL&type=LIMIT&timeInForce=GTC&quantity=1&price=0.2&timestamp=1668481559918&recvWindow=5000';
    const sig = signer.sign(payload);
    expect(sig).toBe('XtZirsmmi0noRzUfkqktvkVfxpkq/WtbLg2UOL3QGYdUBZVlqOBEMuEVw8zioY93N54NcKj9UuAXQEa9zgTDBg==');
    expect(verify(null, Buffer.from(payload), createPublicKey(pem), Buffer.from(sig, 'base64'))).toBe(true);
  });

  it('spot user data subscription signs apiKey/timestamp/filter with sorted compact JSON filter', () => {
    const signer = new BinanceSigner({ secretKey: SPOT_SECRET });
    const req = buildSpotUserDataSubscribe(signer, { apiKey: SPOT_API_KEY, timestamp: 1770736694138, filter: { s: ['BTCUSDT'], e: ['executionReport'] }, id: 'x' });
    expect(req.method).toBe('userDataStream.subscribe.signature');
    expect(wsSignaturePayload(req.params)).toBe(`apiKey=${SPOT_API_KEY}&filter={"e":["executionReport"],"s":["BTCUSDT"]}&timestamp=1770736694138`);
    expect(req.params.signature).toBe(signer.sign(wsSignaturePayload(req.params)));
  });

  it('rejects missing or unsupported keys', () => {
    expect(() => new BinanceSigner({})).toThrow(/secretKey/);
    expect(() => new BinanceSigner({ privateKey: 'not a key' })).toThrow(/invalid private key/);
  });
});
