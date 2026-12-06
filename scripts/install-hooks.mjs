#!/usr/bin/env node
/**
 * Installs the commit and push hooks of this repository for this clone (and every worktree of it).
 *
 *   node scripts/install-hooks.mjs
 *
 * The hooks and the publish guard are copied into the git folder (`<git dir>/2oolkit-hooks/`) and git is pointed at
 * the copies. A folder inside the work tree would not do: git would then run whatever a checked-out branch holds
 * there — somebody else's branch, an old one — every time a commit is made. The copies change only when this script
 * is run again, which is something to do after reading what changed in `.githooks/` and `scripts/publish-guard.mjs`.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const common = path.resolve(root, git('rev-parse', '--git-common-dir'));
const target = path.join(common, '2oolkit-hooks');
fs.mkdirSync(target, { recursive: true });

const copies = [
  ['.githooks/pre-commit', 'pre-commit', 0o755],
  ['.githooks/pre-merge-commit', 'pre-merge-commit', 0o755],
  ['.githooks/pre-push', 'pre-push', 0o755],
  ['scripts/publish-guard.mjs', 'publish-guard.mjs', 0o644],
  // the values already looked at, for a branch that has no baseline of its own
  ['scripts/publish-guard.baseline.json', 'publish-guard.baseline.json', 0o644],
];
for (const [from, to, mode] of copies) {
  fs.copyFileSync(path.join(root, from), path.join(target, to));
  fs.chmodSync(path.join(target, to), mode);
}
git('config', 'core.hooksPath', target);
console.log(`hooks installed in ${target}`);
console.log('git runs these copies for every commit and push of this clone and its worktrees.');
console.log('Run this again after a change to .githooks/ or scripts/publish-guard.mjs that you have read.');
