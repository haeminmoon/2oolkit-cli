import { isValidProfileName } from '../core/config';
import { RESERVED_OPTIONS, type CommandInfo, type OptionInfo } from './catalog';

/** Input the model gave for one command, as plain data (never a pre-built argv). */
export interface CommandInput {
  positional?: unknown;
  options?: unknown;
  profile?: unknown;
}

/** A problem with the tool input that the caller can fix; reported back as a tool error, not a crash. */
export class InputError extends Error {}

/** By long name (`reduce-only`, `no-check`) or camelCase alias (`reduceOnly`; `check` finds `--no-check` when there is no `--check`). */
function findOption(info: CommandInfo, key: string): OptionInfo | undefined {
  return info.options.find((o) => o.name === key) ?? info.options.find((o) => o.alias === key && !o.negate) ?? info.options.find((o) => o.alias === key && o.negate);
}

function scalar(value: unknown, where: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  throw new InputError(`${where} must be a string or number`);
}

/**
 * Turn validated input into the CLI argv for one command (after the program name):
 *
 *   <exchange> [--profile=<p>] <path…> --name=value … --json [--yes] [-- positional…]
 *
 * Every option name is checked against the command, values travel as `--name=value` (a value starting with `-`
 * cannot be read as a flag), positionals come after `--`, and `--yes` appears only when `execute` is set — so
 * nothing in the input can turn a preview into a live request or reach a command other than `info`.
 */
/**
 * Borrowing as a side effect of an order is not offered to an AI tool (`WITHHELD_OPTIONS`): not as an option, and not
 * inside one that takes the request as JSON (`--orders`, `--extra`, `--params`), where the exchange's own field names
 * would let it through. A field of that kind, or a value that asks for it, anywhere in such a value is refused.
 */
const BORROW_FIELD = /borrow|lend|sideeffect|isleverage|autorepay|loan|margin_?buy/i;
const BORROW_VALUE = /^(MARGIN_BUY|AUTO_REPAY|AUTO_BORROW_REPAY|AUTO_BORROW|BORROW)$/i;
function noBorrowing(value: string, key: string): string {
  const text = value.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return value; // not JSON: the command says what it makes of it
  }
  const walk = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(walk);
    if (node !== null && typeof node === 'object') return Object.entries(node).some(([k, v]) => BORROW_FIELD.test(k) || walk(v));
    return typeof node === 'string' && BORROW_VALUE.test(node.trim());
  };
  if (walk(parsed)) throw new InputError(`option "${key}" asks for borrowing or lending, which is not offered through an AI tool; the person can do it in a terminal`);
  return value;
}

export function buildArgv(info: CommandInfo, input: CommandInput, execute: boolean): string[] {
  const argv: string[] = [info.exchange];

  if (input.profile !== undefined && input.profile !== null && input.profile !== '') {
    if (typeof input.profile !== 'string' || !isValidProfileName(input.profile)) throw new InputError('profile must be a profile name such as "default" or "corp"');
    argv.push(`--profile=${input.profile}`);
  }
  argv.push(...info.path);

  const options = input.options ?? {};
  if (typeof options !== 'object' || Array.isArray(options)) throw new InputError('options must be an object of option name → value');
  for (const [key, value] of Object.entries(options as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;
    if (RESERVED_OPTIONS.has(key) || key === 'y' || key === 'o' || key === 'P') throw new InputError(`option "${key}" is set by the server and cannot be passed`);
    const opt = findOption(info, key);
    if (!opt) {
      const names = info.options.map((o) => o.name).join(', ') || '(none)';
      throw new InputError(`"${info.command}" has no option "${key}". Options: ${names}`);
    }
    const flag = `--${opt.name}`;
    if (!opt.takesValue) {
      if (typeof value !== 'boolean') throw new InputError(`option "${key}" is a switch: pass true or false`);
      if (opt.negate) {
        // `--no-check` switches a default-on behaviour off: {"no-check": true} and {"check": false} both mean that.
        if (key === opt.name ? value : !value) argv.push(flag);
      } else if (value) argv.push(flag);
      else {
        const negated = info.options.find((o) => o.negate && o.alias === opt.alias);
        if (negated) argv.push(`--${negated.name}`);
      }
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      for (const v of value) argv.push(`${flag}=${noBorrowing(scalar(v, `option "${key}" items`), key)}`);
    } else if (value === true && opt.valueOptional) {
      argv.push(flag);
    } else {
      argv.push(`${flag}=${noBorrowing(scalar(value, `option "${key}"`), key)}`);
    }
  }

  argv.push('--json');
  if (execute) argv.push('--yes');

  const positional = input.positional ?? [];
  if (!Array.isArray(positional)) throw new InputError('positional must be an array of strings');
  const max = info.positional.some((p) => p.variadic) ? Infinity : info.positional.length;
  if (positional.length > max) {
    const expected = info.positional.map((p) => p.name).join(', ') || 'none';
    throw new InputError(`"${info.command}" takes ${info.positional.length} positional argument(s) (${expected}), got ${positional.length}`);
  }
  if (positional.length) argv.push('--', ...positional.map((v, i) => scalar(v, `positional[${i}]`)));
  return argv;
}
