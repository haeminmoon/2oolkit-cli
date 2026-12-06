// Builds the Claude Desktop extension: build/2oolkit-<version>.mcpb
//
//   npm run build:mcpb
//
// The bundle holds one self-contained server file (every dependency compiled in — an installed extension has no
// node_modules), the manifest with the package version, and the licenses of everything compiled in. It is packed with
// the official packer, which also validates the manifest.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const PACKER = '@anthropic-ai/mcpb@2.1.2';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const stage = path.join(root, 'build', 'mcpb');
const server = path.join(stage, 'server');
const output = path.join(root, 'build', `2oolkit-${pkg.version}.mcpb`);

fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(output, { force: true });

await build({
  config: false,
  entry: { index: path.join(root, 'src/index.ts') },
  format: ['cjs'],
  target: 'node20',
  platform: 'node',
  noExternal: [/.*/],
  outDir: server,
  clean: true,
  sourcemap: false,
  metafile: true,
  silent: true,
});

// Licenses of exactly the packages that ended up in the file, from the bundler's own record of its inputs.
const metaPath = path.join(server, 'metafile-cjs.json');
const inputs = Object.keys(JSON.parse(fs.readFileSync(metaPath, 'utf8')).inputs);
fs.rmSync(metaPath);
const packageDirs = new Set();
for (const input of inputs) {
  const at = input.lastIndexOf('node_modules/');
  if (at < 0) continue;
  const rest = input.slice(at + 'node_modules/'.length).split('/');
  packageDirs.add(input.slice(0, at) + 'node_modules/' + (rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]));
}
const notices = ['# Third-party notices', '', 'This extension contains the following packages. Their license texts follow.', ''];
const bundled = [];
for (const dir of [...packageDirs].sort()) {
  const abs = path.join(root, dir);
  const info = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
  const file = fs.readdirSync(abs).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
  if (!file) throw new Error(`${info.name}@${info.version} is compiled into the bundle but ships no license file; add its text by hand before distributing`);
  bundled.push(`${info.name}@${info.version} (${info.license ?? 'see text'})`);
  notices.push(`## ${info.name} ${info.version}`, '', `License: ${info.license ?? 'see below'}`, '', '```', fs.readFileSync(path.join(abs, file), 'utf8').trim(), '```', '');
}
fs.writeFileSync(path.join(stage, 'THIRD_PARTY_NOTICES.md'), notices.join('\n'));

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'mcpb', 'manifest.json'), 'utf8'));
manifest.version = pkg.version;
fs.writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// Windows has npx only as a .cmd file, which must be started through the shell; each argument is quoted for it.
const packArgs = ['--yes', PACKER, 'pack', stage, output];
if (process.platform === 'win32') execFileSync('npx.cmd', packArgs.map((a) => `"${a}"`), { cwd: root, stdio: 'inherit', shell: true });
else execFileSync('npx', packArgs, { cwd: root, stdio: 'inherit' });

const sizeKb = Math.round(fs.statSync(output).size / 1024);
console.log(`\nbundled packages: ${bundled.join(', ')}`);
console.log(`${path.relative(root, output)} (${sizeKb} KB) — open it with Claude Desktop to install`);
