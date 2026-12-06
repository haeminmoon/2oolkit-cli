// Builds the files of a release into build/release/:
//
//   2oolkit.cjs       the whole CLI in one file, every dependency compiled in: what the install scripts download.
//                     The licenses of everything compiled in are carried at the end of the file.
//   2oolkit-cli.tgz   the npm package (CLI + library), for `npm i <url>` and for projects that import it
//   SHA256SUMS        the checksums the install scripts verify against
//
//   npm run build:release
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const out = path.join(root, 'build', 'release');
const stage = path.join(root, 'build', 'single');

fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// ─── the single file ────────────────────────────────────────────────────────────────────────────────────────────────
await build({
  config: false,
  entry: { '2oolkit': path.join(root, 'src/index.ts') },
  format: ['cjs'],
  target: 'node20',
  platform: 'node',
  noExternal: [/.*/],
  outDir: stage,
  clean: true,
  sourcemap: false,
  metafile: true,
  silent: true,
});

// Licenses of exactly the packages that ended up in the file, from the bundler's own record of its inputs.
const metaPath = path.join(stage, 'metafile-cjs.json');
const inputs = Object.keys(JSON.parse(fs.readFileSync(metaPath, 'utf8')).inputs);
const packageDirs = new Set();
for (const input of inputs) {
  const at = input.lastIndexOf('node_modules/');
  if (at < 0) continue;
  const rest = input.slice(at + 'node_modules/'.length).split('/');
  packageDirs.add(input.slice(0, at) + 'node_modules/' + (rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]));
}
const notices = [`2oolkit ${pkg.version}`, '', fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').trim(), '', 'This file contains the following packages. Their license texts follow.', ''];
const bundled = [];
for (const dir of [...packageDirs].sort()) {
  const abs = path.join(root, dir);
  const info = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
  const file = fs.readdirSync(abs).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
  if (!file) throw new Error(`${info.name}@${info.version} is compiled into the file but ships no license file; add its text by hand before distributing`);
  bundled.push(`${info.name}@${info.version} (${info.license ?? 'see text'})`);
  notices.push(`--- ${info.name} ${info.version} (${info.license ?? 'see below'}) ---`, '', fs.readFileSync(path.join(abs, file), 'utf8').trim(), '');
}
const built = fs.readdirSync(stage).find((f) => /^2oolkit\.c?js$/.test(f));
const code = fs.readFileSync(path.join(stage, built), 'utf8').replace(/^#!.*\n/, '');
// A license text must not be able to end the comment it is carried in.
const comment = notices.join('\n').replace(/\*\//g, '* /');
fs.writeFileSync(path.join(out, '2oolkit.cjs'), `${code.trimEnd()}\n\n/*\n${comment}\n*/\n`);
fs.rmSync(stage, { recursive: true, force: true });

// ─── the npm package ────────────────────────────────────────────────────────────────────────────────────────────────
const npm = process.platform === 'win32' ? ['npm.cmd', { shell: true }] : ['npm', {}];
const packed = execFileSync(npm[0], ['pack', '--pack-destination', process.platform === 'win32' ? `"${out}"` : out], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...npm[1] })
  .trim()
  .split(/\r?\n/)
  .pop();
fs.renameSync(path.join(out, packed), path.join(out, '2oolkit-cli.tgz'));

// ─── checksums ──────────────────────────────────────────────────────────────────────────────────────────────────────
const files = ['2oolkit.cjs', '2oolkit-cli.tgz'];
const sums = files.map((f) => `${createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex')}  ${f}`);
fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);

console.log(`\ncompiled into 2oolkit.cjs: ${bundled.join(', ')}`);
for (const f of [...files, 'SHA256SUMS']) console.log(`build/release/${f}  ${Math.round(fs.statSync(path.join(out, f)).size / 1024)} KB`);
