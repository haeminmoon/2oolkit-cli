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
    for (const file of ['.env', '.env.local', 'setting.env', 'deploy/okx.env', 'keys/server.pem', 'a/b/id_ed25519', '.npmrc', 'sub/.netrc', 'private/notes.md', 'CLAUDE.local.md', '.claude/settings.local.json', 'x-0.1.0.tgz', 'build/x.mcpb', '.DS_Store']) {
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
    const hook = path.join(ROOT, '.githooks/pre-commit');
    expect(fs.readFileSync(hook, 'utf8')).toContain('publish-guard.mjs" --staged');
    // the executable bit as git records it (a Windows checkout has no such bit on disk)
    const modes = execFileSync('git', ['ls-files', '-s', '.githooks'], { cwd: ROOT, encoding: 'utf8' });
    for (const name of ['pre-commit', 'pre-push']) expect(modes, name).toMatch(new RegExp(`^100755 .*\\.githooks/${name}$`, 'm'));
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
});
