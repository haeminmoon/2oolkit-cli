import type { Argument, Command, Option } from 'commander';

/**
 * What the MCP server may do with each CLI command, decided from the command tree itself.
 *
 * - `read`: runs directly.
 * - `write`: orders and positions only — runs when the server was started with `--allow-write`, after a preview.
 * - `blocked`: never available through MCP. Moving funds, managing keys and account-level settings stay in the CLI,
 *   where a person types the command; streams never end and `raw` can reach any endpoint.
 */
export type Access = 'read' | 'write' | 'blocked';

/** Path segments that make a command unreachable, read or write, at any depth (`binance margin stream user`). */
const NEVER_SEGMENTS: Record<string, string> = {
  stream: 'streams run until stopped; use the CLI',
  raw: '`raw` can call any endpoint, including withdrawals; use the CLI',
  'raw-ws': '`raw-ws` can send any request; use the CLI',
};

/** A write is exposed only when one of its path segments is one of these (order entry and position management). */
const TRADING_SEGMENTS = new Set(['order', 'position', 'algo', 'twap', 'stop', 'conditional']);

const BLOCKED_WRITE = 'moving funds, managing keys and account-level settings are not available through MCP; use the CLI';

export function classify(path: string[], isWrite: boolean): { access: Access; reason?: string } {
  const never = path.find((segment) => NEVER_SEGMENTS[segment] !== undefined);
  if (never) return { access: 'blocked', reason: NEVER_SEGMENTS[never] };
  if (!isWrite) return { access: 'read' };
  if (path.some((segment) => TRADING_SEGMENTS.has(segment))) return { access: 'write' };
  return { access: 'blocked', reason: BLOCKED_WRITE };
}

export interface PositionalInfo {
  name: string;
  required: boolean;
  variadic: boolean;
  description: string;
  choices?: string[];
}

export interface OptionInfo {
  /** Long name without dashes, as used in the `options` object (`reduce-only`, `no-check`). */
  name: string;
  /** camelCase alias accepted as well (`reduceOnly`). */
  alias: string;
  flags: string;
  description: string;
  /** Takes a value (`--symbol <s>`); otherwise it is a boolean switch. */
  takesValue: boolean;
  valueOptional: boolean;
  variadic: boolean;
  negate: boolean;
  mandatory: boolean;
  defaultValue?: unknown;
  choices?: string[];
}

export interface CommandInfo {
  exchange: string;
  path: string[];
  /** Path as one string: `order place`. */
  command: string;
  description: string;
  isWrite: boolean;
  access: Access;
  reason?: string;
  positional: PositionalInfo[];
  options: OptionInfo[];
}

/** Options the server sets itself; a caller can never pass them. */
export const RESERVED_OPTIONS = new Set(['yes', 'output', 'json', 'profile', 'help', 'version']);

function optionInfo(o: Option): OptionInfo {
  return {
    name: o.name(),
    alias: o.attributeName(),
    flags: o.flags,
    description: o.description,
    takesValue: o.required || o.optional,
    valueOptional: o.optional,
    variadic: o.variadic,
    negate: o.negate,
    mandatory: o.mandatory,
    defaultValue: o.defaultValue,
    choices: o.argChoices,
  };
}

function positionalInfo(a: Argument): PositionalInfo {
  return { name: a.name(), required: a.required, variadic: a.variadic, description: a.description, choices: a.argChoices };
}

function leaves(cmd: Command, exchange: string, prefix: string[], out: CommandInfo[]): void {
  for (const sub of cmd.commands) {
    if (sub.name() === 'help') continue;
    const path = [...prefix, sub.name()];
    if (sub.commands.length) {
      leaves(sub, exchange, path, out);
      continue;
    }
    const isWrite = sub.options.some((o) => o.long === '--yes');
    out.push({
      exchange,
      path,
      command: path.join(' '),
      description: sub.description(),
      isWrite,
      ...classify(path, isWrite),
      positional: sub.registeredArguments.map(positionalInfo),
      options: sub.options.filter((o) => !RESERVED_OPTIONS.has(o.name())).map(optionInfo),
    });
  }
}

export class Catalog {
  private readonly byExchange = new Map<string, CommandInfo[]>();

  constructor(program: Command, exchangeIds: string[]) {
    for (const id of exchangeIds) {
      const cmd = program.commands.find((c) => c.name() === id);
      const list: CommandInfo[] = [];
      if (cmd) leaves(cmd, id, [], list);
      this.byExchange.set(id, list);
    }
  }

  exchanges(): string[] {
    return [...this.byExchange.keys()];
  }

  commands(exchange: string): CommandInfo[] | undefined {
    return this.byExchange.get(exchange);
  }

  /** Exact lookup; the path may be given as `order place` or with extra spaces. */
  find(exchange: string, command: string): CommandInfo | undefined {
    const wanted = command.trim().split(/\s+/).join(' ');
    return this.byExchange.get(exchange)?.find((c) => c.command === wanted);
  }
}
