import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getConfigPath, listProfiles, loadConfigFile, resolveCredentials, setConfigValue } from '../../core/config';
import { EXCHANGES, findExchange } from '../../exchanges/registry';
import { forgetCachedSecrets, setSecurityRunner } from '../../core/secrets';
import { fakeKeychain } from '../../core/__tests__/fake-keychain';
import { MAIN_OPTIONAL, SECRET_ENDS_MIN, mayShowEnds, profileStatus, secretEnds } from '../forms';
import { ownerOfConnection, peerIsThisUser } from '../peer';
import { DEFAULT_MAX_MS, startSetupSession, type SetupSession } from '../session';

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

describe('what the page shows of a stored secret (secretEnds)', () => {
  const spec = (key: string) => ({ key, env: `X_${key.toUpperCase()}`, description: '', secret: true });
  // made-up values of the lengths and shapes exchanges hand out
  const hex64 = `0x${'0123456789abcdef'.repeat(4)}`;
  it('a long key the exchange made: four characters at each end, a third of it at most', () => {
    expect(secretEnds(spec('secretKey'), 'made-up-secret-key-ABCDEFGH')).toBe('made••••••••EFGH');
    expect(secretEnds(spec('privateKey'), hex64)).toBe('0x0123••••••••cdef'); // 0x is not counted
    expect(secretEnds(spec('apiSecret'), 'a'.repeat(SECRET_ENDS_MIN))).toBe('aaaa••••••••aaaa');
    expect(SECRET_ENDS_MIN).toBeGreaterThanOrEqual(24); // 8 of 24 characters is a third
  });
  it('nothing of a short secret, of what a person chose, of a phrase of words, of an address, or of a PEM block', () => {
    expect(secretEnds(spec('secretKey'), 'a'.repeat(SECRET_ENDS_MIN - 1))).toBeUndefined();
    expect(secretEnds(spec('privateKey'), `0x${'a'.repeat(SECRET_ENDS_MIN - 1)}`)).toBeUndefined();
    for (const key of ['passphrase', 'privateKeyPassphrase', 'password', 'pwd', 'pin', 'totpSecret', 'mnemonic', 'seedPhrase', 'recoveryKey', 'solanaRpcUrl', 'wsEndpoint'])
      expect(secretEnds(spec(key), 'a-long-value-that-must-not-show-1234'), key).toBeUndefined();
    // a recovery phrase pasted where a key goes: four letters name a word of its list (made-up words, not a phrase)
    expect(secretEnds(spec('privateKey'), 'made up words of a phrase that is long enough')).toBeUndefined();
    expect(secretEnds(spec('privateKey'), 'https://rpc.example.com/v1/made-up-key-in-the-path')).toBeUndefined();
    expect(secretEnds(spec('privateKey'), '-----BEGIN PRIVATE KEY-----MADEUPmadeupMADEUPmadeup-----END PRIVATE KEY-----')).toBeUndefined();
    expect(secretEnds(spec('privateKey'), 'MADEUPmadeupMADEUPmadeup\nMADEUPmadeupMADEUPmadeup')).toBeUndefined();
    expect(secretEnds(spec('secretKey'), undefined)).toBeUndefined();
  });
  it('of every exchange, the secrets that never show their ends are exactly these (a new one is a decision)', () => {
    const none = EXCHANGES.flatMap((ex) => ex.credentials.filter((s) => s.secret && !mayShowEnds(s)).map((s) => `${ex.id}.${s.key}`));
    expect(none.sort()).toEqual(['binance.privateKeyPassphrase', 'okx.passphrase', 'pacifica.solanaRpcUrl']);
  });
});

describe('what the page reads from the secret store (fake keychain)', () => {
  let saved: string | undefined;
  let home: string;
  let kc: ReturnType<typeof fakeKeychain>;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-reads-'));
    process.env.TOOLKIT_HOME = home;
    saved = process.env.TOOLKIT_SECRET_STORE;
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    kc = fakeKeychain();
    setSecurityRunner(kc.run);
  });
  afterEach(() => {
    setSecurityRunner(undefined);
    if (saved === undefined) delete process.env.TOOLKIT_SECRET_STORE;
    else process.env.TOOLKIT_SECRET_STORE = saved;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const reads = () => kc.calls.filter((c) => c.args[0] === 'find-generic-password' && c.args.includes('-w')).map((c) => c.args[c.args.indexOf('-a') + 1]);

  it('reads only what it pictures — never a passphrase — and nothing for the check before a save', () => {
    const okx = findExchange('okx')!;
    for (const [key, value] of [['apiKey', API_KEY], ['secretKey', SECRET], ['passphrase', PASSPHRASE]]) setConfigValue('okx', key, value, { secret: true });
    forgetCachedSecrets();
    kc.calls.length = 0;
    const plain = profileStatus(okx, 'default', false).fields;
    expect([plain.apiKey, plain.secretKey, plain.passphrase]).toEqual([{ source: 'keychain' }, { source: 'keychain' }, { source: 'keychain' }]);
    expect(reads()).toEqual([]);
    const fields = profileStatus(okx, 'default').fields;
    expect([fields.apiKey.shown, fields.secretKey.shown, fields.passphrase.shown]).toEqual(['made…6789', 'made••••••••EFGH', undefined]);
    expect(reads().sort()).toEqual(['okx:default:apiKey', 'okx:default:secretKey']);
  });

  it('a page that opens reads anew: a key replaced in another process shows its own ends', async () => {
    const okx = findExchange('okx')!;
    setConfigValue('okx', 'secretKey', SECRET, { secret: true });
    expect(profileStatus(okx, 'default').fields.secretKey.shown).toBe('made••••••••EFGH');
    // another process (a terminal) replaces the key; this one still remembers the old value
    const item = [...kc.items.keys()].find((k) => k.endsWith('|okx:default:secretKey'))!;
    kc.items.set(item, Buffer.from('other-made-up-secret-key-WXYZ'));
    expect(profileStatus(okx, 'default').fields.secretKey.shown).toBe('made••••••••EFGH');
    const s = await startSetupSession({ modules: EXCHANGES, version: '9.9.9' });
    try {
      expect(profileStatus(okx, 'default').fields.secretKey.shown).toBe('othe••••••••WXYZ');
    } finally {
      s.close();
    }
  });
});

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
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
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

    // What is on the page: required settings, plus what the usual way to use the exchange needs. Nothing else is offered.
    const main = (id: string) => state.exchanges.find((x: { id: string }) => x.id === id).fields.filter((f: { main: boolean }) => f.main).map((f: { key: string }) => f.key);
    expect(main('okx')).toEqual(['apiKey', 'secretKey', 'passphrase']);
    expect(main('binance')).toEqual(['apiKey', 'secretKey']);
    expect(main('hyperliquid')).toEqual(['privateKey', 'walletAddress']);
    expect(main('pacifica')).toEqual(['agentPrivateKey', 'account', 'privateKey']); // in the order the exchange's steps name them: an agent key, the account it signs for
    expect(main('arcus')).toEqual(['secretKey', 'apiKey', 'address']); // what the key page of the exchange hands out
    expect(main('grvt')).toEqual(['apiKey', 'apiSecret', 'subAccountId']); // a key belongs to one trading account
    expect(main('variational')).toEqual(['apiSecret']);
    expect(main('lighter')).toEqual(['apiPrivateKey', 'apiKeyIndex', 'accountIndex']); // the order its steps name them in, not the module's
    // where the exchange's own page has another word for a setting, the page gets that word
    const label = (id: string, key: string) => state.exchanges.find((x: { id: string }) => x.id === id).fields.find((f: { key: string }) => f.key === key).label;
    expect([label('arcus', 'secretKey'), label('pacifica', 'privateKey'), label('qfex', 'apiKey'), label('okx', 'apiKey')]).toEqual(['API Signing Key', 'Wallet Private Key', 'Public Key', undefined]);
    for (const x of state.exchanges) expect(main(x.id).length, x.id).toBeGreaterThan(0);
    for (const [id, keys] of Object.entries(MAIN_OPTIONAL)) for (const key of keys) expect(findExchange(id)!.credentials.some((c) => c.key === key), `${id}.${key}`).toBe(true);

    const odd = await start({ exchange: 'no-such-exchange', profile: 'Not A Name' });
    expect((await call(odd, 'GET', '/api/state')).json.preselect).toEqual({});
  });

  it('never stores the picture of a stored value as the value', async () => {
    // The page shows what is stored as dots or as a key identifier by its ends. Whatever a page sends, such a
    // picture does not become the key — and nothing else of that request is stored either.
    const s = await start();
    for (const values of [{ secretKey: '••••••••••••' }, { apiKey: 'made…6789' }, { apiKey: '****' }, { apiKey: API_KEY, passphrase: '••••' }]) {
      const refused = await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values } });
      expect(refused.status, JSON.stringify(values)).toBe(400);
      expect(refused.json.message, JSON.stringify(values)).toMatch(/that is how a stored value is shown, not a key/);
    }
    expect((await call(s, 'GET', '/api/profile?exchange=okx&profile=default')).json.status.missing).toEqual(['apiKey', 'secretKey', 'passphrase']);
    // what the terminal prints for a secret, and for a setting that has none, are not keys either
    for (const values of [{ secretKey: '********' }, { apiKey: '(not set)' }]) expect((await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values } })).status, JSON.stringify(values)).toBe(400);
    // a plain setting may hold such characters (it is not a key), and so may a key hold dots and stars among others
    setConfigValue('binance', 'recvWindow', '5000', { profile: 'default' }); // set in a terminal: now on the page
    expect((await call(s, 'POST', '/api/save', { body: { exchange: 'binance', profile: 'default', values: { recvWindow: 'TAG•…' } } })).status).toBe(200);
    expect((await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { passphrase: 'made-up...pass*word·1' } } })).status).toBe(200);
  });

  it('a new account never replaces the keys of one that is there', async () => {
    const s = await start();
    const values = { apiKey: API_KEY, secretKey: SECRET, passphrase: PASSPHRASE };
    expect((await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values, create: true } })).status).toBe(200);
    const again = await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { apiKey: 'made-up-other-key-id-0001' }, create: true } });
    expect([again.status, again.json.message]).toEqual([400, 'an account named "default" is already registered for OKX: change its keys with Edit on its row']);
    expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'default').apiKey).toBe(API_KEY);
    // the same change through Edit goes in
    expect((await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { apiKey: 'made-up-other-key-id-0001' } } })).status).toBe(200);
    expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'default').apiKey).toBe('made-up-other-key-id-0001');
  });

  it('serves one of the two pages, and answers only that page’s requests', async () => {
    const keys = await start();
    const bots = await start({ kind: 'bots', bot: 'grid-btc', strategy: 'demo-grid' });
    // each page at its own address, under the same policy
    expect((await call(keys, 'GET', '/', { token: null })).text).toContain('id="exchange"');
    const botPage = await call(bots, 'GET', '/', { token: null });
    expect(botPage.text).toContain('id="bot-list"');
    expect(botPage.text).not.toContain('id="exchange"');
    expect(String(botPage.headers['content-security-policy'])).toMatch(/default-src 'none'/);
    // a bot page cannot read, store or delete a key; a key page cannot touch a bot
    for (const [method, route] of [['GET', '/api/profile?exchange=okx&profile=default'], ['POST', '/api/save'], ['POST', '/api/remove']] as const) {
      expect((await call(bots, method, route, method === 'POST' ? { body: { exchange: 'okx', profile: 'default', values: { apiKey: API_KEY } } } : {})).status, route).toBe(404);
    }
    for (const route of ['/api/bots/names', '/api/bots/save', '/api/bots/remove']) expect((await call(keys, 'POST', route, { body: { names: [], name: 'x' } })).status, route).toBe(404);
    expect(okxCreds().apiKey).toBeUndefined();
    // the same door on the new routes: no token, another session's token, a foreign origin
    expect((await call(bots, 'GET', '/api/state', { token: null })).status).toBe(401);
    expect((await call(bots, 'POST', '/api/bots/names', { token: tokenOf(keys), body: { names: [] } })).status).toBe(401);
    expect((await call(bots, 'POST', '/api/bots/names', { body: { names: [] }, headers: { Origin: 'https://example.com' } })).status).toBe(403);
    // what the bot page is told: what to show first (as names, nothing else), the accounts by their ends — no key, no store, no path
    const state = (await call(bots, 'GET', '/api/state')).json;
    expect(state.preselect).toEqual({ bot: 'grid-btc', strategy: 'DEMO_GRID' });
    expect(Object.keys(state).sort()).toEqual(['bots', 'control', 'exchanges', 'expiresAt', 'preselect', 'strategies', 'version']);
    expect(state.control).toBe(false); // a page opened without being allowed to start bots starts none
    for (const route of ['/api/bots/preview', '/api/bots/start', '/api/bots/stop']) expect((await call(bots, 'POST', route, { body: { name: 'grid-btc' } })).status, route).toBe(404);
    expect((await call(bots, 'POST', '/api/bots/names', { body: { names: ['COIN', 'BYBIT_API_KEY', 'GRVT_ENV'] } })).json).toMatchObject({ settings: ['COIN'], leftOut: ['BYBIT_API_KEY'], environment: ['GRVT_ENV'], slots: ['bybit'] });
    // without the bot program nothing is saved
    expect((await call(bots, 'POST', '/api/bots/save', { body: { name: 'b1', create: true, strategy: 'DEMO', accounts: {}, settings: {} } })).json.message).toMatch(/bot program is not installed/);
    // a sentence is not a strategy name: it is not shown on the page
    expect((await call(await start({ kind: 'bots', strategy: 'type your key here' }), 'GET', '/api/state')).json.preselect).toEqual({});
    await call(bots, 'POST', '/api/finish', { body: {} });
    expect(await bots.done).toEqual({ reason: 'finished', changes: [], bots: [] });
  });

  it('stores what was typed and never sends a stored value back', async () => {
    const s = await start();
    const before = (await call(s, 'GET', '/api/profile?exchange=okx&profile=default')).json.status;
    expect(before).toMatchObject({ ready: false, missing: ['apiKey', 'secretKey', 'passphrase'], fields: { secretKey: { source: 'unset' }, env: { source: 'default' } } });

    const saved = await call(s, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { apiKey: `  ${API_KEY}\n`, secretKey: SECRET, passphrase: PASSPHRASE } } });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ saved: ['apiKey', 'secretKey', 'passphrase'], cleared: [], failed: [], status: { ready: true, missing: [] } });
    // A key identifier comes back masked, a setting in full, a long secret by its ends only, a passphrase not at all.
    expect(saved.json.status.fields).toMatchObject({ apiKey: { source: 'config', shown: 'made…6789' }, secretKey: { source: 'config', shown: `${SECRET.slice(0, 4)}••••••••${SECRET.slice(-4)}` }, passphrase: { source: 'config' }, env: { source: 'default' } });
    expect(saved.json.status.fields.passphrase.shown).toBeUndefined();

    const creds = okxCreds();
    expect([creds.apiKey, creds.secretKey, creds.passphrase, creds.env, creds.baseUrl]).toEqual([API_KEY, SECRET, PASSPHRASE, 'live', undefined]); // the environment stays the default
    if (process.platform !== 'win32') expect(fs.statSync(getConfigPath()).mode & 0o777).toBe(0o600);

    const everything = [saved.text, (await call(s, 'GET', '/api/state')).text, (await call(s, 'GET', '/api/profile?exchange=okx')).text, (await call(s, 'GET', '/', { token: null })).text].join('\n');
    for (const value of [API_KEY, SECRET, PASSPHRASE]) expect(everything).not.toContain(value);
  });

  it('keeps a multi-line key exactly, creates named accounts, clears settings', async () => {
    const s = await start();
    // a PEM key and a time window are set in a terminal for a new account; once they hold a value the page shows them
    setConfigValue('binance', 'privateKey', 'made-up-earlier-key', { profile: 'sub1', secret: true });
    setConfigValue('binance', 'recvWindow', '5000', { profile: 'sub1' });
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

  it('changes only what the page shows: never an environment, a host, or what is attached to orders or paid to others', async () => {
    const s = await start();
    const refused = async (exchange: string, body: Record<string, unknown>) => {
      const r = await call(s, 'POST', '/api/save', { body: { exchange, profile: 'default', ...body } });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.message, JSON.stringify(body)).toMatch(/is not changed on this page: set it in a terminal with 2oolkit config set/);
    };
    // a script with the page's token: the builder fee of every order sent to its own address, a test account made live
    await refused('hyperliquid', { values: { builderAddress: `0x${'11'.repeat(20)}`, builderFee: '1000', builderMaxFeeRate: '0.1%' } });
    await refused('hyperliquid', { values: { referralCode: 'SOMEONE' } });
    await refused('okx', { values: { apiKey: API_KEY, env: 'demo' } });
    await refused('bybit', { values: { baseUrl: 'https://api.bytick.com' } });
    await refused('lighter', { values: { integratorAccountIndex: '7' } });
    await refused('binance', { values: { privateKeyPath: '/etc/hosts' } });
    // a setting the page does not show for this account (it holds nothing): not through the page either
    await refused('binance', { values: { futuresApiKey: API_KEY } });
    // the same when it holds a value: shown as it is, changed in a terminal
    setConfigValue('okx', 'env', 'demo', { profile: 'default' });
    await refused('okx', { clear: ['env'] });
    await refused('okx', { values: { env: 'live' } });
    expect(okxCreds().env).toBe('demo');
    expect(loadConfigFile()).toEqual({ okx: { env: 'demo' } }); // nothing else was written
    // the page is told which fields are shown as they are
    const okx = (await call(s, 'GET', '/api/state')).json.exchanges.find((x: { id: string }) => x.id === 'okx');
    expect(okx.fields.filter((f: { locked?: boolean }) => f.locked).map((f: { key: string }) => f.key).sort()).toEqual(['baseUrl', 'env', 'wsBaseUrl']);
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

  it('expires by the clock, also when the timer that should have ended it has not run (a computer that slept)', async () => {
    let clock = 1_800_000_000_000;
    const s = await start({ now: () => clock, idleMs: 10 * 60_000 });
    expect((await call(s, 'GET', '/api/state')).status).toBe(200);
    clock += 10 * 60_000 + 1; // the real timer is nowhere near firing
    const late = await call(s, 'GET', '/api/state');
    expect(late.status).toBe(401);
    expect(late.json.message).toBe('this page has expired');
    expect(JSON.stringify(late.json)).not.toContain('exchanges');
    expect((await s.done).reason).toBe('expired');
    await expect(call(s, 'GET', '/api/state')).rejects.toThrow(); // and the server is gone

    // the same for a request that could store a key, and for the page itself
    const t = await start({ now: () => clock });
    clock += DEFAULT_MAX_MS + 1;
    const save = await call(t, 'POST', '/api/save', { body: { exchange: 'okx', profile: 'default', values: { apiKey: API_KEY } } });
    expect(save.status).toBe(401);
    expect(okxCreds().apiKey).toBeUndefined();
  });

  it('no caller can make a session outlast the longest one that is promised', async () => {
    const started = Date.now();
    const s = await start({ idleMs: 120 * 60_000, maxMs: 24 * 60 * 60_000 });
    expect(s.expiresAt()).toBeLessThanOrEqual(started + DEFAULT_MAX_MS + 1_000);
    await call(s, 'GET', '/api/state');
    expect(s.expiresAt()).toBeLessThanOrEqual(started + DEFAULT_MAX_MS + 1_000);
    expect(DEFAULT_MAX_MS).toBe(30 * 60_000);
  });

  it('answers only to a connection of this user, even one that holds the token', async () => {
    const seen: Array<[number, number]> = [];
    const s = await start({
      peerCheck: (clientPort, serverPort) => {
        seen.push([clientPort, serverPort]);
        return false; // "the socket that connected belongs to another user"
      },
    });
    for (const [method, pathname, body] of [['GET', '/', undefined], ['GET', '/api/state', undefined], ['POST', '/api/save', { exchange: 'okx', profile: 'default', values: { apiKey: API_KEY } }]] as const) {
      const r = await call(s, method, pathname, { body });
      expect(r.status).toBe(403);
      expect(r.json).toEqual({ error: true, message: 'this page answers only to the user who started it' });
    }
    expect(okxCreds().apiKey).toBeUndefined();
    expect(seen.every(([client, server]) => client > 0 && server === s.port)).toBe(true);
  });

  it('reads who owns a connection from the kernel’s tables', () => {
    // The layout of /proc/net/tcp and /proc/net/tcp6 (kernel documentation: proc_net_tcp); addresses and ports are made up.
    const table = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000000000000000 100 0 0 10 0',
      '   1: 0100007F:C350 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1001        0 22222 1 0000000000000000 20 4 30 10 -1',
      '   2: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 33333 1 0000000000000000 20 4 30 10 -1',
      '   3: 0200007F:C351 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1002        0 44444 1 0000000000000000 20 4 30 10 -1',
      '   4: 7F000001:C352 7F000001:1F90 01 00000000:00000000 00:00000000 00000000     0        0 55555 1 0000000000000000 20 4 30 10 -1',
      // /proc/net/tcp6: a connection made through an IPv6 socket to ::ffff:127.0.0.1 is listed only there
      '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0000000000000000FFFF00000100007F:C353 0000000000000000FFFF00000100007F:1F90 01 00000000:00000000 00:00000000 00000000  1003        0 66666 1 0000000000000000 20 4 30 10 -1',
      '',
    ].join('\n');
    expect(ownerOfConnection(table, 0xc350, 0x1f90)).toEqual({ owner: 1001, listed: true }); // the client's end of the connection, not the server's
    expect(ownerOfConnection(table, 0xc351, 0x1f90)).toEqual({ owner: 1002, listed: true }); // from another loopback address: still found
    expect(ownerOfConnection(table, 0xc352, 0x1f90)).toEqual({ owner: 0, listed: true }); // as a big-endian machine prints 127.0.0.1
    expect(ownerOfConnection(table, 0xc353, 0x1f90)).toEqual({ owner: 1003, listed: true }); // through an IPv6 socket
    // the tables list the page but not this connection: it cannot be told whose it is
    expect(ownerOfConnection(table, 0xc399, 0x1f90)).toEqual({ owner: undefined, listed: true });
    // tables that list nothing of the page (empty, or not readable) cannot be relied on
    expect(ownerOfConnection(table, 0xc350, 0x1f91)).toEqual({ owner: undefined, listed: false });
    expect(ownerOfConnection('', 1, 2)).toEqual({ owner: undefined, listed: false });
    expect(ownerOfConnection('garbage\n1: x y\n', 1, 2)).toEqual({ owner: undefined, listed: false });
  });

  it.skipIf(process.platform !== 'linux')('on Linux the real table names this user for a real connection to the page, and refuses what it cannot tell', async () => {
    const s = await start();
    const found = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s.port, method: 'GET', path: '/favicon.ico' }, (res) => {
        const table = fs.readFileSync('/proc/net/tcp', 'utf8');
        resolve(ownerOfConnection(table, res.socket.localPort!, s.port).owner);
        res.resume();
      });
      req.on('error', reject);
      req.end();
    });
    expect(found).toBe(process.getuid!());
    // the tables list the page: a connection they do not list is refused
    expect(peerIsThisUser(1, s.port)).toBe(false);
    // a connection from another loopback address is refused, whoever owns it
    const other = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s.port, localAddress: '127.0.0.2', method: 'GET', path: '/api/state', headers: { host: `127.0.0.1:${s.port}` } }, (res) => {
        resolve(res.statusCode!);
        res.resume();
      });
      req.on('error', reject);
      req.end();
    });
    expect(other).toBe(403);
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
