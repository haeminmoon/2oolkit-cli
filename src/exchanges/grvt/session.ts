import { createHash } from 'crypto';

/**
 * Session (docs: Authentication and sessions; reference/rpc/login_api_key, login_wallet).
 *
 *   POST {edge}/auth/api_key/login {"api_key": "..."}            (or /auth/wallet/login {address, signature})
 *     → Set-Cookie: gravity=<session>; Expires=…
 *     → X-Grvt-Account-Id: <main account's off-chain id, without "ACC:">
 *     → body { status, location, funding_account_address, sub_account_id? }
 *
 * Both the cookie and the header go on every authenticated REST call and on the WS upgrade.
 * The client logs in again once 80% of the cookie lifetime has passed (the SDKs do the same); without an
 * Expires/Max-Age it assumes one hour.
 */

export const SESSION_COOKIE = 'gravity';
export const ACCOUNT_ID_HEADER = 'X-Grvt-Account-Id';
export const LOGIN_PATH = '/auth/api_key/login';
/** Re-login at this share of the cookie lifetime (official SDK SESSION_RENEW_AT). */
export const SESSION_RENEW_AT = 0.8;
/** Assumed lifetime when the cookie has no expiry (official SDK). */
export const SESSION_DEFAULT_LIFETIME_MS = 3_600_000;

export interface GrvtSession {
  /** Value of the `gravity` cookie (secret). */
  cookie: string;
  /** `X-Grvt-Account-Id` response header. */
  accountId?: string;
  /** Main (funding) account address from the login body. */
  fundingAccountAddress?: string;
  /** Set when the API key was created for a trading (sub) account (login body `sub_account_id`). */
  subAccountId?: string;
  /** Epoch ms. */
  issuedAt: number;
  /** Epoch ms. */
  expiresAt: number;
}

/** Where sessions are cached between processes. The CLI passes a 0600 file store; a library user may pass its own. */
export interface GrvtSessionStore {
  load(key: string): GrvtSession | undefined | Promise<GrvtSession | undefined>;
  save(key: string, session: GrvtSession): void | Promise<void>;
  clear?(key: string): void | Promise<void>;
}

export class MemorySessionStore implements GrvtSessionStore {
  private readonly map = new Map<string, GrvtSession>();
  load(key: string) {
    return this.map.get(key);
  }
  save(key: string, session: GrvtSession) {
    this.map.set(key, session);
  }
  clear(key: string) {
    this.map.delete(key);
  }
}

/** Cache key for an API key (or `wallet:<address>`) in an environment; never contains the key itself. */
export function sessionKey(env: string, apiKey: string): string {
  return `${env}-${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
}

/** True while the session is younger than SESSION_RENEW_AT of its lifetime. */
export function isSessionFresh(s: GrvtSession | undefined, nowMs = Date.now()): s is GrvtSession {
  if (!s?.cookie) return false;
  const renewAt = s.issuedAt + (s.expiresAt - s.issuedAt) * SESSION_RENEW_AT;
  return nowMs < renewAt && nowMs < s.expiresAt - 5_000;
}

/** The `gravity` cookie value and its expiry (epoch ms) from Set-Cookie lines. */
export function parseSessionCookie(setCookies: string[], nowMs = Date.now()): { cookie?: string; expiresAt?: number } {
  for (const line of setCookies) {
    const [first, ...attrs] = line.split(';').map((s) => s.trim());
    if (!first?.startsWith(`${SESSION_COOKIE}=`)) continue;
    let expiresAt: number | undefined;
    for (const a of attrs) {
      const i = a.indexOf('=');
      const k = (i < 0 ? a : a.slice(0, i)).toLowerCase();
      const v = i < 0 ? '' : a.slice(i + 1).trim();
      if (k === 'max-age' && v !== '' && !Number.isNaN(Number(v))) {
        expiresAt = nowMs + Number(v) * 1000;
        break;
      }
      if (k === 'expires' && expiresAt === undefined) {
        const ms = Date.parse(v);
        if (!Number.isNaN(ms)) expiresAt = ms;
      }
    }
    return { cookie: first.slice(SESSION_COOKIE.length + 1), expiresAt };
  }
  return {};
}

/** Headers for an authenticated gateway call. */
export function sessionHeaders(s: GrvtSession): Record<string, string> {
  const h: Record<string, string> = { Cookie: `${SESSION_COOKIE}=${s.cookie}` };
  if (s.accountId) h[ACCOUNT_ID_HEADER] = s.accountId;
  return h;
}
