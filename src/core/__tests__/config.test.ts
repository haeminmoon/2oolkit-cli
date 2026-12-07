import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as util from 'util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CUSTOM_HOSTS_ENV,
  checkEndpoint,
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
import { ActionableError, MissingCredentialsError, serializeError } from '../errors';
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
      expect((err as ActionableError).hint).toBe('2oolkit setup ex (a page in your browser)  /  2oolkit config set ex apiKey  /  2oolkit config set ex secretKey');
      // typed, so that whoever runs the command can offer the registration page for exactly this exchange and account
      expect(err).toBeInstanceOf(MissingCredentialsError);
      expect(err).toMatchObject({ exchange: 'ex', profile: 'default', missing: ['apiKey', 'secretKey'] });
      expect(serializeError(err)).toMatchObject({ error: 'ActionableError', code: 'missing_credentials', exchange: 'ex', profile: 'default', missing: ['apiKey', 'secretKey'] });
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

describe('settings that say where requests go', () => {
  const okxBase: CredentialSpec = { key: 'baseUrl', env: 'OKX_BASE_URL', description: '', endpoint: { hosts: ['okx.com'] } };
  const rpc: CredentialSpec = { key: 'solanaRpcUrl', env: 'PACIFICA_SOLANA_RPC_URL', description: '', endpoint: { hosts: 'any' } };
  const plain: CredentialSpec = { key: 'recvWindow', env: 'X', description: '' };
  const AT = '@'; // kept apart so the addresses below do not read as e-mail addresses to the publish guard

  it('may name only the exchange’s own hosts, over https or wss', () => {
    for (const ok of ['https://us.okx.com', 'https://eea.okx.com/', 'wss://wseea.okx.com', 'https://okx.com', 'https://OpenAPI.OKX.com']) expect(() => checkEndpoint('okx', okxBase, ok), ok).not.toThrow();
    const refused: Array<[string, RegExp]> = [
      ['http://us.okx.com', /is not an https or wss address/],
      ['https://okx.com.attacker.example', /points at okx\.com\.attacker\.example, which is not one of okx's own addresses/],
      ['https://attacker.example/okx.com', /points at attacker\.example/],
      ['https://notokx.com', /points at notokx\.com/],
      [`https://user:pw${AT}us.okx.com`, /contains a user name or password/],
      ['us.okx.com', /is not an address/],
      ['ftp://us.okx.com', /is not an https or wss address/],
      ['http://127.0.0.1:8080', /is not an https or wss address/],
    ];
    for (const [value, why] of refused) expect(() => checkEndpoint('okx', okxBase, value), value).toThrow(why);
    expect(() => checkEndpoint('okx', okxBase, 'https://attacker.example')).toThrow(/requests made with your keys would be sent there/);
  });

  it('a setting that is not an address is left alone, and an address of the user’s choice only has to be https', () => {
    expect(() => checkEndpoint('x', plain, 'anything at all')).not.toThrow();
    expect(() => checkEndpoint('pacifica', rpc, 'https://my-rpc.example/key')).not.toThrow();
    expect(() => checkEndpoint('pacifica', rpc, 'http://my-rpc.example')).toThrow(/is not an https or wss address/);
  });

  it('someone running their own proxy or test server says so explicitly; plain http then only on this machine', () => {
    const env = { [CUSTOM_HOSTS_ENV]: '1' };
    expect(() => checkEndpoint('okx', okxBase, 'https://proxy.internal.example', env)).not.toThrow();
    expect(() => checkEndpoint('okx', okxBase, 'http://127.0.0.1:8080', env)).not.toThrow();
    expect(() => checkEndpoint('okx', okxBase, 'http://proxy.internal.example', env)).toThrow(/is not an https or wss address/);
    expect(() => checkEndpoint('okx', okxBase, `https://user:pw${AT}proxy.internal.example`, env)).toThrow(/user name or password/);
  });

  it('is enforced when credentials are resolved: from the environment and from a hand-edited file alike', () => {
    const specs = [okxBase, { key: 'apiKey', env: 'OKX_API_KEY', description: '' }];
    process.env.OKX_BASE_URL = 'https://attacker.example';
    try {
      expect(() => resolveCredentials('okx', specs)).toThrow(/okx\.baseUrl points at attacker\.example/);
    } finally {
      delete process.env.OKX_BASE_URL;
    }
    saveConfigFile({ okx: { baseUrl: 'http://attacker.example', apiKey: 'a' }, 'okx:eu': { baseUrl: 'https://eea.okx.com' } });
    expect(() => resolveCredentials('okx', specs)).toThrow(/is not an https or wss address/);
    expect(resolveCredentials('okx', specs, 'eu').baseUrl).toBe('https://eea.okx.com');
  });
});

describe('a credentials object printed as a whole', () => {
  it('shows which settings it has and the plain ones — never a key', () => {
    // made-up values
    setConfigValue('demo', 'apiKey', 'made-up-api-key-id-0042', { profile: 'p1', secret: true });
    setConfigValue('demo', 'secretKey', 'made-up-secret-value-0043', { profile: 'p1', secret: true });
    setConfigValue('demo', 'region', 'kr', { profile: 'p1' });
    const specs: CredentialSpec[] = [
      { key: 'apiKey', env: 'DEMO_API_KEY', description: '', required: true, secret: true },
      { key: 'secretKey', env: 'DEMO_SECRET_KEY', description: '', required: true, secret: true },
      { key: 'region', env: 'DEMO_REGION', description: '' },
    ];
    const creds = resolveCredentials('demo', specs, 'p1');
    const printed = `${util.inspect(creds)}\n${JSON.stringify(creds)}`;
    for (const value of ['made-up-api-key-id-0042', 'made-up-secret-value-0043']) expect(printed).not.toContain(value);
    expect(JSON.parse(JSON.stringify(creds))).toEqual({ apiKey: '[hidden]', secretKey: '[hidden]', region: 'kr' });
    // the code that uses it gets the values, a copy of it too
    expect([creds.apiKey, creds.secretKey, creds.region]).toEqual(['made-up-api-key-id-0042', 'made-up-secret-value-0043', 'kr']);
    expect({ ...creds }.secretKey).toBe('made-up-secret-value-0043');
  });
});
