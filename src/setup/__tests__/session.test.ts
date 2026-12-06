import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getConfigPath, listProfiles, loadConfigFile, resolveCredentials } from '../../core/config';
import { EXCHANGES, findExchange } from '../../exchanges/registry';
import { MAIN_OPTIONAL } from '../forms';
import { startSetupSession, type SetupSession } from '../session';

/**
 * The registration session over real HTTP on 127.0.0.1, with the file store in a temp home.
 * Every key below is made up for these tests (no exchange ever issued it).
 */
const API_KEY = 'made-up-api-key-0123456789';
const SECRET = 'made-up-secret-key-ABCDEFGH';
const PASSPHRASE = 'made-up-passphrase-42';
const PEM = '-----BEGIN PRIVATE KEY-----\nMADEUPmadeupMADEUPmadeup0123\nmadeupMADEUPmadeupMADEUP4567\n-----END PRIVATE KEY-----';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const tokenOf = (s: SetupSession) => new URL(s.url).hash.slice(1);

function call(s: SetupSession, method: string, pathname: string, o: { token?: string | null; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  const token = o.token === undefined ? tokenOf(s) : o.token;
  const payload = o.rawBody ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: s.port,
        method,
        path: pathname,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}), ...o.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const okxCreds = (profile = 'default') => resolveCredentials('okx', findExchange('okx')!.credentials, profile);

describe('key registration session', () => {
  let home: string;
  const open: SetupSession[] = [];
  const start = async (over: Partial<Parameters<typeof startSetupSession>[0]> = {}) => {
    const s = await startSetupSession({ modules: EXCHANGES, version: '9.9.9', ...over });
    open.push(s);
    return s;
  };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-session-'));
    process.env.TOOLKIT_HOME = home;
  });
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('serves the page without the token, under a policy that runs only its own script', async () => {
    const s = await start();
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]{43}$/);
    const page = await call(s, 'GET', '/', { token: null });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.text).not.toContain(tokenOf(s));
    const nonce = /script-src 'nonce-([^']+)'/.exec(String(page.headers['content-security-policy']))![1];
    expect(page.text).toContain(`<script nonce="${nonce}">`);
    expect(page.headers['content-security-policy']).toMatch(/default-src 'none'.*connect-src 'self'.*frame-ancestors 'none'/);
    expect(page.headers).toMatchObject({ 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
    // A second load gets a different nonce.
    expect((await call(s, 'GET', '/', { token: null })).headers['content-security-policy']).not.toContain(nonce);
    expect((await call(s, 'GET', '/nope', { token: null })).status).toBe(404);
    expect((await call(s, 'POST', '/', { token: null })).status).toBe(405);
  });

  it('answers the API only to the token holder, from its own origin and host name', async () => {
    const s = await start();
    let loaded = false;
    void s.loaded.then(() => (loaded = true));
    expect((await call(s, 'GET', '/api/state', { token: null })).status).toBe(401);
    await call(s, 'GET', '/', { token: null });
    expect(loaded).toBe(false); // fetching the page or guessing a token is not "loaded"; the page's own first call is
    expect((await call(s, 'GET', '/api/state', { token: 'x'.repeat(43) })).status).toBe(401);
    expect((await call(s, 'GET', '/api/state', { headers: { Authorization: `Basic ${tokenOf(s)}` }, token: null })).status).toBe(401);
    expect((await call(s, 'GET', '/api/state')).status).toBe(200);
    await Promise.resolve();
    expect(loaded).toBe(true);
    // Right token, wrong place: a rebinding host name, another origin, a cross-site fetch.
    expect((await call(s, 'GET', '/api/state', { headers: { Host: `evil.example:${s.port}` } })).status).toBe(403);
    expect((await call(s, 'GET', '/', { token: null, headers: { Host: `localhost:${s.port}` } })).status).toBe(403);
    expect((await call(s, 'GET', '/api/state', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call(s, 'GET', '/api/state', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await call(s, 'GET', '/api/state', { headers: { Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200);
    expect((await call(s, 'GET', '/api/unknown')).status).toBe(404);
  });

  it('describes every exchange and what each field is, and validates what to show first', async () => {
    const s = await start({ exchange: 'okx', profile: 'corp' });
    const state = (await call(s, 'GET', '/api/state')).json;
    expect(state).toMatchObject({ version: '9.9.9', store: { backend: 'file', path: getConfigPath() }, preselect: { exchange: 'okx', profile: 'corp' } });
    expect(state.exchanges).toHaveLength(16);
    const okx = state.exchanges.find((x: { id: string }) => x.id === 'okx');
    expect(okx.profiles).toEqual([{ name: 'default', stored: false }]);
    expect(okx.fields.slice(0, 4).map((f: { key: string; kind: string; required: boolean }) => `${f.key}:${f.kind}:${f.required}`)).toEqual(['apiKey:id:true', 'secretKey:secret:true', 'passphrase:secret:true', 'env:setting:false']);
    expect(state.expiresAt).toBeGreaterThan(Date.now());

    // What is shown up front: required settings, plus the key a "one of two" exchange is normally used with.
    const main = (id: string) => state.exchanges.find((x: { id: string }) => x.id === id).fields.filter((f: { main: boolean }) => f.main).map((f: { key: string }) => f.key);
    expect(main('okx')).toEqual(['apiKey', 'secretKey', 'passphrase']);
    expect(main('binance')).toEqual(['apiKey', 'secretKey']);
    expect(main('hyperliquid')).toEqual(['privateKey', 'walletAddress']);
    expect(main('pacifica')).toEqual(['privateKey', 'agentPrivateKey']);
    expect(main('arcus')).toEqual(['secretKey', 'walletPrivateKey']); // nothing required, not listed: every secret
    expect(main('lighter')).toEqual(['apiPrivateKey', 'accountIndex', 'apiKeyIndex']);
    for (const x of state.exchanges) expect(main(x.id).length, x.id).toBeGreaterThan(0);
    for (const [id, keys] of Object.entries(MAIN_OPTIONAL)) for (const key of keys) expect(findExchange(id)!.credentials.some((c) => c.key === key), `${id}.${key}`).toBe(true);

    const odd = await start({ exchange: 'no-such-exchange', profile: 'Not A Name' });
    expect((await call(odd, 'GET', '/api/state')).json.preselect).toEqual({});
  });

  it('stores what was typed and never sends a stored value back', async () => {
    const s = await start();
    const before = (await call(s, 'GET', '/api/profile?exchange=okx&profile=default')).json.status;
    expect(before).toMatchObject({ ready: false, missing: ['apiKey', 'secretKey', 'passphrase'], fields: { secretKey: { source: 'unset' }, env: { source: 'default' } } });

    const saved = await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { apiKey: `  ${API_KEY}\n`, secretKey: SECRET, passphrase: PASSPHRASE, env: 'demo', baseUrl: '   ' } } });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ saved: ['apiKey', 'secretKey', 'passphrase', 'env'], cleared: [], failed: [], status: { ready: true, missing: [] } });
    // A key identifier comes back masked, a setting in full, a secret not at all.
    expect(saved.json.status.fields).toMatchObject({ apiKey: { source: 'config', shown: 'made…6789' }, secretKey: { source: 'config' }, passphrase: { source: 'config' }, env: { source: 'config', shown: 'demo' } });
    expect(saved.json.status.fields.secretKey.shown).toBeUndefined();

    const creds = okxCreds();
    expect([creds.apiKey, creds.secretKey, creds.passphrase, creds.env, creds.baseUrl]).toEqual([API_KEY, SECRET, PASSPHRASE, 'demo', undefined]);
    if (process.platform !== 'win32') expect(fs.statSync(getConfigPath()).mode & 0o777).toBe(0o600);

    const everything = [saved.text, (await call(s, 'GET', '/api/state')).text, (await call(s, 'GET', '/api/profile?exchange=okx')).text, (await call(s, 'GET', '/', { token: null })).text].join('\n');
    for (const value of [API_KEY, SECRET, PASSPHRASE]) expect(everything).not.toContain(value);
  });

  it('keeps a multi-line key exactly, creates named accounts, clears settings', async () => {
    const s = await start();
    const first = await call(s, 'POST', '/api/save', { body: { exchange: 'binance', profile: 'sub1', values: { apiKey: API_KEY, privateKey: PEM.replace(/\n/g, '\r\n'), recvWindow: '9000' } } });
    expect(first.json).toMatchObject({ saved: ['apiKey', 'privateKey', 'recvWindow'], failed: [] });
    const creds = resolveCredentials('binance', findExchange('binance')!.credentials, 'sub1');
    expect(creds.privateKey).toBe(PEM);
    expect(listProfiles()).toEqual([{ exchange: 'binance', profile: 'sub1' }]);
    expect(first.text).not.toContain('MADEUPmadeup');

    const state = (await call(s, 'GET', '/api/state')).json;
    expect(state.exchanges.find((x: { id: string }) => x.id === 'binance').profiles).toEqual([{ name: 'default', stored: false }, { name: 'sub1', stored: true }]);

    // An empty value leaves a key alone; `clear` removes a stored setting; a key in both is written, not cleared.
    const second = await call(s, 'POST', '/api/save', { body: { exchange: 'binance', profile: 'sub1', values: { privateKey: '', apiKey: 'made-up-api-key-replacement' }, clear: ['recvWindow', 'apiKey'] } });
    expect(second.json).toMatchObject({ saved: ['apiKey'], cleared: ['recvWindow'], failed: [] });
    const after = resolveCredentials('binance', findExchange('binance')!.credentials, 'sub1');
    expect([after.apiKey, after.privateKey, after.recvWindow]).toEqual(['made-up-api-key-replacement', PEM, undefined]);
  });

  it('rejects bad input before writing anything', async () => {
    const s = await start();
    const bad = async (body: unknown, message: RegExp, status = 400) => {
      const r = await call(s, 'POST', '/api/save', { body });
      expect(r.status).toBe(status);
      expect(r.json.message).toMatch(message);
    };
    await bad({ exchange: 'nope', values: {} }, /unknown exchange/);
    await bad({ exchange: 'okx', profile: '../etc', values: {} }, /account name/);
    await bad({ exchange: 'okx', values: { apiKey: API_KEY, notASetting: 'x' } }, /no setting "notASetting"/);
    await bad({ exchange: 'okx', values: { apiKey: 123 } }, /must be text/);
    await bad({ exchange: 'okx', values: [] }, /values must be an object/);
    await bad({ exchange: 'okx', values: {}, clear: 'apiKey' }, /clear must be a list/);
    await bad({ exchange: 'okx', values: { apiKey: 'x'.repeat(20_000) } }, /too long/);
    await bad({ exchange: 'okx', values: { secretKey: '@keychain' } }, /cannot be stored/);
    expect(loadConfigFile()).toEqual({}); // the valid apiKey next to the unknown setting was not written either

    expect((await call(s, 'POST', '/api/save', { rawBody: '{not json' })).status).toBe(400);
    expect((await call(s, 'POST', '/api/save', { rawBody: '[]' })).status).toBe(400);
    expect((await call(s, 'POST', '/api/save', { rawBody: '{}', headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect((await call(s, 'GET', '/api/profile?exchange=nope')).status).toBe(400);
    const huge = await call(s, 'POST', '/api/save', { rawBody: JSON.stringify({ exchange: 'okx', values: { apiKey: 'x'.repeat(300_000) } }) }).catch(() => ({ status: 413 }));
    expect(huge.status).toBe(413);
  });

  it('deletes an account, and Done ends the session with the names of what changed', async () => {
    const s = await start();
    await call(s, 'POST', '/api/save', { body: { exchange: 'okx', values: { apiKey: API_KEY, secretKey: SECRET } } });
    await call(s, 'POST', '/api/save', { body: { exchange: 'okx', values: { passphrase: PASSPHRASE }, clear: [] } });
    await call(s, 'POST', '/api/save', { body: { exchange: 'upbit', profile: 'old', values: { accessKey: API_KEY, secretKey: SECRET } } });
    const removed = await call(s, 'POST', '/api/remove', { body: { exchange: 'upbit', profile: 'old' } });
    expect(removed.json.status).toMatchObject({ ready: false, missing: ['accessKey', 'secretKey'] });
    expect(listProfiles()).toEqual([{ exchange: 'okx', profile: 'default' }]);

    expect((await call(s, 'POST', '/api/finish', { body: {} })).json).toEqual({ finished: true });
    const summary = await s.done;
    expect(summary).toEqual({
      reason: 'finished',
      changes: [
        { exchange: 'okx', profile: 'default', saved: ['apiKey', 'secretKey', 'passphrase'], cleared: [], removed: false },
        { exchange: 'upbit', profile: 'old', saved: ['accessKey', 'secretKey'], cleared: [], removed: true },
      ],
    });
    expect(JSON.stringify(summary)).not.toContain(SECRET);
    await expect(call(s, 'GET', '/api/state')).rejects.toThrow(/ECONNREFUSED|ECONNRESET|socket hang up/);
    expect(okxCreds().secretKey).toBe(SECRET); // what was saved stays
  });

  it('ends by itself: after the idle time, at the hard limit, or when closed', async () => {
    const idle = await start({ idleMs: 60 });
    expect(await idle.done).toEqual({ reason: 'expired', changes: [] });
    await expect(call(idle, 'GET', '/api/state')).rejects.toThrow();

    // Activity extends the idle time but never past the hard limit.
    const capped = await start({ idleMs: 10_000, maxMs: 150 });
    const started = Date.now();
    await call(capped, 'GET', '/api/state');
    expect(capped.expiresAt()).toBeLessThanOrEqual(started + 200);
    expect((await capped.done).reason).toBe('expired');

    const closed = await start();
    closed.close();
    closed.close();
    expect((await closed.done).reason).toBe('closed');
  });

  it('can serve on a chosen port', async () => {
    const probe = await start();
    const port = probe.port;
    probe.close();
    await probe.done;
    const fixed = await start({ port });
    expect(fixed.port).toBe(port);
    expect(fixed.url.startsWith(`http://127.0.0.1:${port}/#`)).toBe(true);
    await expect(start({ port })).rejects.toThrow(/EADDRINUSE/);
  });
});
