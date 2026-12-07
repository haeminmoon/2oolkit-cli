import { Writable } from 'stream';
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

/**
 * Characters a terminal acts on instead of showing: control characters (escape, bell, backspace, a carriage return
 * that is not part of a line ending, …), the C1 controls, line and paragraph separators, direction overrides and
 * marks — and the characters that show as nothing (zero-width space, joiners, the byte-order mark), with which a
 * name from an exchange looks exactly like another. Tab, newline and the carriage return of a CRLF line ending are
 * left alone.
 */
const ACTED_ON = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]|\r(?!\n)/g;

/**
 * Text with every such character written out as its escape (`\u001b`). Inside JSON that is the same value in
 * another spelling, so `--json` output stays what the exchange sent; in plain text it shows what was there.
 */
export function showControls(text: string): string {
  return text.replace(ACTED_ON, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

let rawStdoutWrite: ((chunk: string) => boolean) | undefined;

/**
 * Everything this program prints passes through `showControls`. What an exchange sends — a symbol name, an error
 * message, a close reason — is printed by hundreds of commands; a terminal would act on an escape sequence in it
 * (move the cursor, rewrite lines above, set the window title, on some terminals more). Call once from CLI entry
 * points. A line editor, which positions the cursor with sequences of its own, writes through `rawStdout()`.
 */
export function installTerminalGuard(streams: Array<{ write: (...args: never[]) => boolean }> = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    const original = (stream.write as (...args: unknown[]) => boolean).bind(stream);
    if (stream === (process.stdout as unknown)) rawStdoutWrite = original as (chunk: string) => boolean;
    (stream as { write: (...args: unknown[]) => boolean }).write = (chunk: unknown, ...rest: unknown[]) => original(typeof chunk === 'string' ? showControls(chunk) : chunk, ...rest);
  }
}

/** Standard output as it was before the guard: for a line editor (readline) only, never for data. */
export function rawStdout(): Writable {
  const write = rawStdoutWrite ?? ((chunk: string) => process.stdout.write(chunk));
  return new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      write(chunk.toString());
      done();
    },
  });
}

/** Exit quietly when stdout is closed early (e.g. `2oolkit … | head`). Call once from CLI entry points. */
export function installPipeGuard(): void {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0);
    throw err;
  });
}
