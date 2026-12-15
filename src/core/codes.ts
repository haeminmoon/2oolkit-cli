/**
 * A builder code or broker tag that a setting, an option or a caller names — or `undefined` for none.
 *
 * Outside Hyperliquid no such code has a default: an order carries one only when the account names its own. The
 * words below still read as "none", in any case and with spaces around them, because an account may hold one from
 * when a code was attached by default and it switched that off. Such a value must never go out as a code.
 */
const NO_CODE = new Set(['', 'none', 'off', 'false', '0', '-']);

export function namedCode(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim();
  return NO_CODE.has(code.toLowerCase()) ? undefined : code;
}
