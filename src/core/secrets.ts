import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { dpapiDelete, dpapiForget, dpapiGet, dpapiHas, dpapiSet } from './dpapi';
import { ActionableError } from './errors';

/**
 * Where secret credential values live.
 *
 * - `keychain` (macOS default): the login Keychain, via `/usr/bin/security`. The value is handed over on stdin
 *   (`security -i`), so it never appears in a process list or shell history. Every write is read back and compared.
 * - `dpapi` (Windows default): encrypted under the signed-in Windows account, ciphertext in `secrets.dpapi.json`
 *   next to the config file (`dpapi.ts`).
 * - `file`: inside `config.json` (0600): the default on Linux, and always under tests.
 *
 * `TOOLKIT_SECRET_STORE=keychain|dpapi|file` overrides the default. Nothing ever leaves the machine.
 *
 * What the keychain protects against: plaintext keys on disk (backups, cloud-synced folders, a committed dotfile,
 * `grep`), and reads while the keychain is locked. What it does not: a program already running as this user — items
 * written by `security` can be read back through `security` without a prompt.
 */
/** A store of the operating system: the value is kept there and config.json only says so. */
export type OsStore = 'keychain' | 'dpapi';
export type SecretBackend = OsStore | 'file';

/** Value stored in config.json in place of a secret that lives in the keychain. */
export const KEYCHAIN_MARK = '@keychain';
/** Value stored in config.json in place of a secret kept under Windows data protection. */
export const DPAPI_MARK = '@dpapi';

const MARKS: Record<OsStore, string> = { keychain: KEYCHAIN_MARK, dpapi: DPAPI_MARK };

/** The mark written to config.json for a value that lives in `store`. */
export const storeMark = (store: OsStore): string => MARKS[store];

/** Which store a config.json value points at; `undefined` for an ordinary value. The mark, not the platform, decides. */
export function markStore(value: unknown): OsStore | undefined {
  return value === KEYCHAIN_MARK ? 'keychain' : value === DPAPI_MARK ? 'dpapi' : undefined;
}

export function secretBackend(): SecretBackend {
  const forced = process.env.TOOLKIT_SECRET_STORE;
  if (forced === 'keychain' || forced === 'dpapi' || forced === 'file') return forced;
  if (forced) throw new ActionableError(`TOOLKIT_SECRET_STORE must be keychain, dpapi or file, got "${forced}"`);
  if (defaultForTests) return defaultForTests;
  return process.platform === 'darwin' ? 'keychain' : process.platform === 'win32' ? 'dpapi' : 'file';
}

let defaultForTests: SecretBackend | undefined;

/**
 * Test hook: the store used when TOOLKIT_SECRET_STORE is not set, so that tests never touch the real stores. It is a
 * function call, not a variable of the environment: nothing a user has exported for another reason (a test runner's
 * own marker, say) moves the keys of the shipped program out of the operating system's store.
 */
export function setDefaultBackendForTests(backend: SecretBackend | undefined): void {
  defaultForTests = backend;
}

/** What to call the place a secret is kept, for messages. */
export function secretStoreName(backend: SecretBackend = secretBackend()): string {
  return backend === 'keychain' ? 'macOS Keychain' : backend === 'dpapi' ? 'Windows data protection' : 'config.json';
}

/** One keychain item per (config dir, exchange, profile, key); a custom TOOLKIT_HOME gets its own service name. */
export function keychainService(configDir: string): string {
  const standard = path.join(os.homedir(), '.2oolkit');
  if (path.resolve(configDir) === path.resolve(standard)) return '2oolkit';
  return `2oolkit ${createHash('sha256').update(path.resolve(configDir)).digest('hex').slice(0, 8)}`;
}

export function keychainAccount(exchange: string, profile: string, key: string): string {
  return `${exchange}:${profile}:${key}`;
}

/** Minimal runner seam so tests can replace `security` without touching the real keychain. */
export type SecurityRunner = (args: string[], input?: string) => { status: number | null; stdout: string; stderr: string };

const defaultRunner: SecurityRunner = (args, input) => {
  if (process.platform !== 'darwin') {
    throw new ActionableError(
      'this setting is stored in the macOS Keychain, which does not exist on this platform',
      'enter the key again on this machine: 2oolkit config set <exchange> <key> [--profile <name>]',
    );
  }
  const r = spawnSync('/usr/bin/security', args, { input, encoding: 'utf8', timeout: 15_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
let runner: SecurityRunner = defaultRunner;
const cache = new Map<string, string | null>();

/**
 * Forget the values and presence read so far, in both stores: a process that lives long (the MCP server) would
 * otherwise go on showing a key that was replaced in a terminal. The key page calls it when it opens.
 */
export function forgetCachedSecrets(): void {
  cache.clear();
  dpapiForget();
}

/** Test hook. Returns the previous runner. */
export function setSecurityRunner(next: SecurityRunner | undefined): SecurityRunner {
  const prev = runner;
  runner = next ?? defaultRunner;
  cache.clear();
  return prev;
}

/**
 * `security find-generic-password -w` prints the stored bytes as they are only when every byte is printable ASCII;
 * anything else (a multi-line PEM key, non-ASCII text) comes back hex-encoded with no marker, indistinguishable from
 * a secret that is a hex string. So only printable ASCII is ever stored: other values are wrapped as
 * `2oolkit-b64:<base64url>` (and so is a printable value that happens to start with that prefix).
 */
const ENCODED_PREFIX = '2oolkit-b64:';

export function encodeForKeychain(value: string): string {
  if (/^[\x20-\x7e]+$/.test(value) && !value.startsWith(ENCODED_PREFIX)) return value;
  return ENCODED_PREFIX + Buffer.from(value, 'utf8').toString('base64url');
}

export function decodeFromKeychain(stored: string): string {
  return stored.startsWith(ENCODED_PREFIX) ? Buffer.from(stored.slice(ENCODED_PREFIX.length), 'base64url').toString('utf8') : stored;
}

/**
 * `security -i` reads at most 4095 characters per input line. A longer line is split: the head is executed (storing
 * a truncated secret) and the tail is reported as an unknown command. Lines are therefore capped well below that.
 */
const MAX_COMMAND_LINE = 4000;
const NOT_FOUND = 44; // errSecItemNotFound
const INTERACTION_NOT_ALLOWED = 36; // errSecInteractionNotAllowed: locked keychain in a session without a GUI

/** Drop anything that could be (part of) a secret from a diagnostic line. */
function scrub(line: string, secrets: string[] = []): string {
  let out = line;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('<redacted>');
  return out
    .replace(/-[Xw]\s+\S+/g, '-X <redacted>')
    .replace(/[A-Za-z0-9+/=_:-]{16,}/g, '<redacted>')
    .slice(0, 200)
    .trim();
}

function failure(what: string, account: string, r: { status: number | null; stderr: string }, secrets: string[] = []): ActionableError {
  const locked = r.status === null || r.status === INTERACTION_NOT_ALLOWED;
  const why = r.status === null ? 'no answer from /usr/bin/security (keychain locked?)' : scrub(r.stderr.split('\n')[0] ?? '', secrets) || `exit ${r.status}`;
  return new ActionableError(
    `could not ${what} ${account} ${what === 'save' ? 'to' : 'from'} the macOS Keychain: ${why}`,
    locked ? 'unlock the login keychain (security unlock-keychain), or set TOOLKIT_SECRET_STORE=file' : 'check the login keychain in Keychain Access, or set TOOLKIT_SECRET_STORE=file',
  );
}

const quote = (s: string) => `"${s.replace(/["\\]/g, (c) => `\\${c}`)}"`;
const cacheKey = (service: string, account: string) => `${service}\u0000${account}`;

function read(service: string, account: string): string | undefined {
  const r = runner(['find-generic-password', '-a', account, '-s', service, '-w']);
  if (r.status === 0) return decodeFromKeychain(r.stdout.replace(/\r?\n$/, ''));
  if (r.status === NOT_FOUND) return undefined;
  throw failure('read', account, r);
}

/** Store one value. Throws (and leaves nothing half-written) unless the value reads back identical. */
export function keychainSet(service: string, account: string, value: string): void {
  if (value === '') throw new ActionableError(`refusing to store an empty value for ${account}`);
  const stored = encodeForKeychain(value);
  const hex = Buffer.from(stored, 'utf8').toString('hex');
  // A wrapped value is base64url and travels as a bare word; anything else goes as hex so no character needs quoting.
  const data = stored === value ? `-X ${hex}` : `-w ${stored}`;
  const line = `add-generic-password -U -a ${quote(account)} -s ${quote(service)} ${data}`;
  if (line.length > MAX_COMMAND_LINE) {
    throw new ActionableError(
      `${account} is too long for the macOS Keychain store (${Buffer.byteLength(value)} bytes)`,
      'keep a large PEM key in a file and store its path instead (e.g. binance privateKeyPath), or set TOOLKIT_SECRET_STORE=file',
    );
  }
  const secrets = [value, stored, hex];
  cache.delete(cacheKey(service, account));
  const r = runner(['-i'], `${line}\n`);
  if (r.status !== 0) throw failure('save', account, r, secrets);
  let back: string | undefined;
  try {
    back = read(service, account);
  } catch (err) {
    throw err instanceof ActionableError ? new ActionableError(`${err.message} (the value was written but could not be verified)`, err.hint) : err;
  }
  if (back !== value) {
    runner(['delete-generic-password', '-a', account, '-s', service]);
    throw new ActionableError(`${account} did not read back from the macOS Keychain as it was written; it was removed again`, 'set TOOLKIT_SECRET_STORE=file, or store the key in a file and configure its path');
  }
  cache.set(cacheKey(service, account), value);
}

/** The stored value, `undefined` when there is no such item. A locked or failing keychain throws instead. */
export function keychainGet(service: string, account: string): string | undefined {
  const k = cacheKey(service, account);
  if (cache.has(k)) return cache.get(k) ?? undefined;
  const value = read(service, account);
  cache.set(k, value ?? null);
  return value;
}

/** Whether the item exists. Looks at the item's attributes only: the secret is not read and a locked keychain is fine. */
export function keychainHas(service: string, account: string): boolean {
  const k = cacheKey(service, account);
  if (cache.has(k)) return cache.get(k) !== null;
  const r = runner(['find-generic-password', '-a', account, '-s', service]);
  if (r.status === 0) return true;
  if (r.status === NOT_FOUND) {
    cache.set(k, null);
    return false;
  }
  throw failure('find', account, r);
}

/** Delete one item (a missing item is fine). Throws when the keychain refuses, so a caller never reports a secret as removed while it is still there. */
export function keychainDelete(service: string, account: string): void {
  cache.delete(cacheKey(service, account));
  const r = runner(['delete-generic-password', '-a', account, '-s', service]);
  if (r.status !== 0 && r.status !== NOT_FOUND) throw failure('delete', account, r);
}

// ─── one interface over both stores ─────────────────────────────────────────────────────────────────────────────────

/** Store one value of `account` (see `keychainAccount`) in `store`, for the config folder `configDir`. */
export function secretSet(store: OsStore, configDir: string, account: string, value: string): void {
  if (store === 'dpapi') dpapiSet(configDir, account, value);
  else keychainSet(keychainService(configDir), account, value);
}

/** The stored value, `undefined` when there is none. */
export function secretGet(store: OsStore, configDir: string, account: string): string | undefined {
  return store === 'dpapi' ? dpapiGet(configDir, account) : keychainGet(keychainService(configDir), account);
}

/** Whether a value is stored; never reads the value itself. */
export function secretHas(store: OsStore, configDir: string, account: string): boolean {
  return store === 'dpapi' ? dpapiHas(configDir, account) : keychainHas(keychainService(configDir), account);
}

export function secretDelete(store: OsStore, configDir: string, account: string): void {
  if (store === 'dpapi') dpapiDelete(configDir, account);
  else keychainDelete(keychainService(configDir), account);
}
