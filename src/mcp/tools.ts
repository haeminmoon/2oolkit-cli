import { createHash, randomBytes } from 'crypto';
import { isValidProfileName } from '../core/config';
import { buildArgv, InputError, type CommandInput } from './argv';
import { createBotTools } from './bot-tools';
import type { Catalog, CommandInfo } from './catalog';
import type { CliRunner, RunResult } from './runner';

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

/**
 * What a tool call gets from the connection it arrived on. `confirm` is there only when the client can show a dialog
 * to the person (MCP elicitation): it resolves to whether they approved the text shown.
 */
export interface ToolContext {
  signal?: AbortSignal;
  confirm?: (message: string) => Promise<boolean>;
}

/** One line of the write log: every preview and every executed request. */
export interface AuditEntry {
  time: string;
  step: 'preview' | 'execute' | 'result' | 'declined';
  exchange: string;
  profile?: string;
  command: string;
  positional?: unknown;
  options?: unknown;
  ok?: boolean;
  exitCode?: number | null;
}

export interface ToolsOptions {
  catalog: Catalog;
  run: CliRunner;
  /** Expose `run_write`. Off by default: the server is then strictly read-only. */
  allowWrite: boolean;
  timeoutMs: number;
  /** Exchanges, credential status and profiles — never a key or secret. */
  listExchanges: () => unknown;
  /** Must throw when the entry cannot be recorded: an unrecorded write is not sent. */
  audit: (entry: AuditEntry) => void;
  /**
   * Show the key registration page in the browser of this machine (adds `open_key_setup`). It receives only which
   * exchange and account to show first, and reports only that the page is open: no key passes through a tool.
   */
  keySetup?: (target: { exchange?: string; profile?: string }) => Promise<{ expiresInMinutes: number; pageLoaded: boolean }>;
  /**
   * Show the bot page in the browser of this machine (adds `open_bot_setup`). It receives only which bot or strategy
   * to show first, and reports only that the page is open: what the person enters or does there — a bot they start
   * or stop with its buttons included — does not pass through a tool.
   */
  botSetup?: (target: { bot?: string; strategy?: string }) => Promise<{ expiresInMinutes: number; pageLoaded: boolean }>;
  /** Add the bot tools: `find_bots`, `list_bots` and — with `allowWrite` — `run_bot`. */
  bots?: boolean;
  /**
   * A change is sent only after the person approves it in a dialog this server shows through the client. With a
   * client that cannot show one, changes are refused — unless this is set: then the client's own approval prompt for
   * the tool call is the only human step, which the person has to keep switched on themselves.
   */
  trustClientApproval?: boolean;
  now?: () => number;
}

/** Results larger than this are cut down (roughly 10k tokens); the caller is told to narrow the request. */
export const MAX_RESULT_CHARS = 40_000;
const MAX_LISTED_COMMANDS = 60;
const TOKEN_TTL_MS = 5 * 60_000;

const text = (value: unknown, isError = false): ToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});
const fail = (message: string, extra: Record<string, unknown> = {}): ToolResult => text({ error: true, message, ...extra }, true);

/** Compact JSON when the output is JSON; cut to a prefix of rows (or characters) when it is too large. */
export function shapeOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed === '') return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return trimmed.length > MAX_RESULT_CHARS ? { truncated: true, text: trimmed.slice(0, MAX_RESULT_CHARS), hint: 'output cut; narrow the request' } : trimmed;
  }
  const compact = JSON.stringify(parsed);
  if (compact.length <= MAX_RESULT_CHARS) return parsed;
  if (Array.isArray(parsed)) {
    let size = 2;
    let keep = 0;
    for (const row of parsed) {
      size += JSON.stringify(row).length + 1;
      if (size > MAX_RESULT_CHARS) break;
      keep += 1;
    }
    return { truncated: true, totalRows: parsed.length, shownRows: keep, rows: parsed.slice(0, keep), hint: 'result cut; use the command’s filter, --limit or pagination options to narrow it' };
  }
  return { truncated: true, text: compact.slice(0, MAX_RESULT_CHARS), hint: 'result cut; use the command’s filter or pagination options to narrow it' };
}

/**
 * The text of the confirmation dialog: what would be done, as the preview printed it. Control characters are dropped
 * and the length is bounded — it is shown to a person who has to be able to read all of it.
 */
export function describeForPerson(question: string, preview: Record<string, unknown>): string {
  const clean = (v: unknown) => String(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '');
  const lines = [`2oolkit — ${question}`];
  // `environment` near the top: whether this is real money is the first thing to see
  for (const key of ['exchange', 'profile', 'environment', 'command', 'action', 'bot', 'strategy', 'note']) {
    if (preview[key] !== undefined && typeof preview[key] !== 'object') lines.push(`${key}: ${clean(preview[key])}`);
  }
  const detail = Object.fromEntries(Object.entries(preview).filter(([k, v]) => !['dryRun', 'exchange', 'profile', 'environment', 'command', 'action', 'note', 'hint', 'ready'].includes(k) && v !== undefined));
  let body = clean(JSON.stringify(detail, null, 1));
  if (body.length > 3_000) body = `${body.slice(0, 3_000)}\n… (cut: ${body.length} characters in all — decline and ask for a smaller request if you cannot see all of it)`;
  if (body !== '{}') lines.push(body);
  return lines.join('\n');
}

/**
 * Keys are missing and this server can show the key registration page: say that, instead of the terminal commands the
 * CLI suggests. The page itself tells the person where the key is made (and where to sign up).
 */
function withKeySetup(parsed: Record<string, unknown>): Record<string, unknown> {
  // Only this program's own "keys are missing" error: an exchange's error carries the exchange's own `code`, which
  // could be spelled the same, under another `error` name and without the list of settings.
  if (parsed.error !== 'ActionableError' || parsed.code !== 'missing_credentials' || !Array.isArray(parsed.missing)) return parsed;
  if (typeof parsed.exchange !== 'string' || !/^[a-z0-9-]{1,32}$/.test(parsed.exchange)) return parsed;
  const profile = typeof parsed.profile === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(parsed.profile) && parsed.profile !== 'default' ? parsed.profile : undefined;
  const names = parsed.missing.filter((name): name is string => typeof name === 'string' && /^[A-Za-z0-9]{1,40}$/.test(name)).slice(0, 12);
  const { hint: _terminalHint, ...rest } = parsed;
  return {
    ...rest,
    next: `${parsed.exchange}${profile ? ` account "${profile}"` : ''} needs keys that are not registered yet${names.length ? ` (${names.join(', ')})` : ''}. Tell the user and ask whether to open the key registration page; when they agree, call open_key_setup with exchange "${parsed.exchange}"${profile ? ` and profile "${profile}"` : ''}. The page shows them how to get the key at the exchange and where to sign up. When they say they are done, run this request again.`,
  };
}

/** What a failed CLI run printed, as data: the JSON error of `--json` mode when there is one, else the text. */
function errorOf(r: RunResult, timeoutMs: number, canOpenKeySetup = false): ToolResult {
  if (r.aborted) return fail('cancelled');
  if (r.timedOut) return fail(`timed out after ${Math.round(timeoutMs / 1000)}s`);
  if (r.overflow) return fail('the command printed more than this server accepts; narrow it with its filter, limit or pagination options');
  const stderr = r.stderr.trim();
  const start = stderr.indexOf('{');
  if (start >= 0) {
    try {
      const printed = JSON.parse(stderr.slice(start)) as Record<string, unknown>;
      const parsed = canOpenKeySetup ? withKeySetup(printed) : printed;
      // An error is cut like any other result: an exchange decides how long its error body is.
      const whole = { ...parsed, error: parsed.error ?? true, exitCode: r.code };
      if (JSON.stringify(whole).length <= MAX_RESULT_CHARS) return text(whole, true);
      return text({ error: true, message: String(parsed.message ?? 'the command failed').slice(0, 4_000), ...(parsed.hint ? { hint: String(parsed.hint).slice(0, 1_000) } : {}), exitCode: r.code, truncated: true }, true);
    } catch {
      // not JSON after all: fall through to the plain text
    }
  }
  return fail(stderr.slice(0, 4_000) || `the command exited with code ${r.code}`, { exitCode: r.code });
}

function describeCommand(c: CommandInfo, allowWrite: boolean) {
  return {
    exchange: c.exchange,
    command: c.command,
    access: c.access,
    ...(c.access === 'blocked' ? { reason: c.reason } : {}),
    ...(c.access === 'write' && !allowWrite ? { reason: 'this server is read-only (it was started without --allow-write)' } : {}),
    tool: c.access === 'read' ? 'run_read' : c.access === 'write' && allowWrite ? 'run_write' : null,
    description: c.description,
    positional: c.positional.map((p) => ({ name: p.name, required: p.required, ...(p.variadic ? { variadic: true } : {}), ...(p.description ? { description: p.description } : {}), ...(p.choices ? { choices: p.choices } : {}) })),
    options: c.options.map((o) => ({
      name: o.name,
      flags: o.flags,
      type: o.takesValue ? (o.variadic ? 'list' : 'value') : 'switch',
      ...(o.mandatory ? { required: true } : {}),
      description: o.description,
      ...(o.defaultValue !== undefined ? { default: o.defaultValue } : {}),
      ...(o.choices ? { choices: o.choices } : {}),
    })),
  };
}

const COMMAND_INPUT = {
  exchange: { type: 'string', description: 'Exchange id from list_exchanges, e.g. "okx".' },
  command: { type: 'string', description: 'Command path exactly as find_commands shows it, e.g. "account balance".' },
  positional: { type: 'array', items: { type: 'string' }, description: 'Positional arguments in order, when the command has any.' },
  options: {
    type: 'object',
    description: 'Option name → value, using the names find_commands shows (e.g. {"symbol": "BTC-USDT", "limit": 20, "reduce-only": true}). Switches take true/false; list options take an array.',
    additionalProperties: true,
  },
  profile: { type: 'string', description: 'Credential profile (account) to use; omit for the default profile.' },
};

export function createTools(opts: ToolsOptions): ToolDef[] {
  const { catalog, run, allowWrite, timeoutMs, audit } = opts;
  const now = opts.now ?? Date.now;
  const pending = new Map<string, { hash: string; expires: number; summary: string }>();
  const trustClientApproval = !!opts.trustClientApproval;

  /**
   * The step between a valid token and sending: the person, not the model, says yes. A token only proves the model
   * repeats the request it previewed; the model can present it by itself.
   */
  const NO_DIALOG =
    'this AI tool cannot show 2oolkit’s confirmation dialog, so nobody but the AI would be confirming a change. Run the command yourself in a terminal (with --yes), or — only if the AI tool asks you before every tool call and you keep that on — reconnect with: 2oolkit connect --allow-write --trust-client-approval --yes';
  const canConfirm = (ctx: ToolContext) => ctx.confirm !== undefined || trustClientApproval;
  const personApproves = async (ctx: ToolContext, summary: string): Promise<'approved' | 'declined'> => {
    if (!ctx.confirm) return 'approved'; // only reachable with trustClientApproval: checked before a token is issued
    return (await ctx.confirm(summary)) ? 'approved' : 'declined';
  };

  const unknownExchange = (exchange: unknown) => fail(`unknown exchange ${JSON.stringify(exchange)}`, { exchanges: catalog.exchanges() });

  /** Resolve `exchange` + `command` to one catalog entry, or the error to return. */
  function resolve(args: Record<string, unknown>): CommandInfo | ToolResult {
    const { exchange, command } = args;
    if (typeof exchange !== 'string' || !catalog.commands(exchange)) return unknownExchange(exchange);
    if (typeof command !== 'string' || command.trim() === '') return fail('command is required, e.g. "account balance"');
    const info = catalog.find(exchange, command);
    if (info) return info;
    const first = command.trim().split(/\s+/)[0];
    const near = catalog
      .commands(exchange)!
      .filter((c) => c.path[0] === first || c.command.includes(first))
      .slice(0, 20)
      .map((c) => c.command);
    return fail(`${exchange} has no command "${command}"`, { similar: near, hint: 'use find_commands to list commands' });
  }

  const input = (args: Record<string, unknown>): CommandInput => ({ positional: args.positional, options: args.options, profile: args.profile });
  const hashOf = (argv: string[]) => createHash('sha256').update(JSON.stringify(argv)).digest('hex');

  const tools: ToolDef[] = [
    {
      name: 'list_exchanges',
      title: 'List exchanges and accounts',
      description: 'Exchanges this server can reach, whether credentials are configured, and the stored profiles (accounts) of each. Never returns keys.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: false },
      handler: async () => text({ writeEnabled: allowWrite, exchanges: opts.listExchanges() }),
    },
    {
      name: 'find_commands',
      title: 'Find commands',
      description:
        'Look up what can be done on an exchange. With `query` (e.g. "balance", "order", "funding rate") lists matching commands; with `command` returns that command’s arguments and options. Always check a command here before running it: symbol formats, quantity units and order semantics differ per exchange.',
      inputSchema: {
        type: 'object',
        properties: {
          exchange: COMMAND_INPUT.exchange,
          query: { type: 'string', description: 'Words to match against command paths and descriptions. Omit to see the command groups.' },
          command: { type: 'string', description: 'Exact command path for full details, e.g. "order place".' },
        },
        required: ['exchange'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      handler: async (args) => {
        const { exchange, query, command } = args;
        const all = typeof exchange === 'string' ? catalog.commands(exchange) : undefined;
        if (!all) return unknownExchange(exchange);
        if (typeof command === 'string' && command.trim()) {
          const info = resolve(args);
          return 'content' in info ? info : text(describeCommand(info, allowWrite));
        }
        const words = typeof query === 'string' ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
        const matches = words.length ? all.filter((c) => words.every((w) => `${c.command} ${c.description}`.toLowerCase().includes(w))) : all;
        const groups = new Map<string, { read: number; write: number; blocked: number }>();
        for (const c of matches) {
          const g = groups.get(c.path[0]) ?? { read: 0, write: 0, blocked: 0 };
          g[c.access] += 1;
          groups.set(c.path[0], g);
        }
        const groupList = [...groups.entries()].map(([group, n]) => ({ group, ...n }));
        if (matches.length > MAX_LISTED_COMMANDS) {
          return text({ exchange, writeEnabled: allowWrite, total: matches.length, groups: groupList, hint: `too many to list (${matches.length}); pass a narrower query such as a group name plus a word` });
        }
        return text({
          exchange,
          writeEnabled: allowWrite,
          commands: matches.map((c) => ({ command: c.command, access: c.access, description: c.description.length > 160 ? `${c.description.slice(0, 157)}...` : c.description })),
          hint: 'call find_commands with `command` for the arguments and options of one of these',
        });
      },
    },
    {
      name: 'run_read',
      title: 'Run a read command',
      description: 'Run one read-only command (market data, balances, positions, orders, history) and return its JSON result. State-changing commands are refused here.',
      inputSchema: { type: 'object', properties: COMMAND_INPUT, required: ['exchange', 'command'], additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: true },
      handler: async (args, ctx) => {
        const info = resolve(args);
        if ('content' in info) return info;
        if (info.access === 'blocked') return fail(`"${info.command}" is not available through MCP: ${info.reason}`);
        if (info.access === 'write') return fail(`"${info.command}" changes state${allowWrite ? ': use run_write' : '; this server is read-only (started without --allow-write)'}`);
        let argv: string[];
        try {
          argv = buildArgv(info, input(args), false);
        } catch (err) {
          if (err instanceof InputError) return fail(err.message);
          throw err;
        }
        const r = await run(argv, { timeoutMs, signal: ctx.signal });
        return r.code === 0 && !r.overflow ? text(shapeOutput(r.stdout)) : errorOf(r, timeoutMs, !!opts.keySetup);
      },
    },
  ];

  if (allowWrite) {
    tools.push({
      name: 'run_write',
      title: 'Preview or send an order / position change',
      description:
        'Run one state-changing command (orders and positions only). Two steps: (1) call without `confirm_token` — nothing is sent; you get the exact request, the profile it would use and a confirm_token. (2) Show that request to the user, and only after they explicitly approve it call again with the same arguments plus the token to send it. A token works once, for that exact request, for 5 minutes.',
      inputSchema: {
        type: 'object',
        properties: { ...COMMAND_INPUT, confirm_token: { type: 'string', description: 'Token from the preview of this exact request. Omit to get a preview.' } },
        required: ['exchange', 'command'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      handler: async (args, ctx) => {
        const info = resolve(args);
        if ('content' in info) return info;
        if (info.access === 'blocked') return fail(`"${info.command}" is not available through MCP: ${info.reason}`);
        if (info.access === 'read') return fail(`"${info.command}" is a read command: use run_read`);
        let preview: string[];
        let execute: string[];
        try {
          preview = buildArgv(info, input(args), false);
          execute = buildArgv(info, input(args), true);
        } catch (err) {
          if (err instanceof InputError) return fail(err.message);
          throw err;
        }
        const entry = { exchange: info.exchange, profile: typeof args.profile === 'string' ? args.profile : undefined, command: info.command, positional: args.positional, options: args.options };
        const stamp = () => new Date(now()).toISOString();
        for (const [t, p] of pending) if (p.expires <= now()) pending.delete(t);

        const token = args.confirm_token;
        if (token === undefined || token === null || token === '') {
          const r = await run(preview, { timeoutMs, signal: ctx.signal });
          audit({ time: stamp(), step: 'preview', ...entry, ok: r.code === 0, exitCode: r.code });
          if (r.code !== 0) return errorOf(r, timeoutMs, !!opts.keySetup);
          const shaped = shapeOutput(r.stdout);
          if (!shaped || typeof shaped !== 'object' || (shaped as { dryRun?: unknown }).dryRun !== true) {
            return fail('the command did not produce a dry-run preview; nothing was sent and it cannot be confirmed through MCP', { output: shaped });
          }
          const { hint: _cliHint, ...rest } = shaped as Record<string, unknown>;
          if (!canConfirm(ctx)) return text({ ...rest, sent: false, next: `Nothing was sent, and it cannot be sent from here: ${NO_DIALOG}` });
          const confirmToken = randomBytes(12).toString('base64url');
          pending.set(confirmToken, { hash: hashOf(execute), expires: now() + TOKEN_TTL_MS, summary: describeForPerson('Send this request?', { ...rest, command: info.command }) });
          return text({
            ...rest,
            sent: false,
            confirm_token: confirmToken,
            next: ctx.confirm
              ? 'Nothing was sent. Show this request (exchange, profile, action, request) to the user. If they want it sent, call run_write again with the same arguments and this confirm_token: the user is then asked to approve it in a dialog, and it is sent only if they do.'
              : 'Nothing was sent. Show this request (exchange, profile, action, request) to the user. Only if they explicitly approve it, call run_write again with the same arguments and this confirm_token.',
          });
        }

        const known = typeof token === 'string' ? pending.get(token) : undefined;
        if (!known) return fail('unknown or expired confirm_token; call run_write without a token to get a fresh preview');
        if (known.hash !== hashOf(execute)) return fail('this confirm_token belongs to a different request; the arguments must be identical to the previewed ones. Preview again.');
        pending.delete(token as string);
        if (!canConfirm(ctx)) return fail(`not sent: ${NO_DIALOG}`);
        if ((await personApproves(ctx, known.summary)) === 'declined') {
          audit({ time: stamp(), step: 'declined', ...entry });
          return fail('not sent: the user did not approve it in the confirmation dialog. Do not retry unless they ask for it again.');
        }
        audit({ time: stamp(), step: 'execute', ...entry }); // recorded before anything is sent; throws → not sent
        const r = await run(execute, { timeoutMs, signal: ctx.signal });
        try {
          audit({ time: stamp(), step: 'result', ...entry, ok: r.code === 0, exitCode: r.code });
        } catch {
          // the request has already been sent; the `execute` line above is the record
        }
        if (r.code !== 0) {
          const e = errorOf(r, timeoutMs, !!opts.keySetup);
          if (r.timedOut || r.aborted || r.overflow) {
            e.content.push({ type: 'text', text: 'The request may already have reached the exchange. Check open orders / positions with run_read before trying again.' });
          }
          return e;
        }
        return text({ sent: true, result: shapeOutput(r.stdout) });
      },
    });
  }

  const keySetup = opts.keySetup;
  if (keySetup) {
    tools.push({
      name: 'open_key_setup',
      title: 'Open the key registration page',
      description:
        'Open the key registration page in the browser of the computer this server runs on, so the user can add, replace or delete API keys there themselves. For the exchange shown first the page says how to get the key: the exchange’s own key page and guide, the steps, and where to sign up. This tool takes no key and returns none: keys never pass through the conversation. Use it when credentials are missing (offer it, then open it when the user agrees) or the user wants to register an account; when they say they are done, check with list_exchanges.',
      inputSchema: {
        type: 'object',
        properties: {
          exchange: { type: 'string', description: 'Exchange to show first (id from list_exchanges). Optional: the user can pick on the page.' },
          profile: { type: 'string', description: 'Account (profile) name to show first, e.g. "default" or a new name such as "sub1". Optional.' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: async (args) => {
        const { exchange, profile } = args;
        if (exchange !== undefined && exchange !== null && (typeof exchange !== 'string' || !catalog.commands(exchange))) return unknownExchange(exchange);
        if (profile !== undefined && profile !== null && profile !== '' && (typeof profile !== 'string' || !isValidProfileName(profile))) {
          return fail('profile must be an account name: 1-32 lowercase letters, digits, "_" or "-"');
        }
        const target = { exchange: typeof exchange === 'string' ? exchange : undefined, profile: typeof profile === 'string' && profile !== '' ? profile : undefined };
        let opened: { expiresInMinutes: number; pageLoaded: boolean };
        try {
          opened = await keySetup(target);
        } catch (err) {
          return fail(`could not open a browser on the computer this server runs on: ${err instanceof Error ? err.message : String(err)}`, {
            // (no address is spelled out here: a tool result never contains anything that looks like a session address)
            hint: 'Keys can be registered in a terminal on that computer instead: `2oolkit config set <exchange> <key>` (typed hidden, or piped in) or `2oolkit profiles import <setting.env>`. On a server without a screen the page can be reached through an SSH tunnel: run `2oolkit setup --no-open --port <n>` there and forward that port from the computer that has the browser.',
          });
        }
        return text({
          opened: true,
          where: 'the default browser of the computer this server runs on',
          ...target,
          pageLoaded: opened.pageLoaded,
          expiresInMinutes: opened.expiresInMinutes,
          next:
            (opened.pageLoaded ? '' : 'The browser was asked to open the page but it has not loaded yet: if the user does not see it, they can run `2oolkit setup` in a terminal on that computer. ') +
            'Tell the user the key registration page is now open in the browser on the computer where 2oolkit runs (it cannot be opened from a phone or another device). They type the keys there and press Save, then Done. Do not ask for the keys here. When they say they are done, call list_exchanges to confirm.',
        });
      },
    });
  }

  const botSetup = opts.botSetup;
  if (botSetup) {
    tools.push({
      name: 'open_bot_setup',
      title: 'Open the bot page',
      description:
        'Open the bot page in the browser of the computer this server runs on, so the user can set up and watch bots there themselves: choose a strategy, the account of each exchange it trades on and its settings (shown with what they mean and a value to start from, when the bot program lists its strategies); change the settings of a bot (also of a running one); copy a bot to run the same strategy on another symbol; paste the setting.env they already use and have it filled in; watch what a bot prints; and — where this server may place orders (--allow-write) — start and stop a bot with its buttons. Use it when the user wants to run, configure or watch a bot, instead of asking for the settings one by one. Starting and stopping there is the user’s own click: this tool starts nothing, and nothing the user enters or does on the page comes back through it — when they say they are done, look at list_bots.',
      inputSchema: {
        type: 'object',
        properties: {
          bot: { type: 'string', description: 'Name of an existing bot to open for editing, or the name for a new one. Optional.' },
          strategy: { type: 'string', description: 'Strategy name (TRADING_TYPE) a new bot starts from. Optional: the user can enter it on the page.' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: async (args) => {
        const { bot, strategy } = args;
        if (bot !== undefined && bot !== null && bot !== '' && (typeof bot !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(bot))) return fail('bot must be a bot name: 1-32 lowercase letters, digits, "_" or "-"');
        if (strategy !== undefined && strategy !== null && strategy !== '' && (typeof strategy !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(strategy))) return fail('strategy must be a strategy name such as DEMO_GRID');
        const target = { bot: typeof bot === 'string' && bot !== '' ? bot : undefined, strategy: typeof strategy === 'string' && strategy !== '' ? strategy : undefined };
        let opened: { expiresInMinutes: number; pageLoaded: boolean };
        try {
          opened = await botSetup(target);
        } catch (err) {
          return fail(`could not open a browser on the computer this server runs on: ${err instanceof Error ? err.message : String(err)}`, {
            hint: 'A bot can be set up without the page: ask the user for the strategy, the account and the settings and use run_bot, or they run `2oolkit bot create` in a terminal on that computer.',
          });
        }
        return text({
          opened: true,
          where: 'the default browser of the computer this server runs on',
          ...target,
          pageLoaded: opened.pageLoaded,
          expiresInMinutes: opened.expiresInMinutes,
          next: allowWrite
            ? 'Tell the user the bot page is open in their browser: they set the bot up there and can start, stop and watch it there themselves. When they say they are done, call list_bots to see what is there and what runs.'
            : 'Tell the user the bot page is open in their browser: they set the bot up and watch it there; starting and stopping is not possible from it, because this connection is read-only (they can start a bot in a terminal: 2oolkit bot start <name> --yes). When they say they are done, call list_bots.',
        });
      },
    });
  }
  if (opts.bots) tools.push(...createBotTools({ run, allowWrite, timeoutMs, audit, now, text, fail, errorOf, shapeOutput, canConfirm, personApproves, noDialog: NO_DIALOG, describe: describeForPerson }));
  return tools;
}
