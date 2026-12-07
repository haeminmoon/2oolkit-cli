import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ExchangeError } from '../../core/errors';
import { HttpError, request } from '../../core/http';
import { TOKEN_REFRESH_MARGIN_MS, TOSS_TOKEN_PATH } from './constants';
import { TossApiError, toTossError } from './errors';
import { retryDelay } from './rate-limit';
import type { TossOAuth2TokenResponse } from './types';
import { hideFromInspection } from '../../core/inspect';
import { writePrivateFile } from '../../core/files';

/**
 * OAuth2 client-credentials tokens for the Toss Open API.
 *
 * Toss keeps exactly ONE valid access token per client: issuing a new one revokes the previous one immediately
 * (`401 token-revoked`). So tokens are cached (in memory and in an injectable store) and reused until shortly
 * before expiry, concurrent issuance is coalesced, and after a token 401 the store is re-read first — another
 * process sharing the same store may already have issued a newer token, and re-issuing would revoke it.
 */

export interface TossToken {
  clientId: string;
  accessToken: string;
  tokenType: string;
  /** Epoch ms. */
  expiresAt: number;
  /** Epoch ms. */
  issuedAt: number;
}

/** Where tokens persist between processes. Methods may be sync or async. */
export interface TossTokenStore {
  load(clientId: string): TossToken | undefined | Promise<TossToken | undefined>;
  save(token: TossToken): void | Promise<void>;
  /** Remove one client's token, or every token when `clientId` is omitted. */
  clear(clientId?: string): void | Promise<void>;
}

/** Process-local store (the client default). */
export class MemoryTokenStore implements TossTokenStore {
  private readonly tokens = new Map<string, TossToken>();
  constructor() {
    hideFromInspection(this, 'tokens'); // bearer tokens: not listed by console.log / JSON.stringify
  }
  load(clientId: string): TossToken | undefined {
    return this.tokens.get(clientId);
  }
  save(token: TossToken): void {
    this.tokens.set(token.clientId, token);
  }
  clear(clientId?: string): void {
    if (clientId === undefined) this.tokens.clear();
    else this.tokens.delete(clientId);
  }
}

/**
 * JSON file `{ "sha256:<fingerprint of the client id>": token }`, written atomically (temp file + rename) with mode 0600
 * in a 0700 directory. The client id is a secret of the account (kept in the secret store where there is one), so
 * the file names it only by a fingerprint and does not hold it; entries an earlier version wrote under the id itself
 * are dropped at the next write. The CLI uses `<config dir>/cache/toss-token.json`; bots can share the same file to
 * share the single token.
 */
interface StoredToken {
  accessToken: string;
  tokenType: string;
  expiresAt: number;
  issuedAt: number;
}

const fileKey = (clientId: string) => `sha256:${createHash('sha256').update(clientId).digest('hex').slice(0, 32)}`;

export class FileTokenStore implements TossTokenStore {
  constructor(readonly filePath: string) {}

  load(clientId: string): TossToken | undefined {
    const t = this.readAll()[fileKey(clientId)];
    return isStored(t) ? { clientId, accessToken: t.accessToken, tokenType: t.tokenType, expiresAt: t.expiresAt, issuedAt: t.issuedAt } : undefined;
  }

  save(token: TossToken): void {
    const all = this.readAll();
    all[fileKey(token.clientId)] = { accessToken: token.accessToken, tokenType: token.tokenType, expiresAt: token.expiresAt, issuedAt: token.issuedAt };
    this.writeAll(all);
  }

  clear(clientId?: string): void {
    if (clientId === undefined) {
      fs.rmSync(this.filePath, { force: true });
      return;
    }
    const all = this.readAll();
    if (!(fileKey(clientId) in all)) return;
    delete all[fileKey(clientId)];
    if (Object.keys(all).length === 0) fs.rmSync(this.filePath, { force: true });
    else this.writeAll(all);
  }

  /** The entries under a fingerprint; one under anything else is from an earlier version and holds a client id. */
  private readAll(): Record<string, StoredToken> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed as Record<string, StoredToken>).filter(([key]) => key.startsWith('sha256:')));
    } catch {
      return {};
    }
  }

  private writeAll(all: Record<string, StoredToken>): void {
    writePrivateFile(this.filePath, JSON.stringify(all, null, 2) + '\n');
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      /* best effort */
    }
  }
}

function isStored(t: unknown): t is StoredToken {
  const o = t as StoredToken | undefined;
  return !!o && typeof o.accessToken === 'string' && typeof o.expiresAt === 'number';
}

/**
 * POST /oauth2/token (application/x-www-form-urlencoded, no Authorization header).
 * Errors: OAuth2 shape `{ error, error_description }` (400/401/403) or the BFF envelope (429) → TossApiError.
 * A 429 (AUTH group, 5 req/s; documented with `Retry-After`) is retried after max(Retry-After, backoff) — no token
 * was issued, so a retry cannot revoke anything. Nothing else is retried: a lost 2xx may already have issued a token.
 */
export async function issueToken(params: {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
  /** 429 retries (default 2). */
  maxRetries?: number;
  /** Base backoff in ms (default 1000). */
  retryDelayMs?: number;
  /** A Retry-After longer than this is thrown instead of waited for (default 30s). */
  maxRetryWaitMs?: number;
}): Promise<TossOAuth2TokenResponse> {
  const maxRetries = Math.max(0, params.maxRetries ?? 2);
  let data: TossOAuth2TokenResponse;
  for (let attempt = 0; ; attempt++) {
    try {
      data = await request<TossOAuth2TokenResponse>(`${params.baseUrl}${TOSS_TOKEN_PATH}`, {
        method: 'POST',
        form: { grant_type: 'client_credentials', client_id: params.clientId, client_secret: params.clientSecret },
        timeoutMs: params.timeoutMs,
      });
      break;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      const e = toTossError(err);
      if (e.status !== 429 || attempt >= maxRetries) throw e;
      const wait = retryDelay(attempt, params.retryDelayMs ?? 1000, e.retryAfter);
      if (wait > (params.maxRetryWaitMs ?? 30_000)) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  if (!data || typeof data.access_token !== 'string' || data.access_token === '') {
    throw new TossApiError({ code: 'token-request-failed', message: 'token endpoint returned no access_token', status: 200 });
  }
  return data;
}

export interface TossTokenManagerOptions {
  clientId?: string;
  clientSecret?: string;
  baseUrl: string;
  store?: TossTokenStore;
  /** Re-issue this long before expiry (default 60s). */
  marginMs?: number;
  timeoutMs?: number;
  /** 429 retries for token issuance (default 2). */
  maxRetries?: number;
  /** Base backoff in ms for those retries (default 1000). */
  retryDelayMs?: number;
  /** Longest Retry-After honoured (default 30s). */
  maxRetryWaitMs?: number;
  /** Clock override (tests). */
  now?: () => number;
  /** Token endpoint override (tests / custom transport). */
  issue?: typeof issueToken;
}

/** In-process coalescing of concurrent issuance per (baseUrl, clientId): a second issue would revoke the first. */
const inflight = new Map<string, Promise<TossToken>>();

export class TossTokenManager {
  readonly store: TossTokenStore;
  private current?: TossToken;
  private readonly marginMs: number;
  private readonly now: () => number;
  private readonly issue: typeof issueToken;

  constructor(private readonly opts: TossTokenManagerOptions) {
    hideFromInspection(this, 'opts', 'current'); // not listed by console.log / JSON.stringify: the keys and the bearer token
    this.store = opts.store ?? new MemoryTokenStore();
    this.marginMs = opts.marginMs ?? TOKEN_REFRESH_MARGIN_MS;
    this.now = opts.now ?? Date.now;
    this.issue = opts.issue ?? issueToken;
  }

  get clientId(): string | undefined {
    return this.opts.clientId;
  }

  /** A valid access token: memory → store → issue. */
  async getToken(): Promise<string> {
    if (this.isFresh(this.current)) return this.current.accessToken;
    const stored = await this.load();
    if (this.isFresh(stored)) {
      this.current = stored;
      return stored.accessToken;
    }
    return (await this.issueCoalesced()).accessToken;
  }

  /**
   * After a token 401 for `rejected`: reuse a fresher token another process saved to the store,
   * otherwise issue a new one.
   */
  async refresh(rejected?: string): Promise<string> {
    this.current = undefined;
    const stored = await this.load();
    if (stored && stored.accessToken !== rejected && this.isFresh(stored)) {
      this.current = stored;
      return stored.accessToken;
    }
    return (await this.issueCoalesced()).accessToken;
  }

  /** The cached token (store first, then memory), without any network call. */
  async peek(): Promise<TossToken | undefined> {
    return (await this.load()) ?? this.current;
  }

  /** Is `token` valid for longer than the refresh margin? */
  isFresh(token: TossToken | undefined): token is TossToken {
    return !!token && token.clientId === this.opts.clientId && token.expiresAt - this.now() > this.marginMs;
  }

  /** Forget the cached token (memory + store). The next call issues a new one. */
  async clear(): Promise<void> {
    this.current = undefined;
    if (this.opts.clientId) await this.store.clear(this.opts.clientId);
  }

  private async load(): Promise<TossToken | undefined> {
    if (!this.opts.clientId) return undefined;
    try {
      return await this.store.load(this.opts.clientId);
    } catch {
      return undefined;
    }
  }

  private async issueCoalesced(): Promise<TossToken> {
    const { clientId, clientSecret, baseUrl, timeoutMs, maxRetries, retryDelayMs, maxRetryWaitMs } = this.opts;
    if (!clientId || !clientSecret) {
      throw new ExchangeError('toss', 'missing-credentials', 'clientId and clientSecret are required to issue an access token');
    }
    const key = `${baseUrl}|${clientId}`;
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => {
        const res = await this.issue({ baseUrl, clientId, clientSecret, timeoutMs, maxRetries, retryDelayMs, maxRetryWaitMs });
        const issuedAt = this.now();
        const lifetimeSec = Number.isFinite(Number(res.expires_in)) && Number(res.expires_in) > 0 ? Number(res.expires_in) : 12 * 3600;
        return {
          clientId,
          accessToken: res.access_token,
          tokenType: res.token_type || 'Bearer',
          issuedAt,
          expiresAt: issuedAt + lifetimeSec * 1000,
        } satisfies TossToken;
      })().finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    const token = await pending;
    this.current = token;
    try {
      await this.store.save(token);
    } catch {
      /* a read-only store must not break the call; the token still lives in memory */
    }
    return token;
  }
}
