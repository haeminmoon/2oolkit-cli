import { describe, expect, it } from 'vitest';
import { buildQuery } from '../http';
import { signJwt } from '../jwt';

describe('buildQuery', () => {
  it('keeps insertion order and skips nullish', () => {
    expect(buildQuery({ b: 1, a: 'x y', c: undefined, d: null })).toBe('b=1&a=x%20y');
  });
  it('supports array formats', () => {
    expect(buildQuery({ k: ['a', 'b'] })).toBe('k=a%2Cb');
    expect(buildQuery({ k: ['a', 'b'] }, { arrayFormat: 'repeat' })).toBe('k=a&k=b');
    expect(buildQuery({ k: ['a', 'b'] }, { arrayFormat: 'brackets', encode: false })).toBe('k[]=a&k[]=b');
  });
});

describe('signJwt', () => {
  it('matches a known HS256 vector (jwt.io sample)', () => {
    const token = signJwt({ sub: '1234567890', name: 'John Doe', iat: 1516239022 }, 'your-256-bit-secret');
    expect(token.split('.')[2]).toBe('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
  });
});
