import * as fs from 'fs';
import { Command, InvalidArgumentError } from 'commander';
import { DEFAULT_PROFILE, activeProfile, listProfiles, setActiveProfile } from './config';
import { ActionableError, handleError } from './errors';
import { isJson, output, toJson, type OutputOptions } from './output';

/**
 * `2oolkit <exchange> --profile <name> …`: every credential lookup of that exchange in this run uses the profile.
 * Accepted before or after the subcommand.
 */
export function attachProfileOption(cmd: Command, exchange: string): Command {
  cmd.option('-P, --profile <name>', 'credential profile on this machine (default "default"; also TOOLKIT_PROFILE=<exchange>:<name>)');
  cmd.hook('preAction', (thisCommand) => setActiveProfile(exchange, thisCommand.opts().profile as string | undefined));
  return cmd;
}

/**
 * Command-building helpers shared by every exchange.
 *
 *   readCommand(market, 'ticker <symbol>', 'Current price')          // adds -o/--json
 *     .option('--foo <x>', '...')
 *     .action(action(async (symbol, opts) => publicClient().getTicker(symbol)));
 *
 *   writeCommand(order, 'create', 'Place an order')                  // adds -o/--json and -y/--yes
 *     .requiredOption(...)
 *     .action(action(async (opts) => {
 *       const params = build(opts);
 *       if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: params })) return;
 *       return privateClient().createOrder(params);
 *     }));
 *
 * `action()` prints whatever the handler returns and turns thrown errors into a clean message + exit code 1.
 * Every state-changing command uses writeCommand and must call `confirmWrite()` before sending anything.
 */

/** A read-only subcommand with output options. */
export function readCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return withOutput(parent.command(nameAndArgs).description(description));
}

/** A state-changing subcommand: output options + --yes. Description gets a dry-run note. */
export function writeCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return withWrite(parent.command(nameAndArgs).description(`${description} (dry run unless --yes)`));
}

/** Adds `-o, --output <table|json>` and `--json`. */
export function withOutput(cmd: Command): Command {
  return cmd
    .option('-o, --output <format>', 'output format: table | json', 'table')
    .option('--json', 'shorthand for -o json');
}

/** Adds output options plus `-y, --yes`. Without --yes a write command only prints what it would send. */
export function withWrite(cmd: Command): Command {
  return withOutput(cmd).option('-y, --yes', 'actually send the request (default: dry run preview)');
}

type Handler = (...args: any[]) => Promise<unknown> | unknown;

/** Wrap a commander action: print the returned value, report errors, never throw. */
export function action(fn: Handler): (...args: any[]) => Promise<void> {
  return async (...args: any[]) => {
    // commander passes (...positional, options, command)
    const opts = (args.length >= 2 ? args[args.length - 2] : {}) as OutputOptions;
    try {
      const result = await fn(...args);
      if (result !== undefined) output(result, opts);
    } catch (err) {
      handleError(err, { json: isJson(opts) });
    }
  };
}

export interface WritePreview {
  exchange: string;
  /** e.g. `order.create`, `wallet.withdraw` */
  action: string;
  /** The exact payload that would be sent (before signing). */
  request: unknown;
  /** Optional human note, e.g. "market buy spends 10,000 KRW". */
  note?: string;
  /** Field names masked in the printed preview at any depth (passwords, secrets). The request itself is untouched. */
  redact?: string[];
}

function redactFields(value: unknown, keys: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => redactFields(v, keys));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = keys.has(k) ? '***' : redactFields(v, keys);
    return out;
  }
  return value;
}

/**
 * The account a write would use, shown in the preview whenever there is a choice: a named profile is active, or the
 * exchange has more than the default profile stored (so a forgotten `--profile` is visible before `--yes`).
 */
function previewProfile(exchange: string): string | undefined {
  try {
    const active = activeProfile(exchange);
    if (active !== DEFAULT_PROFILE) return `${exchange}:${active}`;
    return listProfiles().some((p) => p.exchange === exchange && p.profile !== DEFAULT_PROFILE) ? `${exchange}:${DEFAULT_PROFILE}` : undefined;
  } catch {
    return undefined; // an unreadable config is reported by the credential lookup itself
  }
}

/**
 * Gate for every state-changing request. Returns true when `--yes` was given.
 * Otherwise prints a dry-run preview of the request and returns false (exit code 0).
 */
export function confirmWrite(opts: OutputOptions & { yes?: boolean }, preview: WritePreview): boolean {
  if (opts.yes) return true;
  if (preview.redact?.length) {
    const { redact, ...rest } = preview;
    preview = { ...rest, request: redactFields(preview.request, new Set(redact)) };
  }
  const profile = previewProfile(preview.exchange);
  if (isJson(opts)) {
    console.log(toJson({ dryRun: true, ...preview, ...(profile ? { profile } : {}), hint: 'add --yes to send' }));
  } else {
    console.log(`DRY RUN — nothing was sent. Add --yes to execute.`);
    console.log(`exchange  ${preview.exchange}`);
    if (profile) console.log(`profile   ${profile}`);
    console.log(`action    ${preview.action}`);
    if (preview.note) console.log(`note      ${preview.note}`);
    console.log(`request   ${toJson(preview.request).replace(/\n/g, '\n          ')}`);
  }
  return false;
}

// ─── Argument parsers (use as commander option parsers or call directly) ──────────────

export function parseNumber(value: string, name = 'value'): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) throw new InvalidArgumentError(`${name} must be a number, got "${value}"`);
  return n;
}

export function parseInteger(value: string, name = 'value'): number {
  const n = parseNumber(value, name);
  if (!Number.isInteger(n)) throw new InvalidArgumentError(`${name} must be an integer, got "${value}"`);
  return n;
}

/** Validates a decimal string and returns it unchanged (keeps exchange precision; avoids float rounding). */
export function parseDecimal(value: string, name = 'value'): string {
  if (!/^-?\d+(\.\d+)?$/.test(value.trim())) throw new InvalidArgumentError(`${name} must be a decimal number, got "${value}"`);
  return value.trim();
}

export function parseList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseJson(value: string, name = 'value'): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new InvalidArgumentError(`${name} must be valid JSON`);
  }
}

/** Accepts epoch ms, epoch seconds (10 digits), or anything Date can parse (ISO, `2026-12-01`). Returns epoch ms. */
export function parseTime(value: string, name = 'time'): number {
  if (/^\d{13}$/.test(value)) return Number(value);
  if (/^\d{10}$/.test(value)) return Number(value) * 1000;
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new InvalidArgumentError(`${name} must be epoch ms/s or a date, got "${value}"`);
  return t;
}

export function oneOf<T extends string>(allowed: readonly T[], name = 'value'): (value: string) => T {
  return (value: string) => {
    const v = value as T;
    if (!allowed.includes(v)) throw new InvalidArgumentError(`${name} must be one of: ${allowed.join(', ')}`);
    return v;
  };
}

/**
 * Set for every command the MCP server runs. A command that reads a file named by an option would let an AI tool
 * read any file of the user by naming it, and have it echoed back in a preview — so under this variable no option
 * value is ever read from disk.
 */
export const NO_FILE_INPUT_ENV = 'TOOLKIT_NO_FILE_INPUT';

/** Read the file (or stdin, given 0) an option names. Every command that takes file input goes through here. */
export function readInputFile(file: string | 0, option: string): string {
  if (process.env[NO_FILE_INPUT_ENV]) {
    throw new ActionableError(`${option}: reading a file is not available through an AI tool`, 'pass the content itself as the value, or run the command in a terminal');
  }
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ActionableError(`${option}: cannot read ${file === 0 ? 'standard input' : file}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
}
