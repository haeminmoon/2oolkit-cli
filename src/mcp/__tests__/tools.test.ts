import { describe, expect, it } from 'vitest';
import { createTools, MAX_RESULT_CHARS, shapeOutput, type AuditEntry, type ToolDef, type ToolResult } from '../tools';
import { demoCatalog, fakeRunner } from './fixture';

const PREVIEW = JSON.stringify({ dryRun: true, exchange: 'demo', action: 'order.place', request: { symbol: 'BTC-USDT', qty: '1' }, profile: 'demo:corp', hint: 'add --yes to send' });

function setup(over: { allowWrite?: boolean; respond?: Parameters<typeof fakeRunner>[0]; auditFails?: () => boolean; keySetup?: (target: { exchange?: string; profile?: string }) => Promise<{ expiresInMinutes: number; pageLoaded: boolean }> } = {}) {
  const runner = fakeRunner(over.respond ?? ((argv) => (argv.includes('--yes') ? { stdout: '{"ordId":"1"}' } : argv.includes('place') ? { stdout: PREVIEW } : { stdout: '[{"a":1}]' })));
  const audit: AuditEntry[] = [];
  let clock = 1_800_000_000_000;
  const tools = createTools({
    catalog: demoCatalog(),
    run: runner.run,
    allowWrite: over.allowWrite ?? true,
    timeoutMs: 60_000,
    listExchanges: () => [{ id: 'demo' }],
    audit: (e) => {
      if (over.auditFails?.()) throw new Error('disk full');
      audit.push(e);
    },
    now: () => clock,
    keySetup: over.keySetup,
  });
  const tool = (name: string): ToolDef => tools.find((t) => t.name === name)!;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r: ToolResult = await tool(name).handler(args, {});
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text), extra: r.content.slice(1).map((c) => c.text) };
  };
  return { tools, call, audit, calls: runner.calls, advance: (ms: number) => void (clock += ms) };
}

const ORDER = { exchange: 'demo', command: 'order place', profile: 'corp', options: { symbol: 'BTC-USDT', qty: '1' } };

describe('MCP tools: discovery', () => {
  it('a read-only server has no write tool at all', () => {
    expect(setup({ allowWrite: false }).tools.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read']);
    const withWrite = setup().tools;
    expect(withWrite.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'run_write']);
    expect(withWrite.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(['run_write']);
    expect(withWrite.find((t) => t.name === 'run_write')!.annotations.destructiveHint).toBe(true);
  });

  it('find_commands lists by query and describes one command, saying which tool runs it', async () => {
    const { call } = setup({ allowWrite: false });
    const list = await call('find_commands', { exchange: 'demo', query: 'order' });
    expect(list.data.commands).toEqual([
      { command: 'order list', access: 'read', description: 'Open orders' },
      { command: 'order place', access: 'write', description: 'Place an order (dry run unless --yes)' },
    ]);
    const groups = (await call('find_commands', { exchange: 'demo' })).data.commands.map((c: { command: string; access: string }) => `${c.command}:${c.access}`);
    expect(groups).toContain('wallet withdraw:blocked');
    expect(groups).toContain('stream trades:blocked');
    expect(groups).toContain('raw:blocked');
    expect(groups).toContain('account set-mode:blocked');
    expect(groups).toContain('position close:write');

    const place = (await call('find_commands', { exchange: 'demo', command: 'order place' })).data;
    expect(place).toMatchObject({ access: 'write', tool: null, reason: expect.stringMatching(/read-only/) });
    expect(place.options.map((o: { name: string; type: string; required?: boolean }) => `${o.name}:${o.type}${o.required ? '!' : ''}`)).toEqual(['symbol:value!', 'side:value', 'qty:value', 'reduce-only:switch', 'no-check:switch', 'tag:list', 'tp:value']);
    expect((await setup().call('find_commands', { exchange: 'demo', command: 'order place' })).data.tool).toBe('run_write');
    expect((await call('find_commands', { exchange: 'demo', command: 'market ticker' })).data).toMatchObject({ tool: 'run_read', positional: [{ name: 'symbol', required: true }] });
    expect((await call('find_commands', { exchange: 'demo', command: 'wallet withdraw' })).data).toMatchObject({ access: 'blocked', tool: null, reason: expect.stringMatching(/use the CLI/) });

    const unknown = await call('find_commands', { exchange: 'nope' });
    expect(unknown).toMatchObject({ isError: true, data: { exchanges: ['demo'] } });
    expect(await call('find_commands', { exchange: 'demo', command: 'order plaice' })).toMatchObject({ isError: true, data: { similar: ['order list', 'order place'] } });
  });
});

describe('MCP tools: run_read', () => {
  it('runs a read command and returns its JSON', async () => {
    const { call, calls } = setup();
    expect(await call('run_read', { exchange: 'demo', command: 'market ticker', positional: ['KRW-BTC'], options: { limit: 3 }, profile: 'corp' })).toEqual({ isError: false, data: [{ a: 1 }], extra: [] });
    expect(calls).toEqual([['demo', '--profile=corp', 'market', 'ticker', '--limit=3', '--json', '--', 'KRW-BTC']]);
  });

  it('refuses writes, blocked commands and bad input without starting anything', async () => {
    const { call, calls } = setup();
    expect((await call('run_read', ORDER)).data.message).toMatch(/changes state: use run_write/);
    expect((await call('run_read', { exchange: 'demo', command: 'wallet withdraw' })).data.message).toMatch(/not available through MCP/);
    expect((await call('run_read', { exchange: 'demo', command: 'stream trades', positional: ['X'] })).data.message).toMatch(/streams run until stopped/);
    expect((await call('run_read', { exchange: 'demo', command: 'wallet history', options: { yes: true } })).data.message).toMatch(/set by the server/);
    expect((await call('run_read', { exchange: 'demo', command: 'market ticker', positional: ['a', 'b'] })).isError).toBe(true);
    expect((await call('run_read', { exchange: 'demo' })).data.message).toMatch(/command is required/);
    expect(calls).toEqual([]);
    expect((await setup({ allowWrite: false }).call('run_read', ORDER)).data.message).toMatch(/this server is read-only/);
  });

  it('reports CLI failures as data: the --json error object, a timeout, an output overflow', async () => {
    const cliError = JSON.stringify({ error: 'ActionableError', message: 'demo: missing credentials: apiKey', hint: '2oolkit config set demo apiKey' }, null, 2);
    expect(await setup({ respond: () => ({ code: 1, stderr: `warning: something\n${cliError}\n` }) }).call('run_read', { exchange: 'demo', command: 'account balance' })).toEqual({
      isError: true,
      data: { error: 'ActionableError', message: 'demo: missing credentials: apiKey', hint: '2oolkit config set demo apiKey', exitCode: 1 },
      extra: [],
    });
    expect((await setup({ respond: () => ({ code: 1, stderr: "error: unknown option '--x'\n" }) }).call('run_read', { exchange: 'demo', command: 'account balance' })).data).toEqual({ error: true, message: "error: unknown option '--x'", exitCode: 1 });
    expect((await setup({ respond: () => ({ code: null, timedOut: true }) }).call('run_read', { exchange: 'demo', command: 'account balance' })).data.message).toBe('timed out after 60s');
    expect((await setup({ respond: () => ({ code: null, overflow: true }) }).call('run_read', { exchange: 'demo', command: 'account balance' })).data.message).toMatch(/printed more than this server accepts/);
    expect((await setup({ respond: () => ({ code: null, aborted: true }) }).call('run_read', { exchange: 'demo', command: 'account balance' })).data.message).toBe('cancelled');
  });

  it('cuts oversized results to whole rows and says so', () => {
    const rows = Array.from({ length: 5_000 }, (_, i) => ({ i, symbol: `COIN${i}-USDT`, price: '1.2345' }));
    const cut = shapeOutput(JSON.stringify(rows, null, 2)) as { truncated: boolean; totalRows: number; shownRows: number; rows: unknown[] };
    expect(cut).toMatchObject({ truncated: true, totalRows: 5_000 });
    expect(cut.rows).toHaveLength(cut.shownRows);
    expect(cut.shownRows).toBeGreaterThan(100);
    expect(JSON.stringify(cut).length).toBeLessThan(MAX_RESULT_CHARS + 500);
    expect(shapeOutput('  \n')).toEqual({ ok: true });
    expect(shapeOutput('saved')).toBe('saved');
    expect(shapeOutput('{"a": 1}')).toEqual({ a: 1 });
    expect(shapeOutput(JSON.stringify({ blob: 'x'.repeat(MAX_RESULT_CHARS * 2) }))).toMatchObject({ truncated: true });
  });
});

describe('MCP tools: run_write', () => {
  it('previews first (nothing sent), then sends only with the token of that exact request, once', async () => {
    const { call, calls, audit } = setup();
    const preview = await call('run_write', ORDER);
    expect(preview.isError).toBe(false);
    expect(preview.data).toMatchObject({ dryRun: true, sent: false, profile: 'demo:corp', request: { symbol: 'BTC-USDT', qty: '1' }, next: expect.stringMatching(/Only if they explicitly approve/) });
    expect(preview.data.hint).toBeUndefined(); // the CLI's "add --yes" hint is replaced by the MCP instruction
    const token: string = preview.data.confirm_token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(calls).toEqual([['demo', '--profile=corp', 'order', 'place', '--symbol=BTC-USDT', '--qty=1', '--json']]);

    // The token is bound to the previewed arguments: a different size, profile or command is refused, and nothing runs.
    for (const other of [{ ...ORDER, options: { symbol: 'BTC-USDT', qty: '100' } }, { ...ORDER, profile: 'other' }, { exchange: 'demo', command: 'position close', positional: ['BTC-USDT'] }]) {
      expect((await call('run_write', { ...other, confirm_token: token })).data.message).toMatch(/belongs to a different request/);
    }
    expect((await call('run_write', { ...ORDER, confirm_token: 'made-up' })).data.message).toMatch(/unknown or expired/);
    expect(calls).toHaveLength(1);

    const sent = await call('run_write', { ...ORDER, confirm_token: token });
    expect(sent).toEqual({ isError: false, data: { sent: true, result: { ordId: '1' } }, extra: [] });
    expect(calls[1]).toEqual(['demo', '--profile=corp', 'order', 'place', '--symbol=BTC-USDT', '--qty=1', '--json', '--yes']);
    expect((await call('run_write', { ...ORDER, confirm_token: token })).data.message).toMatch(/unknown or expired/); // one use
    expect(calls).toHaveLength(2);

    expect(audit.map((e) => `${e.step}:${e.command}:${e.profile}:${e.ok ?? ''}`)).toEqual(['preview:order place:corp:true', 'execute:order place:corp:', 'result:order place:corp:true']);
    expect(audit[1]).toMatchObject({ exchange: 'demo', options: { symbol: 'BTC-USDT', qty: '1' }, time: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  });

  it('a token expires after five minutes', async () => {
    const { call, calls, advance } = setup();
    const token = (await call('run_write', ORDER)).data.confirm_token;
    advance(5 * 60_000 + 1);
    expect((await call('run_write', { ...ORDER, confirm_token: token })).data.message).toMatch(/unknown or expired/);
    expect(calls.filter((c) => c.includes('--yes'))).toEqual([]);
  });

  it('nothing is sent when the action cannot be recorded', async () => {
    let fails = false;
    const { call, calls } = setup({ auditFails: () => fails });
    const token = (await call('run_write', ORDER)).data.confirm_token;
    fails = true;
    await expect(call('run_write', { ...ORDER, confirm_token: token })).rejects.toThrow(/disk full/);
    expect(calls.filter((c) => c.includes('--yes'))).toEqual([]);
  });

  it('only order and position commands are writable; reads and blocked groups are refused', async () => {
    const { call, calls } = setup();
    expect((await call('run_write', { exchange: 'demo', command: 'wallet withdraw', options: { amount: '1' } })).data.message).toMatch(/not available through MCP: moving funds/);
    expect((await call('run_write', { exchange: 'demo', command: 'account set-mode' })).data.message).toMatch(/not available through MCP/);
    expect((await call('run_write', { exchange: 'demo', command: 'raw', positional: ['POST', '/withdraw'] })).data.message).toMatch(/can call any endpoint/);
    expect((await call('run_write', { exchange: 'demo', command: 'order list' })).data.message).toMatch(/is a read command: use run_read/);
    expect((await call('run_write', { ...ORDER, options: { symbol: 'X', yes: true } })).data.message).toMatch(/set by the server/);
    expect(calls).toEqual([]);
  });

  it('a failed preview gives no token; a preview that is not a dry run cannot be confirmed', async () => {
    const failed = await setup({ respond: () => ({ code: 1, stderr: '{"error":"ActionableError","message":"qty must be a decimal number"}' }) }).call('run_write', ORDER);
    expect(failed).toMatchObject({ isError: true, data: { message: 'qty must be a decimal number' } });
    expect(failed.data.confirm_token).toBeUndefined();
    const odd = await setup({ respond: () => ({ stdout: '{"ordId":"1"}' }) }).call('run_write', ORDER);
    expect(odd).toMatchObject({ isError: true, data: { message: expect.stringMatching(/did not produce a dry-run preview/) } });
  });

  it('after a timeout on send, says the request may have gone through', async () => {
    const { call } = setup({ respond: (argv) => (argv.includes('--yes') ? { code: null, timedOut: true } : { stdout: PREVIEW }) });
    const token = (await call('run_write', ORDER)).data.confirm_token;
    const r = await call('run_write', { ...ORDER, confirm_token: token });
    expect(r.isError).toBe(true);
    expect(r.extra[0]).toMatch(/may already have reached the exchange/);
  });
});

describe('MCP tools: open_key_setup', () => {
  it('exists only when the host can show the page, and is not a read-only tool', () => {
    expect(setup().tools.some((t) => t.name === 'open_key_setup')).toBe(false);
    const tools = setup({ allowWrite: false, keySetup: async () => ({ expiresInMinutes: 10, pageLoaded: true }) }).tools;
    expect(tools.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'open_key_setup']);
    const tool = tools[3];
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    // It has no parameter that could carry a key.
    expect(Object.keys((tool.inputSchema as { properties: object }).properties)).toEqual(['exchange', 'profile']);
    expect((tool.inputSchema as { additionalProperties: boolean }).additionalProperties).toBe(false);
  });

  it('passes on which exchange and account to show, and reports only that the page is open', async () => {
    const targets: unknown[] = [];
    let pageLoaded = true;
    const { call } = setup({ keySetup: async (t) => (targets.push(t), { expiresInMinutes: 10, pageLoaded }) });
    const r = await call('open_key_setup', { exchange: 'demo', profile: 'sub1' });
    expect(r).toMatchObject({ isError: false, data: { opened: true, pageLoaded: true, exchange: 'demo', profile: 'sub1', expiresInMinutes: 10 } });
    expect(r.data.next).toMatch(/^Tell the user .* Do not ask for the keys here/);
    expect(Object.keys(r.data).sort()).toEqual(['exchange', 'expiresInMinutes', 'next', 'opened', 'pageLoaded', 'profile', 'where']);
    pageLoaded = false; // the browser was started but the page never called back
    expect((await call('open_key_setup', { exchange: 'demo', profile: 'sub1' })).data).toMatchObject({ opened: true, pageLoaded: false, next: expect.stringMatching(/^The browser was asked to open the page but it has not loaded yet/) });
    targets.pop();
    expect((await call('open_key_setup', {})).data).toMatchObject({ opened: true });
    expect((await call('open_key_setup', { exchange: null, profile: '' })).isError).toBe(false);
    expect(targets).toEqual([{ exchange: 'demo', profile: 'sub1' }, { exchange: undefined, profile: undefined }, { exchange: undefined, profile: undefined }]);
  });

  it('refuses an unknown exchange or a bad account name without opening anything', async () => {
    let opened = 0;
    const { call } = setup({ keySetup: async () => ((opened += 1), { expiresInMinutes: 10, pageLoaded: true }) });
    expect(await call('open_key_setup', { exchange: 'nope' })).toMatchObject({ isError: true, data: { exchanges: ['demo'] } });
    expect((await call('open_key_setup', { exchange: 'demo', profile: '../x' })).data.message).toMatch(/account name/);
    expect((await call('open_key_setup', { exchange: 7 })).isError).toBe(true);
    expect(opened).toBe(0);
  });

  it('says how to register keys in a terminal when no browser opens', async () => {
    const { call } = setup({
      keySetup: async () => {
        throw new Error('no display');
      },
    });
    const r = await call('open_key_setup', { exchange: 'demo' });
    expect(r).toMatchObject({ isError: true, data: { message: 'could not open a browser on the computer this server runs on: no display' } });
    expect(r.data.hint).toMatch(/2oolkit setup/);
  });
});
