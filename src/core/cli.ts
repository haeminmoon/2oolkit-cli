import * as fs from 'fs';
import { Command, InvalidArgumentError } from 'commander';
import { DEFAULT_PROFILE, activeProfile, isSensitiveSpec, listProfiles, resolveCredentials, setActiveProfile } from './config';
import { ActionableError, handleError, MissingCredentialsError } from './errors';
import { isJson, output, toJson, type OutputOptions } from './output';
import type { ExchangeModule } from './types';

/**
 * `2oolkit <exchange> --profile <name> …`: every credential lookup of that exchange in this run uses the profile.
 * Accepted before or after the subcommand.
 */
export function attachProfileOption(cmd: Command, exchange: string, module?: ExchangeModule): Command {
  cmd.option('-P, --profile <name>', 'credential profile on this machine (default "default"; also TOOLKIT_PROFILE=<exchange>:<name>)');
  ATTACHED.set(exchange, { module, options: () => cmd.opts() });
  cmd.hook('preAction', (thisCommand) => {
    setActiveProfile(exchange, thisCommand.opts().profile as string | undefined);
    if (module) warnIgnoredEnvironment(module);
  });
  return cmd;
}

/** The exchanges of this program, with the options given on `2oolkit <id>`: what a write preview needs to say where a request goes. */
const ATTACHED = new Map<string, { module?: ExchangeModule; options: () => Record<string, unknown> }>();

const hostOf = (address: string): string => {
  try {
    return new URL(address).host; // the host only: an address can carry a provider key in its path or query
  } catch {
    return 'an address that could not be read';
  }
};

/** Settings that decide where requests go: the environment switches and every address that replaces the exchange's own. */
const selectsEnvironment = (spec: { key: string; endpoint?: unknown }) => spec.endpoint !== undefined || /^(env|environment|testnet|demo)$/i.test(spec.key);

/**
 * Where the requests of this run go: the environment the account's settings select, plus any address that replaces
 * one of the exchange's own. `undefined` for an exchange with one environment and no replaced address.
 */
export function previewEnvironment(exchange: string): string | undefined {
  const entry = ATTACHED.get(exchange);
  if (!entry?.module) return undefined;
  const specs = entry.module.credentials.filter((s) => !isSensitiveSpec(s));
  const settings = resolveCredentials(exchange, specs);
  const parts: string[] = [];
  const env = entry.module.environment?.(settings, entry.options());
  if (env) parts.push(env);
  for (const spec of specs) {
    const value = settings[spec.key];
    if (spec.endpoint !== undefined && value && value !== spec.default) parts.push(`${spec.key} → ${hostOf(value)}`);
  }
  return parts.length ? parts.join(', ') : undefined;
}

const warned = new Set<string>();

/**
 * A named account does not read environment variables. Someone who exports `<EXCHANGE>_ENV=testnet` and then names
 * an account would otherwise trade on whatever that account is stored for, believing it is the test environment.
 * Said once, on stderr, when the variable asks for something else than the account uses.
 */
function warnIgnoredEnvironment(module: ExchangeModule): void {
  try {
    const profile = activeProfile(module.id);
    if (profile === DEFAULT_PROFILE) return;
    const specs = module.credentials.filter((s) => !isSensitiveSpec(s) && selectsEnvironment(s));
    if (!specs.length) return;
    const stored = resolveCredentials(module.id, specs);
    for (const spec of specs) {
      const asked = process.env[spec.env]?.trim();
      if (!asked || asked === (stored[spec.key] ?? '') || warned.has(spec.env)) continue;
      warned.add(spec.env);
      const uses = stored[spec.key] ? `"${spec.endpoint !== undefined ? hostOf(stored[spec.key]!) : stored[spec.key]}"` : 'its default';
      console.error(`Note: ${spec.env} is set in this shell, but the account ${module.id}:${profile} does not read environment variables — its ${spec.key} is ${uses}. To change it: 2oolkit config set ${module.id} ${spec.key} --profile ${profile}`);
    }
  } catch {
    // an unknown account or an unreadable config is reported by the command itself
  }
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

/**
 * How the question about missing keys ended: the person registered them and said so (`registered`), did not want to
 * or could not be asked (`declined` — the error is reported as it is), or began and broke off (`stopped` — the
 * handler has said why, nothing more is run).
 */
export type MissingKeysOutcome = 'registered' | 'declined' | 'stopped';

export interface MissingKeysContext {
  /** Whether the command is run again once the keys are in. Not when it would send something (`--yes`). */
  continues: boolean;
}

/** Asked when a command stops because keys are missing. */
export type MissingKeysHandler = (missing: MissingCredentialsError, context: MissingKeysContext) => Promise<MissingKeysOutcome>;
let missingKeysHandler: MissingKeysHandler | undefined;

/**
 * What to do when a command needs keys that are not registered. The CLI entry sets it (offer the key registration
 * page to a person at the terminal); a library user or a test has none, and the error is reported as it is.
 */
export function setMissingKeysHandler(handler: MissingKeysHandler | undefined): void {
  missingKeysHandler = handler;
}

/** Wrap a commander action: print the returned value, report errors, never throw. */
export function action(fn: Handler): (...args: any[]) => Promise<void> {
  return async (...args: any[]) => {
    // commander passes (...positional, options, command)
    const opts = (args.length >= 2 ? args[args.length - 2] : {}) as OutputOptions;
    const run = async () => {
      const result = await fn(...args);
      if (result !== undefined) output(result, opts);
    };
    try {
      await run();
    } catch (err) {
      if (err instanceof MissingCredentialsError) {
        // A client does not know which account its keys came from; whoever reads the error (a person, an AI tool) must.
        if (err.profile === undefined) err.profile = activeProfile(err.exchange);
        // Keys are missing: once, a person may register them on the spot, and the command they typed then goes on.
        // Never for machine-readable output — whoever reads that cannot answer a question.
        if (missingKeysHandler && !isJson(opts)) {
          // Only a command that changes nothing is run again. A request that was to be sent (`--yes`) is not: by the
          // time the keys are in, minutes have passed since it was typed and nobody may be looking at this terminal.
          const continues = (opts as { yes?: boolean }).yes !== true;
          let outcome: MissingKeysOutcome;
          try {
            outcome = await missingKeysHandler(err, { continues });
          } catch {
            outcome = 'declined';
          }
          if (outcome === 'registered' && continues) {
            try {
              await run();
            } catch (again) {
              handleError(again, { json: isJson(opts) });
            }
            return;
          }
          if (outcome !== 'declined') {
            // The command did not do what was asked: a script that goes on after it must see that.
            process.exitCode = 1;
            if (outcome === 'registered') console.error('The keys are registered. Nothing was sent — run the command again to send it.');
            return;
          }
        }
      }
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

/**
 * Field names whose value is something the user typed to prove who they are — a password, a passphrase, a
 * one-time code, a recovery key, a private key. A preview is printed to a terminal and may be handed to an AI
 * model, so such a value is never echoed back, in any command, whether or not the command asked for it.
 */
const TYPED_SECRET =
  /^((new|old|login|trade|fund|withdraw|sub)?_?(password|passphrase|passwd|pwd)|totp(_?code)?|otp(_?code)?|two_?factor(_?(token|code|proof))?|proof|recovery_?key|google_?code|(sub_?)?private_?key|secret(_?key)?|api_?secret|mnemonic|seed_?phrase)$/i;

function redactFields(value: unknown, keys: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => redactFields(v, keys));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const hide = keys.has(k) || (TYPED_SECRET.test(k) && v !== undefined && v !== null && v !== '' && v !== false);
      out[k] = hide ? '***' : redactFields(v, keys);
    }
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
  {
    const { redact, ...rest } = preview;
    preview = { ...rest, request: redactFields(preview.request, new Set(redact ?? [])) };
  }
  const profile = previewProfile(preview.exchange);
  const environment = previewEnvironment(preview.exchange);
  if (isJson(opts)) {
    console.log(toJson({ dryRun: true, ...preview, ...(profile ? { profile } : {}), ...(environment ? { environment } : {}), hint: 'add --yes to send' }));
  } else {
    console.log(`DRY RUN — nothing was sent. Add --yes to execute.`);
    console.log(`exchange  ${preview.exchange}`);
    if (profile) console.log(`profile   ${profile}`);
    if (environment) console.log(`env       ${environment}`);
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

/**
 * A whole number written in digits. "1e3" and "0x10" are refused (nobody means them, and a typo should not become
 * an amount or an id), and so is a number too large to hold exactly: beyond 2^53 a number is rounded, and a rounded
 * order id names another order.
 */
export function parseInteger(value: string, name = 'value'): number {
  const v = value.trim();
  if (!/^[+-]?\d+$/.test(v)) throw new InvalidArgumentError(`${name} must be an integer, got "${value}"`);
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new InvalidArgumentError(`${name} is too large to be passed exactly (more than 2^53), got "${value}"`);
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

/**
 * A secret that a command takes as an option (a private key to register, the key of a new sub-account). Given as
 * `-` it is read from standard input, so it is in no command line. Given inline it still works, with a note on
 * stderr about where it now is: the shell history and, while the command ran, the process list.
 */
export function secretOption(value: string | undefined, option: string): string | undefined {
  if (value === undefined) return undefined;
  if (value === '-') {
    const piped = readInputFile(0, option).trim();
    if (!piped) throw new ActionableError(`${option} -: nothing arrived on standard input`, `pipe the value in: pbpaste | 2oolkit … ${option} -`);
    return piped;
  }
  console.error(`warning: ${option} was given on the command line, so its value is now in your shell history and was visible in the process list. Next time pass "${option} -" and pipe the value in.`);
  return value;
}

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
