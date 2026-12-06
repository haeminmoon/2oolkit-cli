import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { credentialSource, loadConfigFile, renameProfile, resolveCredentials, setActiveProfile, setConfigValue, unsetConfigValue } from '../config';
import { dpapiDelete, dpapiGet, dpapiHas, dpapiSet, setProtector, type Protector } from '../dpapi';
import { ActionableError } from '../errors';
import { DPAPI_MARK, KEYCHAIN_MARK, markStore, secretBackend, secretStoreName, setDefaultBackendForTests, setSecurityRunner } from '../secrets';
import type { CredentialSpec } from '../types';
import { fakeKeychain } from './fake-keychain';

/**
 * The Windows secret store. Its logic (what is written where, what is read when) runs on every platform against a
 * stand-in for the encryption; the encryption itself — Windows data protection through PowerShell — is exercised at
 * the end, on Windows only, with made-up values.
 */
const SPECS: CredentialSpec[] = [
  { key: 'apiKey', env: 'DEMO_API_KEY', description: '', required: true },
  { key: 'secretKey', env: 'DEMO_SECRET_KEY', description: '', secret: true, required: true },
  { key: 'env', env: 'DEMO_ENV', description: '', default: 'mainnet' },
];
const saved = { ...process.env };
let tmp: string;

/** Reversible stand-in: not encryption, only "not the plaintext", and it counts what it is asked to do. */
function fakeProtector() {
  const calls = { protect: 0, unprotect: 0 };
  const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
  const p: Protector = {
    protect: (plain) => {
      calls.protect += 1;
      return Buffer.concat([Buffer.from('FAKE'), flip(plain)]);
    },
    unprotect: (cipher) => {
      calls.unprotect += 1;
      if (cipher.subarray(0, 4).toString() !== 'FAKE') throw new ActionableError('could not decrypt a key with Windows data protection: CryptographicException');
      return flip(cipher.subarray(4));
    },
  };
  return { p, calls };
}

const storeFile = () => path.join(tmp, 'secrets.dpapi.json');
const everythingOnDisk = () =>
  fs
    .readdirSync(tmp)
    .map((f) => fs.readFileSync(path.join(tmp, f), 'utf8'))
    .join('\n');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dpapi-'));
  process.env.TOOLKIT_HOME = tmp;
  delete process.env.TOOLKIT_PROFILE;
  delete process.env.TOOLKIT_SECRET_STORE;
  for (const s of SPECS) delete process.env[s.env];
  setActiveProfile('demo', undefined);
});
afterEach(() => {
  setProtector(undefined);
  setSecurityRunner(undefined);
  setActiveProfile('demo', undefined);
  process.env = { ...saved };
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Windows secret store: which store is used', () => {
  it('is chosen by TOOLKIT_SECRET_STORE, never by default under tests', () => {
    expect(secretBackend()).toBe('file');
    process.env.TOOLKIT_SECRET_STORE = 'dpapi';
    expect(secretBackend()).toBe('dpapi');
    expect(secretStoreName()).toBe('Windows data protection');
    process.env.TOOLKIT_SECRET_STORE = 'registry';
    expect(() => secretBackend()).toThrow(/keychain, dpapi or file/);
  });

  it('the shipped program takes no hint from a test runner’s marker: only TOOLKIT_SECRET_STORE moves keys out of the system’s store', () => {
    const marker = process.env.VITEST;
    delete process.env.TOOLKIT_SECRET_STORE;
    setDefaultBackendForTests(undefined); // as the program runs for a user
    try {
      process.env.VITEST = 'true';
      // only asked which store it would be: nothing is read from or written to it
      expect(secretBackend()).toBe(process.platform === 'darwin' ? 'keychain' : process.platform === 'win32' ? 'dpapi' : 'file');
    } finally {
      setDefaultBackendForTests('file');
      if (marker === undefined) delete process.env.VITEST;
      else process.env.VITEST = marker;
    }
    expect(secretBackend()).toBe('file');
  });

  it('a mark in the config file names its store', () => {
    expect(markStore(DPAPI_MARK)).toBe('dpapi');
    expect(markStore(KEYCHAIN_MARK)).toBe('keychain');
    expect(markStore('@other')).toBeUndefined();
    expect(markStore('a real value')).toBeUndefined();
  });
});

describe('Windows secret store: values (stand-in encryption)', () => {
  it('keeps ciphertext only, verifies it before keeping it, and reads back exactly what was stored', () => {
    const { p, calls } = fakeProtector();
    setProtector(p);
    const values = ['pl41n-$ecret "with" quotes', '-----BEGIN PRIVATE KEY-----\nMADEUPmadeup0123\nmadeupMADEUP4567\n-----END PRIVATE KEY-----\n', '비밀-키-값 ✓', 'ab'.repeat(32), 'x'.repeat(5000)];
    values.forEach((v, i) => dpapiSet(tmp, `demo:default:k${i}`, v));
    expect(calls).toEqual({ protect: values.length, unprotect: values.length }); // each write was decrypted once to check it

    const disk = fs.readFileSync(storeFile(), 'utf8');
    for (const v of values) expect(disk).not.toContain(v.slice(0, 12));
    setProtector(p); // drop the in-process cache: everything below is decrypted from the file
    values.forEach((v, i) => expect(dpapiGet(tmp, `demo:default:k${i}`)).toBe(v));
    expect(dpapiGet(tmp, 'demo:default:nothing')).toBeUndefined();
  });

  it('answers "is it there" without decrypting, and decrypts a value once per process', () => {
    const { p, calls } = fakeProtector();
    setProtector(p);
    dpapiSet(tmp, 'demo:corp:secretKey', 'made-up-secret-1');
    setProtector(p);
    calls.unprotect = 0;
    expect(dpapiHas(tmp, 'demo:corp:secretKey')).toBe(true);
    expect(dpapiHas(tmp, 'demo:corp:other')).toBe(false);
    expect(calls.unprotect).toBe(0);
    dpapiGet(tmp, 'demo:corp:secretKey');
    dpapiGet(tmp, 'demo:corp:secretKey');
    expect(calls.unprotect).toBe(1);
  });

  it('keeps nothing when the result is not encrypted or does not decrypt back', () => {
    setProtector({ protect: (plain) => plain, unprotect: (c) => c });
    expect(() => dpapiSet(tmp, 'demo:default:secretKey', 'made-up-secret-2')).toThrow(/was not encrypted/);
    setProtector({ protect: (plain) => Buffer.concat([Buffer.from('X'), plain]), unprotect: () => Buffer.from('something else') });
    expect(() => dpapiSet(tmp, 'demo:default:secretKey', 'made-up-secret-2')).toThrow(/did not decrypt back/);
    expect(() => dpapiSet(tmp, 'demo:default:secretKey', '')).toThrow(/empty value/);
    expect(fs.existsSync(storeFile())).toBe(false);
  });

  it('deletes one value and leaves the others', () => {
    const { p } = fakeProtector();
    setProtector(p);
    dpapiSet(tmp, 'demo:a:secretKey', 'made-up-secret-a');
    dpapiSet(tmp, 'demo:b:secretKey', 'made-up-secret-b');
    dpapiDelete(tmp, 'demo:a:secretKey');
    dpapiDelete(tmp, 'demo:a:secretKey'); // a missing one is fine
    expect(dpapiHas(tmp, 'demo:a:secretKey')).toBe(false);
    expect(dpapiGet(tmp, 'demo:a:secretKey')).toBeUndefined();
    expect(dpapiGet(tmp, 'demo:b:secretKey')).toBe('made-up-secret-b');
  });

  it('a value encrypted for someone else is an error with a way forward, not an empty key', () => {
    const { p } = fakeProtector();
    setProtector(p);
    fs.writeFileSync(storeFile(), JSON.stringify({ version: 1, items: { 'demo:default:secretKey': Buffer.from('from another account').toString('base64') } }));
    expect(() => dpapiGet(tmp, 'demo:default:secretKey')).toThrow(ActionableError);
    fs.writeFileSync(storeFile(), '{ not json');
    expect(() => dpapiHas(tmp, 'demo:default:secretKey')).toThrow(/not valid JSON/);
  });

  it('off Windows, the real store says where the value is and what to do', () => {
    if (process.platform === 'win32') return;
    setProtector(undefined);
    expect(() => dpapiSet(tmp, 'demo:default:secretKey', 'made-up-secret-3')).toThrow(/does not exist on this platform/);
  });
});

describe('Windows secret store: through the configuration (stand-in encryption)', () => {
  beforeEach(() => {
    process.env.TOOLKIT_SECRET_STORE = 'dpapi';
    setProtector(fakeProtector().p);
  });

  it('a secret leaves only a mark in config.json, is fetched when the credential is read, and is reported without reading it', () => {
    const { p, calls } = fakeProtector();
    setProtector(p);
    setConfigValue('demo', 'apiKey', 'A-corp', { profile: 'corp' });
    setConfigValue('demo', 'secretKey', 'made-up-secret-4', { profile: 'corp', secret: true });
    expect(loadConfigFile()['demo:corp']).toEqual({ apiKey: 'A-corp', secretKey: DPAPI_MARK });
    expect(everythingOnDisk()).not.toContain('made-up-secret-4');

    setProtector(p);
    calls.unprotect = 0;
    expect(credentialSource('demo', SPECS[1], 'corp')).toBe('dpapi');
    const creds = resolveCredentials('demo', SPECS, 'corp');
    expect(creds.apiKey).toBe('A-corp');
    expect(calls.unprotect).toBe(0); // nothing decrypted until the secret itself is used
    expect(creds.secretKey).toBe('made-up-secret-4');
    expect(calls.unprotect).toBe(1);
  });

  it('rename and removal take the stored values along', () => {
    setConfigValue('demo', 'secretKey', 'made-up-secret-5', { profile: 'old', secret: true });
    renameProfile('demo', 'old', 'new');
    expect(dpapiHas(tmp, 'demo:old:secretKey')).toBe(false);
    expect(resolveCredentials('demo', SPECS, 'new').secretKey).toBe('made-up-secret-5');
    unsetConfigValue('demo', undefined, 'new');
    expect(dpapiHas(tmp, 'demo:new:secretKey')).toBe(false);
    expect(loadConfigFile()['demo:new']).toBeUndefined();
  });

  it('a value moves between stores when it is saved again, and the old copy is removed', () => {
    const kc = fakeKeychain();
    setSecurityRunner(kc.run);
    setConfigValue('demo', 'secretKey', 'made-up-secret-6', { secret: true });
    expect(loadConfigFile().demo.secretKey).toBe(DPAPI_MARK);

    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    expect(resolveCredentials('demo', SPECS).secretKey).toBe('made-up-secret-6'); // the mark still leads to its own store
    setConfigValue('demo', 'secretKey', 'made-up-secret-7', { secret: true });
    expect(loadConfigFile().demo.secretKey).toBe(KEYCHAIN_MARK);
    expect(dpapiHas(tmp, 'demo:default:secretKey')).toBe(false);

    process.env.TOOLKIT_SECRET_STORE = 'file';
    setConfigValue('demo', 'secretKey', 'made-up-secret-8', { secret: true });
    expect(loadConfigFile().demo.secretKey).toBe('made-up-secret-8');
    expect(resolveCredentials('demo', SPECS).secretKey).toBe('made-up-secret-8');
  });

  it('the marks themselves cannot be stored as values', () => {
    expect(() => setConfigValue('demo', 'secretKey', DPAPI_MARK, { secret: true })).toThrow(/reserved/);
    expect(() => setConfigValue('demo', 'secretKey', KEYCHAIN_MARK, { secret: true })).toThrow(/reserved/);
  });
});

/** The real thing: Windows data protection through PowerShell, made-up values, a throwaway folder. */
describe.runIf(process.platform === 'win32')('Windows secret store: real data protection', () => {
  it('encrypts under this Windows account and reads back exactly, for every shape of key', () => {
    setProtector(undefined);
    const values = {
      plain: 'made-up-secret-9',
      quotes: `q'uo"te$ \`tick\` %PATH% ^& | <>`,
      pem: '-----BEGIN PRIVATE KEY-----\nMADEUPmadeupMADEUPmadeup0123\nmadeupMADEUPmadeupMADEUP4567\n-----END PRIVATE KEY-----\n',
      unicode: '비밀-키-값 ✓ ключ',
      hex: 'ab'.repeat(32),
      long: 'L0ng-'.repeat(900), // the size of an RSA-4096 key in PEM
    };
    for (const [name, value] of Object.entries(values)) dpapiSet(tmp, `demo:default:${name}`, value);
    const disk = fs.readFileSync(storeFile(), 'utf8');
    expect(disk).not.toContain('made-up-secret-9');
    expect(disk).not.toContain('MADEUPmadeup');
    setProtector(undefined); // drop the cache: decrypt from the file through PowerShell
    for (const [name, value] of Object.entries(values)) expect(dpapiGet(tmp, `demo:default:${name}`), name).toBe(value);
  }, 120_000);

  it('ciphertext that was tampered with is refused, and the message holds nothing of it', () => {
    setProtector(undefined);
    dpapiSet(tmp, 'demo:default:secretKey', 'made-up-secret-10');
    const data = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as { items: Record<string, string> };
    const bytes = Buffer.from(data.items['demo:default:secretKey'], 'base64');
    bytes[bytes.length - 3] ^= 0xff;
    data.items['demo:default:secretKey'] = bytes.toString('base64');
    fs.writeFileSync(storeFile(), JSON.stringify(data));
    setProtector(undefined);
    let message = '';
    try {
      dpapiGet(tmp, 'demo:default:secretKey');
    } catch (err) {
      message = `${(err as ActionableError).message} ${(err as ActionableError).hint ?? ''}`;
    }
    expect(message).toMatch(/could not decrypt a key with Windows data protection/);
    expect(message).not.toContain('made-up-secret-10');
  }, 60_000);

  it('through the configuration: a key saved as a secret is a mark on disk and resolves when used', () => {
    process.env.TOOLKIT_SECRET_STORE = 'dpapi';
    setProtector(undefined);
    setConfigValue('demo', 'secretKey', 'made-up-secret-11', { profile: 'corp', secret: true });
    expect(loadConfigFile()['demo:corp']).toEqual({ secretKey: DPAPI_MARK });
    expect(everythingOnDisk()).not.toContain('made-up-secret-11');
    setProtector(undefined);
    expect(resolveCredentials('demo', SPECS, 'corp').secretKey).toBe('made-up-secret-11');
  }, 60_000);
});
