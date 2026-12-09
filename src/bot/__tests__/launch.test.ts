import { spawn } from 'child_process';
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { parseCatalog, strategyWithoutCatalog } from '../catalog';
import { baseEnvironment, botStatus, buildLaunch, formatSettingsFile, freePort, networkAddresses, portsOfOtherBots, reachableFromNetwork, readLog, readRun, redact, settingsFile, showableLog, startBot, stopBot } from '../launch';
import { botDir } from '../paths';
import { requireStrategy } from '../plan';
import type { InstalledRuntime } from '../runtime';
import { saveBot, type BotDefinition } from '../store';
import { addOkxProfile, installFakeRuntime, KEYS, tempHome, testCatalog } from './fixture';

/** A line as the bot printed it: without the time the log writer put in front. */
const untimed = (lines: string[]) => lines.map((line) => line.replace(/^\d\d:\d\d:\d\d /, ''));
const catalog = parseCatalog(testCatalog(), 'test catalog');
const strategy = (id: string) => requireStrategy(catalog, id);
const definition = (over: Partial<BotDefinition> = {}): BotDefinition => ({
  name: 'grid1',
  strategy: 'DEMO_GRID',
  accounts: { okx: { exchange: 'okx', profile: 'main' } },
  settings: { COIN: 'BTC', TRADING_MARGIN: '100' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const ALL_SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];

let home: string;
let started: string[];
beforeEach(() => {
  home = tempHome('bot-launch-');
  started = [];
  addOkxProfile('main', KEYS.main);
  addOkxProfile('sub1', KEYS.sub1);
});
afterEach(async () => {
  for (const name of started) await stopBot(name, { graceMs: 200 });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

describe('bot launch: what the process is given', () => {
  it('maps each account’s profile to the variables the strategy reads, on top of a minimal environment', () => {
    const { env, sensitive } = buildLaunch(definition(), strategy('DEMO_GRID'), EXCHANGES, { port: 4321, base: { PATH: '/bin' } });
    expect(env).toEqual({
      PATH: '/bin',
      OKX_API_KEY: KEYS.main.apiKey,
      OKX_SECRET_KEY: KEYS.main.secretKey,
      OKX_PASSPHRASE: KEYS.main.passphrase,
      OKX_ENV: 'live',
      TRADING_TYPE: 'DEMO_GRID',
      AUTO_UPDATE: 'false',
      PORT: '4321',
    });
    expect(sensitive.sort()).toEqual(Object.values(KEYS.main).sort());
  });

  it('two accounts of one exchange go to their own variables', () => {
    const def = definition({ strategy: 'DEMO_HEDGE', accounts: { 'okx-a': { exchange: 'okx', profile: 'main' }, 'okx-b': { exchange: 'okx', profile: 'sub1' } } });
    const { env } = buildLaunch(def, strategy('DEMO_HEDGE'), EXCHANGES, { port: 1, base: {} });
    expect(env).toMatchObject({ OKX_API_KEY_A: KEYS.main.apiKey, OKX_SECRET_KEY_A: KEYS.main.secretKey, OKX_API_KEY_B: KEYS.sub1.apiKey, OKX_PASSPHRASE_B: KEYS.sub1.passphrase, OKX_ENV: 'live' });
    expect(env.OKX_API_KEY).toBeUndefined();
  });

  it('refuses two accounts that need different values for a variable the strategy reads once', () => {
    setConfigValue('okx', 'env', 'demo', { profile: 'sub1' });
    const def = definition({ strategy: 'DEMO_HEDGE', accounts: { 'okx-a': { exchange: 'okx', profile: 'main' }, 'okx-b': { exchange: 'okx', profile: 'sub1' } } });
    expect(() => buildLaunch(def, strategy('DEMO_HEDGE'), EXCHANGES, { port: 1, base: {} })).toThrow(/accounts okx-a and okx-b need different values for OKX_ENV/);
  });

  it('refuses an account that is not chosen, no longer exists, or lacks a key', () => {
    expect(() => buildLaunch(definition({ accounts: {} }), strategy('DEMO_GRID'), EXCHANGES, { port: 1, base: {} })).toThrow(/no account is chosen for okx/);
    expect(() => buildLaunch(definition({ accounts: { okx: { exchange: 'okx', profile: 'gone' } } }), strategy('DEMO_GRID'), EXCHANGES, { port: 1, base: {} })).toThrow(/okx has no profile "gone"/);
    setConfigValue('okx', 'apiKey', 'made-up-okx-key-half-0009', { profile: 'half', secret: true });
    expect(() => buildLaunch(definition({ accounts: { okx: { exchange: 'okx', profile: 'half' } } }), strategy('DEMO_GRID'), EXCHANGES, { port: 1, base: {} })).toThrow(/okx:half is missing secretKey, passphrase/);
  });

  it('inherits only what a program needs to run, not what happens to be exported in this shell', () => {
    const base = baseEnvironment({ PATH: '/bin', HOME: '/home/u', OKX_SECRET_KEY: 'from-the-shell', AWS_SECRET_ACCESS_KEY: 'x', TOOLKIT_HOME: '/t', NODE_OPTIONS: '--inspect', HTTPS_PROXY: 'http://proxy:1' });
    expect(base).toEqual(process.platform === 'win32' ? { PATH: '/bin', HTTPS_PROXY: 'http://proxy:1' } : { PATH: '/bin', HOME: '/home/u', HTTPS_PROXY: 'http://proxy:1' });
  });

  it('writes settings as a file a dotenv parser reads back, sorted, without a key', () => {
    const text = formatSettingsFile({ TRADING_MARGIN: '100', COIN: 'BTC', LIST: '0.5, 1, 2', NOTE: "it's fine", TAG: 'a#b', PCT: '0.5,1,2' });
    expect(text.split('\n')).toEqual([
      '# Written by 2oolkit. Change settings with `2oolkit bot set <name>`; keys are not stored in this file.',
      'COIN=BTC',
      "LIST='0.5, 1, 2'",
      'NOTE="it\'s fine"',
      'PCT=0.5,1,2',
      "TAG='a#b'",
      'TRADING_MARGIN=100',
      '',
    ]);
  });

  it('masks every sensitive value of 8 characters or more, longest first', () => {
    expect(redact('key=abcdefgh-long and abcdefgh', ['abcdefgh', 'abcdefgh-long', 'short'])).toBe('key=[redacted] and [redacted]');
    expect(redact('pin 1234 short', ['1234', 'short'])).toBe('pin 1234 short');
  });

  it('masks a value also in the forms a careless program prints it in: in a URL, in JSON, as base64 or hex', () => {
    const secret = 'made-up/secret+value "quoted" 0001'; // made up; has characters every encoding changes
    const bytes = Buffer.from(secret, 'utf8');
    const forms = [secret, encodeURIComponent(secret), JSON.stringify(secret), bytes.toString('base64'), bytes.toString('base64url'), bytes.toString('hex')];
    for (const form of forms) expect(redact(`sent ${form} to the server`, [secret]), form).not.toMatch(/made-up|bWFkZS11cC|6d6164652d7570|quoted/);
    // a hex private key is masked with and without its 0x (made-up digits)
    const hexKey = `0x${'1a2b3c4d'.repeat(8)}`;
    expect(redact(`key ${hexKey.slice(2)} / ${hexKey}`, [hexKey])).toBe('key [redacted] / [redacted]');
    expect(redact(`key 0x${'5e6f7a8b'.repeat(8)}`, ['5e6f7a8b'.repeat(8)])).toBe('key [redacted]');
    // in capitals, and as Node prints a Buffer of the key's bytes
    expect(redact(`key ${hexKey.slice(2).toUpperCase()}`, [hexKey])).toBe('key [redacted]');
    expect(redact(`key ${require('util').inspect(Buffer.from(hexKey.slice(2), 'hex'))}`, [hexKey])).toBe('key <Buffer [redacted]>');
    expect(redact(`key ${require('util').inspect(Buffer.from(secret, 'utf8'))}`, [secret])).not.toMatch(/6d 61 64 65/);
    // longer than the 50 bytes Node prints of a Buffer (made-up, 68 characters)
    const long = `made-up-${'secret-value-'.repeat(4)}000000000000`;
    expect(redact(`key ${require('util').inspect(Buffer.from(long, 'utf8'))}`, [long])).not.toMatch(/6d 61 64 65/);
  });

  it('without a catalog: each named account is given under the variables the program reads, two of one exchange as _A and _B', () => {
    // made-up keys of two made-up GRVT accounts (hex built from repeated bytes) and one Bithumb account
    for (const [profile, byte] of [['one', '6a'], ['two', '7b']] as const) {
      setConfigValue('grvt', 'apiKey', `made-up-grvt-key-${profile}-0001`, { profile, secret: true });
      setConfigValue('grvt', 'apiSecret', `0x${byte.repeat(32)}`, { profile, secret: true });
      setConfigValue('grvt', 'subAccountId', profile === 'one' ? '1111111111' : '2222222222', { profile });
    }
    setConfigValue('bithumb', 'accessKey', 'made-up-bithumb-access-0002', { profile: 'krw', secret: true });
    setConfigValue('bithumb', 'secretKey', 'made-up-bithumb-secret-0003', { profile: 'krw', secret: true });
    const def = definition({ strategy: 'DEMO_PAIR', accounts: { 'grvt-a': { exchange: 'grvt', profile: 'one' }, 'grvt-b': { exchange: 'grvt', profile: 'two' }, bithumb: { exchange: 'bithumb', profile: 'krw' } } });
    const { env, sensitive } = buildLaunch(def, strategyWithoutCatalog('DEMO_PAIR', Object.keys(def.accounts)), EXCHANGES, { port: 5, base: {} });
    expect(env).toEqual({
      GRVT_API_KEY_A: 'made-up-grvt-key-one-0001',
      GRVT_SECRET_KEY_A: `0x${'6a'.repeat(32)}`,
      GRVT_SUB_ACCOUNT_ID_A: '1111111111',
      GRVT_API_KEY_B: 'made-up-grvt-key-two-0001',
      GRVT_SECRET_KEY_B: `0x${'7b'.repeat(32)}`,
      GRVT_SUB_ACCOUNT_ID_B: '2222222222',
      GRVT_ENV: 'prod', // one for both accounts
      BITHUMB_CONNECT_KEY: 'made-up-bithumb-access-0002', // the program's name for the access key
      BITHUMB_SECRET_KEY: 'made-up-bithumb-secret-0003',
      TRADING_TYPE: 'DEMO_PAIR',
      AUTO_UPDATE: 'false',
      PORT: '5',
    });
    expect(sensitive).toHaveLength(6);
    // an account that has since been set for a test environment the program is not told about is not handed over
    setConfigValue('grvt', 'env', 'testnet', { profile: 'two' });
    expect(() => buildLaunch(def, strategyWithoutCatalog('DEMO_PAIR', Object.keys(def.accounts)), EXCHANGES, { port: 5, base: {} })).toThrow(/different values for GRVT_ENV/);
  });

  it('tells the program an account’s environment in the form it reads, and refuses a form that cannot be read', () => {
    // made-up Bybit keys; a switch this program reads as "yes" in any of its forms
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-0004', { profile: 't', secret: true });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-0005', { profile: 't', secret: true });
    const def = definition({ strategy: 'DEMO_ONE', accounts: { bybit: { exchange: 'bybit', profile: 't' } } });
    const launch = () => buildLaunch(def, strategyWithoutCatalog('DEMO_ONE', ['bybit']), EXCHANGES, { port: 5, base: {} }).env.BYBIT_TESTNET;
    for (const [given, delivered] of [['1', 'true'], ['yes', 'true'], ['True', 'true'], [' on ', 'true'], ['0', 'false'], ['off', 'false']]) {
      setConfigValue('bybit', 'testnet', given, { profile: 't' });
      expect(launch(), given).toBe(delivered); // a program that compares with "true" reads all of them right
    }
    setConfigValue('bybit', 'testnet', 'maybe', { profile: 't' });
    expect(launch).toThrow(/bybit:t\.testnet must be true or false/);
    // a named environment as the exchange module names it
    for (const profile of ['one', 'two']) {
      setConfigValue('grvt', 'apiKey', `made-up-grvt-key-${profile}-0001`, { profile, secret: true });
      setConfigValue('grvt', 'apiSecret', `0x${'6a'.repeat(32)}`, { profile, secret: true });
      setConfigValue('grvt', 'subAccountId', '1111111111', { profile });
      setConfigValue('grvt', 'env', profile === 'one' ? 'Testnet' : 'test', { profile });
    }
    const pair = definition({ strategy: 'DEMO_PAIR', accounts: { 'grvt-a': { exchange: 'grvt', profile: 'one' }, 'grvt-b': { exchange: 'grvt', profile: 'two' } } });
    expect(buildLaunch(pair, strategyWithoutCatalog('DEMO_PAIR', ['grvt-a', 'grvt-b']), EXCHANGES, { port: 5, base: {} }).env.GRVT_ENV).toBe('testnet');
  });

  it('a secret is delivered only where the catalog may put it', () => {
    const base = strategy('DEMO_GRID');
    const moved = { ...base, accounts: [{ ...base.accounts[0], env: { ...base.accounts[0].env, secretKey: 'OKX_DISPLAY_NAME' } }] };
    expect(() => buildLaunch(definition(), moved, EXCHANGES, { port: 1, base: {} })).toThrow(/okx\.secretKey is a secret/);
    const elsewhere = { ...base, accounts: [{ ...base.accounts[0], env: { ...base.accounts[0].env, secretKey: 'ALIAS' } }] };
    expect(() => buildLaunch(definition(), elsewhere, EXCHANGES, { port: 1, base: {} })).toThrow(/only be delivered in a variable named OKX_/);
    // the secret in the variable of the key's name, which a program prints and sends as such
    const swapped = { ...base, accounts: [{ ...base.accounts[0], env: { apiKey: 'OKX_SECRET_KEY', secretKey: 'OKX_API_KEY', passphrase: 'OKX_PASSPHRASE' } }] };
    expect(() => buildLaunch(definition(), swapped, EXCHANGES, { port: 1, base: {} })).toThrow(/may not be delivered in OKX_API_KEY, the variable of okx\.apiKey/);
  });
});

describe('bot launch: a real process (stand-in runtime)', () => {
  let runtime: InstalledRuntime;
  beforeEach(async () => {
    runtime = await installFakeRuntime();
  });
  const work = (name: string, file: string) => path.join(botDir(name), 'work', file);
  /** Start, and wait until the stand-in has come up far enough to record what it was given. */
  const start = async (def: BotDefinition, settleMs = 300) => {
    saveBot(def);
    if (!started.includes(def.name)) started.push(def.name);
    fs.rmSync(work(def.name, 'seen-env.json'), { force: true });
    const r = await startBot(def, { runtime, strategy: strategy(def.strategy), modules: EXCHANGES, settleMs });
    await vi.waitFor(() => expect(fs.existsSync(work(def.name, 'seen-env.json'))).toBe(true), { timeout: 5_000 });
    return r;
  };
  const seenEnv = (name: string) => JSON.parse(fs.readFileSync(work(name, 'seen-env.json'), 'utf8')) as Record<string, string>;
  /** The process is gone. (While it is this test's own child it lingers as a zombie until Node reaps it.) */
  const ended = (pid: number) => vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });

  it('starts detached in its own folder with the keys in its environment only, and reports it running', async () => {
    expect(botStatus('grid1')).toEqual({ state: 'new' });
    const r = await start(definition());
    expect(r).toMatchObject({ started: true, version: '9.9.9', pid: expect.any(Number), port: expect.any(Number) });
    expect(botStatus('grid1')).toMatchObject({ state: 'running', pid: r.pid, port: r.port, version: '9.9.9' });

    // what the runtime saw
    const env = seenEnv('grid1');
    expect(env).toMatchObject({ TRADING_TYPE: 'DEMO_GRID', AUTO_UPDATE: 'false', PORT: String(r.port), OKX_API_KEY: KEYS.main.apiKey, OKX_SECRET_KEY: KEYS.main.secretKey, OKX_PASSPHRASE: KEYS.main.passphrase });
    expect(Object.keys(env).filter((k) => /^(TOOLKIT|VITEST|NODE_OPTIONS)/.test(k))).toEqual([]);
    expect(fs.readFileSync(settingsFile('grid1'), 'utf8')).toContain('COIN=BTC\nTRADING_MARGIN=100\n');

    // what is on disk about the bot, outside the runtime's own record of its environment: no key anywhere
    const files = ['bot.json', 'run.json', 'work/setting.env'].map((f) => fs.readFileSync(path.join(botDir('grid1'), f), 'utf8')).join('\n');
    for (const secret of ALL_SECRETS) expect(files).not.toContain(secret);
    expect(readRun('grid1')).toMatchObject({ pid: r.pid, accounts: { okx: { exchange: 'okx', profile: 'main' } }, executable: work('grid1', runtime.asset) });
    if (process.platform !== 'win32') expect(fs.statSync(botDir('grid1')).mode & 0o077).toBe(0);
  });

  it('shows the log with the account’s keys masked, even when the program printed them', async () => {
    await start(definition());
    // the stand-in really printed the secret into its own log file
    await vi.waitFor(() => expect(fs.readFileSync(readRun('grid1')!.log, 'utf8')).toContain(`debug OKX_SECRET_KEY=${KEYS.main.secretKey}`), { timeout: 5_000 });
    const log = showableLog(definition(), EXCHANGES, 50);
    expect(log.withheld).toBeUndefined();
    // a file of the day; each line with the time it was printed, the start named first
    expect(path.basename(log.file!)).toMatch(/^\d{4}-\d{2}-\d{2}\.log$/);
    expect(log.lines.every((line) => /^\d\d:\d\d:\d\d /.test(line))).toBe(true);
    expect(untimed(log.lines)[0]).toBe(`---- 2oolkit: bot grid1 started (bot program ${runtime.version}) ----`);
    expect(untimed(log.lines)[1]).toMatch(/^started DEMO_GRID on port \d+ auto-update false$/);
    expect(untimed(log.lines)).toContain('setting COIN=BTC');
    expect(untimed(log.lines)).toContain('debug OKX_SECRET_KEY=[redacted]');
    for (const secret of ALL_SECRETS) expect(log.lines.join('\n')).not.toContain(secret);
    expect(readLog('grid1', 1, []).lines).toHaveLength(1);
  });

  it('stops the process and remembers that it was stopped', async () => {
    const r = await start(definition());
    expect(await stopBot('grid1')).toEqual({ was: 'running', stopped: true });
    // a stop returns once the writer has ended the output (and let go of the file): read at once, the end is there
    expect(readRun('grid1')!.logWriter).toBe(true);
    expect(untimed(readLog('grid1', 5, []).lines).slice(-1)).toEqual(['---- 2oolkit: the output of the bot ended ----']);
    await ended(r.pid!);
    expect(botStatus('grid1')).toMatchObject({ state: 'stopped', stoppedAt: expect.any(String) });
    expect(await stopBot('grid1')).toEqual({ was: 'stopped', stopped: false });
  });

  it('ends a process that ignores the polite signal', async () => {
    const r = await start(definition({ settings: { COIN: 'BTC', IGNORE_TERM: 'true' } }));
    await vi.waitFor(() => expect(fs.readFileSync(readRun('grid1')!.log, 'utf8')).toContain('setting IGNORE_TERM=true'));
    expect(await stopBot('grid1', { graceMs: 300 })).toEqual({ was: 'running', stopped: true });
    // it got the polite signal first (Windows has none: there a stop ends the process tree at once)
    if (process.platform !== 'win32') expect(fs.readFileSync(readRun('grid1')!.log, 'utf8')).toContain('still here');
    await ended(r.pid!);
  });

  it('reports a bot that ends right after starting, with how it ended', async () => {
    const def = definition({ settings: { COIN: 'BTC', EXIT_CODE: '3' } });
    saveBot(def);
    const r = await startBot(def, { runtime, strategy: strategy(def.strategy), modules: EXCHANGES, settleMs: 5_000 });
    expect(r).toMatchObject({ started: false, exit: { code: 3, signal: null } });
    expect(botStatus('grid1').state).toBe('exited');
    // what it printed last is in the file when the start reports it, and so is the end of its output — after it. (Its
    // place among the lines before is not held to: on Windows the stand-in is a wrapper that passes the program's
    // output and its errors on through two copies, which may arrive in either order.)
    const lines = untimed(readLog('grid1', 20, []).lines);
    expect(lines).toContain('rejected setting');
    expect(lines[lines.length - 1]).toBe('---- 2oolkit: the output of the bot ended ----');
  });

  it('refuses a second start, and runs two bots side by side on their own ports and folders', async () => {
    const a = await start(definition());
    await expect(startBot(definition(), { runtime, strategy: strategy('DEMO_GRID'), modules: EXCHANGES })).rejects.toThrow(/already running/);
    const b = await start(definition({ name: 'grid2', accounts: { okx: { exchange: 'okx', profile: 'sub1' } }, settings: { COIN: 'ETH' } }));
    expect(b.port).not.toBe(a.port);
    expect(seenEnv('grid2').OKX_API_KEY).toBe(KEYS.sub1.apiKey);
    expect(seenEnv('grid1').OKX_API_KEY).toBe(KEYS.main.apiKey);
    expect(botStatus('grid1').state).toBe('running');
    expect(botStatus('grid2').state).toBe('running');
  });

  it('no two bots get the same port, also when the first one’s program has not opened its port yet', async () => {
    // The bot program opens its port seconds after it starts, so the port of the first bot still looks free to the
    // system when the second one asks. Here the system "offers" the first bot's port again, as it then would.
    const a = await start(definition());
    const offers = [a.port!, a.port!, a.port! + 1];
    saveBot(definition({ name: 'grid2' }));
    started.push('grid2');
    const b = await startBot(definition({ name: 'grid2' }), { runtime, strategy: strategy('DEMO_GRID'), modules: EXCHANGES, settleMs: 300, askPort: async () => offers.shift()! });
    expect(b.port).toBe(a.port! + 1);
    expect(offers).toEqual([]);
    expect(portsOfOtherBots('grid3')).toEqual(new Set([a.port!, b.port!]));
    // a bot that was stopped has given its port back
    await stopBot('grid1');
    expect(portsOfOtherBots('grid3')).toEqual(new Set([b.port!]));
    expect(await freePort(new Set([b.port!]), async () => a.port!)).toBe(a.port!);
    await expect(freePort(new Set([7001]), async () => 7001)).rejects.toThrow(/no free port was found/);
  });

  it('four bots started at the same moment: four processes, four ports, four folders', async () => {
    const names = ['p1', 'p2', 'p3', 'p4'];
    for (const name of names) {
      saveBot(definition({ name }));
      started.push(name);
    }
    // a system that hands the same port out twice in a row, as it may while none of them is open yet
    let asked = 0;
    const askPort = async () => 41_000 + Math.floor(asked++ / 2);
    const results = await Promise.all(names.map((name) => startBot(definition({ name }), { runtime, strategy: strategy('DEMO_GRID'), modules: EXCHANGES, settleMs: 300, askPort })));
    expect(results.every((r) => r.started)).toBe(true);
    expect(new Set(results.map((r) => r.port)).size).toBe(4);
    expect(new Set(results.map((r) => r.pid)).size).toBe(4);
    for (const name of names) expect(botStatus(name).state).toBe('running');
    expect(fs.existsSync(path.join(path.dirname(botDir('p1')), '..', 'ports.lock'))).toBe(false);
  });

  it('ignores a start record that does not describe a process of this bot', async () => {
    await start(definition());
    await stopBot('grid1');
    const run = readRun('grid1')!;
    const file = path.join(botDir('grid1'), 'run.json');
    const { stoppedAt: _dropped, ...live } = run;
    for (const forged of [{ ...live, pid: 1 }, { ...live, pid: -1 }, { ...live, pid: 1.5 }, { ...live, executable: '/bin/sh' }, { ...live, executable: path.join(home, 'elsewhere', run.executable.split(path.sep).pop()!) }]) {
      fs.writeFileSync(file, JSON.stringify(forged));
      expect(readRun('grid1')).toBeUndefined();
      expect(botStatus('grid1')).toEqual({ state: 'new' });
      expect(await stopBot('grid1')).toEqual({ was: 'new', stopped: false }); // nothing is signalled
    }
  });

  it('removes terminal control sequences from what a bot printed', async () => {
    await start(definition());
    fs.appendFileSync(readRun('grid1')!.log, 'plain \u001b[31mred\u001b[0m \u001b]0;title\u0007 bell\u0007 tab\there\n');
    expect(readLog('grid1', 1, []).lines).toEqual(['plain red ]0;title bell tab\there']);
  });

  it('does not mistake another process with a recycled pid for the bot', async () => {
    await start(definition());
    await stopBot('grid1');
    const run = readRun('grid1')!;
    const { stoppedAt: _dropped, ...rest } = run;
    fs.writeFileSync(path.join(botDir('grid1'), 'run.json'), JSON.stringify({ ...rest, pid: process.pid })); // this test process: alive, but not the bot
    expect(botStatus('grid1').state).toBe('exited');
  });

  it('two starts of one bot at the same moment: one process, and the other start is refused', async () => {
    saveBot(definition());
    started.push('grid1');
    const opts = { runtime, strategy: strategy('DEMO_GRID'), modules: EXCHANGES, settleMs: 300 };
    const results = await Promise.allSettled([startBot(definition(), opts), startBot(definition(), opts), startBot(definition(), opts)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(2);
    for (const r of refused) expect(String(r.reason.message)).toMatch(/being started by another command|already running/);
    const pid = (ok[0] as PromiseFulfilledResult<{ pid?: number }>).value.pid!;
    expect(readRun('grid1')!.pid).toBe(pid); // the record describes the only process there is
    expect(fs.existsSync(path.join(botDir('grid1'), 'start.lock'))).toBe(false);
    // a lock left behind by a command that died does not block the next start
    await stopBot('grid1');
    fs.writeFileSync(path.join(botDir('grid1'), 'start.lock'), '999999999\n');
    expect((await startBot(definition(), opts)).started).toBe(true);
  });

  it('shows no line at all when a key the bot ran with can no longer be masked', async () => {
    await start(definition());
    await vi.waitFor(() => expect(fs.readFileSync(readRun('grid1')!.log, 'utf8')).toContain(KEYS.main.secretKey), { timeout: 5_000 });
    // the run record holds fingerprints, never a key
    const record = fs.readFileSync(path.join(botDir('grid1'), 'run.json'), 'utf8');
    for (const secret of ALL_SECRETS) expect(record).not.toContain(secret);
    expect(Object.keys(readRun('grid1')!.keyChecks!.sums).sort()).toEqual(['okx:main.apiKey', 'okx:main.passphrase', 'okx:main.secretKey']);

    // the key is replaced while the bot runs: the log still holds the earlier one, which nothing can mask now
    setConfigValue('okx', 'secretKey', 'made-up-okx-secret-main-ROTATED', { profile: 'main', secret: true });
    const rotated = showableLog(definition(), EXCHANGES, 50);
    expect(rotated.lines).toEqual([]);
    expect(rotated.withheld).toMatch(/okx:main has different keys now/);

    // the bot is moved to another account: the keys of the one it ran with still have to be masked
    setConfigValue('okx', 'secretKey', KEYS.main.secretKey, { profile: 'main', secret: true });
    const moved = showableLog(definition({ accounts: { okx: { exchange: 'okx', profile: 'sub1' } } }), EXCHANGES, 50);
    expect(moved.withheld).toBeUndefined();
    expect(moved.lines.join('\n')).toContain('debug OKX_SECRET_KEY=[redacted]');
    for (const secret of ALL_SECRETS) expect(moved.lines.join('\n')).not.toContain(secret);

    // an account that no longer resolves: nothing is shown rather than unmasked lines
    const gone = showableLog(definition({ accounts: { okx: { exchange: 'okx', profile: 'gone' } } }), EXCHANGES, 50);
    expect(gone.lines).toEqual([]);
    expect(gone.withheld).toMatch(/keys of okx:gone.*cannot be read/);
  });

  it('reads only a log of the bot’s own log folder', async () => {
    await start(definition());
    await stopBot('grid1');
    const run = readRun('grid1')!;
    const file = path.join(botDir('grid1'), 'run.json');
    const outside = path.join(home, 'not-a-log.txt');
    fs.writeFileSync(outside, 'a file of the user that is not a bot log\n');
    for (const log of [outside, path.join(botDir('grid1'), 'logs', '..', '..', 'x.log'), path.join(botDir('grid1'), 'bot.json'), 42]) {
      fs.writeFileSync(file, JSON.stringify({ ...run, log }));
      expect(readRun('grid1'), String(log)).toBeUndefined();
    }
    // without a usable record the newest file of the log folder is shown — never the one the record named
    expect(readLog('grid1', 50, []).lines.join('\n')).not.toContain('not a bot log');
    expect(untimed(readLog('grid1', 50, []).lines)[1]).toMatch(/^started DEMO_GRID/);
  });

  it.skipIf(process.platform === 'win32')('a process that merely has the bot’s path among its arguments is not the bot', async () => {
    await start(definition());
    await stopBot('grid1');
    const run = readRun('grid1')!;
    const { stoppedAt: _dropped, ...rest } = run;
    const idle = 'setTimeout(() => {}, 60000)';
    // 1. the path in the middle of another program's arguments, started in the bot's own folder
    // 2. the path as the last argument (as a script would be), but started somewhere else
    const others = [spawn(process.execPath, ['-e', idle, run.executable, 'more'], { cwd: path.dirname(run.executable), stdio: 'ignore' }), spawn(process.execPath, ['-e', idle, run.executable], { cwd: home, stdio: 'ignore' })];
    try {
      for (const other of others) {
        fs.writeFileSync(path.join(botDir('grid1'), 'run.json'), JSON.stringify({ ...rest, pid: other.pid }));
        expect(botStatus('grid1').state).toBe('exited');
        expect(await stopBot('grid1')).toMatchObject({ stopped: false }); // and it is not signalled
        expect(() => process.kill(other.pid!, 0)).not.toThrow();
      }
    } finally {
      for (const other of others) other.kill('SIGKILL');
    }
  });

  it('a start uses the keys the profile holds now', async () => {
    await start(definition());
    await stopBot('grid1');
    setConfigValue('okx', 'secretKey', 'made-up-okx-secret-main-ROTATED', { profile: 'main', secret: true });
    await start(definition());
    expect(seenEnv('grid1').OKX_SECRET_KEY).toBe('made-up-okx-secret-main-ROTATED');
  });
});

describe('bot launch: where a bot’s port answers', () => {
  const listen = (host: string) =>
    new Promise<net.Server>((resolve) => {
      const server = net.createServer((socket) => socket.destroy());
      server.listen(0, host, () => resolve(server));
    });
  const portOf = (server: net.Server) => (server.address() as net.AddressInfo).port;
  const close = (server: net.Server) => new Promise<void>((resolve) => server.close(() => resolve()));

  it('reports the addresses on which the port accepts a connection, and none for a port that is closed', async () => {
    const server = await listen('127.0.0.1');
    try {
      // the address list is given here, so the mechanism is tested on any machine
      expect(await reachableFromNetwork(portOf(server), ['127.0.0.1'])).toEqual(['127.0.0.1']);
      expect(await reachableFromNetwork(portOf(server), [])).toEqual([]);
    } finally {
      await close(server);
    }
    const closed = await listen('127.0.0.1');
    const port = portOf(closed);
    await close(closed);
    expect(await reachableFromNetwork(port, ['127.0.0.1'], 500)).toEqual([]);
  });

  it.skipIf(networkAddresses().length === 0)('a port opened on every interface is seen on this machine’s network address; one opened on loopback is not', async () => {
    const everywhere = await listen('0.0.0.0');
    const loopbackOnly = await listen('127.0.0.1');
    try {
      expect((await reachableFromNetwork(portOf(everywhere))).length).toBeGreaterThan(0);
      expect(await reachableFromNetwork(portOf(loopbackOnly))).toEqual([]);
    } finally {
      await close(everywhere);
      await close(loopbackOnly);
    }
  });
});
