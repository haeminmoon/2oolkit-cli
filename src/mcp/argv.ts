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
      for (const v of value) argv.push(`${flag}=${scalar(v, `option "${key}" items`)}`);
    } else if (value === true && opt.valueOptional) {
      argv.push(flag);
    } else {
      argv.push(`${flag}=${scalar(value, `option "${key}"`)}`);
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
