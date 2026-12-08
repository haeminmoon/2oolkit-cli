import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getConfigDir, resolveCredentials, setConfigValue } from '../../core/config';
import { forgetCachedSecrets, keychainService } from '../../core/secrets';
import { EXCHANGES, findExchange } from '../../exchanges/registry';
import { startSetupSession, type SetupSession } from '../session';

/**
 * Opt-in: the registration session writing to the real macOS keychain —
 * `LIVE_KEYCHAIN=1 npx vitest run src/setup/__tests__/keychain-live.test.ts`.
 * Made-up values under a throwaway service name (derived from a temp TOOLKIT_HOME, so it cannot collide with a real
 * `2oolkit` item); every item is deleted again.
 */
const enabled = process.platform === 'darwin' && !!process.env.LIVE_KEYCHAIN;

const PEM = '-----BEGIN PRIVATE KEY-----\nMADEUPmadeupMADEUPmadeup0123\nmadeupMADEUPmadeupMADEUP4567\n-----END PRIVATE KEY-----';

describe.skipIf(!enabled)('key registration session on the real macOS keychain (throwaway service, made-up values)', () => {
  const saved = { ...process.env };
  let home: string;
  let service: string;
  let session: SetupSession;
  const leftovers = () => spawnSync('/usr/bin/security', ['find-generic-password', '-s', service], { encoding: 'utf8' }).status;
  const api = async (pathname: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${session.port}${pathname}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${new URL(session.url).hash.slice(1)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return (await res.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-kclive-'));
    process.env.TOOLKIT_HOME = home;
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    service = keychainService(getConfigDir());
    session = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test' });
  });
  afterAll(() => {
    session?.close();
    for (let i = 0; i < 20 && leftovers() === 0; i++) spawnSync('/usr/bin/security', ['delete-generic-password', '-s', service]);
    process.env = { ...saved };
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
  });

  it('stores what the page sends in the keychain, pictures a key id and a long secret by their ends only, and deletes it all again', async () => {
    expect(service).toMatch(/^2oolkit [0-9a-f]{8}$/);
    expect(leftovers()).toBe(44);
    expect((await api('/api/state')).store.backend).toBe('keychain');

    const okx = await api('/api/save', { exchange: 'okx', profile: 'live1', values: { apiKey: 'made-up-api-key-0123456789', secretKey: 'made-up-secret-key-ABCDEFGH', passphrase: 'made-up 한글 passphrase' } }); // the environment is set in a terminal, not on the page
    expect(okx).toMatchObject({ saved: ['apiKey', 'secretKey', 'passphrase'], failed: [], status: { ready: true } });
    expect(okx.status.fields).toMatchObject({ apiKey: { source: 'keychain', shown: 'made…6789' }, secretKey: { source: 'keychain', shown: 'made••••••••EFGH' }, passphrase: { source: 'keychain' } });
    expect(okx.status.fields.passphrase.shown).toBeUndefined();
    // read from the keychain itself this time, not from what this process remembers of the save
    forgetCachedSecrets();
    const read = (await api('/api/profile?exchange=okx&profile=live1')).status.fields;
    expect([read.apiKey.shown, read.secretKey.shown, read.passphrase.shown]).toEqual(['made…6789', 'made••••••••EFGH', undefined]);
    // a PEM key is put in by a terminal first (the page offers one only where it holds a value), then replaced here
    setConfigValue('binance', 'privateKey', 'made-up-earlier-key', { secret: true });
    expect((await api('/api/save', { exchange: 'binance', values: { apiKey: 'made-up-api-key-0123456789', privateKey: PEM } })).failed).toEqual([]);

    // The file holds markers only; the values come back from the keychain exactly, non-ASCII and multi-line included.
    expect(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'))).toEqual({
      'okx:live1': { apiKey: '@keychain', secretKey: '@keychain', passphrase: '@keychain' },
      binance: { apiKey: '@keychain', privateKey: '@keychain' },
    });
    const c = resolveCredentials('okx', findExchange('okx')!.credentials, 'live1');
    expect([c.apiKey, c.secretKey, c.passphrase]).toEqual(['made-up-api-key-0123456789', 'made-up-secret-key-ABCDEFGH', 'made-up 한글 passphrase']);
    expect(resolveCredentials('binance', findExchange('binance')!.credentials, 'default').privateKey).toBe(PEM);
    expect(leftovers()).toBe(0);

    await api('/api/remove', { exchange: 'okx', profile: 'live1' });
    expect((await api('/api/remove', { exchange: 'binance', profile: 'default' })).status.missing).toEqual(['apiKey']);
    expect(leftovers()).toBe(44);
  });
});
