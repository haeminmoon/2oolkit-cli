import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { KiwoomEnv } from './types';
import { writePrivateFile } from '../../core/files';
import { hideFromInspection } from '../../core/inspect';

/** A cached access token (au10001 response + bookkeeping). */
export interface KiwoomToken {
  token: string;
  tokenType: string;
  /** Kiwoom's `expires_dt`, YYYYMMDDHHmmss in KST. */
  expiresDt: string;
  /** `expiresDt` as epoch ms. */
  expiresAt: number;
  env: KiwoomEnv;
  issuedAt: number;
}

/**
 * Where tokens are cached between processes. Keys are `<env>:<credential fingerprint>`, so a token is
 * never reused after the app key changes or across real/mock. Methods may be sync or async.
 */
export interface KiwoomTokenStore {
  load(key: string): KiwoomToken | undefined | Promise<KiwoomToken | undefined>;
  save(key: string, token: KiwoomToken): void | Promise<void>;
  clear(key: string): void | Promise<void>;
}

/** Process-local store (the default). */
export class MemoryTokenStore implements KiwoomTokenStore {
  private readonly tokens = new Map<string, KiwoomToken>();
  constructor() {
    hideFromInspection(this, 'tokens'); // bearer tokens: not listed by console.log / JSON.stringify
  }
  load(key: string) {
    return this.tokens.get(key);
  }
  save(key: string, token: KiwoomToken) {
    this.tokens.set(key, token);
  }
  clear(key: string) {
    this.tokens.delete(key);
  }
}

/**
 * JSON file store (`{ "<key>": token }`), written 0600 inside a 0700 directory. The CLI uses
 * `<config dir>/cache/kiwoom-token.json` so separate invocations share one token.
 */
export class FileTokenStore implements KiwoomTokenStore {
  constructor(readonly filePath: string) {}

  load(key: string): KiwoomToken | undefined {
    const entry = this.readAll()[key];
    return entry && typeof entry.token === 'string' && typeof entry.expiresAt === 'number' ? entry : undefined;
  }

  save(key: string, token: KiwoomToken): void {
    const all = this.readAll();
    all[key] = token;
    this.writeAll(all);
  }

  clear(key: string): void {
    const all = this.readAll();
    if (!(key in all)) return;
    delete all[key];
    this.writeAll(all);
  }

  private readAll(): Record<string, KiwoomToken> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, KiwoomToken>) : {};
    } catch {
      return {};
    }
  }

  private writeAll(all: Record<string, KiwoomToken>): void {
    writePrivateFile(this.filePath, JSON.stringify(all, null, 2) + '\n');
  }
}

/** Non-reversible id of an app key pair (first 16 hex of sha256(appKey:secretKey)). */
export function credentialFingerprint(appKey: string, secretKey: string): string {
  return createHash('sha256').update(`${appKey}:${secretKey}`).digest('hex').slice(0, 16);
}

/** `YYYYMMDDHHmmss` in KST (UTC+9, no DST) → epoch ms; NaN when malformed. */
export function parseKiwoomExpiry(expiresDt: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(expiresDt ?? '').trim());
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s) - 9 * 3_600_000;
}

/** True when the token is expired or will be within `marginMs`. */
export function isTokenStale(token: KiwoomToken, marginMs: number, now = Date.now()): boolean {
  return !Number.isFinite(token.expiresAt) || now + marginMs >= token.expiresAt;
}
