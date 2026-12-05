import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROFILE,
  activeProfile,
  credentialSource,
  isSensitiveSpec,
  loadConfigFile,
  renameProfile,
  requireCredentials,
  resolveCredentials,
  setActiveProfile,
  setConfigValue,
  unsetConfigValue,
} from '../config';
import { ActionableError } from '../errors';
import { KEYCHAIN_MARK, decodeFromKeychain, encodeForKeychain, keychainService, secretBackend, setSecurityRunner } from '../secrets';
import type { CredentialSpec } from '../types';
import { fakeKeychain } from './fake-keychain';

const SPECS: CredentialSpec[] = [
  { key: 'apiKey', env: 'DEMO_API_KEY', description: '', required: true },
  { key: 'secretKey', env: 'DEMO_SECRET_KEY', description: '', secret: true, required: true },
  { key: 'env', env: 'DEMO_ENV', description: '', default: 'mainnet' },
];
const saved = { ...process.env };
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-'));
  process.env.TOOLKIT_HOME = tmp;
  delete process.env.TOOLKIT_PROFILE;
  delete process.env.TOOLKIT_SECRET_STORE;
  for (const s of SPECS) delete process.env[s.env];
  setActiveProfile('demo', undefined);
});
afterEach(() => {
  setSecurityRunner(undefined);
  setActiveProfile('demo', undefined);
  process.env = { ...saved };
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('profiles: resolution', () => {
  it('tests never use the real keychain', () => {
    expect(secretBackend()).toBe('file');
  });

  it('default profile = bare section + env override; named profile = <exchange>:<name>, env ignored', () => {
    setConfigValue('demo', 'apiKey', 'A-default', { secret: true });
    setConfigValue('demo', 'secretKey', 'S-default', { secret: true });
    setConfigValue('demo', 'apiKey', 'A-corp', { profile: 'corp', secret: true });
    setConfigValue('demo', 'secretKey', 'S-corp', { profile: 'corp', secret: true });
    expect(Object.keys(loadConfigFile())).toEqual(['demo', 'demo:corp']);

    process.env.DEMO_API_KEY = 'A-from-shell';
    expect(resolveCredentials('demo', SPECS)).toEqual({ apiKey: 'A-from-shell', secretKey: 'S-default', env: 'mainnet' });
    // A named profile must never pick up another account's key exported in the shell.
    expect(resolveCredentials('demo', SPECS, 'corp')).toEqual({ apiKey: 'A-corp', secretKey: 'S-corp', env: 'mainnet' });
    expect(credentialSource('demo', SPECS[0], 'corp')).toBe('config');
    expect(credentialSource('demo', SPECS[0], DEFAULT_PROFILE)).toBe('env');
  });

  it('an unknown named profile is an error, not an empty credential set', () => {
    expect(() => resolveCredentials('demo', SPECS, 'nope')).toThrow(/has no profile "nope"/);
  });

  it('active profile: --profile (setActiveProfile) > TOOLKIT_PROFILE (exchange-specific > bare) > default', () => {
    expect(activeProfile('demo')).toBe('default');
    process.env.TOOLKIT_PROFILE = 'bot1';
    expect(activeProfile('demo')).toBe('bot1');
    process.env.TOOLKIT_PROFILE = 'other:x, demo:corp, bot1';
    expect(activeProfile('demo')).toBe('corp');
    setActiveProfile('demo', 'cli');
    expect(activeProfile('demo')).toBe('cli');
    expect(() => setActiveProfile('demo', 'Bad Name')).toThrow(/invalid profile name/);
    process.env.TOOLKIT_PROFILE = 'demo:../../etc';
    setActiveProfile('demo', undefined);
    expect(() => activeProfile('demo')).toThrow(/invalid profile name/);
  });

  it('missing credentials name the profile and the exact config command', () => {
    setConfigValue('demo', 'apiKey', 'A', { profile: 'corp' });
    expect(() => requireCredentials('demo', SPECS, 'corp')).toThrow(/demo \(profile corp\): missing credentials: secretKey/);
  });

  it('API key identifiers count as sensitive (stored like secrets, masked on screen)', () => {
    expect(isSensitiveSpec({ key: 'apiKey', env: 'X', description: '' })).toBe(true);
    expect(isSensitiveSpec({ key: 'accessKey', env: 'X', description: '' })).toBe(true);
    expect(isSensitiveSpec({ key: 'env', env: 'X', description: '' })).toBe(false);
    expect(isSensitiveSpec({ key: 'anything', env: 'X', description: '', secret: true })).toBe(true);
  });
});

describe('profiles: keychain backend (fake security runner)', () => {
  it('stores secrets in the keychain, leaves only a marker in the file, and never puts plaintext on a command line', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    const secret = 'pl41n-$ecret "with" quotes';
    setConfigValue('demo', 'secretKey', secret, { profile: 'corp', secret: true });

    expect(loadConfigFile()['demo:corp']).toEqual({ secretKey: KEYCHAIN_MARK });
    expect(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8')).not.toContain('pl41n');
    const add = kc.calls[0];
    expect(add.args).toEqual(['-i']); // the value travels on stdin only
    expect(add.input).toContain(Buffer.from(secret).toString('hex'));
    expect(add.input).not.toContain('pl41n');
    expect(kc.text(keychainService(tmp), 'demo:corp:secretKey')).toBe(secret);
    expect(resolveCredentials('demo', SPECS, 'corp').secretKey).toBe(secret);
    expect(credentialSource('demo', SPECS[1], 'corp')).toBe('keychain');
  });

  it('round-trips values `security -w` would hand back as hex: multi-line PEM, non-ASCII, and hex-looking secrets stay exact', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    const svc = keychainService(tmp);
    const cases: Record<string, string> = {
      pem: '-----BEGIN PRIVATE KEY-----\nZmFrZS1rZXktZm9yLXRlc3Rz\n-----END PRIVATE KEY-----\n', // not a key: base64 of "fake-key-for-tests"
      unicode: 'pässphrase-한글',
      hexlike: 'ab'.repeat(32), // a 64-hex secret must not be mistaken for hex-encoded output
      prefixed: '2oolkit-b64:not-actually-encoded',
      spaces: ' leading and trailing ',
    };
    for (const [name, value] of Object.entries(cases)) {
      setConfigValue('demo', 'secretKey', value, { profile: name, secret: true });
      setSecurityRunner(kc.run); // drop the in-process cache: read through `security` again
      expect(resolveCredentials('demo', SPECS, name).secretKey, name).toBe(value);
    }
    // Printable values are stored as they are (readable in Keychain Access); the rest is wrapped, never raw.
    expect(kc.text(svc, 'demo:hexlike:secretKey')).toBe(cases.hexlike);
    expect(kc.text(svc, 'demo:pem:secretKey')).toMatch(/^2oolkit-b64:[A-Za-z0-9_-]+$/);
    expect(kc.text(svc, 'demo:prefixed:secretKey')).toMatch(/^2oolkit-b64:[A-Za-z0-9_-]+$/);
    for (const v of Object.values(cases)) expect(decodeFromKeychain(encodeForKeychain(v))).toBe(v);
    // Nothing secret ever travels as a process argument.
    for (const c of kc.calls) for (const v of Object.values(cases)) expect(c.args.join(' ')).not.toContain(v);
  });

  it('refuses a value too long for one `security` input line instead of storing a truncated secret', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    const ok = 'k'.repeat(1900); // hex doubles it: still under the 4095-character line limit
    setConfigValue('demo', 'secretKey', ok, { secret: true });
    expect(resolveCredentials('demo', SPECS).secretKey).toBe(ok);
    const pem = `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(2700)}\n-----END PRIVATE KEY-----\n`; // RSA-3072 sized, wrapped → fits
    setConfigValue('demo', 'secretKey', pem, { profile: 'rsa', secret: true });
    expect(resolveCredentials('demo', SPECS, 'rsa').secretKey).toBe(pem);

    for (const tooLong of ['k'.repeat(2100), `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(3300)}\n`]) {
      const before = kc.calls.length;
      expect(() => setConfigValue('demo', 'secretKey', tooLong, { profile: 'big', secret: true })).toThrow(/too long for the macOS Keychain/);
      expect(kc.calls.length).toBe(before); // rejected before anything was sent to `security`
    }
    expect(loadConfigFile()['demo:big']).toBeUndefined();
    expect(kc.items.has(`${keychainService(tmp)}|demo:big:secretKey`)).toBe(false);
  });

  it('a locked keychain is reported as such — never as "missing credentials" (which invites re-entering keys)', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'apiKey', 'A-kc', { secret: true });
    setConfigValue('demo', 'secretKey', 'S-kc-0123456789', { secret: true });
    setSecurityRunner(kc.run);
    kc.state.locked = true;
    expect(() => requireCredentials('demo', SPECS)).toThrow(/could not read demo:default:apiKey from the macOS Keychain: .*User interaction is not allowed/);
    try {
      requireCredentials('demo', SPECS);
    } catch (err) {
      expect(err).toBeInstanceOf(ActionableError);
      expect((err as ActionableError).hint).toMatch(/unlock the login keychain/);
    }
    // Where a value lives is still answerable while locked, without reading any secret.
    expect(credentialSource('demo', SPECS[1])).toBe('keychain');
    expect(() => setConfigValue('demo', 'secretKey', 'new-value-123456', { secret: true })).toThrow(/could not save demo:default:secretKey to the macOS Keychain/);
  });

  it('secrets are fetched only when used: non-secret settings and status checks never read one', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'apiKey', 'A-kc', { secret: true });
    setConfigValue('demo', 'secretKey', 'S-kc-0123456789', { secret: true });
    setConfigValue('demo', 'env', 'testnet');
    setSecurityRunner(kc.run);
    const reads = kc.secretReads();

    const creds = resolveCredentials('demo', SPECS);
    expect(creds.env).toBe('testnet'); // what a public market-data command or a dry-run preview needs
    expect(SPECS.map((s) => credentialSource('demo', s))).toEqual(['keychain', 'keychain', 'config']);
    expect(kc.secretReads()).toBe(reads);

    expect(creds.secretKey).toBe('S-kc-0123456789');
    expect(kc.secretReads()).toBe(reads + 1);
    expect(creds.secretKey).toBe('S-kc-0123456789');
    expect(kc.secretReads()).toBe(reads + 1); // once per process
    expect({ ...creds }).toEqual({ apiKey: 'A-kc', secretKey: 'S-kc-0123456789', env: 'testnet' });

    // The env var of the default profile still wins, and then the keychain is not consulted for that key at all.
    process.env.DEMO_SECRET_KEY = 'S-from-shell';
    setSecurityRunner(kc.run);
    const before = kc.calls.length;
    expect(resolveCredentials('demo', SPECS).secretKey).toBe('S-from-shell');
    expect(kc.calls.length).toBe(before);
  });

  it('a marker whose keychain item is gone counts as not set', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'apiKey', 'A', {});
    setConfigValue('demo', 'secretKey', 'S-kc-0123456789', { secret: true });
    kc.items.clear();
    setSecurityRunner(kc.run);
    expect(credentialSource('demo', SPECS[1])).toBe('unset');
    expect(() => requireCredentials('demo', SPECS)).toThrow(/missing credentials: secretKey/);
  });

  it('removing a profile fails loudly when the keychain refuses, leaving the config untouched', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'secretKey', 'S-kc-0123456789', { profile: 'a', secret: true });
    kc.state.failDelete = true;
    expect(() => unsetConfigValue('demo', undefined, 'a')).toThrow(/could not delete demo:a:secretKey from the macOS Keychain/);
    expect(loadConfigFile()['demo:a']).toEqual({ secretKey: KEYCHAIN_MARK }); // not reported as removed while the secret is still stored
    kc.state.failDelete = false;
    unsetConfigValue('demo', undefined, 'a');
    expect(kc.items.size).toBe(0);
  });

  it('replacing a keychain value with a plain setting removes the keychain item', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'secretKey', 'S-kc-0123456789', { secret: true });
    process.env.TOOLKIT_SECRET_STORE = 'file';
    setConfigValue('demo', 'secretKey', 'S-file-0123456789', { secret: true });
    expect(kc.items.size).toBe(0);
    expect(loadConfigFile().demo).toEqual({ secretKey: 'S-file-0123456789' });
    expect(() => setConfigValue('demo', 'secretKey', KEYCHAIN_MARK)).toThrow(/reserved/);
    expect(() => setConfigValue('demo', 'secretKey', '')).toThrow(/empty value/);
  });

  it('rename moves keychain items; unset deletes them', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'secretKey', 'S1', { profile: 'a', secret: true });
    renameProfile('demo', 'a', 'b');
    const svc = keychainService(tmp);
    expect(kc.items.has(`${svc}|demo:a:secretKey`)).toBe(false);
    expect(kc.text(svc, 'demo:b:secretKey')).toBe('S1');
    expect(Object.keys(loadConfigFile())).toEqual(['demo:b']);
    unsetConfigValue('demo', undefined, 'b');
    expect(kc.items.size).toBe(0);
    expect(loadConfigFile()).toEqual({});
  });

  it('a keychain failure never echoes the (hex-encoded) secret', () => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    const secret = 'super-secret-value-123456';
    const hex = Buffer.from(secret).toString('hex');
    setSecurityRunner(() => ({ status: 36, stdout: '', stderr: `security: add-generic-password -X ${hex}: User interaction is not allowed.` }));
    let message = '';
    try {
      setConfigValue('demo', 'secretKey', secret, { secret: true });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/could not save demo:default:secretKey/);
    expect(message).not.toContain(hex);
    expect(message).not.toContain(hex.slice(0, 16));
    expect(message).not.toContain(secret);
    expect(fs.existsSync(path.join(tmp, 'config.json'))).toBe(false); // nothing half-written
  });

  it('a custom TOOLKIT_HOME gets its own keychain service, so test or staging homes never collide with ~/.2oolkit', () => {
    expect(keychainService(path.join(os.homedir(), '.2oolkit'))).toBe('2oolkit');
    expect(keychainService(tmp)).toMatch(/^2oolkit [0-9a-f]{8}$/);
  });
});
