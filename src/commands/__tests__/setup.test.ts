import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { action, setMissingKeysHandler } from '../../core/cli';
import { requireCredentials, resolveCredentials } from '../../core/config';
import { MissingCredentialsError } from '../../core/errors';
import { findExchange } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { writeEnabledByEnv } from '../mcp';
import { atTerminal, keySetupOffer, registerSetupCommand } from '../setup';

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

describe('a command needs keys that are not registered', () => {
  const missing = new MissingCredentialsError('okx (profile corp): missing credentials: apiKey', '2oolkit setup okx --profile corp', 'okx', 'corp', ['apiKey', 'secretKey']);
  afterEach(() => setMissingKeysHandler(undefined));

  it('a person at the terminal is asked; the page opens on that exchange and account, and the command goes on when they are done', async () => {
    const questions: string[] = [];
    let page: { preselect?: unknown } = {};
    setMissingKeysHandler(
      keySetupOffer('1.0.0', {
        interactive: () => true,
        ask: async (q) => (questions.push(q), ''), // Enter
        openBrowser: async (address) => {
          const url = new URL(address);
          page = (await (await fetch(new URL('/api/state', url), { headers: { Authorization: `Bearer ${url.hash.slice(1)}` } })).json()) as { preselect?: unknown };
          await post(url, '/api/save', { exchange: 'okx', profile: 'default', values: { apiKey: API_KEY, secretKey: SECRET, passphrase: 'made-up-passphrase-01' } });
          await post(url, '/api/finish', {});
        },
      }),
    );
    let runs = 0;
    await action(async () => {
      runs++;
      requireCredentials('okx', findExchange('okx')!.credentials); // the default account: nothing is registered for it yet
      return 'balance shown';
    })({}, {});
    expect(runs).toBe(2);
    expect(out).toEqual(['balance shown']);
    expect(questions).toEqual([expect.stringMatching(/No keys are registered for okx yet\. Open the key registration page in your browser now\?/)]);
    expect(page.preselect).toEqual({ exchange: 'okx', profile: 'default' });
    expect(process.exitCode ?? 0).toBe(0);
    // neither a key nor the page's address is printed
    for (const hidden of [API_KEY, SECRET, '127.0.0.1']) expect([...out, ...err].join('\n')).not.toContain(hidden);
  });

  it('nobody is asked when no person is there; "n" opens nothing; a browser that does not open closes the page again', async () => {
    let started = 0;
    const start = (async () => (started++, Promise.reject(new Error('must not be started')))) as never;
    expect(await keySetupOffer('1.0.0', { interactive: () => false, ask: async () => Promise.reject(new Error('must not be asked')), start })(missing)).toBe(false);
    expect(await keySetupOffer('1.0.0', { interactive: () => true, ask: async () => 'n', start })(missing)).toBe(false);
    expect(started).toBe(0);

    const said: string[] = [];
    expect(await keySetupOffer('1.0.0', { interactive: () => true, ask: async () => 'y', say: (l) => void said.push(l), openBrowser: async () => Promise.reject(new Error('spawn xdg-open ENOENT')) })(missing)).toBe(false);
    expect(said.join(' ')).toMatch(/Could not open a browser \(spawn xdg-open ENOENT\)/);
  });

  it('a person is at the terminal only with a real terminal on both ends, and never in a script, an AI tool’s child process, CI or a test', () => {
    const tty = { isTTY: true };
    expect(atTerminal({}, tty, tty)).toBe(true);
    expect(atTerminal({}, {}, tty)).toBe(false); // input is a pipe
    expect(atTerminal({}, tty, {})).toBe(false);
    for (const name of ['CI', 'VITEST', 'TOOLKIT_NO_FILE_INPUT']) expect(atTerminal({ [name]: '1' }, tty, tty), name).toBe(false);
    expect(atTerminal({ TOOLKIT_NO_BROWSER: '1' }, tty, tty)).toBe(false);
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
