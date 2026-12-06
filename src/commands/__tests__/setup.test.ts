import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentials } from '../../core/config';
import { findExchange } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { writeEnabledByEnv } from '../mcp';
import { registerSetupCommand } from '../setup';

/** `2oolkit setup` end to end over HTTP, with the browser replaced by a function. Keys are made up. */
const API_KEY = 'made-up-api-key-0123456789';
const SECRET = 'made-up-secret-key-ABCDEFGH';

let tmp: string;
let out: string[];
let err: string[];

const post = (url: URL, pathname: string, body: unknown) =>
  fetch(new URL(pathname, url), { method: 'POST', headers: { Authorization: `Bearer ${url.hash.slice(1)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'setupcmd-'));
  process.env.TOOLKIT_HOME = tmp;
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('2oolkit setup', () => {
  it('opens the page, waits for Done and prints what changed by name', async () => {
    const program = new Command('2oolkit').exitOverride();
    let opened = '';
    registerSetupCommand(program, '1.0.0', async (url) => void (opened = url));
    const running = program.parseAsync(['node', '2oolkit', 'setup', 'okx', '--profile', 'corp', '--timeout', '2']);
    await vi.waitFor(() => expect(opened).not.toBe(''));
    const url = new URL(opened);

    const state = (await (await fetch(new URL('/api/state', url), { headers: { Authorization: `Bearer ${url.hash.slice(1)}` } })).json()) as { preselect: unknown; version: string };
    expect(state).toMatchObject({ version: '1.0.0', preselect: { exchange: 'okx', profile: 'corp' } });
    expect((await post(url, '/api/save', { exchange: 'okx', profile: 'corp', values: { apiKey: API_KEY, secretKey: SECRET } })).status).toBe(200);
    expect((await post(url, '/api/finish', {})).status).toBe(200);
    await running;

    expect(out.join('\n')).toBe(`Changes (secret store: ${path.join(tmp, 'config.json')}):\n  okx:corp — saved apiKey, secretKey`);
    expect(err.join('\n')).toMatch(/The key registration page is open in your browser/);
    // The terminal shows neither a key nor, when the browser opened by itself, the address with its token.
    const printed = [...out, ...err].join('\n');
    for (const hidden of [API_KEY, SECRET, url.hash.slice(1)]) expect(printed).not.toContain(hidden);
    expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'corp').secretKey).toBe(SECRET);
  });

  it('prints the address when no browser opens (the default opener never runs in tests) or with --no-open', async () => {
    for (const extra of [[], ['--no-open']]) {
      err = [];
      out = [];
      const running = buildProgram().exitOverride().parseAsync(['node', '2oolkit', 'setup', ...extra]);
      await vi.waitFor(() => expect(err.join('\n')).toMatch(/http:\/\/127\.0\.0\.1:\d+\/#/));
      const url = new URL(/http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]+/.exec(err.join('\n'))![0]);
      expect(err.join('\n').includes('Could not open a browser')).toBe(extra.length === 0);
      await post(url, '/api/finish', {});
      await running;
      expect(out.join('\n')).toBe('Nothing was changed.');
    }
  });

  it('refuses an unknown exchange, a bad account name and an out-of-range timeout before serving anything', async () => {
    for (const [argv, message] of [
      [['setup', 'nope'], /unknown exchange "nope"/],
      [['setup', 'okx', '--profile', 'Bad Name'], /invalid profile name/],
      [['setup', '--timeout', '0'], /--timeout must be between/],
      [['setup', '--timeout', '31'], /--timeout must be between 1 and 30 minutes/], // a page stays open for 30 minutes at most
      [['setup', '--port', '70000'], /--port must be between/],
    ] as Array<[string[], RegExp]>) {
      err = [];
      await buildProgram().exitOverride().parseAsync(['node', '2oolkit', ...argv]);
      expect(err.join('\n')).toMatch(message);
      expect(process.exitCode).not.toBe(0);
      process.exitCode = 0;
    }
  });
});

describe('write access from the environment', () => {
  it('is on only for an explicit true/1', () => {
    expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: 'true' })).toBe(true);
    expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: ' TRUE ' })).toBe(true);
    expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: '1' })).toBe(true);
    // An extension host that did not fill the setting passes the placeholder through unchanged.
    for (const off of ['false', '0', '', 'yes', '${user_config.allow_write}']) expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: off }), off).toBe(false);
    expect(writeEnabledByEnv({})).toBe(false);
  });
});
