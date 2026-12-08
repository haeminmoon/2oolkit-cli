import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { ActionableError } from './errors';
import { powerShellArgs, systemProgram } from './windows';
import { writePrivateFile } from './files';

/**
 * Secret store for Windows. A value is encrypted with the Windows Data Protection API under the signed-in Windows
 * account (the protection Credential Manager itself relies on) and only the ciphertext is kept, in
 * `<config dir>/secrets.dpapi.json`. Nothing but that account on that machine can turn it back into the value.
 *
 * The API is reached through Windows PowerShell (started by its absolute path), which every supported Windows has.
 * The script is fixed text with no value in it; the value goes to the script's standard input, never onto a command
 * line and never into script text, which Windows may record. Every write is decrypted again and compared before it
 * is kept.
 *
 * What it protects against: plaintext keys on disk (backups, synced folders, a copied profile folder, another
 * Windows account, a disk read without the login). What it does not: a program already running as this user.
 */
export interface Protector {
  protect(plain: Buffer): Buffer;
  unprotect(cipher: Buffer): Buffer;
}

const FILE = 'secrets.dpapi.json';
/** Mixed into the encryption so a generic "unprotect" of some other program does not open these values by accident. */
const ENTROPY = '2oolkit';
const OUTPUT = /2OOLKIT-OK:([A-Za-z0-9+/=]*)/;

/**
 * The whole script, with no value in it: Windows may record script text, so the bytes to work on arrive on standard
 * input (base64) and never become part of a script. `$m` is the method name, the only thing that differs.
 */
const SCRIPT = (method: 'Protect' | 'Unprotect') => `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')
  $d = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
  $r = [Security.Cryptography.ProtectedData]::${method}($d, $e, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write('2OOLKIT-OK:' + [Convert]::ToBase64String($r))
} catch {
  $x = $_.Exception
  while ($x.InnerException) { $x = $x.InnerException }
  [Console]::Error.Write('2OOLKIT-FAILED: ' + $x.GetType().Name)
  exit 3
}
`;

function runPowerShell(method: 'Protect' | 'Unprotect', data: Buffer, what: string): Buffer {
  if (process.platform !== 'win32') {
    throw new ActionableError(
      'this setting is protected by Windows data protection, which does not exist on this platform',
      'enter the key again on this machine: 2oolkit config set <exchange> <key> [--profile <name>]',
    );
  }
  const r = spawnSync(systemProgram('powershell'), powerShellArgs(SCRIPT(method)), { input: `${data.toString('base64')}\n`, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  const out = OUTPUT.exec(r.stdout ?? '');
  if (r.error || r.status !== 0 || !out) {
    // Only the exception's type name is taken from the output: a message could carry part of what was being processed.
    const kind = /2OOLKIT-FAILED: ([A-Za-z.]+)/.exec(r.stderr ?? '')?.[1];
    const why = r.error ? ((r.error as NodeJS.ErrnoException).code ?? 'could not start PowerShell') : (kind ?? `exit ${r.status}`);
    throw new ActionableError(
      `could not ${what} with Windows data protection: ${why}`,
      kind === 'CryptographicException'
        ? 'the value was stored by another Windows account or on another machine: enter the key again (2oolkit setup)'
        : 'check that Windows PowerShell runs on this machine, or set TOOLKIT_SECRET_STORE=file',
    );
  }
  return Buffer.from(out[1], 'base64');
}

const windowsProtector: Protector = {
  protect: (plain) => runPowerShell('Protect', plain, 'encrypt a key'),
  unprotect: (cipher) => runPowerShell('Unprotect', cipher, 'decrypt a key'),
};

let protector: Protector = windowsProtector;
const cache = new Map<string, string>();

/** Forget the values read so far: the next read decrypts what the file holds now (a key changed in another process). */
export function dpapiForget(): void {
  cache.clear();
}

/** Test hook. Returns the previous protector. */
export function setProtector(next: Protector | undefined): Protector {
  const prev = protector;
  protector = next ?? windowsProtector;
  cache.clear();
  return prev;
}

interface Items {
  version: 1;
  items: Record<string, string>;
}

const fileOf = (dir: string) => path.join(dir, FILE);
const cacheKey = (dir: string, account: string) => `${path.resolve(dir)}\u0000${account}`;

function load(dir: string): Items {
  let text: string;
  try {
    text = fs.readFileSync(fileOf(dir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, items: {} };
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ActionableError(`${fileOf(dir)} is not valid JSON`, 'restore it from a backup, or delete it and enter the keys again (2oolkit setup)');
  }
  const items = (parsed as Items | null)?.items;
  if (!items || typeof items !== 'object' || Array.isArray(items)) throw new ActionableError(`${fileOf(dir)} does not look like a key store`, 'delete it and enter the keys again (2oolkit setup)');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(items)) if (typeof v === 'string') out[k] = v;
  return { version: 1, items: out };
}

function save(dir: string, data: Items): void {
  writePrivateFile(fileOf(dir), `${JSON.stringify(data, null, 2)}\n`);
}

/** Store one value. Throws, and keeps nothing, unless the ciphertext decrypts back to exactly the value. */
export function dpapiSet(dir: string, account: string, value: string): void {
  if (value === '') throw new ActionableError(`refusing to store an empty value for ${account}`);
  cache.delete(cacheKey(dir, account));
  const plain = Buffer.from(value, 'utf8');
  const cipher = protector.protect(plain);
  if (cipher.length === 0 || cipher.equals(plain)) throw new ActionableError(`${account} was not encrypted by Windows data protection; nothing was saved`, 'set TOOLKIT_SECRET_STORE=file, or report this');
  if (!protector.unprotect(cipher).equals(plain)) throw new ActionableError(`${account} did not decrypt back as it was written; nothing was saved`, 'set TOOLKIT_SECRET_STORE=file, or report this');
  const data = load(dir);
  data.items[account] = cipher.toString('base64');
  save(dir, data);
  cache.set(cacheKey(dir, account), value);
}

/** The stored value, `undefined` when there is none. A value this account cannot decrypt throws instead. */
export function dpapiGet(dir: string, account: string): string | undefined {
  const k = cacheKey(dir, account);
  const cached = cache.get(k);
  if (cached !== undefined) return cached;
  const stored = load(dir).items[account];
  if (stored === undefined) return undefined;
  const value = protector.unprotect(Buffer.from(stored, 'base64')).toString('utf8');
  cache.set(k, value);
  return value;
}

/** Whether a value is stored. Looks at the file only: nothing is decrypted. */
export function dpapiHas(dir: string, account: string): boolean {
  return load(dir).items[account] !== undefined;
}

/** Delete one value (a missing one is fine). */
export function dpapiDelete(dir: string, account: string): void {
  cache.delete(cacheKey(dir, account));
  const data = load(dir);
  if (!(account in data.items)) return;
  delete data.items[account];
  save(dir, data);
}
