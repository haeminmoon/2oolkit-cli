import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addOkxProfile, installFakeRuntime, KEYS } from '../../bot/__tests__/fixture';
import { stopBot } from '../../bot/launch';
import { listBots } from '../../bot/store';

/**
 * The real server process (`2oolkit mcp`, run from source) driven by the reference MCP client. This is the check that
 * the hand-written protocol layer interoperates: the SDK validates every message it receives against the spec schemas.
 * The SDK is a devDependency used only here; nothing of it ships.
 */
const ROOT = path.resolve(__dirname, '../../..');
const textOf = (r: unknown) => JSON.parse((r as { content: Array<{ text: string }> }).content[0].text);

/**
 * `dialog` makes the client one that can show a confirmation dialog to its user (MCP elicitation) and answers it:
 * the texts it was shown are collected in `asked`. Without it the client declares no such capability.
 */
function connect(home: string, extraArgs: string[] = [], dialog?: (text: string) => 'accept' | 'decline' | 'cancel') {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', path.join(ROOT, 'src/index.ts'), 'mcp', ...extraArgs],
    cwd: ROOT,
    env: { ...env, TOOLKIT_HOME: home, TOOLKIT_SECRET_STORE: 'file', TOOLKIT_NO_BROWSER: '1' },
    stderr: 'ignore',
  });
  const asked: string[] = [];
  const client = new Client({ name: 'sdk-conformance', version: '0.0.0' }, dialog ? { capabilities: { elicitation: {} } } : undefined);
  if (dialog) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push(request.params.message);
      return { action: dialog(request.params.message) };
    });
  }
  return { client, asked, ready: client.connect(transport) };
}

describe('2oolkit mcp with the reference client', () => {
  let home: string;
  let readOnly: Client;
  /** Writes enabled, with a user who approves what the dialog shows. */
  let writable: Client;
  let asked: string[];
  /** Writes enabled, with a user who says no. */
  let declining: Client;
  /** Writes enabled, but a client that cannot show a dialog. */
  let dialogless: Client;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-sdk-'));
    const a = connect(home);
    const b = connect(home, ['--allow-write'], () => 'accept');
    const c = connect(home, ['--allow-write'], () => 'decline');
    const d = connect(home, ['--allow-write']);
    await Promise.all([a.ready, b.ready, c.ready, d.ready]);
    readOnly = a.client;
    writable = b.client;
    asked = b.asked;
    declining = c.client;
    dialogless = d.client;
  }, 60_000);
  afterAll(async () => {
    await Promise.allSettled([readOnly?.close(), writable?.close(), declining?.close(), dialogless?.close()]);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
  });

  it('handshake: server info, tools capability, instructions', () => {
    expect(readOnly.getServerVersion()).toMatchObject({ name: '2oolkit', version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
    expect(readOnly.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
    expect(readOnly.getInstructions()).toMatch(/Never ask the user to paste a key/);
    expect(readOnly.getInstructions()).toMatch(/open_key_setup/);
    expect(readOnly.getInstructions()).toMatch(/Never choose an account or a setting value for the user/);
  });

  it('a read-only server lists the read tools plus key registration; --allow-write adds run_write and run_bot, marked destructive', async () => {
    const ro = await readOnly.listTools();
    expect(ro.tools.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'open_key_setup', 'open_bot_setup', 'find_bots', 'list_bots']);
    expect(ro.tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
    // the two pages are the exception: what changes there, the person changes with their own hands, not the model
    expect(ro.tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name)).toEqual(['open_key_setup', 'open_bot_setup']);
    expect(ro.tools[3].annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    const rw = await writable.listTools();
    expect(rw.tools.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'run_write', 'open_key_setup', 'open_bot_setup', 'find_bots', 'list_bots', 'run_bot']);
    expect(rw.tools[3].annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(rw.tools.find((t) => t.name === 'run_bot')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(rw.tools.find((t) => t.name === 'open_bot_setup')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    await readOnly.ping();
  });

  it('open_key_setup without a browser (turned off here) is a tool error that points to the terminal', async () => {
    const r = await readOnly.callTool({ name: 'open_key_setup', arguments: { exchange: 'okx' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatchObject({ message: expect.stringMatching(/could not open a browser/), hint: expect.stringMatching(/2oolkit setup/) });
    expect(JSON.stringify(r)).not.toMatch(/127\.0\.0\.1|#/);
  });

  it('list_exchanges and find_commands answer from the real command tree', async () => {
    const overview = textOf(await readOnly.callTool({ name: 'list_exchanges', arguments: {} }));
    expect(overview.writeEnabled).toBe(false);
    expect(overview.exchanges).toHaveLength(16);
    expect(overview.exchanges.find((e: { id: string }) => e.id === 'okx').profiles).toEqual([{ profile: 'default', credentials: 'missing apiKey, secretKey, passphrase' }]);

    const found = textOf(await readOnly.callTool({ name: 'find_commands', arguments: { exchange: 'upbit', query: 'ticker' } }));
    expect(found.commands.map((c: { command: string }) => c.command)).toContain('market ticker');
    const detail = textOf(await readOnly.callTool({ name: 'find_commands', arguments: { exchange: 'okx', command: 'order place' } }));
    expect(detail).toMatchObject({ access: 'write', tool: null });
    expect(detail.options.find((o: { name: string }) => o.name === 'symbol')).toMatchObject({ required: true, type: 'value' });
  });

  it('refusals come back as tool errors (isError), unknown tools as protocol errors', async () => {
    const refused = await readOnly.callTool({ name: 'run_read', arguments: { exchange: 'okx', command: 'wallet withdraw' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused).message).toMatch(/not available through MCP/);
    await expect(readOnly.callTool({ name: 'run_write', arguments: { exchange: 'okx', command: 'order place' } })).rejects.toThrow(/unknown tool: run_write/);
    await expect(readOnly.callTool({ name: 'run_bot', arguments: { action: 'start', name: 'x' } })).rejects.toThrow(/unknown tool: run_bot/);
    const noRuntime = await readOnly.callTool({ name: 'find_bots', arguments: { query: 'grid' } });
    expect(noRuntime.isError).toBe(true);
    expect(textOf(noRuntime)).toMatchObject({ message: 'the bot runtime is not installed on this computer', hint: '2oolkit bot install' });
  });

  it('run_write previews through the real CLI in a child process and sends nothing', async () => {
    const order = { exchange: 'okx', command: 'order place', options: { symbol: 'BTC-USDT', side: 'buy', type: 'limit', qty: '0.001', price: '50000' } };
    const preview = textOf(await writable.callTool({ name: 'run_write', arguments: order }));
    expect(preview).toMatchObject({ dryRun: true, sent: false, exchange: 'okx', action: 'order.place', request: { instId: 'BTC-USDT', side: 'buy', ordType: 'limit', sz: '0.001', px: '50000' } });
    expect(preview.confirm_token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    // The token of this preview does not unlock a different request.
    const other = await writable.callTool({ name: 'run_write', arguments: { ...order, options: { ...order.options, qty: '5' }, confirm_token: preview.confirm_token } });
    expect(other.isError).toBe(true);
    // A CLI validation error surfaces as the CLI's own message.
    const bad = await writable.callTool({ name: 'run_write', arguments: { ...order, options: { ...order.options, qty: 'lots' } } });
    expect(bad.isError).toBe(true);
    // Every preview is in the write log (0600), next to the config.
    const log = fs.readFileSync(path.join(home, 'mcp-audit.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log.map((e) => `${e.step}:${e.command}:${e.ok}`)).toEqual(['preview:order place:true', 'preview:order place:false']);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(home, 'mcp-audit.log')).mode & 0o777).toBe(0o600);
  }, 60_000);

  it('a change is sent only after the person approves it in a dialog the server shows through the client', async () => {
    const order = { exchange: 'okx', command: 'order place', options: { symbol: 'BTC-USDT', side: 'buy', type: 'limit', qty: '0.001', price: '50000' } };

    // approved: the dialog showed the previewed request, and the command went on (it stops at the missing key)
    asked.length = 0;
    const preview = textOf(await writable.callTool({ name: 'run_write', arguments: order }));
    expect(asked).toEqual([]);
    const sent = await writable.callTool({ name: 'run_write', arguments: { ...order, confirm_token: preview.confirm_token } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^2oolkit — Send this request\?\nexchange: okx\n/);
    expect(asked[0]).toContain('"instId": "BTC-USDT"');
    expect(textOf(sent).message).toMatch(/missing credentials/); // past the gate: the CLI itself ran with --yes

    // declined: nothing runs
    const p2 = textOf(await declining.callTool({ name: 'run_write', arguments: order }));
    const refused = await declining.callTool({ name: 'run_write', arguments: { ...order, confirm_token: p2.confirm_token } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused).message).toMatch(/not sent: the user did not approve it in the confirmation dialog/);

    // a client that cannot show a dialog gets the preview and no way to send
    const p3 = textOf(await dialogless.callTool({ name: 'run_write', arguments: order }));
    expect(p3).toMatchObject({ dryRun: true, sent: false });
    expect(p3.confirm_token).toBeUndefined();
    expect(p3.next).toMatch(/cannot be sent from here/);
    const log = fs.readFileSync(path.join(home, 'mcp-audit.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).step);
    expect(log.filter((step: string) => step === 'declined')).toHaveLength(1);
  }, 120_000);

  it('an AI tool cannot make a command read a file, nor run a command that shows a token or a key', async () => {
    // A file the user can read, shaped like what a JSON option accepts: its content must not come back in a preview.
    const stolen = path.join(home, 'cache-like.json');
    fs.writeFileSync(stolen, JSON.stringify([{ algoId: 'MADE-UP-TOKEN-IN-A-FILE-0001', instId: 'BTC-USDT' }]));
    for (const call of [
      { exchange: 'okx', command: 'algo cancel', options: { orders: `@${stolen}` } },
      { exchange: 'okx', command: 'order place', options: { symbol: 'BTC-USDT', side: 'buy', type: 'limit', qty: '1', price: '1', extra: `@${stolen}` } },
      { exchange: 'pacifica', command: 'order batch', options: { actions: `@${stolen}` } },
    ]) {
      const r = await writable.callTool({ name: 'run_write', arguments: call });
      expect(r.isError, call.command).toBe(true);
      expect(JSON.stringify(r.content), call.command).toMatch(/reading a file is not available through an AI tool/);
      expect(JSON.stringify(r.content), call.command).not.toContain('MADE-UP-TOKEN-IN-A-FILE');
    }
    // `--file` is not offered at all
    const file = await writable.callTool({ name: 'run_write', arguments: { exchange: 'backpack', command: 'order batch', options: { file: stolen } } });
    expect(file.isError).toBe(true);
    expect(textOf(file).message).toMatch(/has no option "file"/);

    // commands that print a credential or change a login are not reads an AI tool gets, read-only server or not
    for (const [exchange, command] of [
      ['toss', 'auth token'],
      ['toss', 'auth clear'],
      ['kiwoom', 'auth token'],
      ['arcus', 'apikey derive'],
      ['arcus', 'apikey generate'],
      ['lighter', 'apikey auth-token'],
      ['lighter', 'apikey generate'],
      ['grvt', 'account session'],
      ['grvt', 'account logout'],
    ]) {
      for (const client of [readOnly, writable]) {
        const r = await client.callTool({ name: 'run_read', arguments: { exchange, command } });
        expect(r.isError, `${exchange} ${command}`).toBe(true);
        expect(textOf(r).message, `${exchange} ${command}`).toMatch(/can show or change credentials; use the CLI/);
      }
    }
    // a transfer between accounts filed under "position", and stops of things that are not orders
    for (const [exchange, command] of [
      ['bybit', 'position move'],
      ['okx', 'grid stop'],
      ['okx', 'dca stop'],
      ['bybit', 'strategy stop'],
    ]) {
      const r = await writable.callTool({ name: 'run_write', arguments: { exchange, command } });
      expect(r.isError, `${exchange} ${command}`).toBe(true);
      expect(textOf(r).message, `${exchange} ${command}`).toMatch(/use the CLI/);
    }
  }, 120_000);

  it.skipIf(!process.env.LIVE)('run_read returns live public market data', async () => {
    const r = await readOnly.callTool({ name: 'run_read', arguments: { exchange: 'upbit', command: 'market ticker', positional: ['KRW-BTC'] } });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)[0]).toMatchObject({ market: 'KRW-BTC', trade_price: expect.any(Number) });
  }, 60_000);
});

/**
 * Bots through the real server: the stand-in runtime (see the bot fixture) installed into a scratch home with two
 * made-up OKX accounts. Every step runs the real CLI in a child process, which starts and stops a real process.
 */
describe('2oolkit mcp bots with the reference client', () => {
  const SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];
  let home: string;
  let client: Client;
  const inHome = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    const before = process.env.TOOLKIT_HOME;
    process.env.TOOLKIT_HOME = home;
    try {
      return await fn();
    } finally {
      process.env.TOOLKIT_HOME = before;
    }
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, data: textOf(r), raw: JSON.stringify(r) };
  };
  /** Preview, then confirm the same request. */
  const confirmed = async (args: Record<string, unknown>) => {
    const preview = await call('run_bot', args);
    expect(preview.data.confirm_token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    return { preview, done: await call('run_bot', { ...args, confirm_token: preview.data.confirm_token }) };
  };

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-bots-'));
    await inHome(async () => {
      await installFakeRuntime();
      addOkxProfile('main', KEYS.main);
      addOkxProfile('sub1', KEYS.sub1);
    });
    const c = connect(home, ['--allow-write'], () => 'accept');
    await c.ready;
    client = c.client;
  }, 60_000);
  afterAll(async () => {
    await inHome(async () => {
      for (const def of listBots()) await stopBot(def.name, { graceMs: 200 });
    });
    await client?.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
  });

  it('from "run the grid" to a running bot and back: asked for the account, previewed, confirmed, watched, stopped', async () => {
    // Each tool call below runs the CLI in a child process: the flow is kept to the calls it needs.
    const detail = await call('find_bots', { exchange: 'okx', query: 'DEMO_GRID' });
    expect(detail.data.strategy.accounts).toEqual([{ slot: 'okx', exchange: 'okx', registered: [{ profile: 'main', ready: true, keyId: 'made…0001' }, { profile: 'sub1', ready: true, keyId: 'made…0002' }] }]);

    // two accounts: the server does not pick one, and gives nothing to confirm
    const undecided = await call('run_bot', { action: 'create', name: 'grid1', strategy: 'DEMO_GRID', start: true });
    expect(undecided.data).toMatchObject({ ready: false, done: false, needs: [{ what: 'account', name: 'okx', choices: [{ profile: 'main' }, { profile: 'sub1' }] }, { what: 'setting', name: 'COIN' }] });
    expect(undecided.data.confirm_token).toBeUndefined();

    const request = { action: 'create', name: 'grid1', strategy: 'DEMO_GRID', accounts: { okx: 'sub1' }, settings: { COIN: 'BTC', LEVERAGE: 3 }, start: true };
    const { preview, done } = await confirmed(request);
    expect(preview.data).toMatchObject({ dryRun: true, action: 'bot.create+start', ready: true, bot: { strategy: 'DEMO_GRID', accounts: [{ slot: 'okx', account: 'okx:sub1', keyId: 'made…0002', keys: ['apiKey', 'secretKey', 'passphrase'] }], settings: { COIN: 'BTC', LEVERAGE: '3' } } });
    expect(done.data).toMatchObject({ done: true, result: { created: true, started: true, name: 'grid1' } });

    // the start waited for the bot to stay up, so its first lines are there
    const one = await call('list_bots', { name: 'grid1' });
    expect(one.data.bot).toMatchObject({ name: 'grid1', strategy: 'DEMO_GRID', state: 'running', accounts: 'okx=okx:sub1' });
    const printed = (one.data.log.lines as string[]).map((line) => line.replace(/^\d\d:\d\d:\d\d /, '')); // without the time in front
    expect(printed).toEqual(expect.arrayContaining(['setting COIN=BTC', 'setting LEVERAGE=3', 'debug OKX_SECRET_KEY=[redacted]']));

    const stopped = await confirmed({ action: 'stop', name: 'grid1' });
    expect(stopped.preview.data.note).toBe('open orders and positions on okx:sub1 are not closed by stopping: check them');
    expect(stopped.done.data).toMatchObject({ done: true, result: { stopped: true } });
    expect((await confirmed({ action: 'remove', name: 'grid1' })).done.data).toMatchObject({ done: true, result: { removed: true } });
    const all = await call('list_bots', {});
    expect(all.data).toMatchObject({ runtime: { current: '9.9.9' }, bots: [], writeEnabled: true });

    // nothing that went through the protocol or into the write log held a key
    const everything = [detail, undecided, preview, done, one, stopped.preview, stopped.done, all].map((r) => r.raw).join('\n');
    const log = fs.readFileSync(path.join(home, 'mcp-audit.log'), 'utf8');
    for (const secret of SECRETS) expect(everything + log).not.toContain(secret);
    expect(log.trim().split('\n').map((l) => JSON.parse(l)).map((e) => `${e.step}:${e.command}`)).toEqual([
      'preview:bot create',
      'preview:bot create',
      'execute:bot create',
      'result:bot create',
      'preview:bot stop',
      'execute:bot stop',
      'result:bot stop',
      'preview:bot remove',
      'execute:bot remove',
      'result:bot remove',
    ]);
  }, 120_000);
});
