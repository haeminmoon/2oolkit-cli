#!/usr/bin/env node
/**
 * Publish guard: what must never reach a commit — credential files, service tokens, paths and addresses of the
 * machine it was written on, and key-shaped values nobody has looked at.
 *
 *   node scripts/publish-guard.mjs            every file a commit could contain (tracked + untracked, not ignored)
 *   node scripts/publish-guard.mjs --staged   what is staged — the pre-commit hook (.githooks/pre-commit)
 *   node scripts/publish-guard.mjs --accept   record the key-shaped values in the tree now as looked at
 *
 * Key-shaped values (long hex, base58, base64, UUIDs) are legitimate in this repository only as published vectors,
 * values generated from fixed seeds, and public constants (contract addresses, program ids). Each one is recorded by
 * hash in publish-guard.baseline.json; a value that is not recorded fails until someone has checked where it comes
 * from and run --accept. The baseline diff of a commit is therefore the list of new key-shaped values in it.
 *
 * Maintainer-only extras, read when present and never committed: private/publish-guard.json
 * (`{ "patterns": ["<regex>", …] }`) and the strategy ids of private/bot-catalog/catalog-*.json.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts/publish-guard.baseline.json');

/** File names that hold credentials or belong to one machine. Checked on the path alone; the file is not opened. */
const FORBIDDEN_NAMES = [
  /^\.env(\..*)?$/, // .env, .env.local
  /\.env$/, // setting.env, okx.env
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^\.(npmrc|netrc|pypirc)$/,
  /\.(tgz|mcpb)$/, // build results: released as files, never committed
  /^\.DS_Store$/,
  /^CLAUDE\.local\.md$/,
  /^settings\.local\.json$/,
];
const FORBIDDEN_DIRS = ['private', 'node_modules', 'dist', 'build'];

export function forbiddenPath(file) {
  const parts = file.split('/');
  const name = parts[parts.length - 1];
  if (FORBIDDEN_DIRS.includes(parts[0])) return `under ${parts[0]}/`;
  const hit = FORBIDDEN_NAMES.find((rx) => rx.test(name));
  return hit ? 'a credential or machine-local file name' : undefined;
}

/** Formats that are a credential by themselves, wherever they appear. */
const TOKENS = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{30,}/g],
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['API key (sk-…)', /\bsk-[A-Za-z0-9_-]{24,}/g],
  ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g],
  ['webhook address', /hooks\.slack\.com\/services\/[A-Za-z0-9/]+|discord(?:app)?\.com\/api\/webhooks\/\d+/g],
];
const HOME_PATH = /\/Users\/[A-Za-z0-9._-]+\/|\/home\/[a-z][a-z0-9._-]*\/|[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"']+/g;
const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[a-z]{2,})\b/g;
const EMAIL_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'example.invalid', 'x.io', 'github.com', 'users.noreply.github.com']);

const ALNUM = /[A-Za-z0-9]{32,}/g;
const BASE64 = /[A-Za-z0-9+/]{40,}={0,2}/g;
const UUID = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const count = (s, rx) => (s.match(rx) ?? []).length;

/** Key-shaped values of one line. Placeholders made of a few repeated characters (0x1111…, 0000-…) are not. */
export function keyShaped(line) {
  const out = new Set();
  const varied = (v) => new Set(v.replace(/^0x/, '').toLowerCase()).size > 4;
  for (const v of line.match(ALNUM) ?? []) {
    const hex = /^(0x)?[0-9a-fA-F]+$/.test(v);
    if ((hex || (count(v, /[0-9]/g) >= 3 && count(v, /[A-Za-z]/g) >= 3)) && varied(v)) out.add(v);
  }
  for (const v of line.match(BASE64) ?? []) {
    if (/[+/=]/.test(v) && count(v, /[0-9]/g) >= 4 && count(v, /[A-Z]/g) >= 4 && count(v, /[a-z]/g) >= 4) out.add(v);
  }
  for (const v of line.match(UUID) ?? []) if (varied(v.replace(/-/g, ''))) out.add(v.toLowerCase());
  return [...out];
}

export const fingerprint = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const mask = (v) => (v.length <= 12 ? v : `${v.slice(0, 6)}…(${v.length} chars)`);

/** Files whose long values are checksums of public packages, not written by hand. */
const NO_SHAPES = new Set(['package-lock.json', 'scripts/publish-guard.baseline.json']);

/**
 * Findings of one file: `{ file, line, rule, detail }`. `known` is the set of recorded fingerprints; `extra` the
 * maintainer's own patterns.
 */
export function scanFile(file, text, { known = new Set(), extra = [] } = {}) {
  const findings = [];
  const bad = forbiddenPath(file);
  if (bad) return [{ file, line: 0, rule: 'file', detail: bad }];
  if (text.includes('\0')) return findings;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const add = (rule, detail) => findings.push({ file, line: i + 1, rule, detail });
    for (const [name, rx] of TOKENS) for (const m of line.match(rx) ?? []) add('token', `${name}: ${mask(m)}`);
    for (const m of line.match(HOME_PATH) ?? []) add('local path', m);
    for (const m of line.matchAll(EMAIL)) if (!EMAIL_DOMAINS.has(m[1].toLowerCase())) add('email', `…@${m[1]}`);
    for (const rx of extra) if (rx.test(line)) add('private name', String(rx));
    if (NO_SHAPES.has(file)) continue;
    for (const v of keyShaped(line)) if (!known.has(fingerprint(v))) add('key-shaped value', mask(v));
  }
  return findings;
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
const names = (buf) => buf.toString('utf8').split('\0').filter(Boolean);

function loadKnown() {
  try {
    return new Set(JSON.parse(fs.readFileSync(BASELINE, 'utf8')).known);
  } catch {
    return new Set();
  }
}

function loadExtra() {
  const extra = [];
  try {
    for (const p of JSON.parse(fs.readFileSync(path.join(ROOT, 'private/publish-guard.json'), 'utf8')).patterns ?? []) extra.push(new RegExp(p, 'i'));
  } catch {
    /* no private list on this machine */
  }
  try {
    const dir = path.join(ROOT, 'private/bot-catalog');
    const ids = new Set();
    for (const f of fs.readdirSync(dir)) {
      if (!/^catalog-.*\.json$/.test(f)) continue;
      for (const s of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).strategies ?? []) ids.add(s.id);
    }
    if (ids.size) extra.push(new RegExp(`\\b(?:${[...ids].join('|')})\\b`));
  } catch {
    /* no private catalog on this machine */
  }
  return extra;
}

function main(argv) {
  const staged = argv.includes('--staged');
  const accept = argv.includes('--accept');
  const files = staged ? names(git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z')) : [...new Set([...names(git('ls-files', '-z')), ...names(git('ls-files', '-o', '--exclude-standard', '-z'))])].sort();
  const read = (file) => {
    if (forbiddenPath(file)) return ''; // reported by name; never opened
    try {
      return staged ? git('show', `:${file}`).toString('utf8') : fs.readFileSync(path.join(ROOT, file), 'utf8');
    } catch {
      return ''; // deleted in the working tree
    }
  };

  if (accept) {
    const known = new Set();
    for (const file of files) {
      if (NO_SHAPES.has(file) || forbiddenPath(file)) continue;
      for (const line of read(file).split('\n')) for (const v of keyShaped(line)) known.add(fingerprint(v));
    }
    fs.writeFileSync(BASELINE, `${JSON.stringify({ note: 'Fingerprints (sha256, 12 hex) of the key-shaped values that have been looked at. Written by scripts/publish-guard.mjs --accept.', known: [...known].sort() }, null, 1)}\n`);
    console.log(`publish guard: ${known.size} key-shaped values recorded`);
    return 0;
  }

  const ctx = { known: loadKnown(), extra: loadExtra() };
  const findings = files.flatMap((file) => scanFile(file, read(file), ctx));
  if (findings.length === 0) {
    if (!staged) console.log(`publish guard: ${files.length} files, nothing to report`);
    return 0;
  }
  for (const f of findings.slice(0, 60)) console.error(`${f.file}${f.line ? `:${f.line}` : ''}  [${f.rule}]  ${f.detail}`);
  if (findings.length > 60) console.error(`… and ${findings.length - 60} more`);
  console.error(`\npublish guard: ${findings.length} finding(s); nothing was committed.`);
  if (findings.some((f) => f.rule === 'key-shaped value')) {
    console.error('A key-shaped value is allowed only as a published vector, a value generated from a fixed seed or a public\nconstant, with its source written next to it. When that is the case: node scripts/publish-guard.mjs --accept');
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
