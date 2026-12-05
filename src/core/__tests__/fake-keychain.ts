import type { SecurityRunner } from '../secrets';

/**
 * In-memory stand-in for `/usr/bin/security` (never the real keychain). It reproduces the behaviours the storage
 * layer has to survive, as observed with the real tool on macOS (live probe 2026-12-05, throwaway values):
 * - `find-generic-password -w` prints the value as-is only when every byte is printable ASCII, otherwise as hex;
 * - `-i` reads at most 4095 characters of a line: the head is executed, the tail fails as an unknown command;
 * - a missing item is exit 44 for find and delete; a locked keychain without a GUI is exit 36 for anything that
 *   touches the secret, while attribute lookups (no `-w`) still work.
 */
export function fakeKeychain() {
  const items = new Map<string, Buffer>();
  const calls: Array<{ args: string[]; input?: string }> = [];
  const state = { locked: false, failDelete: false };
  const notFound = { status: 44, stdout: '', stderr: 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n' };
  const lockedOut = { status: 36, stdout: '', stderr: 'security: SecKeychainItemCopyContent: User interaction is not allowed.\n' };

  const run: SecurityRunner = (args, input) => {
    calls.push({ args, input });
    if (args[0] === '-i') {
      if (state.locked) return lockedOut;
      const line = (input ?? '').replace(/\n$/, '');
      const head = line.slice(0, 4095);
      const m = /^add-generic-password -U -a "([^"]+)" -s "([^"]+)" (?:-X ([0-9a-f]*)|-w (\S+))$/.exec(head);
      if (!m) return { status: 2, stdout: '', stderr: 'Usage: add-generic-password [-h] [-a account] [-s service] [-w password]\n' };
      const hex = m[3] !== undefined && m[3].length % 2 ? m[3].slice(0, -1) : m[3];
      items.set(`${m[2]}|${m[1]}`, hex !== undefined ? Buffer.from(hex, 'hex') : Buffer.from(m[4], 'utf8'));
      if (line.length > 4095) return { status: 1, stdout: '', stderr: `security: unknown command "${line.slice(4095)}"\n` };
      return { status: 0, stdout: '', stderr: '' };
    }
    const key = `${args[args.indexOf('-s') + 1]}|${args[args.indexOf('-a') + 1]}`;
    if (args[0] === 'find-generic-password') {
      const v = items.get(key);
      if (v === undefined) return notFound;
      if (!args.includes('-w')) return { status: 0, stdout: `keychain: "fake"\n    "acct"<blob>="${args[args.indexOf('-a') + 1]}"\n`, stderr: '' };
      if (state.locked) return lockedOut;
      const printable = v.every((b) => b >= 0x20 && b <= 0x7e);
      return { status: 0, stdout: `${printable ? v.toString('latin1') : v.toString('hex')}\n`, stderr: '' };
    }
    if (args[0] === 'delete-generic-password') {
      if (state.failDelete) return lockedOut;
      return items.delete(key) ? { status: 0, stdout: '', stderr: '' } : notFound;
    }
    return { status: 1, stdout: '', stderr: `security: unknown command "${args[0]}"\n` };
  };

  /** Stored value as text (what Keychain Access would show). */
  const text = (service: string, account: string): string | undefined => items.get(`${service}|${account}`)?.toString('utf8');
  /** Calls that asked for a secret value (`find-generic-password … -w`). */
  const secretReads = () => calls.filter((c) => c.args[0] === 'find-generic-password' && c.args.includes('-w')).length;
  return { items, calls, run, state, text, secretReads };
}
