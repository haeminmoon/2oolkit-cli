#!/usr/bin/env node
/**
 * Publish guard: what must never reach a commit — credential files, service tokens, paths and addresses of the
 * machine it was written on, and key-shaped values nobody has looked at.
 *
 *   node scripts/publish-guard.mjs            every file a commit could contain (tracked + untracked, not ignored)
 *   node scripts/publish-guard.mjs --staged   what is staged, as it is staged — the pre-commit hook
 *   node scripts/publish-guard.mjs --push <remote>   the commits a push would send (lines of a pre-push hook on stdin):
 *                                             who they are by, and what they contain
 *   node scripts/publish-guard.mjs --accept   record the key-shaped values in the tree now as looked at
 *
 * Key-shaped values (long hex, base58, base64, UUIDs, a short value assigned to something named like a key) are
 * legitimate in this repository only as published vectors, values generated from fixed seeds, and public constants
 * (contract addresses, program ids). Each one is recorded by hash in publish-guard.baseline.json; a value that is not
 * recorded fails until someone has checked where it comes from and run --accept. The baseline diff of a commit is
 * therefore the list of new key-shaped values in it.
 *
 * The guard checks what will be published, not what happens to be on disk: `--staged` reads file content and the
 * baseline from the index, `--push` reads both from the commits themselves. `--push` is the last gate — it also
 * sees commits that no pre-commit hook ever saw (a cherry-pick, a rebase, a merge, another machine).
 *
 * It works on the repository of the current directory, wherever the script itself is kept: the hooks run an installed
 * copy that a checkout cannot change (scripts/install-hooks.mjs).
 *
 * Maintainer-only extras, read when present and never committed: private/publish-guard.json
 * (`{ "patterns": ["<regex>", …] }`) and the strategy ids of private/bot-catalog/catalog-*.json.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_FILE = 'scripts/publish-guard.baseline.json';

/** The repository this run is about: the one of the current directory; the script's own when it is not in one. */
function findRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return path.resolve(HERE, '..');
  }
}

/** File names that hold credentials or belong to one machine. Checked on the path alone; the file is not opened. */
const FORBIDDEN_NAMES = [
  /^\.env(\..*)?$/, // .env, .env.local
  /\.env$/, // setting.env, okx.env
  /^\.envrc$/, // direnv: exported variables, often keys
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
/**
 * A shorter value — some exchanges issue key ids of 18 to 30 characters — is a candidate only where it is assigned to
 * something named like a credential: `apiKey: '…'`, `SECRET_KEY=…`.
 */
const ASSIGNED =
  /\b(?:api[_-]?key|access[_-]?key|app[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|api[_-]?secret|passphrase|password|private[_-]?key|token)["']?\s*[:=]\s*["'`]?([A-Za-z0-9]{12,31})(?![A-Za-z0-9])/gi;
/**
 * Twelve or more plain lower-case words of three to eight letters, as a whole value: the shape of a wallet's
 * recovery phrase. A sentence is told apart by the words below; a dozen words in a row without one of them, and
 * without an "a", "of", "to" or "is", is not how anyone writes.
 */
const WORDS_IN_A_ROW = /(?:^|["'`=:([]\s*)((?:[a-z]{3,8}[ ,]+){11,23}[a-z]{3,8})\s*(?:["'`)\]]|$)/;
/** Words every English sentence is full of and no recovery phrase contains (none of them is in the BIP-39 word list). */
const NEVER_IN_A_PHRASE = new Set('the and not for are was but has had its from into were been would could should their which these those than them who why how him she did her his'.split(' '));
const seedPhrase = (line) => {
  const words = WORDS_IN_A_ROW.exec(line)?.[1];
  return words && !words.split(/[ ,]+/).some((w) => NEVER_IN_A_PHRASE.has(w)) ? words : undefined;
};
const count = (s, rx) => (s.match(rx) ?? []).length;

/** Key-shaped values of one line. Placeholders made of a few repeated characters (0x1111…, 0000-…) are not. */
export function keyShaped(line) {
  const out = new Set();
  const varied = (v) => new Set(v.replace(/^0x/, '').toLowerCase()).size > 4;
  const mixed = (v) => count(v, /[0-9]/g) >= 3 && count(v, /[A-Za-z]/g) >= 3;
  for (const v of line.match(ALNUM) ?? []) {
    const hex = /^(0x)?[0-9a-fA-F]+$/.test(v);
    if ((hex || mixed(v)) && varied(v)) out.add(v);
  }
  for (const v of line.match(BASE64) ?? []) {
    if (/[+/=]/.test(v) && count(v, /[0-9]/g) >= 4 && count(v, /[A-Z]/g) >= 4 && count(v, /[a-z]/g) >= 4) out.add(v);
  }
  for (const v of line.match(UUID) ?? []) if (varied(v.replace(/-/g, ''))) out.add(v.toLowerCase());
  for (const m of line.matchAll(ASSIGNED)) if (mixed(m[1]) && varied(m[1])) out.add(m[1]);
  return [...out];
}

export const fingerprint = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const mask = (v) => (v.length <= 12 ? `${v.slice(0, 3)}…(${v.length} chars)` : `${v.slice(0, 6)}…(${v.length} chars)`);

/** Files whose long values are checksums of public packages, not written by hand. */
const NO_SHAPES = new Set(['package-lock.json', BASELINE_FILE]);

/** Bytes of a file as text: UTF-16 with a byte-order mark is decoded as such. */
export function decode(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le');
  return bytes.toString('utf8');
}

/**
 * Findings of one file: `{ file, line, rule, detail }`. `known` is the set of recorded fingerprints; `extra` the
 * maintainer's own patterns.
 */
export function scanFile(file, text, { known = new Set(), extra = [] } = {}) {
  const findings = [];
  const bad = forbiddenPath(file);
  if (bad) return [{ file, line: 0, rule: 'file', detail: bad }];
  // A file with NUL bytes is not skipped: text saved as UTF-16 without a mark is exactly that, and so is a key inside
  // something binary. Without the NULs the same rules apply to what is left.
  if (text.includes('\0')) text = text.replace(/\0/g, '');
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
    const phrase = seedPhrase(line);
    if (phrase && !known.has(fingerprint(phrase))) add('key-shaped value', `${phrase.split(/[ ,]+/).length} plain words in a row (a recovery phrase?)`);
  }
  return findings;
}

/** The fingerprints a baseline text records; an unreadable one records none. */
function knownOf(text) {
  try {
    return new Set(JSON.parse(text).known);
  } catch {
    return new Set();
  }
}

function loadExtra(root) {
  const extra = [];
  try {
    for (const p of JSON.parse(fs.readFileSync(path.join(root, 'private/publish-guard.json'), 'utf8')).patterns ?? []) extra.push(new RegExp(p, 'i'));
  } catch {
    /* no private list on this machine */
  }
  try {
    const dir = path.join(root, 'private/bot-catalog');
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

function report(findings, what) {
  for (const f of findings.slice(0, 60)) console.error(`${f.where ? `${f.where}  ` : ''}${f.file}${f.line ? `:${f.line}` : ''}  [${f.rule}]  ${f.detail}`);
  if (findings.length > 60) console.error(`… and ${findings.length - 60} more`);
  console.error(`\npublish guard: ${findings.length} finding(s); ${what}`);
  if (findings.some((f) => f.rule === 'key-shaped value')) {
    // the guard that is running, by its own path: a branch may hold an older one that does not know every rule
    const self = path.relative(process.cwd(), fileURLToPath(import.meta.url)) || 'scripts/publish-guard.mjs';
    console.error(`A key-shaped value is allowed only as a published vector, a value generated from a fixed seed or a public\nconstant, with its source written next to it. When that is the case: node ${self} --accept\nand commit scripts/publish-guard.baseline.json with it.`);
  }
}

function main(argv) {
  const root = findRoot();
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const names = (buf) => buf.toString('utf8').split('\0').filter(Boolean);
  /** `git show <rev>:<path>`; in the index a path is named with its stage, so a file called `1:keys.txt` is that file. */
  const blob = (rev, file) => git('show', rev === ':' ? `:0:${file}` : `${rev}:${file}`);
  const extra = loadExtra(root);
  /** The recorded values to go by: the baseline as it will be published, else the copy kept next to this script. */
  const baseline = (read) => {
    for (const source of [read, () => fs.readFileSync(path.join(HERE, 'publish-guard.baseline.json'), 'utf8'), () => fs.readFileSync(path.join(HERE, '..', BASELINE_FILE), 'utf8')]) {
      try {
        return knownOf(source());
      } catch {
        // not there: the next place
      }
    }
    return new Set();
  };

  if (argv.includes('--push')) return push(argv[argv.indexOf('--push') + 1] ?? 'origin', { root, git, names, blob, extra, baseline });

  const staged = argv.includes('--staged');
  const accept = argv.includes('--accept');
  // T: a file that became a link (or the reverse) is content that changes, too
  const files = staged ? names(git('diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z')) : [...new Set([...names(git('ls-files', '-z')), ...names(git('ls-files', '-o', '--exclude-standard', '-z'))])];
  const unreadable = [];
  const read = (file) => {
    if (forbiddenPath(file)) return ''; // reported by name; never opened
    try {
      return decode(staged ? blob(':', file) : fs.readFileSync(path.join(root, file)));
    } catch {
      // The working tree may have lost a file since it was listed. What is staged has to be readable: content that
      // could not be looked at is not let through.
      if (staged) unreadable.push({ file, line: 0, rule: 'unreadable', detail: 'could not be read from the index, so it was not checked' });
      return '';
    }
  };

  if (accept) {
    const before = baseline(() => fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8'));
    const known = new Set();
    const added = [];
    for (const file of files) {
      if (NO_SHAPES.has(file) || forbiddenPath(file)) continue;
      read(file)
        .replace(/\0/g, '')
        .split('\n')
        .forEach((line, i) => {
          const values = keyShaped(line);
          const phrase = seedPhrase(line);
          if (phrase) values.push(phrase);
          for (const v of values) {
            const print = fingerprint(v);
            if (!before.has(print) && !known.has(print)) added.push(`${file}:${i + 1}  ${mask(v)}`);
            known.add(print);
          }
        });
    }
    fs.writeFileSync(path.join(root, BASELINE_FILE), `${JSON.stringify({ note: 'Fingerprints (sha256, 12 hex) of the key-shaped values that have been looked at. Written by scripts/publish-guard.mjs --accept.', known: [...known].sort() }, null, 1)}\n`);
    // Accepting is saying "I looked at each of these": they are listed, so that it is true.
    for (const line of added) console.log(`accepted  ${line}`);
    const dropped = [...before].filter((print) => !known.has(print)).length;
    console.log(`publish guard: ${known.size} key-shaped values recorded (${added.length} new, ${dropped} no longer in the tree)`);
    return 0;
  }

  const known = staged ? baseline(() => blob(':', BASELINE_FILE).toString('utf8')) : baseline(() => fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8'));
  const findings = [...files.flatMap((file) => scanFile(file, read(file), { known, extra })), ...unreadable];
  if (findings.length === 0) {
    if (!staged) console.log(`publish guard: ${files.length} files, nothing to report`);
    return 0;
  }
  report(findings, 'nothing was committed.');
  return 1;
}

/**
 * The pre-push hook. Standard input: one line per ref, `<local ref> <local sha> <remote ref> <remote sha>`.
 * Every commit on its way out is checked for who it is by and for what it contains. When it cannot be told which
 * commits are new (the remote's commit is not known here, as before a forced push), all commits the remote is not
 * known to have are checked — never none.
 */
function push(remote, { git, names, blob, extra, baseline }) {
  const zero = /^0+$/;
  const config = (key) => {
    try {
      return git('config', '--get', key).toString('utf8').trim();
    } catch {
      return '';
    }
  };
  const allowed = new RegExp(config('publishguard.allowedemail') || '@users\\.noreply\\.github\\.com$|^noreply@github\\.com$');
  /** Named next to an author in a trailer: the same addresses, and the no-reply address of the assistant that co-writes here. */
  const coAllowed = (email) => allowed.test(email) || /^noreply@anthropic\.com$/.test(email);
  const domain = (email) => `…@${email.slice(email.indexOf('@') + 1)}`;
  const lines = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 4);
  let failed = false;
  for (const [localRef, localSha, , remoteSha] of lines) {
    if (zero.test(localSha)) continue; // a deletion sends nothing
    let commits;
    try {
      const has = (sha) => {
        try {
          git('cat-file', '-e', `${sha}^{commit}`);
          return true;
        } catch {
          return false;
        }
      };
      const range = !zero.test(remoteSha) && has(remoteSha) ? [`${remoteSha}..${localSha}`] : [localSha, '--not', `--remotes=${remote}`];
      commits = git('rev-list', ...range).toString('utf8').split('\n').filter(Boolean);
    } catch {
      console.error(`push of ${localRef} refused: the commits it would send could not be listed, so they were not checked.`);
      failed = true;
      continue;
    }
    const who = [];
    const content = [];
    const known = baseline(() => blob(localSha, BASELINE_FILE).toString('utf8'));
    // an annotated tag has an author of its own
    try {
      if (git('cat-file', '-t', localRef).toString('utf8').trim() === 'tag') {
        const tag = git('cat-file', 'tag', localRef).toString('utf8');
        const tagger = /^tagger .*<([^>]*)>/m.exec(tag)?.[1];
        if (tagger && !allowed.test(tagger)) who.push(`  ${localRef}  tagged as ${domain(tagger)}`);
        const text = tag.slice(tag.indexOf('\n\n') + 2);
        for (const f of scanFile('(tag message)', text.replace(/\b[0-9a-f]{40}\b/g, ''), { known, extra })) content.push({ where: localRef, ...f });
      }
    } catch {
      // not a tag object
    }
    for (const commit of commits) {
      const [authorEmail, committerEmail, subject, ...body] = git('show', '-s', '--format=%ae%n%ce%n%s%n%b', commit).toString('utf8').split('\n');
      const short = commit.slice(0, 7);
      for (const [role, email] of [['authored', authorEmail], ['committed', committerEmail]]) if (!allowed.test(email)) who.push(`  ${short}  ${role} as ${domain(email)}  ${subject}`);
      for (const line of body) {
        const co = /^co-authored-by:.*<([^>]*)>/i.exec(line)?.[1];
        if (co && !coAllowed(co)) who.push(`  ${short}  co-authored by ${domain(co)}  ${subject}`);
      }
      // the message is published with the commit: a key, a home path or an address pasted into it as well
      // (a commit id — `git revert` writes one — is the repository's own, not a key)
      const message = [subject, ...body].filter((line) => !/^co-authored-by:/i.test(line)).join('\n').replace(/\b[0-9a-f]{40}\b/g, '');
      for (const f of scanFile('(commit message)', message, { known, extra })) content.push({ where: short, ...f });
      // what the commit adds or changes, as the commit holds it
      let files;
      try {
        files = [...new Set(names(git('diff-tree', '-r', '--root', '-m', '--no-commit-id', '--name-only', '--diff-filter=ACMRT', '-z', commit)))];
      } catch {
        content.push({ where: short, file: '(commit)', line: 0, rule: 'unreadable', detail: 'its changes could not be listed, so they were not checked' });
        continue;
      }
      for (const file of files) {
        let text = '';
        if (!forbiddenPath(file)) {
          try {
            text = decode(blob(commit, file));
          } catch {
            content.push({ where: short, file, line: 0, rule: 'unreadable', detail: 'could not be read from the commit, so it was not checked' });
            continue;
          }
        }
        for (const f of scanFile(file, text, { known, extra })) content.push({ where: short, ...f });
      }
    }
    if (who.length) {
      failed = true;
      console.error(`push of ${localRef} refused: these commits are authored or committed with an address that must not be published:`);
      for (const line of [...new Set(who)]) console.error(line);
    }
    if (content.length) {
      failed = true;
      console.error(`push of ${localRef} refused: these commits contain what must not be published:`);
      report(content, 'nothing was pushed. A commit that holds it has to be rewritten, not followed by one that removes it.');
    }
  }
  if (failed) {
    console.error('Rewrite them first. A branch that started from an old root: git rebase --onto main <old root> <branch>');
    console.error('Your own commits: set user.email to the no-reply address, then');
    console.error("  git rebase -r <base or --root> --exec 'git commit --amend --no-edit --reset-author'");
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
