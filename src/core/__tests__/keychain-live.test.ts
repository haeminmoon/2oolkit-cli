import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { credentialSource, loadConfigFile, renameProfile, resolveCredentials, setConfigValue, unsetConfigValue } from '../config';
import { KEYCHAIN_MARK, keychainService, setSecurityRunner } from '../secrets';
import type { CredentialSpec } from '../types';

/**
 * Opt-in check against the real macOS `security` tool: `LIVE_KEYCHAIN=1 npx vitest run src/core/__tests__/keychain-live.test.ts`.
 * It writes made-up values under a throwaway service name (derived from a temp TOOLKIT_HOME, so it can never collide
 * with a real `2oolkit` item) into the login keychain and deletes every one of them again.
 */
const enabled = process.platform === 'darwin' && !!process.env.LIVE_KEYCHAIN;

const SPECS: CredentialSpec[] = [
  { key: 'apiKey', env: 'KCLIVE_API_KEY', description: '', required: true },
  { key: 'secretKey', env: 'KCLIVE_SECRET_KEY', description: '', secret: true, required: true },
  { key: 'privateKey', env: 'KCLIVE_PRIVATE_KEY', description: '', secret: true },
];

describe.skipIf(!enabled)('real macOS keychain (throwaway service, made-up values)', () => {
  const saved = { ...process.env };
  let tmp: string;
  let service: string;
  const leftovers = () => spawnSync('/usr/bin/security', ['find-generic-password', '-s', service], { encoding: 'utf8' }).status;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kclive-'));
    process.env.TOOLKIT_HOME = tmp;
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    for (const s of SPECS) delete process.env[s.env];
    service = keychainService(tmp);
    setSecurityRunner(undefined); // the real /usr/bin/security
  });
  afterAll(() => {
    for (const profile of ['default', 'a', 'b']) {
      try {
        unsetConfigValue('kclive', undefined, profile);
      } catch {
        /* reported by the leftover assertion in the last test */
      }
    }
    process.env = { ...saved };
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('stores, reads back exactly, renames and deletes — including values `security -w` would return as hex', () => {
    expect(service).toMatch(/^2oolkit [0-9a-f]{8}$/);
    const pem = spawnSync('/usr/bin/openssl', ['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'], { encoding: 'utf8' }).stdout; // generated on the spot, used nowhere
    const values: Record<string, string> = {
      apiKey: 'made-up-api-key-0001',
      secretKey: 'ab'.repeat(32), // looks like hex: must come back as these 64 characters
      privateKey: pem.includes('BEGIN PRIVATE KEY') ? pem : '-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----\n',
    };
    for (const [k, v] of Object.entries(values)) setConfigValue('kclive', k, v, { profile: 'a', secret: true });
    expect(loadConfigFile()['kclive:a']).toEqual({ apiKey: KEYCHAIN_MARK, secretKey: KEYCHAIN_MARK, privateKey: KEYCHAIN_MARK });
    expect(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8')).not.toContain('made-up-api-key');

    setSecurityRunner(undefined); // drop the in-process cache: everything below comes from the keychain itself
    expect(SPECS.map((s) => credentialSource('kclive', s, 'a'))).toEqual(['keychain', 'keychain', 'keychain']);
    expect({ ...resolveCredentials('kclive', SPECS, 'a') }).toEqual(values);

    renameProfile('kclive', 'a', 'b');
    setSecurityRunner(undefined);
    expect({ ...resolveCredentials('kclive', SPECS, 'b') }).toEqual(values);
    expect(() => resolveCredentials('kclive', SPECS, 'a')).toThrow(/has no profile "a"/);

    expect(() => setConfigValue('kclive', 'privateKey', 'x'.repeat(2100), { profile: 'b', secret: true })).toThrow(/too long for the macOS Keychain/);
    setSecurityRunner(undefined);
    expect(resolveCredentials('kclive', SPECS, 'b').privateKey).toBe(values.privateKey); // the refused write changed nothing

    unsetConfigValue('kclive', undefined, 'b');
    expect(loadConfigFile()).toEqual({});
    expect(leftovers()).toBe(44); // nothing left under the throwaway service
  });
});
