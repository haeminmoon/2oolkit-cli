import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  credentialSource,
  getConfigDir,
  getConfigPath,
  loadConfigFile,
  maskId,
  maskSecret,
  requireCredentials,
  resolveCredentials,
  saveConfigFile,
  setConfigValue,
  unsetConfigValue,
} from '../config';
import { ActionableError } from '../errors';
import type { CredentialSpec } from '../types';

const SPECS: CredentialSpec[] = [
  { key: 'apiKey', env: 'TEST_EX_API_KEY', description: 'key', required: true },
  { key: 'secretKey', env: 'TEST_EX_SECRET_KEY', description: 'secret', required: true, secret: true },
  { key: 'env', env: 'TEST_EX_ENV', description: 'env', default: 'mainnet' },
];

let tmp: string;
const saved = { ...process.env };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  process.env.TOOLKIT_HOME = path.join(tmp, 'home');
  for (const s of SPECS) delete process.env[s.env];
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Windows has no owner/group/other bits: there the user profile's own access rules apply and these checks do not.
const unix = process.platform !== 'win32';
const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe('config file', () => {
  it('honours TOOLKIT_HOME', () => {
    expect(getConfigDir()).toBe(path.join(tmp, 'home'));
    expect(getConfigPath()).toBe(path.join(tmp, 'home', 'config.json'));
  });

  it('missing or empty file is an empty config', () => {
    expect(loadConfigFile()).toEqual({});
    fs.mkdirSync(getConfigDir(), { recursive: true });
    fs.writeFileSync(getConfigPath(), '  \n');
    expect(loadConfigFile()).toEqual({});
  });

  it('set / unset round-trip with 0600 file and 0700 dir', () => {
    setConfigValue('ex', 'apiKey', 'abc');
    setConfigValue('ex', 'secretKey', 'def');
    setConfigValue('other', 'apiKey', 'x');
    expect(loadConfigFile()).toEqual({ ex: { apiKey: 'abc', secretKey: 'def' }, other: { apiKey: 'x' } });
    if (unix) expect(mode(getConfigPath())).toBe(0o600);
    if (unix) expect(mode(getConfigDir())).toBe(0o700);
    unsetConfigValue('ex', 'secretKey');
    expect(loadConfigFile().ex).toEqual({ apiKey: 'abc' });
    unsetConfigValue('ex');
    expect(loadConfigFile()).toEqual({ other: { apiKey: 'x' } });
    unsetConfigValue('missing'); // no-op
    expect(fs.readdirSync(getConfigDir())).toEqual(['config.json']); // no temp files left behind
  });

  it.runIf(unix)('tightens permissions of an existing world-readable file', () => {
    fs.mkdirSync(getConfigDir(), { recursive: true, mode: 0o755 });
    fs.writeFileSync(getConfigPath(), '{}', { mode: 0o644 });
    fs.chmodSync(getConfigPath(), 0o644);
    saveConfigFile({ ex: { apiKey: 'a' } });
    expect(mode(getConfigPath())).toBe(0o600);
    expect(mode(getConfigDir())).toBe(0o700);
  });

  it.runIf(unix)('a config file other users can read is made owner-only as soon as it is read', () => {
    fs.mkdirSync(getConfigDir(), { recursive: true });
    fs.writeFileSync(getConfigPath(), '{ "ex": { "apiKey": "a" } }', { mode: 0o644 });
    fs.chmodSync(getConfigPath(), 0o644);
    expect(loadConfigFile()).toEqual({ ex: { apiKey: 'a' } });
    expect(mode(getConfigPath())).toBe(0o600);
  });

  it('refuses a malformed file instead of overwriting stored credentials', () => {
    fs.mkdirSync(getConfigDir(), { recursive: true });
    fs.writeFileSync(getConfigPath(), '{ "ex": { "apiKey": "keep-me" }, }');
    expect(() => loadConfigFile()).toThrow(ActionableError);
    expect(() => setConfigValue('ex', 'secretKey', 'x')).toThrow(/not valid JSON/);
    expect(fs.readFileSync(getConfigPath(), 'utf-8')).toContain('keep-me');
    fs.writeFileSync(getConfigPath(), '["not", "an", "object"]');
    expect(() => loadConfigFile()).toThrow(/JSON object/);
  });
});

describe('credential resolution', () => {
  it('env → config → default, empty env ignored', () => {
    setConfigValue('ex', 'apiKey', 'from-config');
    expect(resolveCredentials('ex', SPECS)).toEqual({ apiKey: 'from-config', secretKey: undefined, env: 'mainnet' });
    process.env.TEST_EX_API_KEY = 'from-env';
    process.env.TEST_EX_ENV = 'testnet';
    expect(resolveCredentials('ex', SPECS)).toMatchObject({ apiKey: 'from-env', env: 'testnet' });
    process.env.TEST_EX_API_KEY = '';
    expect(resolveCredentials('ex', SPECS).apiKey).toBe('from-config');
  });

  it('credentialSource reports where each value comes from', () => {
    setConfigValue('ex', 'secretKey', 's');
    process.env.TEST_EX_API_KEY = 'k';
    expect(SPECS.map((s) => credentialSource('ex', s))).toEqual(['env', 'config', 'default']);
    delete process.env.TEST_EX_API_KEY;
    expect(credentialSource('ex', SPECS[0])).toBe('unset');
  });

  it('requireCredentials names every missing key with a config hint', () => {
    try {
      requireCredentials('ex', SPECS);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ActionableError);
      expect((err as Error).message).toBe('ex: missing credentials: apiKey (env TEST_EX_API_KEY), secretKey (env TEST_EX_SECRET_KEY)');
      // No value placeholder: the value is typed at a hidden prompt, not on the command line.
      expect((err as ActionableError).hint).toBe('2oolkit config set ex apiKey  /  2oolkit config set ex secretKey');
    }
    process.env.TEST_EX_API_KEY = 'k';
    process.env.TEST_EX_SECRET_KEY = 's';
    expect(requireCredentials('ex', SPECS)).toEqual({ apiKey: 'k', secretKey: 's', env: 'mainnet' });
  });

  it('maskSecret reveals nothing of a secret; maskId shows only the ends of an identifier', () => {
    expect(maskSecret(undefined)).toBe('(not set)');
    expect(maskSecret('')).toBe('(not set)');
    expect(maskSecret('short')).toBe('********');
    expect(maskSecret('0123456789abcdef')).toBe('********');
    expect(maskId(undefined)).toBe('(not set)');
    expect(maskId('short')).toBe('****');
    expect(maskId('0123456789')).toBe('****');
    expect(maskId('0123456789abcdef')).toBe('0123…cdef');
  });
});
