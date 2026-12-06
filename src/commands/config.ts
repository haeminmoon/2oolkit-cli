import { Command } from 'commander';
import * as readline from 'readline';
import { Writable } from 'stream';
import { action, readCommand } from '../core/cli';
import { rawStdout } from '../core/output';
import { DEFAULT_PROFILE, credentialSource, getConfigPath, isSensitiveSpec, maskId, resolveCredentials, setConfigValue, unsetConfigValue, validateProfileName, checkEndpoint } from '../core/config';
import { secretBackend, secretStoreName } from '../core/secrets';
import { ActionableError } from '../core/errors';
import { assertProfileUnused } from '../bot/store';
import type { ExchangeModule } from '../core/types';
import { EXCHANGES, findExchange } from '../exchanges/registry';

function getModule(id: string): ExchangeModule {
  const ex = findExchange(id);
  if (!ex) throw new ActionableError(`unknown exchange "${id}"`, `2oolkit exchanges`);
  return ex;
}

function getSpec(ex: ExchangeModule, key: string) {
  const spec = ex.credentials.find((c) => c.key === key);
  if (!spec) {
    const keys = ex.credentials.map((c) => c.key).join(', ') || '(none)';
    throw new ActionableError(`${ex.id} has no setting "${key}". Available: ${keys}`);
  }
  return spec;
}

function describe(ex: ExchangeModule, profile: string = DEFAULT_PROFILE) {
  const values = resolveCredentials(ex.id, ex.credentials, profile);
  return ex.credentials.map((spec) => {
    const source = credentialSource(ex.id, spec, profile);
    // A secret is reported as set / not set and is not even read for that; a key id shows its ends only.
    const value = spec.secret ? (source === 'unset' ? '(not set)' : '********') : isSensitiveSpec(spec) ? maskId(values[spec.key]) : (values[spec.key] ?? '(not set)');
    return { exchange: ex.id, profile, key: spec.key, value, source, env: spec.env, required: !!spec.required, description: spec.description };
  });
}

/**
 * Read a value without putting it on a command line. On a terminal: one line, typing hidden when `hidden`.
 * Piped (`pbpaste | …`, `… < key.pem`): all of stdin, so a multi-line PEM key arrives whole.
 */
async function promptValue(label: string, hidden: boolean): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  if (!hidden) {
    // readline positions the cursor with escape sequences of its own: it writes past the guard that shows such
    // sequences as text (output.ts)
    const rl = readline.createInterface({ input: process.stdin, output: rawStdout(), terminal: true });
    const answer = await new Promise<string>((resolve) => {
      rl.once('close', () => resolve('')); // Ctrl-D / closed terminal: nothing saved
      rl.question(label, resolve);
    });
    rl.close();
    return answer.trim();
  }
  // Hidden: the label is written once and readline gets an output that discards everything. Readline redraws the
  // whole line — label and what was typed — on Backspace, on any edit key and when the line reaches the terminal
  // width, so letting "writes that start with the label" through would show the secret.
  process.stdout.write(label);
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = readline.createInterface({ input: process.stdin, output: sink, terminal: true });
  const answer = await new Promise<string>((resolve) => {
    rl.once('close', () => resolve(''));
    rl.question('', resolve);
  });
  rl.close();
  process.stdout.write('\n');
  return answer.trim();
}

export function registerConfigCommands(program: Command): void {
  const config = program.command('config').description('Manage exchange credentials on this machine (~/.2oolkit/config.json; secrets in the macOS Keychain or under Windows data protection; env vars override the default profile)');

  config
    .command('path')
    .description('Print the config file location')
    .action(action(async () => getConfigPath()));

  readCommand(config, 'list [exchange]', 'Show settings for one or all exchanges (secrets masked)')
    .option('-P, --profile <name>', 'profile to show (default "default")')
    .action(
      action(async (id: string | undefined, opts: { profile?: string }) => {
        const profile = validateProfileName(opts.profile ?? DEFAULT_PROFILE);
        const modules = id ? [getModule(id)] : EXCHANGES;
        return modules.flatMap((ex) => describe(ex, profile));
      }),
    );

  config
    .command('set <exchange> <key> [value]')
    .description('Store a setting. Omit the value to type it hidden, or pipe it in (`pbpaste | 2oolkit config set okx secretKey`): a value given as an argument ends up in shell history')
    .option('-P, --profile <name>', 'profile to write (default "default")')
    .action(
      action(async (id: string, key: string, value: string | undefined, opts: { profile?: string }) => {
        const ex = getModule(id);
        const spec = getSpec(ex, key);
        const profile = validateProfileName(opts.profile ?? DEFAULT_PROFILE);
        const sensitive = isSensitiveSpec(spec);
        const v = value?.trim() ?? (await promptValue(`${ex.id}${profile === DEFAULT_PROFILE ? '' : `:${profile}`}.${key}: `, sensitive));
        if (!v) throw new ActionableError('empty value, nothing saved');
        if (value !== undefined && sensitive) {
          console.error(`warning: ${key} was given on the command line, so it is now in your shell history and was visible in the process list. Next time omit the value (hidden prompt) or pipe it in.`);
        }
        checkEndpoint(ex.id, spec, v);
        setConfigValue(ex.id, key, v, { profile, secret: sensitive });
        const where = sensitive && secretBackend() !== 'file' ? secretStoreName() : getConfigPath();
        // The length (never the value) lets a truncated or doubled paste be noticed.
        return `saved ${ex.id}:${profile}.${key} → ${where}${sensitive ? ` (${v.length} characters)` : ''}`;
      }),
    );

  config
    .command('unset <exchange> [key]')
    .description('Remove one setting, or every setting of an exchange profile (what the secret store holds for it included)')
    .option('-P, --profile <name>', 'profile (default "default")')
    .action(
      action(async (id: string, key: string | undefined, opts: { profile?: string }) => {
        const ex = getModule(id);
        if (key) getSpec(ex, key);
        const profile = validateProfileName(opts.profile ?? DEFAULT_PROFILE);
        if (!key) assertProfileUnused(ex.id, profile, 'delete');
        unsetConfigValue(ex.id, key, profile);
        return `removed ${key ? `${ex.id}:${profile}.${key}` : `all ${ex.id}:${profile} settings`}`;
      }),
    );
}

export function registerExchangesCommand(program: Command): void {
  readCommand(program, 'exchanges', 'List supported exchanges and whether credentials are configured')
    .action(
      action(async () =>
        EXCHANGES.map((ex) => {
          const required = ex.credentials.filter((c) => c.required);
          const set = required.filter((c) => credentialSource(ex.id, c, DEFAULT_PROFILE) !== 'unset').length;
          return {
            id: ex.id,
            name: ex.name,
            kinds: ex.kinds.join(','),
            credentials: required.length === 0 ? '-' : set === required.length ? 'ok' : `${set}/${required.length}`,
            docs: ex.docs[0] ?? '',
          };
        }),
      ),
    );
}
