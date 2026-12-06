/**
 * Values that must never be printed. Every secret this process resolves from a profile or the environment is
 * remembered here, and every way a command prints — results, previews, errors — is passed through `scrub`.
 *
 * It is a net, not the first line: commands are written not to print secrets in the first place. The net is for the
 * text a command does not write itself — a library's error message that quotes the key it was given, an exchange's
 * answer that echoes a header.
 */
const remembered = new Set<string>();

/** Shorter values are not remembered: masking them would blank ordinary words and numbers out of every output. */
const MIN_LENGTH = 8;

export const REDACTED = '[redacted]';

export function rememberSecret(value: string | undefined | null): void {
  if (typeof value !== 'string') return;
  const variants = new Set<string>([value, value.trim()]);
  // the forms a value takes on its way into a library: without quotes, with and without the hex prefix
  const unquoted = value.trim().replace(/^(['"])(.*)\1$/s, '$2');
  variants.add(unquoted);
  variants.add(unquoted.replace(/^0x/i, ''));
  if (/^[0-9a-fA-F]+$/.test(unquoted)) variants.add(`0x${unquoted}`);
  for (const v of variants) if (v.length >= MIN_LENGTH) remembered.add(v);
}

/** Test hook. */
export function forgetSecrets(): void {
  remembered.clear();
}

export function scrub(text: string): string {
  if (remembered.size === 0 || text.length < MIN_LENGTH) return text;
  let out = text;
  // longest first, so a value is not left half-masked by a shorter variant of itself
  for (const secret of [...remembered].sort((a, b) => b.length - a.length)) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    const lower = secret.toLowerCase();
    if (lower !== secret && out.includes(lower)) out = out.split(lower).join(REDACTED);
  }
  return out;
}

/** `scrub` over every string of a value (keys included). The value is copied only where something had to change. */
export function scrubDeep<T>(value: T, depth = 0): T {
  if (remembered.size === 0 || depth > 32) return value;
  if (typeof value === 'string') return scrub(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const copy = value.map((v) => {
      const s = scrubDeep(v, depth + 1);
      if (s !== v) changed = true;
      return s;
    });
    return (changed ? copy : value) as T;
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    let changed = false;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const key = scrub(k);
      const s = scrubDeep(v, depth + 1);
      if (key !== k || s !== v) changed = true;
      copy[key] = s;
    }
    return (changed ? copy : value) as T;
  }
  return value;
}
