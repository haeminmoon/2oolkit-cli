import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The publish guard (scripts/publish-guard.mjs, also the pre-commit hook) keeps credential files, service tokens,
 * local paths and unexamined key-shaped values out of commits. Here: its rules on made-up input, and the whole tree.
 *
 * Every offending value below is assembled at run time, so this file holds none of them itself.
 */
const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/publish-guard.mjs');

interface Finding {
  file: string;
  line: number;
  rule: string;
  detail: string;
}
interface Guard {
  forbiddenPath(file: string): string | undefined;
  keyShaped(line: string): string[];
  fingerprint(value: string): string;
  scanFile(file: string, text: string, ctx?: { known?: Set<string>; extra?: RegExp[] }): Finding[];
}
let guard: Guard;
beforeAll(async () => {
  guard = (await import(pathToFileURL(SCRIPT).href)) as Guard;
});

/** A value that looks like a key and is none: the hash of a label. */
const fake = (label: string, encoding: 'hex' | 'base64' = 'hex') => createHash('sha256').update(`publish-guard test: ${label}`).digest(encoding);
const rules = (file: string, text: string, known?: Set<string>) => guard.scanFile(file, text, { known }).map((f) => f.rule);

describe('publish guard: file names', () => {
  it('refuses credential and machine-local files by name, without opening them', () => {
    for (const file of ['.envrc', 'sub/.envrc', '.env', '.env.local', 'setting.env', 'deploy/okx.env', 'keys/server.pem', 'a/b/id_ed25519', '.npmrc', 'sub/.netrc', 'private/notes.md', 'CLAUDE.local.md', '.claude/settings.local.json', 'x-0.1.0.tgz', 'build/x.mcpb', '.DS_Store']) {
      expect(guard.forbiddenPath(file), file).toBeTruthy();
      expect(rules(file, 'anything')).toEqual(['file']);
    }
  });

  it('lets ordinary source through, including the files that describe credentials', () => {
    for (const file of ['src/credentials.ts', 'src/exchanges/okx/credentials.ts', '.gitignore', 'README.md', 'src/core/secrets.ts', 'docs/environment.md', 'scripts/publish-guard.mjs', '.githooks/pre-commit']) {
      expect(guard.forbiddenPath(file), file).toBeUndefined();
    }
  });
});

describe('publish guard: content', () => {
  it('refuses service tokens anywhere, tests included', () => {
    const tokens = [`gh${'p'}_${'A1b2'.repeat(9)}`, `github_${'pat'}_${'A1b2_'.repeat(8)}`, `npm${'_'}${'Zz09'.repeat(9)}`, `AK${'IA'}${'ABCD1234'.repeat(2)}`, `xox${'b'}-1234567890-abcdefghij`, `12345678${'9'}:${'Aa0_'.repeat(8)}xyz`];
    for (const token of tokens) {
      expect(rules('src/exchanges/okx/__tests__/client.test.ts', `const t = '${token}';`), token.slice(0, 6)).toContain('token');
    }
  });

  it('refuses a home-directory path and an address that is not an example', () => {
    expect(rules('README.md', `see ${'/Us'}${'ers'}/someone/project/file.txt`)).toEqual(['local path']);
    expect(rules('README.md', `see ${'/ho'}${'me'}/someone/project`)).toEqual(['local path']);
    expect(rules('README.md', `mail someone${'@'}gmail.com`)).toEqual(['email']);
    expect(rules('README.md', 'mail a@example.com, clone git@github.com:owner/repo.git, install @2oolkit/cli, pin sdk@8d8e554')).toEqual([]);
  });

  it('refuses a key-shaped value until it is recorded, in source, docs and tests alike', () => {
    const hex = fake('hex key');
    const base64 = fake('base64 key', 'base64');
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    for (const value of [hex, `0x${hex}`, hex.slice(0, 40), base64, uuid]) {
      for (const file of ['src/exchanges/okx/client.ts', 'README.md', 'src/exchanges/okx/__tests__/signing.test.ts']) {
        expect(rules(file, `const k = '${value}';`), `${file} ${value.slice(0, 8)}`).toEqual(['key-shaped value']);
      }
      const known = new Set(guard.keyShaped(`'${value}'`).map(guard.fingerprint));
      expect(rules('src/exchanges/okx/__tests__/signing.test.ts', `const k = '${value}';`, known)).toEqual([]);
    }
  });

  it('never prints the value it found', () => {
    const hex = fake('printed');
    const [finding] = guard.scanFile('README.md', hex);
    expect(finding.detail).not.toContain(hex);
    expect(finding.detail).toContain(hex.slice(0, 6));
  });

  it('does not take placeholders, identifiers, paths or checksums of packages for keys', () => {
    const lines = [
      `'0x${'1'.repeat(40)}' '${'ab'.repeat(32)}' '00000000-0000-4000-8000-000000000000'`,
      'subAccountSpotTransferActionWithALongDescriptiveName(parameters)',
      'src/exchanges/hyperliquid/commands/shared/another/long/path/segment',
      'https://api.example.com/api/v1/private/account/positions/history/list',
    ];
    for (const line of lines) expect(guard.keyShaped(line), line).toEqual([]);
    expect(rules('package-lock.json', `"integrity": "sha512-${fake('pkg', 'base64')}${fake('pkg2', 'base64')}"`)).toEqual([]);
  });

  it('a short value is a candidate where it is assigned to something named like a key', () => {
    // 18 characters, the length of some exchanges' key ids: assembled here, the hash of a label
    const short = `${fake('short key id').slice(0, 9).toUpperCase()}${fake('short key id').slice(9, 18)}`;
    for (const line of [`apiKey: '${short}'`, `const SECRET_KEY = "${short}";`, `access_key=${short}`, `"token": "${short}"`, `passphrase: \`${short}\``]) {
      expect(rules('src/exchanges/okx/__tests__/client.test.ts', line), line.slice(0, 14)).toEqual(['key-shaped value']);
    }
    // the same characters where nothing says they are a key, and values that are plainly made up
    expect(rules('src/a.ts', `const orderId = '${short}';`)).toEqual([]);
    expect(rules('src/a.ts', "apiKey: 'made-up-key-id-0001', secretKey: 'k', token: 'abcdefghijklmnop', password: '111111111111'")).toEqual([]);
  });

  it('twelve or more plain words in a row are taken for a recovery phrase; a sentence is not', () => {
    // the first twelve words of the alphabet song of this test: no wallet was ever made from them
    const words = ['apple', 'brick', 'cloud', 'dance', 'eagle', 'flame', 'grape', 'house', 'island', 'jelly', 'kite', 'lemon'].join(' '); // joined here: this file holds no such line itself
    for (const line of [`MNEMONIC="${words}"`, `mnemonic: ${words}`, `'${words}'`, words, `seed = [${words.split(' ').join(', ')}]`]) {
      expect(rules('notes.md', line), line.slice(0, 16)).toEqual(['key-shaped value']);
    }
    expect(guard.scanFile('notes.md', `'${words}'`)[0].detail).toBe('12 plain words in a row (a recovery phrase?)'); // counted, never quoted
    // eleven words; a sentence (it has "the" and "and"); a test title; words in capitals
    expect(rules('notes.md', `'${words.split(' ').slice(0, 11).join(' ')}'`)).toEqual([]);
    expect(rules('notes.md', "it('the preview names what the account really uses, and stderr notes the variable that was not read'")).toEqual([]);
    expect(rules('notes.md', 'enforces leverage, slot, kline limit and referee count bounds before any request')).toEqual([]);
    expect(rules('notes.md', words.toUpperCase())).toEqual([]);
  });

  it('text saved as UTF-16 is read like any other', () => {
    const token = `gh${'p'}_${'A1b2'.repeat(9)}`;
    const mod = guard as unknown as { decode(bytes: Buffer): string };
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`key=${token}\n`, 'utf16le')]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(`key=${token}\n`, 'utf16le').swap16()]);
    expect(rules('notes.txt', mod.decode(le))).toContain('token');
    expect(rules('notes.txt', mod.decode(be))).toContain('token');
    // without a byte-order mark: every second byte is NUL — the file is not skipped for that
    expect(rules('notes.txt', Buffer.from(`key=${token}\n`, 'utf16le').toString('utf8'))).toContain('token');
    expect(rules('logo.bin', `\u0000\u0001binary \u0000${token}\u0000`)).toContain('token');
  });

  it("applies the maintainer's own patterns when given", () => {
    expect(guard.scanFile('README.md', 'built for the Secret Project', { extra: [/secret project/i] }).map((f) => f.rule)).toEqual(['private name']);
  });
});

describe.skipIf(!fs.existsSync(path.join(ROOT, '.git')))('publish guard: this repository', () => {
  it('everything a commit could contain passes', () => {
    let output = '';
    try {
      output = execFileSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      throw new Error(`publish guard failed:\n${e.stderr ?? ''}${e.stdout ?? ''}`);
    }
    expect(output).toMatch(/nothing to report/);
  });

  it('the ignore file keeps credential files out as well', () => {
    const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/);
    for (const pattern of ['.env', '.env.*', '*.env', '*.pem', '*.key', '.npmrc', 'private/', 'CLAUDE.local.md']) expect(ignore, pattern).toContain(pattern);
  });

  it('the hooks that run before every commit and push are in place', () => {
    const hook = (name: string) => fs.readFileSync(path.join(ROOT, '.githooks', name), 'utf8');
    // each hook runs the guard that is kept next to it, never one named by the branch being committed
    expect(hook('pre-commit')).toContain('exec node "$guard" --staged');
    expect(hook('pre-push')).toContain('exec node "$guard" --push "$1"');
    expect(hook('pre-merge-commit')).toContain('exec "$here/pre-commit"');
    for (const name of ['pre-commit', 'pre-push']) expect(hook(name)).not.toMatch(/show-toplevel/);
    // the executable bit as git records it (a Windows checkout has no such bit on disk)
    const modes = execFileSync('git', ['ls-files', '-s', '.githooks'], { cwd: ROOT, encoding: 'utf8' });
    for (const name of ['pre-commit', 'pre-merge-commit', 'pre-push']) expect(modes, name).toMatch(new RegExp(`^100755 .*\\.githooks/${name}$`, 'm'));
  });
});

/**
 * An address in a pushed commit stays public. The hooks let a commit be made, and a commit be pushed, only when its
 * author and committer are GitHub no-reply addresses. Real git, a throwaway repository and a throwaway remote.
 */
describe('publish guard: who a commit is authored as', () => {
  const NOREPLY = '1+someone@users.noreply.github.com';
  const OTHER = `someone@${'company'}.example`;
  let dir: string;
  let seq = 0;

  const git = (cwd: string, args: string[], email?: string) => {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
    if (email) Object.assign(env, { GIT_AUTHOR_NAME: 'someone', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'someone', GIT_COMMITTER_EMAIL: email });
    try {
      return { ok: true, out: execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };
  /** A repository with the hooks on (or off), and a bare repository as its `origin`. */
  const repo = (hooks: boolean) => {
    const work = path.join(dir, `work-${++seq}`);
    const remote = path.join(dir, `remote-${seq}.git`);
    fs.mkdirSync(work);
    git(dir, ['init', '-q', '--bare', remote]);
    git(work, ['init', '-q', '-b', 'main']);
    git(work, ['remote', 'add', 'origin', remote]);
    if (hooks) git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    return work;
  };
  const commit = (work: string, email: string, file = 'a.txt') => {
    fs.writeFileSync(path.join(work, file), `${file} ${++seq}\n`);
    git(work, ['add', '-A']);
    return git(work, ['commit', '-q', '-m', `change ${file}`], email);
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(require('os').tmpdir()), 'publish-guard-'));
    return () => fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a commit with a no-reply address is made and pushed', () => {
    const work = repo(true);
    expect(commit(work, NOREPLY).ok).toBe(true);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);
  });

  it('a commit with any other address is refused, and the address is not printed in full', () => {
    const work = repo(true);
    const r = commit(work, OTHER);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/commit refused/);
    expect(r.out).toContain('…@company.example');
    expect(r.out).not.toContain(OTHER);
    expect(git(work, ['log', '--oneline']).ok).toBe(false); // nothing was committed
  });

  it('history written with another address before the hooks were on cannot be pushed, also behind good commits', () => {
    const work = repo(false);
    expect(commit(work, OTHER).ok).toBe(true); // the old root commit
    git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    expect(commit(work, NOREPLY, 'b.txt').ok).toBe(true);
    const r = git(work, ['push', '-q', 'origin', 'main']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/push of refs\/heads\/main refused/);
    expect(r.out).toContain('…@company.example');
    expect(r.out).not.toContain(OTHER);
    expect(git(work, ['ls-remote', 'origin']).out.trim()).toBe(''); // nothing arrived

    // rewritten with the allowed address, the same content goes out
    expect(git(work, ['rebase', '-q', '--root', '--exec', 'git commit -q --amend --no-edit --reset-author'], NOREPLY).ok).toBe(true);
    expect(git(work, ['log', '--format=%ae %ce']).out.trim().split('\n')).toEqual([`${NOREPLY} ${NOREPLY}`, `${NOREPLY} ${NOREPLY}`]);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);
  });

  it('a later push is checked for the commits it adds', () => {
    const work = repo(true);
    commit(work, NOREPLY);
    git(work, ['push', '-q', 'origin', 'main']);
    git(work, ['config', '--unset', 'core.hooksPath']);
    commit(work, OTHER, 'c.txt');
    git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(false);
  });

  it('the allowed addresses can be widened per clone', () => {
    const work = repo(true);
    git(work, ['config', 'publishguard.allowedemail', '@company\\.example$']);
    expect(commit(work, OTHER).ok).toBe(true);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);
  });

  // ── what a commit contains: the index, not the folder; the commits, not the tip ─────────────────────────────────────

  /** A service token assembled here (the hash of a label), so this file holds none. */
  const token = () => `gh${'p'}_${fake(`token ${++seq}`).slice(0, 36)}`;
  const stage = (work: string, file: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), content);
    git(work, ['add', '-A']);
  };

  it('checks what is staged, not what is in the folder now', () => {
    const work = repo(true);
    stage(work, 'notes.txt', `token ${token()}\n`);
    fs.writeFileSync(path.join(work, 'notes.txt'), 'cleaned up after staging\n'); // the folder looks fine; the index does not
    const r = git(work, ['commit', '-q', '-m', 'notes'], NOREPLY);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/notes\.txt:1 {2}\[token\]/);
    expect(r.out).toMatch(/nothing was committed/);
  });

  it.skipIf(process.platform === 'win32')('reads a file whatever it is called, and text in any encoding', () => {
    const work = repo(true);
    // `git show :1:keys.txt` would mean "stage 1 of keys.txt": the file has to be asked for by its own name
    stage(work, '1:keys.txt', `token ${token()}\n`);
    expect(git(work, ['commit', '-q', '-m', 'odd name'], NOREPLY).out).toMatch(/1:keys\.txt:1 {2}\[token\]/);
    git(work, ['rm', '-q', '--cached', '1:keys.txt']);
    fs.rmSync(path.join(work, '1:keys.txt'));

    stage(work, 'wide.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`token ${token()}\n`, 'utf16le')]));
    expect(git(work, ['commit', '-q', '-m', 'utf-16'], NOREPLY).out).toMatch(/wide\.txt:1 {2}\[token\]/);
    git(work, ['rm', '-q', '--cached', 'wide.txt']);
    fs.rmSync(path.join(work, 'wide.txt'));

    stage(work, '.envrc', 'export A=1\n');
    expect(git(work, ['commit', '-q', '-m', 'direnv'], NOREPLY).out).toMatch(/\.envrc {2}\[file\]/);
  });

  it('goes by the recorded values as they are staged: an accept that is not part of the commit lets nothing through', () => {
    const work = repo(true);
    const key = fake('a key nobody recorded');
    stage(work, 'vectors.ts', `export const k = '${key}';\n`);
    expect(git(work, ['commit', '-q', '-m', 'vector'], NOREPLY).out).toMatch(/vectors\.ts:1 {2}\[key-shaped value\]/);
    // recorded in the folder only — the commit would publish the key without the record of it
    fs.mkdirSync(path.join(work, 'scripts'));
    fs.writeFileSync(path.join(work, 'scripts/publish-guard.baseline.json'), JSON.stringify({ known: [guard.fingerprint(key)] }));
    expect(git(work, ['commit', '-q', '-m', 'vector'], NOREPLY).ok).toBe(false);
    // staged together with the value it records: this is the reviewed way
    git(work, ['add', '-A']);
    expect(git(work, ['commit', '-q', '-m', 'vector, recorded'], NOREPLY).ok).toBe(true);
  });

  it('a push is checked for what its commits contain — also commits no hook saw, also when a later one removes it', () => {
    const work = repo(false); // made without hooks, as a cherry-pick, a rebase or another machine would
    stage(work, 'notes.txt', `token ${token()}\n`);
    expect(git(work, ['commit', '-q', '-m', 'with a token'], NOREPLY).ok).toBe(true);
    stage(work, 'notes.txt', 'the token is gone from the tip\n');
    expect(git(work, ['commit', '-q', '-m', 'remove it'], NOREPLY).ok).toBe(true);
    git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    const r = git(work, ['push', '-q', 'origin', 'main']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/push of refs\/heads\/main refused: these commits contain what must not be published/);
    expect(r.out).toMatch(/[0-9a-f]{7} {2}notes\.txt:1 {2}\[token\]/);
    expect(git(work, ['ls-remote', 'origin']).out.trim()).toBe('');
  });

  it('a push is checked for what its commit messages say, too', () => {
    const work = repo(false);
    stage(work, 'notes.txt', 'nothing in the file\n');
    expect(git(work, ['commit', '-q', '-m', `fix the login\n\nused ${token()} to try it`], NOREPLY).ok).toBe(true);
    git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    const r = git(work, ['push', '-q', 'origin', 'main']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/[0-9a-f]{7} {2}\(commit message\):\d+ {2}\[token\]/);
    expect(git(work, ['ls-remote', 'origin']).out.trim()).toBe('');
  });

  it('a commit id in a message (what git revert writes) is not a key', () => {
    const work = repo(true);
    stage(work, 'notes.txt', 'one\n');
    expect(git(work, ['commit', '-q', '-m', 'one'], NOREPLY).ok).toBe(true);
    expect(git(work, ['revert', '--no-edit', 'HEAD'], NOREPLY).ok).toBe(true);
    expect(git(work, ['log', '-1', '--format=%b']).out).toMatch(/This reverts commit [0-9a-f]{40}/);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);
  });

  it('when it cannot tell which commits are new, a push checks all the remote is not known to have — never none', () => {
    const work = repo(true);
    commit(work, NOREPLY);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);
    // someone else pushes: the remote's tip is a commit this clone has never seen
    const other = path.join(dir, `other-${++seq}`);
    git(dir, ['clone', '-q', git(work, ['remote', 'get-url', 'origin']).out.trim(), other]);
    git(other, ['checkout', '-q', '-B', 'main', 'origin/main']); // the bare remote's HEAD may name another default branch
    expect(commit(other, NOREPLY, 'theirs.txt').ok).toBe(true);
    expect(git(other, ['push', '-q', 'origin', 'main']).ok).toBe(true);
    // here, a commit with an address that must not go out, pushed over theirs
    git(work, ['config', '--unset', 'core.hooksPath']);
    commit(work, OTHER, 'mine.txt');
    git(work, ['config', 'core.hooksPath', path.join(ROOT, '.githooks')]);
    const r = git(work, ['push', '-q', '--force', 'origin', 'main']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/authored as …@company\.example/);
  });

  it('a co-author and the tagger of a tag are held to the same addresses', () => {
    const work = repo(true);
    fs.writeFileSync(path.join(work, 'a.txt'), 'one\n');
    git(work, ['add', '-A']);
    expect(git(work, ['commit', '-q', '-m', `change\n\nCo-authored-by: Someone <${OTHER}>`], NOREPLY).ok).toBe(true); // a trailer is seen at the push
    let r = git(work, ['push', '-q', 'origin', 'main']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/co-authored by …@company\.example/);
    expect(r.out).not.toContain(OTHER);

    // the assistant that co-writes this repository signs with its no-reply address: that goes out
    git(work, ['commit', '-q', '--amend', '-m', `change\n\nCo-Authored-By: Claude <noreply${'@'}anthropic.com>`], NOREPLY);
    expect(git(work, ['push', '-q', 'origin', 'main']).ok).toBe(true);

    // an annotated tag has an author of its own
    expect(git(work, ['tag', '-a', 'v0.0.1', '-m', 'release'], OTHER).ok).toBe(true);
    r = git(work, ['push', '-q', 'origin', 'v0.0.1']);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/refs\/tags\/v0\.0\.1 {2}tagged as …@company\.example/);
    git(work, ['tag', '-d', 'v0.0.1']);
    expect(git(work, ['tag', '-a', 'v0.0.1', '-m', 'release'], NOREPLY).ok).toBe(true);
    expect(git(work, ['push', '-q', 'origin', 'v0.0.1']).ok).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('installed, the hooks are copies in the git folder: a branch that rewrites them changes nothing', () => {
    // a clone that has this repository's hooks, guard and installer as its own files
    const work = repo(false);
    for (const file of ['.githooks/pre-commit', '.githooks/pre-merge-commit', '.githooks/pre-push', 'scripts/publish-guard.mjs', 'scripts/publish-guard.baseline.json', 'scripts/install-hooks.mjs']) {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), path.join(work, file));
    }
    for (const hook of ['pre-commit', 'pre-merge-commit', 'pre-push']) fs.chmodSync(path.join(work, '.githooks', hook), 0o755);
    git(work, ['add', '-A']);
    expect(git(work, ['commit', '-q', '-m', 'hooks'], NOREPLY).ok).toBe(true);
    const installed = execFileSync(process.execPath, [path.join(work, 'scripts/install-hooks.mjs')], { cwd: work, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1' } });
    const hooksPath = git(work, ['config', '--get', 'core.hooksPath']).out.trim();
    expect(installed).toContain(hooksPath);
    expect(hooksPath).toBe(path.join(fs.realpathSync(work), '.git', '2oolkit-hooks'));
    expect(fs.readdirSync(hooksPath).sort()).toEqual(['pre-commit', 'pre-merge-commit', 'pre-push', 'publish-guard.baseline.json', 'publish-guard.mjs']);

    // a branch replaces the hooks and the guard in the work tree with ones that let everything through
    const marker = path.join(dir, `ran-${++seq}`);
    fs.writeFileSync(path.join(work, '.githooks/pre-commit'), `#!/bin/sh\ntouch "${marker}"\nexit 0\n`);
    fs.writeFileSync(path.join(work, 'scripts/publish-guard.mjs'), 'process.exit(0);\n');
    fs.writeFileSync(path.join(work, 'notes.txt'), `token ${token()}\n`);
    git(work, ['add', '-A']);
    const r = git(work, ['commit', '-q', '-m', 'a branch that brings its own hooks'], NOREPLY);
    expect(r.ok).toBe(false); // the installed guard still decides
    expect(r.out).toMatch(/notes\.txt:1 {2}\[token\]/);
    expect(fs.existsSync(marker)).toBe(false); // and the branch's hook did not run
    // an address that must not be published is still refused, too
    git(work, ['rm', '-q', '--cached', 'notes.txt']);
    expect(git(work, ['commit', '-q', '-m', 'theirs'], OTHER).out).toMatch(/commit refused/);
  });
});
