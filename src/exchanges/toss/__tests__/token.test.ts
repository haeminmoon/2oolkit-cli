import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TossClient } from '../client';
import { TossApiError } from '../errors';
import { FileTokenStore, issueToken, MemoryTokenStore, TossTokenManager, type TossToken } from '../token';
import { mockFetch, ok } from './helpers';

const HOUR = 3600_000;
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'toss-token-'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const token = (clientId: string, accessToken: string, expiresAt: number): TossToken => ({
  clientId,
  accessToken,
  tokenType: 'Bearer',
  issuedAt: expiresAt - 24 * HOUR,
  expiresAt,
});

/** Fake token endpoint: returns at1, at2, … with expires_in 86400. */
function fakeIssuer() {
  let n = 0;
  const issue = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 5));
    n++;
    return { access_token: `at${n}`, token_type: 'Bearer', expires_in: 86400 };
  });
  return issue;
}

describe('token stores', () => {
  it('MemoryTokenStore keeps one token per client', () => {
    const s = new MemoryTokenStore();
    s.save(token('a', 'x', 1));
    s.save(token('b', 'y', 1));
    expect(s.load('a')?.accessToken).toBe('x');
    s.clear('a');
    expect(s.load('a')).toBeUndefined();
    expect(s.load('b')?.accessToken).toBe('y');
    s.clear();
    expect(s.load('b')).toBeUndefined();
  });

  it('FileTokenStore writes 0600 JSON keyed by client and survives corrupt files', () => {
    const file = path.join(tmp, 'cache', 'toss-token.json');
    const s = new FileTokenStore(file);
    expect(s.load('a')).toBeUndefined();
    s.save(token('a', 'x', 123));
    s.save(token('b', 'y', 456));
    if (process.platform !== 'win32') expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
    expect(new FileTokenStore(file).load('b')).toEqual(token('b', 'y', 456));
    s.clear('a');
    expect(s.load('a')).toBeUndefined();
    expect(s.load('b')?.accessToken).toBe('y');
    s.clear('b');
    expect(fs.existsSync(file)).toBe(false);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json');
    expect(s.load('a')).toBeUndefined();
    s.save(token('a', 'z', 1));
    expect(s.load('a')?.accessToken).toBe('z');
  });

  it('FileTokenStore names a client only by a fingerprint: the client id, a secret, is not in the file', () => {
    const file = path.join(tmp, 'cache', 'toss-token.json');
    const id = 'made-up-client-id-0123456789';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // an entry as an earlier version wrote it, under the id itself
    fs.writeFileSync(file, JSON.stringify({ [id]: token(id, 'old', 1) }));
    const s = new FileTokenStore(file);
    expect(s.load(id)).toBeUndefined(); // not read: a new token is issued
    s.save(token(id, 'new', 2));
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain(id);
    expect(Object.keys(JSON.parse(text))).toEqual([expect.stringMatching(/^sha256:[0-9a-f]{32}$/)]);
    expect(s.load(id)).toEqual(token(id, 'new', 2));
  });
});

describe('TossTokenManager', () => {
  const base = { clientId: 'cid', clientSecret: 'sec', baseUrl: 'https://example.test' };

  it('issues once, then serves from memory and from the store across instances', async () => {
    const issue = fakeIssuer();
    const store = new MemoryTokenStore();
    const m1 = new TossTokenManager({ ...base, store, issue });
    expect(await m1.getToken()).toBe('at1');
    expect(await m1.getToken()).toBe('at1');
    const m2 = new TossTokenManager({ ...base, store, issue });
    expect(await m2.getToken()).toBe('at1');
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith({ baseUrl: base.baseUrl, clientId: 'cid', clientSecret: 'sec', timeoutMs: undefined });
    expect(store.load('cid')).toMatchObject({ accessToken: 'at1', tokenType: 'Bearer' });
  });

  it('re-issues within the refresh margin and ignores another client’s token', async () => {
    const issue = fakeIssuer();
    const store = new MemoryTokenStore();
    let now = 1_000_000;
    store.save(token('cid', 'old', now + 30_000)); // expires in 30s < 60s margin
    const m = new TossTokenManager({ ...base, store, issue, now: () => now });
    expect(await m.getToken()).toBe('at1');
    expect(store.load('cid')?.expiresAt).toBe(now + 86400_000);
    now += 86400_000 - 59_000;
    expect(await m.getToken()).toBe('at2');
    expect(new TossTokenManager({ ...base, clientId: 'other', store, issue }).isFresh(store.load('cid'))).toBe(false);
  });

  it('coalesces concurrent cold-cache issuance (a second issue would revoke the first)', async () => {
    const issue = fakeIssuer();
    const a = new TossTokenManager({ ...base, baseUrl: 'https://coalesce.test', issue });
    const b = new TossTokenManager({ ...base, baseUrl: 'https://coalesce.test', issue });
    const tokens = await Promise.all([a.getToken(), b.getToken(), a.getToken()]);
    expect(tokens).toEqual(['at1', 'at1', 'at1']);
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it('refresh(rejected) reuses a newer token from the store instead of re-issuing', async () => {
    const issue = fakeIssuer();
    const store = new MemoryTokenStore();
    const m = new TossTokenManager({ ...base, store, issue });
    expect(await m.getToken()).toBe('at1');
    store.save(token('cid', 'from-other-process', Date.now() + HOUR));
    expect(await m.refresh('at1')).toBe('from-other-process');
    expect(issue).toHaveBeenCalledTimes(1);
    expect(await m.refresh('from-other-process')).toBe('at2');
    expect(issue).toHaveBeenCalledTimes(2);
    expect(store.load('cid')?.accessToken).toBe('at2');
  });

  it('missing credentials → ExchangeError missing-credentials (no request)', async () => {
    const issue = fakeIssuer();
    await expect(new TossTokenManager({ baseUrl: 'x', issue }).getToken()).rejects.toMatchObject({ code: 'missing-credentials' });
    expect(issue).not.toHaveBeenCalled();
  });
});

describe('issueToken (POST /oauth2/token)', () => {
  it('sends a form-encoded client_credentials grant without Authorization', async () => {
    const calls = mockFetch(() => ({ body: { access_token: 'jwt', token_type: 'Bearer', expires_in: 86400 } }));
    const res = await issueToken({ baseUrl: 'https://openapi.tossinvest.com', clientId: 'tsck_live_x', clientSecret: 's&cret' });
    expect(res.access_token).toBe('jwt');
    expect(calls[0].url).toBe('https://openapi.tossinvest.com/oauth2/token');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[0].body).toBe('grant_type=client_credentials&client_id=tsck_live_x&client_secret=s%26cret');
  });

  it('maps OAuth2 errors and the 429 envelope', async () => {
    mockFetch(() => ({ status: 401, body: { error: 'invalid_client', error_description: 'Client authentication failed.' } }));
    const e1 = await issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b' }).catch((e) => e);
    expect(e1).toBeInstanceOf(TossApiError);
    expect(e1).toMatchObject({ code: 'invalid_client', status: 401 });
    expect(e1.message).toContain('Client authentication failed.');
    vi.unstubAllGlobals();
    mockFetch(() => ({ status: 403, body: { error: 'access_denied', error_description: 'IP address not allowed' } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b' })).rejects.toMatchObject({ code: 'access_denied', status: 403 });
    vi.unstubAllGlobals();
    mockFetch(() => ({ status: 429, body: { error: { requestId: 'r', code: 'rate-limit-exceeded', message: '요청 한도를 초과했습니다.' } } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b', maxRetries: 0 })).rejects.toMatchObject({
      code: 'rate-limit-exceeded',
      requestId: 'r',
    });
  });

  it('OAuth2 errors take the requestId from the X-Request-Id header (the body has none)', async () => {
    mockFetch(() => ({ status: 400, body: { error: 'invalid_request', error_description: 'OAuth 2.0 Parameter: client_secret' }, headers: { 'X-Request-Id': '5W8u1m' } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: '' })).rejects.toMatchObject({
      code: 'invalid_request',
      status: 400,
      requestId: '5W8u1m',
      message: '[toss] invalid_request OAuth 2.0 Parameter: client_secret (HTTP 400, requestId 5W8u1m)',
    });
  });

  it('a 429 is retried after Retry-After (no token was issued); other errors are not retried', async () => {
    vi.useFakeTimers();
    try {
      const calls = mockFetch((_c, i) =>
        i === 0
          ? { status: 429, body: { error: { requestId: 'r', code: 'rate-limit-exceeded', message: '' } }, headers: { 'Retry-After': '2' } }
          : { body: { access_token: 'jwt', token_type: 'Bearer', expires_in: 86400 } },
      );
      let done = false;
      const p = issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b', retryDelayMs: 10 }).then((r) => ((done = true), r));
      await vi.advanceTimersByTimeAsync(1_900);
      expect(done).toBe(false); // still honouring Retry-After: 2 (backoff alone would be 10ms)
      await vi.advanceTimersByTimeAsync(200);
      await expect(p).resolves.toMatchObject({ access_token: 'jwt' });
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
    vi.unstubAllGlobals();
    const calls = mockFetch(() => ({ status: 401, body: { error: 'invalid_client' } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b', retryDelayMs: 1 })).rejects.toMatchObject({ code: 'invalid_client' });
    expect(calls).toHaveLength(1);
  });

  it('a Retry-After beyond maxRetryWaitMs is thrown at once with retryAfter set', async () => {
    const calls = mockFetch(() => ({ status: 429, body: { error: { code: 'edge-rate-limit-exceeded', message: '' } }, headers: { 'Retry-After': '120' } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b', retryDelayMs: 1 })).rejects.toMatchObject({
      code: 'edge-rate-limit-exceeded',
      retryAfter: 120,
    });
    expect(calls).toHaveLength(1);
  });

  it('rejects a 2xx without access_token', async () => {
    mockFetch(() => ({ body: { token_type: 'Bearer' } }));
    await expect(issueToken({ baseUrl: 'https://x.test', clientId: 'a', clientSecret: 'b' })).rejects.toMatchObject({ code: 'token-request-failed' });
  });
});

describe('TossClient + file token cache (end to end, mocked HTTP)', () => {
  it('issues, caches to the file, and after token-revoked re-issues once and retries', async () => {
    const file = path.join(tmp, 'toss-token.json');
    let issued = 0;
    const calls = mockFetch((call) => {
      if (call.url.endsWith('/oauth2/token')) return { body: { access_token: `T${++issued}`, token_type: 'Bearer', expires_in: 86400 } };
      if (call.headers.Authorization === 'Bearer T1') return { status: 401, body: { error: { requestId: 'r', code: 'token-revoked', message: '' } } };
      return ok([{ symbol: '005930', lastPrice: '1', currency: 'KRW', timestamp: null }]);
    });
    const make = () =>
      new TossClient({ clientId: 'cid-e2e', clientSecret: 'sec' }, { baseUrl: 'https://e2e.test', tokenStore: new FileTokenStore(file), rateLimit: false });
    await make().getPrices(['005930']);
    expect(calls.map((c) => c.url.replace('https://e2e.test', ''))).toEqual([
      '/oauth2/token',
      '/api/v1/prices?symbols=005930',
      '/oauth2/token',
      '/api/v1/prices?symbols=005930',
    ]);
    expect(new FileTokenStore(file).load('cid-e2e')?.accessToken).toBe('T2');
    // a second process reuses the cached token: no new issuance
    await make().getPrices(['005930']);
    expect(calls.filter((c) => c.url.endsWith('/oauth2/token'))).toHaveLength(2);
  });
});
