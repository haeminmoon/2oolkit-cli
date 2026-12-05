import { createHash, createHmac, randomUUID } from 'crypto';

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** Minimal HS256/HS384/HS512 JWT signer (no dependency). */
export function signJwt(
  payload: Record<string, unknown>,
  secret: string,
  alg: 'HS256' | 'HS384' | 'HS512' = 'HS256',
): string {
  const header = base64url(JSON.stringify({ alg, typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const digest = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[alg];
  const signature = base64url(createHmac(digest, secret).update(`${header}.${body}`).digest());
  return `${header}.${body}.${signature}`;
}

export function sha512Hex(input: string): string {
  return createHash('sha512').update(input, 'utf-8').digest('hex');
}

export function uuid(): string {
  return randomUUID();
}
