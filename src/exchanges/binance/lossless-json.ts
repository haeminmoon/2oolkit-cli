/**
 * JSON.parse that keeps integers outside ±2^53 exact by turning them into strings.
 *
 * European options order ids (e.g. `4611875134427365377`) exceed Number.MAX_SAFE_INTEGER, so a plain
 * JSON.parse would silently round them and a later cancel/query by that id would hit the wrong order.
 * Only bare integer tokens outside string literals are touched; decimals and safe integers stay numbers.
 * Non-JSON text is returned unchanged (like core/http's parser).
 */
export function parseJsonLossless(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(quoteUnsafeIntegers(text));
  } catch {
    return text;
  }
}

/** Wrap unsafe integer literals (outside strings) in quotes. Exported for tests. */
export function quoteUnsafeIntegers(text: string): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      // copy the whole string literal verbatim
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i + 1;
      while (j < n && /[0-9eE+\-.]/.test(text[j])) j++;
      const token = text.slice(i, j);
      const digits = token.replace(/^-/, '');
      if (/^-?\d+$/.test(token) && digits.length >= 16 && !Number.isSafeInteger(Number(token))) out += `"${token}"`;
      else out += token;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
