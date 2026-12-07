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
import { startSetupSession } from '../../setup/session';
import { writeEnabledByEnv } from '../mcp';
import { PassThrough } from 'stream';
import { askLine, atTerminal, keySetupOffer, registerSetupCommand } from '../setup';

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
    expect(questions).toEqual([expect.stringMatching(/^okx needs keys that are not registered yet \(apiKey, secretKey, passphrase\)\. Open the key registration page in your browser now\?/)]);
    expect(err.join(' ')).toMatch(/Press Done there when the keys are in — this command then goes on/);
    expect(page.preselect).toEqual({ exchange: 'okx', profile: 'default' });
    expect(process.exitCode ?? 0).toBe(0);
    // neither a key nor the page's address is printed
    for (const hidden of [API_KEY, SECRET, '127.0.0.1']) expect([...out, ...err].join('\n')).not.toContain(hidden);
  });

  it('nobody is asked when no person is there; "n" opens nothing; a browser that does not open closes the page again', async () => {
    let started = 0;
    const start = (async () => (started++, Promise.reject(new Error('must not be started')))) as never;
    const goesOn = { continues: true };
    expect(await keySetupOffer('1.0.0', { interactive: () => false, ask: async () => Promise.reject(new Error('must not be asked')), start })(missing, goesOn)).toBe('declined');
    expect(await keySetupOffer('1.0.0', { interactive: () => true, ask: async () => 'n', start })(missing, goesOn)).toBe('declined');
    // no answer at all (the input ended, or nobody answered in time) is not a yes — only an empty line (Enter) is
    expect(await keySetupOffer('1.0.0', { interactive: () => true, ask: async () => undefined, start })(missing, goesOn)).toBe('declined');
    expect(started).toBe(0);

    const said: string[] = [];
    expect(await keySetupOffer('1.0.0', { interactive: () => true, ask: async () => 'y', say: (l) => void said.push(l), openBrowser: async () => Promise.reject(new Error('spawn xdg-open ENOENT')) })(missing, goesOn)).toBe('declined');
    expect(said.join(' ')).toMatch(/Could not open a browser \(spawn xdg-open ENOENT\)\. On a machine without a screen.*2oolkit config set okx <key>.*2oolkit setup okx --no-open/);
  });

  it('only Done on the page counts: a page cancelled with Ctrl-C, or left alone until it closed, does not let the command go on — keys saved or not', async () => {
    // cancelled: the keys are saved on the page, then the person presses Ctrl-C in the terminal
    const said: string[] = [];
    const cancelled = keySetupOffer('1.0.0', {
      interactive: () => true,
      ask: async () => 'y',
      say: (l) => void said.push(l),
      openBrowser: async (address) => {
        const url = new URL(address);
        await post(url, '/api/save', { exchange: 'okx', profile: 'default', values: { apiKey: API_KEY, secretKey: SECRET, passphrase: 'made-up-passphrase-01' } });
        setTimeout(() => process.emit('SIGINT'), 20);
      },
    });
    setMissingKeysHandler(cancelled);
    let runs = 0;
    let sent = 0;
    const order = action(async () => {
      runs++;
      requireCredentials('okx', findExchange('okx')!.credentials);
      sent++;
      return 'order sent';
    });
    await order({ yes: true }, {});
    expect([runs, sent]).toEqual([1, 0]);
    expect(out).toEqual([]);
    expect(said.join(' ')).toMatch(/then run this command again — a request that changes something is not sent on its own/);
    expect(said.join(' ')).toMatch(/The key registration page was closed before Done\. The command was not run\./);
    expect(process.exitCode).toBe(1);
    expect(process.listenerCount('SIGINT')).toBe(0); // the listener of the offer is gone again

    // the same for a command that only reads: cancelled is cancelled
    process.exitCode = 0;
    fs.rmSync(path.join(tmp, 'config.json'), { force: true });
    runs = 0;
    await order({}, {});
    expect([runs, sent]).toEqual([1, 0]);
    expect(process.exitCode).toBe(1);

    // left alone: the page closes by itself after its idle time
    process.exitCode = 0;
    said.length = 0;
    const abandoned = keySetupOffer('1.0.0', {
      interactive: () => true,
      ask: async () => 'y',
      say: (l) => void said.push(l),
      start: (options) => startSetupSession({ ...options, idleMs: 60 }),
      openBrowser: async () => undefined,
    });
    expect(await abandoned(missing, { continues: true })).toBe('stopped');
    expect(said.join(' ')).toMatch(/closed after a while without activity\. The command was not run/);
  });

  it('the question itself: one plain line in, no cursor control out; input that ends or an answer that never comes is no answer', async () => {
    const terminal = () => {
      const input = new PassThrough();
      const output = new PassThrough();
      let shown = '';
      output.on('data', (d: Buffer) => (shown += d.toString()));
      return { input, output, shown: () => shown };
    };
    const typed = terminal();
    const answer = askLine('Open the page? [Y/n] ', typed.input, typed.output, 5_000);
    typed.input.write('y\n');
    expect(await answer).toBe('y');
    expect(typed.shown()).toBe('Open the page? [Y/n] '); // nothing but the question: no escape sequence for the guard to print as text

    const enter = terminal();
    const empty = askLine('? ', enter.input, enter.output, 5_000);
    enter.input.write('\n');
    expect(await empty).toBe('');

    const ended = terminal(); // Ctrl-D
    const none = askLine('? ', ended.input, ended.output, 5_000);
    ended.input.end();
    expect(await none).toBeUndefined();

    const silent = terminal(); // a terminal nobody watches
    const started = Date.now();
    expect(await askLine('? ', silent.input, silent.output, 50)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('a person is at the terminal only with a real terminal on both ends, and never in a script, an AI tool’s child process, CI or a test', () => {
    const tty = { isTTY: true };
    expect(atTerminal({}, tty, tty)).toBe(true);
    expect(atTerminal({}, {}, tty)).toBe(false); // input is a pipe
    expect(atTerminal({}, tty, {})).toBe(false);
    for (const name of ['CI', 'VITEST', 'TOOLKIT_NO_FILE_INPUT']) expect(atTerminal({ [name]: '1' }, tty, tty), name).toBe(false);
    // any value turns the browser off, as it does where the browser is opened
    for (const value of ['1', 'true', 'yes']) expect(atTerminal({ TOOLKIT_NO_BROWSER: value }, tty, tty), value).toBe(false);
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
