import { scrub, scrubDeep } from './redaction';

export interface OutputOptions {
  output?: string;
  json?: boolean;
}

export function isJson(opts: OutputOptions | undefined): boolean {
  return !!opts && (opts.json === true || opts.output === 'json');
}

/** JSON.stringify that survives BigInt values. */
export function toJson(data: unknown): string {
  // The secret net (redaction.ts): on the values, so a multi-line key is caught, and on the text, for anything else.
  return scrub(JSON.stringify(scrubDeep(data), (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}

/**
 * Print a command result. `--json` / `-o json` prints the data verbatim; otherwise a readable table:
 * arrays of objects → console.table (nested values inlined as JSON), objects → aligned key/value lines.
 */
export function output(data: unknown, opts?: OutputOptions): void {
  if (isJson(opts)) {
    console.log(toJson(data));
    return;
  }
  printHuman(scrubDeep(data));
}

function printHuman(data: unknown): void {
  if (data === undefined || data === null) {
    console.log('(empty)');
    return;
  }
  if (Array.isArray(data)) {
    if (data.length === 0) {
      console.log('(no rows)');
      return;
    }
    if (data.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row))) {
      console.table(data.map((row) => flattenRow(row as Record<string, unknown>)));
    } else {
      console.table(data.map((v) => (typeof v === 'object' ? inline(v) : v)));
    }
    return;
  }
  if (typeof data === 'object') {
    const entries = Object.entries(data as Record<string, unknown>);
    if (entries.length === 0) {
      console.log('(empty)');
      return;
    }
    const width = Math.max(...entries.map(([k]) => k.length));
    for (const [key, value] of entries) {
      console.log(`${key.padEnd(width)}  ${typeof value === 'object' && value !== null ? inline(value) : String(value)}`);
    }
    return;
  }
  console.log(String(data));
}

function flattenRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v !== null && typeof v === 'object' ? inline(v) : v;
  return out;
}

function inline(v: unknown): string {
  const s = JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
  return s.length > 120 ? s.slice(0, 117) + '...' : s;
}

/** Exit quietly when stdout is closed early (e.g. `2oolkit … | head`). Call once from CLI entry points. */
export function installPipeGuard(): void {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0);
    throw err;
  });
}
