import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as util from 'util';
import { ActionableError, MissingCredentialsError } from './errors';
import { rememberSecret } from './redaction';
import { keychainAccount, markStore, secretBackend, secretDelete, secretGet, secretHas, secretSet, storeMark } from './secrets';
import type { CredentialSpec } from './types';
import { writePrivateFile } from './files';

/**
 * Credentials live on this machine only: ~/.2oolkit/config.json (0600) plus, on macOS, the login Keychain for secrets.
 *
 * Layout: `{ "<exchange>": {...}, "<exchange>:<profile>": {...} }`. The bare `<exchange>` section is the `default`
 * profile (the pre-profile format, still valid); every other profile is `<exchange>:<name>`. A secret stored in the
 * keychain appears as "@keychain" in the file, one under Windows data protection as "@dpapi".
 *
 * Resolution for the default profile: env var (CredentialSpec.env) → stored value → spec default. A named profile
 * never reads the env vars, so a shell that has another account's keys exported cannot leak into it, and a named
 * profile that does not exist is an error rather than a silent fall-back to another account.
 * Set TOOLKIT_HOME to use a different directory.
 */
export type ConfigFile = Record<string, Record<string, string>>;

export const DEFAULT_PROFILE = 'default';

/**
 * Settings kept in the secret store and masked on screen: every `secret` spec plus API-key identifiers. An API key
 * alone cannot sign, but there is no reason to leave it in a plain file or on screen either.
 */
export function isSensitiveSpec(spec: CredentialSpec): boolean {
  return !!spec.secret || /^(apiKey|accessKey|appKey|clientId|futuresApiKey|brokerKey)$/.test(spec.key);
}
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidProfileName(name: string): boolean {
  return PROFILE_NAME.test(name);
}

export function validateProfileName(name: string): string {
  if (!PROFILE_NAME.test(name)) throw new ActionableError(`invalid profile name "${name}"`, 'use 1-32 lowercase letters, digits, "_" or "-"');
  return name;
}

export function profileSection(exchange: string, profile: string): string {
  return profile === DEFAULT_PROFILE ? exchange : `${exchange}:${profile}`;
}

const activeProfiles = new Map<string, string>();

/** Select the profile used by every credential lookup of `exchange` in this process (the CLI's `--profile`). */
export function setActiveProfile(exchange: string, profile: string | undefined): void {
  if (profile === undefined) activeProfiles.delete(exchange);
  else activeProfiles.set(exchange, validateProfileName(profile));
}

/**
 * The profile in effect for `exchange`: `setActiveProfile` (CLI `--profile`), else `TOOLKIT_PROFILE`
 * (`okx:corp,lighter:bot1`, or a bare name for every exchange), else `default`.
 */
export function activeProfile(exchange: string): string {
  const set = activeProfiles.get(exchange);
  if (set) return set;
  const env = process.env.TOOLKIT_PROFILE;
  if (env) {
    const parts = env.split(',').map((p) => p.trim()).filter(Boolean);
    const specific = parts.find((p) => p.startsWith(`${exchange}:`));
    if (specific) return validateProfileName(specific.slice(exchange.length + 1));
    const bare = parts.find((p) => !p.includes(':'));
    if (bare) return validateProfileName(bare);
  }
  return DEFAULT_PROFILE;
}

/** Every stored profile, from the section names of the config file. */
export function listProfiles(config: ConfigFile = loadConfigFile()): Array<{ exchange: string; profile: string }> {
  return Object.keys(config).map((section) => {
    const i = section.indexOf(':');
    return i < 0 ? { exchange: section, profile: DEFAULT_PROFILE } : { exchange: section.slice(0, i), profile: section.slice(i + 1) };
  });
}

export function getConfigDir(): string {
  return process.env.TOOLKIT_HOME || path.join(os.homedir(), '.2oolkit');
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

/**
 * Read the config file. A missing file is an empty config; an unreadable or malformed one is an error
 * (never silently treated as empty — the next `config set` would overwrite every stored credential).
 */
export function loadConfigFile(): ConfigFile {
  const file = getConfigPath();
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new ActionableError(`cannot read ${file}: ${(err as Error).message}`, `check the file permissions of ${file}`);
  }
  tightenPermissions(file);
  if (text.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // The parser's own message quotes the text around the mistake — which, in this file, can be part of a key.
    const at = /position (\d+)/.exec((err as Error).message)?.[1];
    const where = at === undefined ? '' : ` (line ${text.slice(0, Number(at)).split('\n').length})`;
    throw new ActionableError(`${file} is not valid JSON${where}`, `fix the file by hand or move it away and run \`2oolkit config set\` again`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ActionableError(`${file} must contain a JSON object ({ "<exchange>": { "<key>": "<value>" } })`);
  }
  return parsed as ConfigFile;
}

/** A config file that group/others can read is made owner-only on sight (best effort; it may hold plaintext keys). */
function tightenPermissions(file: string): void {
  if (process.platform === 'win32') return;
  try {
    if (fs.statSync(file).mode & 0o077) fs.chmodSync(file, 0o600);
  } catch {
    // not ours to change; saveConfigFile still writes 0600
  }
}

/** Write atomically (temp file + rename) with owner-only permissions, also tightening an existing file/dir. */
export function saveConfigFile(config: ConfigFile): void {
  // the folder is checked (ours, closed to others) and the file is written as a new one that replaces the old: files.ts
  writePrivateFile(getConfigPath(), JSON.stringify(config, null, 2) + '\n');
}

export interface SetOptions {
  profile?: string;
  /** Store in the secret backend (keychain on macOS, data protection on Windows) instead of the file. */
  secret?: boolean;
}

/** Store one setting in a profile; secrets go to the operating system's store when there is one. */
export function setConfigValue(exchange: string, key: string, value: string, opts: SetOptions = {}): void {
  const profile = validateProfileName(opts.profile ?? DEFAULT_PROFILE);
  if (value === '') throw new ActionableError(`${exchange}.${key}: empty value, nothing saved`);
  if (markStore(value)) throw new ActionableError(`"${value}" is reserved and cannot be stored as a value`);
  const config = loadConfigFile();
  const section = profileSection(exchange, profile);
  const prevStore = markStore(config[section]?.[key]);
  const dir = getConfigDir();
  const account = keychainAccount(exchange, profile, key);
  const backend = secretBackend();
  if (opts.secret && backend !== 'file') {
    secretSet(backend, dir, account, value);
    config[section] = { ...config[section], [key]: storeMark(backend) };
    if (prevStore && prevStore !== backend) secretDelete(prevStore, dir, account);
  } else {
    config[section] = { ...config[section], [key]: value };
    if (prevStore) secretDelete(prevStore, dir, account);
  }
  saveConfigFile(config);
  if (opts.secret) clearExchangeCache(exchange); // a token obtained with the earlier key is not kept
}

/**
 * Forget what was cached for an exchange between runs: login tokens and sessions obtained with its keys
 * (`<config dir>/cache/<exchange>-…`). Called whenever a key of the exchange is replaced or removed, so that
 * removing a key also removes what was derived from it. Other accounts of the exchange simply log in again.
 */
export function clearExchangeCache(exchange: string): void {
  const dir = path.join(getConfigDir(), 'cache');
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return; // nothing cached
  }
  for (const entry of entries) {
    if (!entry.startsWith(`${exchange}-`)) continue;
    try {
      fs.rmSync(path.join(dir, entry), { force: true });
    } catch {
      // in use, or not ours: the token in it expires on its own
    }
  }
}

/** Remove one setting, or the whole profile (also deleting what it holds in the secret store). */
export function unsetConfigValue(exchange: string, key?: string, profile: string = DEFAULT_PROFILE): void {
  const config = loadConfigFile();
  const section = profileSection(exchange, profile);
  const stored = config[section];
  if (!stored) return;
  const dir = getConfigDir();
  const keys = key === undefined ? Object.keys(stored) : [key];
  for (const k of keys) {
    const store = markStore(stored[k]);
    if (store) secretDelete(store, dir, keychainAccount(exchange, profile, k));
  }
  if (key === undefined) delete config[section];
  else delete stored[key];
  saveConfigFile(config);
  clearExchangeCache(exchange);
}

/** Rename a profile (moves its secret-store items too). `default` can be neither source nor target. */
export function renameProfile(exchange: string, from: string, to: string): void {
  validateProfileName(from);
  validateProfileName(to);
  if (from === DEFAULT_PROFILE || to === DEFAULT_PROFILE) throw new ActionableError('the default profile cannot be renamed; import or set into a named profile instead');
  const config = loadConfigFile();
  const src = config[profileSection(exchange, from)];
  if (!src) throw new ActionableError(`${exchange} has no profile "${from}"`, `2oolkit profiles list ${exchange}`);
  if (config[profileSection(exchange, to)]) throw new ActionableError(`${exchange} already has a profile "${to}"`);
  const dir = getConfigDir();
  for (const [k, v] of Object.entries(src)) {
    const store = markStore(v);
    if (!store) continue;
    const value = secretGet(store, dir, keychainAccount(exchange, from, k));
    if (value === undefined) throw new ActionableError(`${exchange}:${from}.${k} is missing from the ${store === 'keychain' ? 'keychain' : 'secret store'}; nothing renamed`);
    secretSet(store, dir, keychainAccount(exchange, to, k), value);
  }
  config[profileSection(exchange, to)] = src;
  delete config[profileSection(exchange, from)];
  saveConfigFile(config);
  for (const [k, v] of Object.entries(src)) {
    const store = markStore(v);
    if (store) secretDelete(store, dir, keychainAccount(exchange, from, k));
  }
}

/** Set to 1 by someone who runs their own proxy or mock server and knows their keys are sent there. */
export const CUSTOM_HOSTS_ENV = 'TOOLKIT_ALLOW_CUSTOM_HOSTS';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * A setting that says where requests go decides who receives the account's key and signature (for some exchanges the
 * passphrase or the client secret too). So it may only name the exchange's own hosts, over https or wss. Anything
 * else is refused where the value is stored and again where it is used — an environment variable or a hand-edited
 * file is checked the same way.
 */
export function checkEndpoint(exchange: string, spec: CredentialSpec, value: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!spec.endpoint) return;
  const fail = (problem: string): never => {
    throw new ActionableError(
      `${exchange}.${spec.key} ${problem}: requests made with your keys would be sent there`,
      `remove it (2oolkit config unset ${exchange} ${spec.key}, or unset ${spec.env}); if it is your own proxy or test server, set ${CUSTOM_HOSTS_ENV}=1`,
    );
  };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail('is not an address (expected https://… or wss://…)');
  }
  if (url.username || url.password) fail('contains a user name or password');
  const custom = env[CUSTOM_HOSTS_ENV] === '1';
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const plainLoopback = (url.protocol === 'http:' || url.protocol === 'ws:') && LOOPBACK.has(url.hostname);
  if (!secure && !(custom && plainLoopback)) fail(`is not an https or wss address (${url.protocol}//${url.hostname})`);
  if (custom || spec.endpoint.hosts === 'any') return;
  const host = url.hostname.toLowerCase();
  if (!spec.endpoint.hosts.some((h) => host === h || host.endsWith(`.${h}`))) fail(`points at ${host}, which is not one of ${exchange}'s own addresses`);
}

export type ResolvedCredentials = Record<string, string | undefined>;

function storedValue(exchange: string, profile: string, key: string, raw: string | undefined): string | undefined {
  const store = markStore(raw);
  if (!store) return nonEmpty(raw);
  return nonEmpty(secretGet(store, getConfigDir(), keychainAccount(exchange, profile, key)));
}

function profileSettings(exchange: string, profile: string): Record<string, string> {
  const section = loadConfigFile()[profileSection(exchange, profile)];
  if (!section && profile !== DEFAULT_PROFILE) throw new ActionableError(`${exchange} has no profile "${profile}"`, `2oolkit profiles list ${exchange}  /  2oolkit config set ${exchange} <key> --profile ${profile}`);
  return section ?? {};
}

/**
 * Resolve every declared credential of one profile (default: the active one).
 * Default profile: env var → stored → default. Named profile: stored → default (env vars ignored).
 *
 * A value kept in the keychain is fetched the first time its property is read, not here: a command that only needs
 * the non-secret settings (public market data, a dry-run preview) never touches a secret or a locked keychain.
 */
export function resolveCredentials(exchange: string, specs: CredentialSpec[], profile: string = activeProfile(exchange)): ResolvedCredentials {
  const stored = profileSettings(exchange, profile);
  const out: ResolvedCredentials = {};
  for (const spec of specs) {
    const env = profile === DEFAULT_PROFILE ? nonEmpty(process.env[spec.env]) : undefined;
    const raw = stored[spec.key];
    if (env !== undefined || !markStore(raw)) {
      const given = env ?? nonEmpty(raw);
      if (given !== undefined) checkEndpoint(exchange, spec, given);
      if (spec.secret) rememberSecret(given); // from now on it is masked in anything this process prints
      out[spec.key] = given ?? spec.default;
      continue;
    }
    let fetched: { value: string | undefined } | undefined;
    Object.defineProperty(out, spec.key, {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!fetched) {
          const value = storedValue(exchange, profile, spec.key, raw);
          if (value !== undefined) checkEndpoint(exchange, spec, value); // an address kept in the secret store is checked like any other
          if (spec.secret) rememberSecret(value);
          fetched = { value: value ?? spec.default };
        }
        return fetched.value;
      },
      set: (value: string | undefined) => {
        fetched = { value };
      },
    });
  }
  // Printed or serialised as a whole (a library user's debug line, an error handler that dumps its context), the
  // object shows which settings it has and the plain ones — never a key, and without fetching one from the store.
  const shown = () => Object.fromEntries(specs.map((spec) => [spec.key, isSensitiveSpec(spec) ? '[hidden]' : (Object.getOwnPropertyDescriptor(out, spec.key)?.value as string | undefined)]));
  Object.defineProperty(out, util.inspect.custom, { value: shown, enumerable: false });
  Object.defineProperty(out, 'toJSON', { value: shown, enumerable: false });
  return out;
}

/** Same as resolveCredentials, but throws an ActionableError naming every missing required key. */
export function requireCredentials(exchange: string, specs: CredentialSpec[], profile: string = activeProfile(exchange)): Record<string, string> {
  const creds = resolveCredentials(exchange, specs, profile);
  const missing = specs.filter((s) => s.required && !creds[s.key]);
  if (missing.length > 0) {
    const named = profile !== DEFAULT_PROFILE;
    const names = missing.map((s) => (named ? s.key : `${s.key} (env ${s.env})`)).join(', ');
    throw new MissingCredentialsError(
      `${exchange}${named ? ` (profile ${profile})` : ''}: missing credentials: ${names}`,
      `2oolkit setup ${exchange}${named ? ` --profile ${profile}` : ''} (a page in your browser)  /  ` + missing.map((s) => `2oolkit config set ${exchange} ${s.key}${named ? ` --profile ${profile}` : ''}`).join('  /  '),
      exchange,
      profile,
      missing.map((s) => s.key),
    );
  }
  return creds as Record<string, string>;
}

/**
 * The same typed error for a requirement that is not one fixed list (one of two keys, a key per login method), so
 * that the offer to register keys follows as it does after `requireCredentials`. `hint` names the settings.
 */
export function missingCredentials(exchange: string, keys: string[], message: string, hint: string, profile: string = activeProfile(exchange)): MissingCredentialsError {
  const named = profile !== DEFAULT_PROFILE;
  return new MissingCredentialsError(message, `2oolkit setup ${exchange}${named ? ` --profile ${profile}` : ''} (a page in your browser)  /  ${hint}`, exchange, profile, keys);
}

/** Where a credential's effective value comes from. Never reads a secret out of the keychain. */
export function credentialSource(
  exchange: string,
  spec: CredentialSpec,
  profile: string = activeProfile(exchange),
): 'env' | 'keychain' | 'dpapi' | 'config' | 'default' | 'unset' {
  if (profile === DEFAULT_PROFILE && nonEmpty(process.env[spec.env])) return 'env';
  const raw = loadConfigFile()[profileSection(exchange, profile)]?.[spec.key];
  // Existence only: reporting where a value lives must not read the secret itself.
  const store = markStore(raw);
  if (store) return secretHas(store, getConfigDir(), keychainAccount(exchange, profile, spec.key)) ? store : 'unset';
  if (nonEmpty(raw)) return 'config';
  if (spec.default !== undefined) return 'default';
  return 'unset';
}

/** A secret on screen: whether it is set, never any part of it. */
export function maskSecret(value: string | undefined): string {
  return value ? '********' : '(not set)';
}

/** An identifier (API key id, client id) on screen: enough to tell two keys apart, not the whole value. */
export function maskId(value: string | undefined): string {
  if (!value) return '(not set)';
  if (value.length <= 10) return '****';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/**
 * A yes/no setting. What is neither is an error: a value such as "on" or "enabled" must not quietly mean "no" — for a
 * switch that selects a test environment, that would send to the real one.
 */
export function parseSwitch(value: string | undefined, name: string): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '' || v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  throw new ActionableError(`${name} must be true or false, got "${value}"`, 'use true or false');
}

function nonEmpty(v: string | undefined): string | undefined {
  return v === undefined || v === '' ? undefined : v;
}
