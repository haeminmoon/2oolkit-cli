import { ActionableError } from './errors';

/**
 * A 32-byte private key as `0x` + 64 hex characters, or an error that says what is wrong without showing the key.
 * A key goes through here before it reaches a signing library: the library's own error for a malformed key quotes
 * the key in full.
 */
export function hexPrivateKey(value: string, name: string): string {
  const v = value.trim();
  const bare = v.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{64}$/.test(bare)) return `0x${bare}`;
  const quoted = /^['"].*['"]$/s.test(v);
  const what = quoted ? 'it is wrapped in quotes' : /^[0-9a-fA-F]*$/.test(bare) ? `it has ${bare.length} hex characters` : 'it contains characters that are not hex';
  throw new ActionableError(`${name} is not a valid private key: expected 64 hex characters (with or without 0x), but ${what}`, 'enter it again: 2oolkit setup');
}
