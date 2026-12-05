import Decimal from 'decimal.js';

/**
 * QFEX takes prices/quantities as JSON numbers. To keep decimal strings exact end to end (no float round trip),
 * values wrapped in `WireNumber` are written into the JSON text verbatim.
 */

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

export class WireNumber {
  readonly value: string;
  constructor(value: string | number) {
    const s = typeof value === 'number' ? numberToPlain(value) : value.trim();
    if (!DECIMAL_RE.test(s)) throw new Error(`not a decimal number: "${value}"`);
    this.value = s;
  }
  toJSON(): number {
    return Number(this.value);
  }
  toString(): string {
    return this.value;
  }
}

/** Wrap a decimal string/number for verbatim JSON output. */
export const num = (v: string | number | WireNumber): WireNumber => (v instanceof WireNumber ? v : new WireNumber(v));

/** Optional variant: undefined stays undefined. */
export const optNum = (v: string | number | undefined | null): WireNumber | undefined =>
  v === undefined || v === null || v === '' ? undefined : num(v);

/** JSON.stringify that writes WireNumber values as raw number literals and skips undefined members. */
export function stringifyWire(value: unknown): string {
  if (value instanceof WireNumber) return value.value;
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stringifyWire(v))).join(',')}]`;
  if (typeof value === 'object') {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${stringifyWire(v)}`);
    }
    return `{${parts.join(',')}}`;
  }
  if (typeof value === 'bigint') return value.toString();
  return JSON.stringify(value);
}

/** Plain-JSON view of a payload (WireNumber → number) for previews and tests. */
export function toPlain<T = unknown>(value: unknown): T {
  return JSON.parse(stringifyWire(value)) as T;
}

/** Number → plain decimal string without exponent (1e-7 → "0.0000001"). */
function numberToPlain(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`not a finite number: ${n}`);
  return new Decimal(String(n)).toFixed();
}
