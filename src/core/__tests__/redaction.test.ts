import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrvtSigner } from '../../exchanges/grvt/signing';
import { ActionableError, handleError, serializeError } from '../errors';
import { hexPrivateKey } from '../keys';
import { output, toJson } from '../output';
import { forgetSecrets, REDACTED, rememberSecret, scrub, scrubDeep } from '../redaction';

/** Made-up values: long and distinct, so a leak into output is detectable. */
const KEY = 'ab12'.repeat(16); // shaped like a 32-byte hex key
const PEM = '-----BEGIN PRIVATE KEY-----\nMADEUPmadeupMADEUPmadeup0123\nmadeupMADEUPmadeupMADEUP4567\n-----END PRIVATE KEY-----';

let printed: string[];
beforeEach(() => {
  forgetSecrets();
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void printed.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void printed.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  forgetSecrets();
  process.exitCode = 0;
});

describe('the secret net', () => {
  it('masks a remembered value in text, in the forms it takes on its way into a library', () => {
    rememberSecret(KEY);
    expect(scrub(`invalid BytesLike value (argument="value", value="0x${KEY}", code=INVALID_ARGUMENT)`)).toBe(`invalid BytesLike value (argument="value", value="${REDACTED}", code=INVALID_ARGUMENT)`);
    expect(scrub(`key ${KEY.toLowerCase()} and ${KEY}`)).toBe(`key ${REDACTED} and ${REDACTED}`);
    forgetSecrets();
    rememberSecret(`"0x${KEY}"`); // stored with its quotes, as a careless import leaves it
    expect(scrub(`got 0x${KEY}`)).toBe(`got ${REDACTED}`);
    expect(scrub(`got ${KEY} bare`)).toBe(`got ${REDACTED} bare`);
  });

  it('does not remember short values, which would blank ordinary words out of every output', () => {
    rememberSecret('1234');
    rememberSecret(undefined);
    expect(scrub('order 1234 filled')).toBe('order 1234 filled');
  });

  it('reaches into nested results, keys included, and leaves untouched data untouched', () => {
    rememberSecret(PEM);
    const data = { a: [{ note: `key was ${PEM}` }], [`k-${KEY}`]: 1 };
    expect(scrubDeep(data)).toEqual({ a: [{ note: `key was ${REDACTED}` }], [`k-${KEY}`]: 1 });
    const clean = { rows: [{ symbol: 'BTC' }] };
    expect(scrubDeep(clean)).toBe(clean);
  });

  it('covers everything a command prints: results, JSON, errors, hints', () => {
    rememberSecret(KEY);
    rememberSecret(PEM);
    output({ echoed: `Bearer ${KEY}`, pem: PEM }, { json: true });
    output([{ header: KEY }]);
    handleError(new Error(`invalid BytesLike value (value="0x${KEY}")`));
    handleError(new ActionableError(`bad key ${KEY}`, `try without ${KEY}`));
    handleError(new Error(`again ${KEY}`), { json: true });
    const all = printed.join('\n');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('MADEUPmadeupMADEUPmadeup0123');
    expect(all).toContain(REDACTED);
    expect(JSON.stringify(serializeError(new Error(`x ${KEY}`)))).not.toContain(KEY);
    expect(toJson({ big: 12n })).toContain('"12"');
  });
});

describe('a private key on its way to a signing library', () => {
  it('is normalised when well formed', () => {
    expect(hexPrivateKey(KEY, 'the key')).toBe(`0x${KEY}`);
    expect(hexPrivateKey(`  0x${KEY}\n`, 'the key')).toBe(`0x${KEY}`);
  });

  it('is refused when malformed, saying what is wrong and nothing of the key', () => {
    const cases: Array<[string, RegExp]> = [
      [KEY.slice(1), /it has 63 hex characters/],
      [`${KEY}0`, /it has 65 hex characters/],
      [`"0x${KEY}"`, /it is wrapped in quotes/],
      [`${KEY.slice(0, 63)}z`, /it contains characters that are not hex/],
      ['', /it has 0 hex characters/],
    ];
    for (const [value, why] of cases) {
      let message = '';
      try {
        hexPrivateKey(value, 'Lighter ethPrivateKey');
      } catch (err) {
        message = `${(err as ActionableError).message} ${(err as ActionableError).hint}`;
      }
      expect(message, value.slice(0, 6)).toMatch(why);
      expect(message).toMatch(/^Lighter ethPrivateKey is not a valid private key/);
      if (value.length > 8) expect(message).not.toContain(value.slice(2, 30));
    }
  });
});

describe('exchange code never hands an unchecked key to the signing library', () => {
  it('a malformed GRVT signing key is refused before the library can quote it', () => {
    const bad = `0x${KEY.slice(0, 63)}`;
    let message = '';
    try {
      new GrvtSigner(bad, 325);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/the GRVT signing key is not a valid private key.*it has 63 hex characters/);
    expect(message).not.toContain(KEY.slice(0, 20));
  });

  it('every `new Wallet(…)` / `new SigningKey(…)` in the exchange modules takes a checked or locally built value', () => {
    const root = path.resolve(__dirname, '../../exchanges');
    const unchecked: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(file);
        } else if (entry.name.endsWith('.ts')) {
          fs.readFileSync(file, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (!/new (Wallet|SigningKey)\(/.test(line)) return;
              // a key goes through a checker that names no value in its error, or was built here from bytes
              if (/hexPrivateKey\(|normalizePrivateKey\(|hex64\(|toString\('hex'\)|new SigningKey\(hex\)/.test(line)) return;
              unchecked.push(`${path.relative(root, file)}:${i + 1}  ${line.trim()}`);
            });
        }
      }
    };
    walk(root);
    expect(unchecked).toEqual([]);
  });
});
