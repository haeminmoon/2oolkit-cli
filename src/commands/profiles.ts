import * as fs from 'fs';
import { Command } from 'commander';
import { action, readCommand, writeCommand } from '../core/cli';
import { DEFAULT_PROFILE, type ConfigFile, credentialSource, isSensitiveSpec, isValidProfileName, listProfiles, loadConfigFile, profileSection, renameProfile, setConfigValue, unsetConfigValue, validateProfileName, checkEndpoint } from '../core/config';
import { ActionableError } from '../core/errors';
import { assertProfileUnused } from '../bot/store';
import { markStore, secretBackend, secretStoreName } from '../core/secrets';
import type { CredentialSpec, ExchangeModule } from '../core/types';
import { EXCHANGES, findExchange } from '../exchanges/registry';

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const envLines = (text: string): string[] => text.replace(/^﻿/, '').split(/\r?\n/);

export interface DotEnvRead {
  /** The assignments, in file order. Values are returned, never printed. */
  vars: Array<{ name: string; value: string; line: number }>;
  /** 1-based numbers of the lines that are neither blank, a comment, an assignment, nor part of a value. */
  skipped: number[];
}

/** Index of the quote that closes a value opened with `quote`; in double quotes a backslash escapes the next character. */
function closingQuote(text: string, quote: string): number {
  for (let i = 0; i < text.length; i += 1) {
    if (quote === '"' && text[i] === '\\') i += 1;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/**
 * A .env file, read the way dotenv reads it: `NAME=value`, an optional `export`, `#` comments, values in single
 * quotes, double quotes (`\n` and `\r` expanded) or backticks — which may run over several lines — and CRLF.
 *
 * Every line belongs to exactly one thing. That matters for keys: a private key in PEM form is several lines of
 * base64, and a line of it that happens to end in `=` must be read as part of the key, never as a variable of its own
 * whose "name" (key material) would then be listed among the names that were not recognised. So a quoted value is
 * followed to its closing quote, and a PEM block pasted without quotes is followed to its END line.
 */
export function readDotEnv(text: string): DotEnvRead {
  const lines = envLines(text);
  const vars: DotEnvRead['vars'] = [];
  const skipped: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const m = ENV_LINE.exec(raw);
    if (!m) {
      skipped.push(i + 1);
      continue;
    }
    const name = m[1];
    const rest = m[2];
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      let body = rest.slice(1);
      let collected = '';
      let j = i;
      let value: string | undefined;
      for (;;) {
        const end = closingQuote(body, quote);
        if (end >= 0) {
          const after = body.slice(end + 1).trim();
          if (after === '' || after.startsWith('#')) value = collected + body.slice(0, end);
          break;
        }
        collected += `${body}\n`;
        j += 1;
        if (j >= lines.length) break;
        body = lines[j];
      }
      if (value === undefined) {
        // no closing quote, or text after it: the line is reported, and nothing after it is taken for part of a value
        skipped.push(i + 1);
        continue;
      }
      vars.push({ name, value: quote === '"' ? value.replace(/\\n/g, '\n').replace(/\\r/g, '\r') : value, line: i + 1 });
      i = j;
      continue;
    }
    if (/^-----BEGIN [A-Z0-9 ]+-----\s*$/.test(rest.trim())) {
      // a PEM block pasted as it is: its lines are this value, up to the END line
      let j = i + 1;
      while (j < lines.length && !/^-----END [A-Z0-9 ]+-----$/.test(lines[j].trim())) j += 1;
      if (j < lines.length) {
        vars.push({ name, value: [rest.trim(), ...lines.slice(i + 1, j + 1).map((l) => l.trim())].join('\n'), line: i + 1 });
        i = j;
        continue;
      }
      // no END line: the BEGIN line alone is no key. The lines after it are read on their own (and reported).
      skipped.push(i + 1);
      continue;
    }
    vars.push({ name, value: rest.replace(/\s+#.*$/, '').trim(), line: i + 1 });
  }
  return { vars, skipped };
}

/** `KEY=value` assignments of a .env file. Values are returned, never printed. */
export function parseDotEnv(text: string): Array<{ name: string; value: string }> {
  return readDotEnv(text).vars.map(({ name, value }) => ({ name, value }));
}

/** 1-based numbers of the lines that are neither blank, a comment, an assignment nor part of a value (so a key typed as `NAME: value` is noticed, not silently skipped). */
export function unparsedLines(text: string): number[] {
  return readDotEnv(text).skipped;
}

/**
 * Whether a name read from a file is shown when it was not recognised. A setting name looks like `OKX_API_KEY` or
 * `okx_api_key`; anything else that ended up left of an `=` — a line of base64, a token — is counted, not printed.
 */
export function looksLikeSettingName(name: string): boolean {
  return name.length <= 64 && (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name) || /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name));
}

export interface ImportTarget {
  exchange: string;
  profile: string;
  key: string;
  secret: boolean;
  via: 'name' | 'alias' | 'map';
}

/** Names people commonly use for the same setting (reported as `alias` in the import plan). */
function aliasesFor(spec: CredentialSpec, ex: ExchangeModule): string[] {
  const own = new Set(ex.credentials.map((c) => c.env));
  const out: string[] = [];
  const add = (name: string) => {
    if (!own.has(name)) out.push(name);
  };
  let m: RegExpExecArray | null;
  if ((m = /^(.*)_ACCESS_KEY$/.exec(spec.env))) add(`${m[1]}_API_KEY`);
  if ((m = /^(.*)_APPKEY$/.exec(spec.env))) add(`${m[1]}_APP_KEY`);
  if ((m = /^(.*)_(?:SECRET_KEY|SECRETKEY|API_SECRET)$/.exec(spec.env))) {
    for (const suffix of ['SECRET_KEY', 'API_SECRET', 'APP_SECRET', 'SECRET']) add(`${m[1]}_${suffix}`);
  }
  if ((m = /^(.*)_PASSPHRASE$/.exec(spec.env))) add(`${m[1]}_PASSPHASE`);
  return out.filter((name) => name !== spec.env);
}

/**
 * Map .env variable names to `exchange:profile.key`. `OKX_API_KEY` → okx default profile; a suffix names the profile:
 * `OKX_API_KEY_2` → profile `2`. `maps` (`NAME` → `exchange.key[:profile]`) overrides the automatic match.
 */
export function planEnvImport(
  names: string[],
  exchanges: ExchangeModule[] = EXCHANGES,
  maps: Record<string, string> = {},
): { targets: Map<string, ImportTarget>; unmapped: string[] } {
  const candidates: Array<{ name: string; ex: ExchangeModule; spec: CredentialSpec; via: 'name' | 'alias' }> = [];
  for (const ex of exchanges) {
    for (const spec of ex.credentials) {
      candidates.push({ name: spec.env, ex, spec, via: 'name' });
      for (const a of aliasesFor(spec, ex)) candidates.push({ name: a, ex, spec, via: 'alias' });
    }
  }
  candidates.sort((a, b) => b.name.length - a.name.length); // longest match wins (BINANCE_FUTURES_API_KEY before BINANCE_API_KEY)
  const targets = new Map<string, ImportTarget>();
  const unmapped: string[] = [];
  for (const name of names) {
    const forced = maps[name];
    if (forced) {
      const fm = /^([a-z0-9]+)\.([A-Za-z0-9]+)(?::([a-z0-9][a-z0-9_-]*))?$/.exec(forced);
      if (!fm) throw new ActionableError(`--map ${name}=${forced}: expected <exchange>.<key>[:<profile>]`);
      const ex = exchanges.find((e) => e.id === fm[1]);
      const spec = ex?.credentials.find((c) => c.key === fm[2]);
      if (!ex || !spec) throw new ActionableError(`--map ${name}=${forced}: unknown exchange or setting`);
      targets.set(name, { exchange: ex.id, profile: validateProfileName(fm[3] ?? DEFAULT_PROFILE), key: spec.key, secret: isSensitiveSpec(spec), via: 'map' });
      continue;
    }
    let hit: ImportTarget | undefined;
    for (const c of candidates) {
      if (name === c.name) hit = { exchange: c.ex.id, profile: DEFAULT_PROFILE, key: c.spec.key, secret: isSensitiveSpec(c.spec), via: c.via };
      else if (name.startsWith(`${c.name}_`)) {
        const profile = name.slice(c.name.length + 1).toLowerCase();
        if (isValidProfileName(profile)) hit = { exchange: c.ex.id, profile, key: c.spec.key, secret: isSensitiveSpec(c.spec), via: c.via };
      }
      if (hit) break;
    }
    if (hit) targets.set(name, hit);
    else unmapped.push(name);
  }
  return { targets, unmapped };
}

const targetRef = (t: { exchange: string; profile: string; key: string }) => `${t.exchange}:${t.profile}.${t.key}`;

/** Two variables with different values for one setting (e.g. BITHUMB_API_KEY and BITHUMB_ACCESS_KEY): refuse to guess. */
export function findImportConflicts(vars: Array<{ name: string; value: string }>, targets: Map<string, ImportTarget>): string[] {
  const seen = new Map<string, { names: Set<string>; values: Set<string> }>();
  for (const v of vars) {
    const t = targets.get(v.name);
    if (!t || v.value === '') continue;
    const e = seen.get(targetRef(t)) ?? { names: new Set<string>(), values: new Set<string>() };
    e.names.add(v.name);
    e.values.add(v.value);
    seen.set(targetRef(t), e);
  }
  return [...seen.entries()].filter(([, e]) => e.values.size > 1).map(([ref, e]) => `${ref} ← ${[...e.names].join(', ')}`);
}

function parseRef(ref: string): { ex: ExchangeModule; profile: string } {
  const [id, profile = DEFAULT_PROFILE] = ref.split(':');
  const ex = findExchange(id);
  if (!ex) throw new ActionableError(`unknown exchange "${id}"`, '2oolkit exchanges');
  return { ex, profile: validateProfileName(profile) };
}

/** Sensitive settings sitting in config.json as plain text (what `profiles secure` moves into the secret store). */
function plaintextSensitive(config: ConfigFile, ex: ExchangeModule, profile: string): CredentialSpec[] {
  const stored = config[profileSection(ex.id, profile)] ?? {};
  return ex.credentials.filter((c) => isSensitiveSpec(c) && stored[c.key] !== undefined && stored[c.key] !== '' && !markStore(stored[c.key]));
}

function missingRequired(ex: ExchangeModule, profile: string): string[] {
  return ex.credentials.filter((c) => c.required && credentialSource(ex.id, c, profile) === 'unset').map((c) => c.key);
}

function profileRows(filter?: string) {
  const config = loadConfigFile();
  const osStore = secretBackend() !== 'file';
  return listProfiles(config)
    .filter((p) => findExchange(p.exchange) && (!filter || p.exchange === filter))
    .map(({ exchange, profile }) => {
      const ex = findExchange(exchange)!;
      const stored = config[profileSection(exchange, profile)] ?? {};
      const missing = missingRequired(ex, profile);
      const plain = osStore ? plaintextSensitive(config, ex, profile).map((c) => c.key) : [];
      return {
        profile: `${exchange}:${profile}`,
        settings: ex.credentials
          .filter((c) => c.key in stored)
          .map((c) => `${c.key}(${credentialSource(exchange, c, profile)})`)
          .join(' '),
        ready: missing.length === 0 ? 'ok' : `missing ${missing.join(',')}`,
        warning: plain.length ? `plain text in config.json: ${plain.join(',')} — run: 2oolkit profiles secure` : '',
      };
    });
}

/** Mode bits of the import source that let other users read it, as a warning line (nothing on Windows). */
function sourceFileWarnings(file: string): string[] {
  if (process.platform === 'win32') return [];
  try {
    const mode = fs.statSync(file).mode & 0o777;
    if (mode & 0o077) return [`${file} is readable by other users (mode ${mode.toString(8)}) — delete it after importing, or chmod 600`];
  } catch {
    // reading it already succeeded; a failing stat is not worth an error
  }
  return [];
}

export function registerProfilesCommands(program: Command): void {
  const profiles = program
    .command('profiles')
    .description('Named credential sets per exchange (okx:default, okx:corp, …), stored on this machine only. Select one with `2oolkit <exchange> --profile <name>` or TOOLKIT_PROFILE');

  readCommand(profiles, 'list [exchange]', 'Every stored profile, where each setting lives (keychain or dpapi / config / env) and whether it is ready').action(
    action(async (id: string | undefined) => profileRows(id ? parseRef(id).ex.id : undefined)),
  );

  writeCommand(profiles, 'import <file>', 'Import keys from a .env file into profiles (OKX_API_KEY → okx:default, OKX_API_KEY_2 → okx:2). Values are never printed; secrets go to the keychain on macOS')
    .option('--map <NAME=exchange.key[:profile]>', 'map a variable explicitly (repeatable)', (v: string, prev: string[] = []) => [...prev, v])
    .action(
      action(async (file: string, opts: { yes?: boolean; map?: string[]; json?: boolean }) => {
        let text: string;
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch (err) {
          throw new ActionableError(`cannot read ${file}: ${(err as Error).message}`);
        }
        const vars = parseDotEnv(text);
        const skippedLines = unparsedLines(text);
        const maps: Record<string, string> = {};
        for (const m of opts.map ?? []) {
          const i = m.indexOf('=');
          if (i < 1) throw new ActionableError(`--map ${m}: expected NAME=exchange.key[:profile]`);
          maps[m.slice(0, i)] = m.slice(i + 1);
        }
        const { targets, unmapped } = planEnvImport(vars.map((v) => v.name), EXCHANGES, maps);
        const conflicts = findImportConflicts(vars, targets);
        if (conflicts.length) {
          throw new ActionableError(`several variables give different values for the same setting: ${conflicts.join('; ')}`, 'remove one of them from the file, or send it elsewhere with --map NAME=exchange.key[:profile]');
        }
        const backend = secretBackend();
        const config = loadConfigFile();
        const usable = vars.filter((v, i) => targets.has(v.name) && vars.findIndex((o) => o.name === v.name) === i);
        const rows = usable.map((v) => {
          const t = targets.get(v.name)!;
          return {
            variable: v.name,
            to: targetRef(t),
            store: t.secret && backend !== 'file' ? backend : 'config',
            via: t.via,
            empty: v.value === '',
            replaces: config[profileSection(t.exchange, t.profile)]?.[t.key] !== undefined,
          };
        });
        const groups = new Map<string, { ex: ExchangeModule; profile: string; keys: Set<string> }>();
        for (const v of usable) {
          const t = targets.get(v.name)!;
          if (v.value === '') continue;
          const g = groups.get(`${t.exchange}:${t.profile}`) ?? { ex: findExchange(t.exchange)!, profile: t.profile, keys: new Set<string>() };
          g.keys.add(t.key);
          groups.set(`${t.exchange}:${t.profile}`, g);
        }
        const warnings = sourceFileWarnings(file);
        if (skippedLines.length) warnings.push(`line ${skippedLines.join(', ')} of ${file} is not NAME=value and was skipped`);
        // Names that were not recognised are listed so the user can map them — but only names that look like one.
        const shownUnmapped = unmapped.filter(looksLikeSettingName);
        const odd = unmapped.length - shownUnmapped.length;
        if (odd > 0) warnings.push(`${odd} more assignment(s) in ${file} have a left side that does not look like a setting name; they are not listed here (a line of a key, pasted outside quotes?) and were not imported`);
        if (!opts.yes) {
          const incomplete = [...groups.entries()]
            .map(([ref, g]) => ({
              ref,
              missing: g.ex.credentials.filter((c) => c.required && !g.keys.has(c.key) && config[profileSection(g.ex.id, g.profile)]?.[c.key] === undefined).map((c) => c.key),
            }))
            .filter((x) => x.missing.length > 0);
          return { dryRun: true, file, store: backend, imports: rows, incompleteProfiles: incomplete, unmappedVariables: shownUnmapped, warnings, hint: 'add --yes to store; --map NAME=exchange.key[:profile] for unmapped names' };
        }
        let stored = 0;
        for (const v of usable) {
          const t = targets.get(v.name)!;
          if (v.value === '') continue;
          try {
            const spec = findExchange(t.exchange)?.credentials.find((c) => c.key === t.key);
            if (spec) checkEndpoint(t.exchange, spec, v.value); // a prepared .env must not be able to point requests elsewhere
            setConfigValue(t.exchange, t.key, v.value, { profile: t.profile, secret: t.secret });
          } catch (err) {
            throw new ActionableError(`stopped at ${v.name} → ${targetRef(t)} after storing ${stored} value(s): ${(err as Error).message}`, 'fix the cause and run the import again (values already stored are simply replaced)');
          }
          stored += 1;
        }
        return {
          stored,
          store: backend,
          profiles: [...groups.values()].map((g) => {
            const missing = missingRequired(g.ex, g.profile);
            return { profile: `${g.ex.id}:${g.profile}`, ready: missing.length === 0 ? 'ok' : `missing ${missing.join(',')}` };
          }),
          unmappedVariables: shownUnmapped,
          warnings,
          next: [`2oolkit profiles list`, `delete ${file} — it still holds every key in plain text`],
        };
      }),
    );

  writeCommand(profiles, 'secure [exchange[:profile]]', 'Move keys that sit in config.json as plain text into the secret store of this machine: macOS Keychain, Windows data protection (all profiles, or one)').action(
    action(async (ref: string | undefined, opts: { yes?: boolean }) => {
      const backend = secretBackend();
      if (backend === 'file') {
        throw new ActionableError('the secret store on this machine is config.json (0600); there is no other store to move keys into', 'on macOS and Windows, unset TOOLKIT_SECRET_STORE');
      }
      const only = ref ? parseRef(ref) : undefined;
      const config = loadConfigFile();
      const moves = listProfiles(config)
        .filter((p) => findExchange(p.exchange) && (!only || (p.exchange === only.ex.id && (!ref!.includes(':') || p.profile === only.profile))))
        .flatMap((p) => plaintextSensitive(config, findExchange(p.exchange)!, p.profile).map((spec) => ({ exchange: p.exchange, profile: p.profile, key: spec.key })));
      if (!opts.yes) return { dryRun: true, move: moves.map(targetRef), from: 'config.json', to: secretStoreName(backend), hint: moves.length ? 'add --yes to move them' : 'nothing to move' };
      for (const m of moves) setConfigValue(m.exchange, m.key, config[profileSection(m.exchange, m.profile)][m.key], { profile: m.profile, secret: true });
      return { moved: moves.map(targetRef), to: secretStoreName(backend) };
    }),
  );

  writeCommand(profiles, 'rename <exchange:profile> <newName>', 'Rename a named profile (what it holds in the secret store moves with it)').action(
    action(async (ref: string, to: string, opts: { yes?: boolean }) => {
      const { ex, profile } = parseRef(ref);
      assertProfileUnused(ex.id, profile, 'rename');
      if (!opts.yes) return { dryRun: true, rename: `${ex.id}:${profile} → ${ex.id}:${validateProfileName(to)}`, hint: 'add --yes to rename' };
      renameProfile(ex.id, profile, to);
      return `renamed ${ex.id}:${profile} → ${ex.id}:${to}`;
    }),
  );

  writeCommand(profiles, 'remove <exchange:profile>', 'Delete a profile, and what it holds in the secret store, from this machine').action(
    action(async (ref: string, opts: { yes?: boolean }) => {
      const { ex, profile } = parseRef(ref);
      if (!loadConfigFile()[profileSection(ex.id, profile)]) throw new ActionableError(`${ex.id} has no profile "${profile}"`, '2oolkit profiles list');
      assertProfileUnused(ex.id, profile, 'delete');
      if (!opts.yes) return { dryRun: true, remove: `${ex.id}:${profile}`, hint: 'add --yes to delete it' };
      unsetConfigValue(ex.id, undefined, profile);
      return `removed ${ex.id}:${profile}`;
    }),
  );
}
