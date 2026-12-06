import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProgram } from '../../index';
import { AGENT_TOOLS, findOnPath, registerConnectCommand, serverCommand, type ToolRunner } from '../connect';

/**
 * `2oolkit connect`: registering the MCP server with the AI command-line tools of the machine. First against a
 * recorded stand-in for the tools, then through the real way programs are started on this platform, with stub
 * programs in a folder whose name has a space in it.
 */
let out: string[];
let err: string[];

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

const SERVER = ['/opt/node/bin/node', '/opt/2oolkit/dist/index.js', 'mcp'];

/** Tools that exist (`installed`) and what `mcp add` answers for each. */
function fakeTools(installed: string[], failing: Record<string, string> = {}) {
  const calls: Array<{ bin: string; args: string[] }> = [];
  const run: ToolRunner = (bin, args) => {
    calls.push({ bin, args });
    if (!installed.includes(bin)) return { status: null, stdout: '', stderr: '', missing: true };
    if (args[0] === '--version') return { status: 0, stdout: '1.0.0\n', stderr: '', missing: false };
    if (args[1] === 'remove') return { status: 1, stdout: '', stderr: 'No MCP server named "2oolkit"\n', missing: false };
    if (failing[bin]) return { status: 1, stdout: '', stderr: `${failing[bin]}\nmore detail\n`, missing: false };
    return { status: 0, stdout: 'Added\n', stderr: '', missing: false };
  };
  return { run, calls, changes: () => calls.filter((c) => c.args[0] === 'mcp') };
}

async function connect(tools: ReturnType<typeof fakeTools>, ...argv: string[]) {
  out.length = 0;
  err.length = 0;
  process.exitCode = 0;
  const program = new Command('2oolkit').exitOverride();
  registerConnectCommand(program, { run: tools.run, command: (a) => [...SERVER, ...(a.allowWrite ? ['--allow-write'] : []), ...(a.trustClientApproval ? ['--trust-client-approval'] : [])] });
  await program.parseAsync(['node', '2oolkit', 'connect', ...argv]);
  const text = out.join('\n');
  return { text, err: err.join('\n'), code: process.exitCode ?? 0, json: () => JSON.parse(text) };
}

describe('2oolkit connect', () => {
  it('is a top-level command, so no AI tool can reach it through the server it registers', () => {
    const names = buildProgram().commands.map((c) => c.name());
    expect(names).toContain('connect');
  });

  it('shows what it would do and changes nothing without --yes', async () => {
    const tools = fakeTools(['claude', 'codex']);
    const r = await connect(tools, '--json');
    expect(r.json()).toEqual({ dryRun: true, connect: ['Claude Code', 'Codex'], access: 'read-only', server: SERVER, hint: 'add --yes to do it' });
    expect(tools.changes()).toEqual([]);
  });

  it('registers the server with every tool that is installed, replacing an earlier entry, read-only by default', async () => {
    const tools = fakeTools(['claude', 'codex']);
    const r = await connect(tools, '--yes', '--json');
    expect(tools.changes()).toEqual([
      { bin: 'claude', args: ['mcp', 'remove', '--scope', 'user', '2oolkit'] },
      { bin: 'claude', args: ['mcp', 'add', '--scope', 'user', '2oolkit', '--', ...SERVER] },
      { bin: 'codex', args: ['mcp', 'remove', '2oolkit'] },
      { bin: 'codex', args: ['mcp', 'add', '2oolkit', '--', ...SERVER] },
    ]);
    expect(r.json().results).toEqual([
      { tool: 'Claude Code', connected: true, access: 'read-only' },
      { tool: 'Codex', connected: true, access: 'read-only' },
    ]);
    expect(r.json().next.join(' ')).toMatch(/2oolkit setup.*2oolkit connect --allow-write --yes/);
  });

  it('turns orders on only when asked, and says how to turn them off again', async () => {
    const tools = fakeTools(['claude']);
    const r = await connect(tools, '--allow-write', '--yes', '--json');
    expect(tools.changes()[1].args).toEqual(['mcp', 'add', '--scope', 'user', '2oolkit', '--', ...SERVER, '--allow-write']);
    expect(r.json().results).toEqual([{ tool: 'Claude Code', connected: true, access: 'orders, positions and bots; each change is sent only after you approve it in a dialog' }]);

    // a tool that cannot show the dialog: the person has to say that its own prompt is what they rely on
    const trusted = fakeTools(['codex']);
    const t = await connect(trusted, '--allow-write', '--trust-client-approval', '--yes', '--json');
    expect(trusted.changes()[1].args).toEqual(['mcp', 'add', '2oolkit', '--', ...SERVER, '--allow-write', '--trust-client-approval']);
    expect(t.json().results[0].access).toMatch(/otherwise only by the tool’s own prompt for each call/);
    expect((await connect(fakeTools(['codex']), '--trust-client-approval', '--yes')).err).toMatch(/only applies together with --allow-write/);
    expect(r.json().next.join(' ')).toContain('to go back to read-only: 2oolkit connect --yes');
  });

  it('connects only the tools that exist, or only the one named', async () => {
    const onlyCodex = fakeTools(['codex']);
    expect((await connect(onlyCodex, '--yes', '--json')).json().results).toEqual([{ tool: 'Codex', connected: true, access: 'read-only' }]);
    expect(onlyCodex.changes().every((c) => c.bin === 'codex')).toBe(true);

    const both = fakeTools(['claude', 'codex']);
    await connect(both, 'claude', '--yes', '--json');
    expect(both.calls.every((c) => c.bin === 'claude')).toBe(true);
  });

  it('says what to install when there is no tool, and rejects a name it does not know', async () => {
    const none = await connect(fakeTools([]), '--yes');
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/no AI command-line tool was found/);
    for (const t of AGENT_TOOLS) expect(none.err).toContain(t.install);

    const named = await connect(fakeTools(['claude']), 'codex', '--yes');
    expect(named.err).toMatch(/Codex is not installed on this machine \(no "codex" command\)/);
    expect((await connect(fakeTools(['claude']), 'cursor', '--yes')).err).toMatch(/unknown tool "cursor"/);
  });

  it('reports a tool that refused, and fails only when none could be connected', async () => {
    const one = fakeTools(['claude', 'codex'], { codex: 'config.toml is not writable' });
    const r = await connect(one, '--yes', '--json');
    expect(r.code).toBe(0);
    expect(r.json().results).toEqual([
      { tool: 'Claude Code', connected: true, access: 'read-only' },
      { tool: 'Codex', connected: false, error: 'config.toml is not writable' },
    ]);
    const all = await connect(fakeTools(['claude'], { claude: 'not logged in' }), '--yes');
    expect(all.code).toBe(1);
    expect(all.err).toMatch(/could not connect: Claude Code: not logged in/);
  });

  it('for a person it prints one line per tool and how to change the access', async () => {
    const r = await connect(fakeTools(['claude', 'codex'], { codex: 'config.toml is not writable' }), '--yes');
    expect(r.text.split('\n')).toEqual(['Claude Code: connected (read-only)', 'Codex: not connected: config.toml is not writable', 'To let the AI trade as well: 2oolkit connect --allow-write --yes']);
    expect((await connect(fakeTools(['claude']), '--remove', '--yes')).text).toBe('Claude Code: disconnected');
  });

  it('disconnects with --remove', async () => {
    const tools = fakeTools(['claude', 'codex']);
    expect((await connect(tools, '--remove', '--json')).json()).toEqual({ dryRun: true, disconnect: ['Claude Code', 'Codex'], hint: 'add --yes to do it' });
    await connect(tools, '--remove', '--yes', '--json');
    expect(tools.changes().map((c) => c.args[1])).toEqual(['remove', 'remove']);
  });

  it('registers this installation by absolute path: the Node that runs it and its entry file', () => {
    const entry = path.resolve('/opt/does-not-exist/2oolkit.cjs');
    expect(serverCommand({ allowWrite: false }, '/n/node', [], entry)).toEqual(['/n/node', entry, 'mcp']);
    // options this process was started with are not registered: a relative preload or a debugger port would follow the tool around
    expect(serverCommand({ allowWrite: true }, '/n/node', ['-r', './preload.js', '--inspect=127.0.0.1:0'], entry)).toEqual(['/n/node', entry, 'mcp', '--allow-write']);
    // from TypeScript source the loader is needed
    const source = path.resolve('/opt/does-not-exist/src/index.ts');
    expect(serverCommand({ allowWrite: false }, '/n/node', ['--import', 'tsx'], source)).toEqual(['/n/node', '--import', 'tsx', source, 'mcp']);
    // a copy in a temporary folder is not registered at all
    expect(() => serverCommand({ allowWrite: false }, '/n/node', [], path.join(os.tmpdir(), 'x', '2oolkit.cjs'))).toThrow(/runs from a temporary folder/);
    expect(serverCommand({ allowWrite: true, trustClientApproval: true }, '/n/node', [], entry)).toEqual(['/n/node', entry, 'mcp', '--allow-write', '--trust-client-approval']);
    expect(serverCommand({ allowWrite: false, trustClientApproval: true }, '/n/node', [], entry)).toEqual(['/n/node', entry, 'mcp']);
  });
});

/** Stub `claude` and `codex` programs that write down every argument they get, one per line. */
describe('2oolkit connect: where a tool is looked for', () => {
  it('only in absolute PATH folders — never in the current folder, which Windows would try first', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'find-on-path-'));
    const here = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hostile-cwd-'));
    const cwd = process.cwd();
    try {
      const name = process.platform === 'win32' ? 'claude.cmd' : 'claude';
      fs.writeFileSync(path.join(dir, name), '', { mode: 0o755 });
      fs.writeFileSync(path.join(here, name), '', { mode: 0o755 });
      process.chdir(here);
      const sep = path.delimiter;
      // a planted file in the current folder is not found: not by itself, not through "." or an empty PATH entry
      expect(findOnPath('claude', { PATH: '' })).toBeUndefined();
      expect(findOnPath('claude', { PATH: `.${sep}${sep}relative/bin` })).toBeUndefined();
      // (Windows adds the extension from PATHEXT, in whatever case it is written there)
      expect(findOnPath('claude', { PATH: `.${sep}${dir}` })?.toLowerCase()).toBe(path.join(dir, name).toLowerCase());
      expect(findOnPath('codex', { PATH: dir })).toBeUndefined();
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(here, { recursive: true, force: true });
    }
  });

  it('on Windows: PATHEXT decides the extensions', () => {
    const seen: string[] = [];
    const exists = (file: string) => {
      seen.push(file);
      return file === 'C:\\Tools\\claude.CMD';
    };
    expect(findOnPath('claude', { Path: '.;C:\\Tools', PATHEXT: '.EXE;.CMD' }, 'win32', exists)).toBe('C:\\Tools\\claude.CMD');
    expect(seen).toEqual(['C:\\Tools\\claude.EXE', 'C:\\Tools\\claude.CMD']); // "." was never tried
  });
});

describe('2oolkit connect: starting real programs on this platform', () => {
  let dir: string;
  const saved = process.env.PATH;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'connect tools '));
    for (const name of ['claude', 'codex']) {
      if (process.platform === 'win32') {
        // one argument per line; `%~1` drops the quotes the argument travelled in, `shift /1` keeps %0 (this file) in place
        fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\necho --call-->> "%~dp0${name}.txt"\r\n:next\r\nif "%~1"=="" goto done\r\necho %~1>> "%~dp0${name}.txt"\r\nshift /1\r\ngoto next\r\n:done\r\nexit /b 0\r\n`);
      } else {
        fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho --call-- >> "$(dirname "$0")/${name}.txt"\nfor a in "$@"; do echo "$a" >> "$(dirname "$0")/${name}.txt"; done\n`, { mode: 0o755 });
      }
    }
    process.env.PATH = `${dir}${path.delimiter}${saved}`;
  });
  afterEach(() => {
    process.env.PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const calls = (name: string) =>
    fs
      .readFileSync(path.join(dir, `${name}.txt`), 'utf8')
      .split(/\r?\n--call--\r?\n|^--call--\r?\n/)
      .filter(Boolean)
      .map((c) => c.split(/\r?\n/).filter(Boolean));

  it('hands each tool its arguments intact, a path with a space included', async () => {
    const entry = path.join(dir, 'my 2oolkit', 'index.js');
    const program = new Command('2oolkit').exitOverride();
    registerConnectCommand(program, { command: () => [process.execPath, entry, 'mcp'] });
    await program.parseAsync(['node', '2oolkit', 'connect', '--yes', '--json']);
    expect(err.join('\n')).toBe('');
    expect(JSON.parse(out.join('\n')).results).toEqual([
      { tool: 'Claude Code', connected: true, access: 'read-only' },
      { tool: 'Codex', connected: true, access: 'read-only' },
    ]);
    expect(calls('claude')).toEqual([['--version'], ['mcp', 'remove', '--scope', 'user', '2oolkit'], ['mcp', 'add', '--scope', 'user', '2oolkit', '--', process.execPath, entry, 'mcp']]);
    expect(calls('codex')).toEqual([['--version'], ['mcp', 'remove', '2oolkit'], ['mcp', 'add', '2oolkit', '--', process.execPath, entry, 'mcp']]);
  });
});
