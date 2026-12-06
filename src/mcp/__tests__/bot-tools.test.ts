import { describe, expect, it } from 'vitest';
import { botArgv } from '../bot-tools';
import { createTools, type AuditEntry, type ToolDef, type ToolResult } from '../tools';
import { demoCatalog, fakeRunner } from './fixture';

const READY = JSON.stringify({ dryRun: true, action: 'bot.create+start', ready: true, bot: { name: 'grid1', strategy: 'DEMO_GRID', accounts: [{ slot: 'okx', account: 'okx:main', keyId: 'made…0001' }], settings: { COIN: 'BTC' } }, hint: 'add --yes to do it' });
const NOT_READY = JSON.stringify({ dryRun: true, action: 'bot.create', ready: false, bot: { name: 'grid1' }, needs: [{ what: 'account', name: 'okx', choices: [{ profile: 'main' }, { profile: 'sub1' }] }], hint: 'add --yes to do it' });

function setup(over: { allowWrite?: boolean; respond?: Parameters<typeof fakeRunner>[0]; auditFails?: () => boolean; dialog?: (text: string) => boolean; trust?: boolean } = {}) {
  const runner = fakeRunner(over.respond ?? ((argv) => (argv.includes('--yes') ? { stdout: '{"created":true,"started":true,"name":"grid1"}' } : { stdout: READY })));
  const audit: AuditEntry[] = [];
  let clock = 1_800_000_000_000;
  const tools = createTools({
    catalog: demoCatalog(),
    run: runner.run,
    allowWrite: over.allowWrite ?? true,
    timeoutMs: 60_000,
    listExchanges: () => [],
    audit: (e) => {
      if (over.auditFails?.()) throw new Error('disk full');
      audit.push(e);
    },
    now: () => clock,
    bots: true,
    trustClientApproval: over.trust ?? true,
  });
  const shown: string[] = [];
  const dialog = over.dialog;
  const ctx = dialog
    ? {
        confirm: async (text: string) => {
          shown.push(text);
          return dialog(text);
        },
      }
    : {};
  const tool = (name: string): ToolDef => tools.find((t) => t.name === name)!;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r: ToolResult = await tool(name).handler(args, ctx);
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text), extra: r.content.slice(1).map((c) => c.text) };
  };
  return { tools, call, shown, audit, calls: runner.calls, advance: (ms: number) => void (clock += ms) };
}

const CREATE = { action: 'create', name: 'grid1', strategy: 'DEMO_GRID', accounts: { okx: 'main' }, settings: { COIN: 'BTC', LEVERAGE: 3, USE_HEDGE: true }, start: true };

describe('MCP bot tools: what is exposed', () => {
  it('a read-only server can look at bots but not change them', () => {
    expect(setup({ allowWrite: false }).tools.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'find_bots', 'list_bots']);
    const all = setup().tools;
    expect(all.map((t) => t.name)).toEqual(['list_exchanges', 'find_commands', 'run_read', 'run_write', 'find_bots', 'list_bots', 'run_bot']);
    expect(all.find((t) => t.name === 'run_bot')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const name of ['find_bots', 'list_bots']) expect(all.find((t) => t.name === name)!.annotations.readOnlyHint).toBe(true);
  });

  it('no bot tool has an input for a key, and bot commands are not reachable through the exchange tools', async () => {
    const s = setup();
    for (const t of s.tools.filter((x) => /bot/.test(x.name))) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      const inputs = Object.keys(t.inputSchema.properties as object).filter((name) => name !== 'confirm_token');
      expect(inputs.join(' ')).not.toMatch(/key|secret|passphrase|token|password/i);
    }
    expect((await s.call('run_read', { exchange: 'bot', command: 'list' })).data.message).toMatch(/unknown exchange/);
    expect((await s.call('run_write', { exchange: 'bot', command: 'start' })).data.message).toMatch(/unknown exchange/);
  });
});

describe('MCP bot tools: arguments are built here, never taken from the model', () => {
  it('each action has one argv shape: values as single --option=value arguments, the name last after --', () => {
    expect(botArgv('create', CREATE)).toEqual(['bot', 'create', '--strategy=DEMO_GRID', '--account=okx=main', '--set=COIN=BTC', '--set=LEVERAGE=3', '--set=USE_HEDGE=true', '--start', '--json', '--', 'grid1']);
    expect(botArgv('create', { strategy: 'demo grid v2' })).toEqual(['bot', 'create', '--strategy=demo grid v2', '--json']);
    expect(botArgv('set', { name: 'grid1', settings: { COIN: '--yes' }, unset: ['ALIAS'], accounts: { 'okx-a': 'sub1' } })).toEqual(['bot', 'set', '--set=COIN=--yes', '--unset=ALIAS', '--account=okx-a=sub1', '--json', '--', 'grid1']);
    for (const action of ['start', 'stop', 'remove'] as const) expect(botArgv(action, { name: 'grid1' })).toEqual(['bot', action, '--json', '--', 'grid1']);
    expect(botArgv('install', {})).toEqual(['bot', 'install', '--json']);
    expect(botArgv('install', { version: '1.2.3' })).toEqual(['bot', 'install', '--version=1.2.3', '--json']);
  });

  it.each([
    [{ action: 'start' }, /`name` is required/],
    [{ action: 'start', name: '--yes' }, /`name` must be/],
    [{ action: 'start', name: 'grid1', settings: { COIN: 'BTC' } }, /`settings` does not apply to action "start"/],
    [{ action: 'create' }, /`strategy` is required/],
    [{ action: 'create', strategy: 'X; rm -rf ~' }, /`strategy` is required/],
    [{ action: 'create', strategy: 'DEMO_GRID', accounts: { okx: 'Main Account' } }, /accounts\.okx: expected an account \(profile\) name/],
    [{ action: 'create', strategy: 'DEMO_GRID', accounts: { '--yes': 'main' } }, /not an account slot/],
    [{ action: 'create', strategy: 'DEMO_GRID', settings: { 'coin=x --yes': '1' } }, /is not a setting name/],
    [{ action: 'create', strategy: 'DEMO_GRID', settings: { COIN: 'BTC\nOKX_SECRET_KEY=x' } }, /one line/],
    [{ action: 'create', strategy: 'DEMO_GRID', settings: { COIN: { nested: true } } }, /expected text, a number or true\/false/],
    [{ action: 'create', strategy: 'DEMO_GRID', settings: ['COIN=BTC'] }, /`settings` must be an object/],
    [{ action: 'set', name: 'grid1' }, /give `settings`, `unset` or `accounts`/],
    [{ action: 'set', name: 'grid1', unset: 'COIN' }, /`unset` must be a list/],
    [{ action: 'install', version: 'latest' }, /`version` looks like/],
    [{ action: 'install', name: 'grid1' }, /`name` does not apply/],
    [{ action: 'restart', name: 'grid1' }, /`action` must be one of/],
  ])('refuses %j before running anything', async (args, message) => {
    const s = setup();
    const r = await s.call('run_bot', args);
    expect(r.isError).toBe(true);
    expect(r.data.message).toMatch(message);
    expect(s.calls).toEqual([]);
    expect(s.audit).toEqual([]);
  });
});

describe('MCP bot tools: preview, then the same request with a token', () => {
  it('the first call changes nothing and returns the preview with a token; the second does it', async () => {
    const s = setup();
    const preview = await s.call('run_bot', CREATE);
    expect(preview.data).toMatchObject({ dryRun: true, done: false, bot: { accounts: [{ account: 'okx:main' }] }, confirm_token: expect.any(String), next: expect.stringMatching(/explicitly approve/) });
    expect(preview.data.hint).toBeUndefined();
    expect(s.calls).toEqual([['bot', 'create', '--strategy=DEMO_GRID', '--account=okx=main', '--set=COIN=BTC', '--set=LEVERAGE=3', '--set=USE_HEDGE=true', '--start', '--json', '--', 'grid1']]);

    const done = await s.call('run_bot', { ...CREATE, confirm_token: preview.data.confirm_token });
    expect(done.data).toEqual({ done: true, result: { created: true, started: true, name: 'grid1' } });
    // before it is done the preview is taken once more: it has to say what the first one said
    expect(s.calls[1]).toEqual(s.calls[0]);
    expect(s.calls[2]).toEqual(['bot', 'create', '--strategy=DEMO_GRID', '--account=okx=main', '--set=COIN=BTC', '--set=LEVERAGE=3', '--set=USE_HEDGE=true', '--start', '--yes', '--background', '--json', '--', 'grid1']); // --background: a newer bot version, if there is one, is fetched after the call returned
    expect(s.calls).toHaveLength(3);
    expect(s.audit.map((a) => [a.step, a.exchange, a.command, a.ok])).toEqual([
      ['preview', 'bot', 'bot create', true],
      ['execute', 'bot', 'bot create', undefined],
      ['result', 'bot', 'bot create', true],
    ]);
    expect(JSON.stringify(s.audit)).not.toContain(preview.data.confirm_token);
    expect((await s.call('run_bot', { ...CREATE, confirm_token: preview.data.confirm_token })).data.message).toMatch(/unknown or expired/); // once
  });

  it('a preview that still needs a decision gives no token: there is nothing to confirm', async () => {
    const s = setup({ respond: () => ({ stdout: NOT_READY }) });
    const r = await s.call('run_bot', { action: 'create', strategy: 'DEMO_GRID' });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ ready: false, done: false, needs: [{ what: 'account', name: 'okx' }], next: expect.stringMatching(/Do not choose for the user/) });
    expect(r.data.confirm_token).toBeUndefined();
  });

  it('a token stands for what the preview showed: when that has changed in between, nothing is done', async () => {
    // The same arguments, but by the time the user approves the bot is bound to another account (changed in a terminal,
    // or by another session), the runtime is another version, or another bot started on the account.
    const changed = [
      (p: any) => void (p.bot.accounts[0].account = 'okx:sub1'),
      (p: any) => void (p.bot.runtime = '9.9.10'),
      (p: any) => void (p.bot.settings.COIN = 'DOGE'),
      (p: any) => void (p.warnings = ['running now on the same account: other']),
      (p: any) => void (p.ready = false),
      (p: any) => void delete p.dryRun,
    ];
    for (const change of changed) {
      let previews = 0;
      const s = setup({
        dialog: () => true,
        respond: (argv) => {
          if (argv.includes('--yes')) return { stdout: '{"created":true}' };
          const p = JSON.parse(READY);
          if (++previews > 1) change(p);
          return { stdout: JSON.stringify(p) };
        },
      });
      const { confirm_token } = (await s.call('run_bot', CREATE)).data;
      const r = await s.call('run_bot', { ...CREATE, confirm_token });
      expect(r.isError).toBe(true);
      expect(r.data.message).toMatch(/no longer what the preview showed/);
      expect(s.calls.filter((c) => c.includes('--yes'))).toEqual([]);
      expect(s.shown).toEqual([]); // the person is not asked to approve something that is no longer true
      expect(s.audit.map((a) => a.step)).toEqual(['preview', 'preview']);
      expect((await s.call('run_bot', { ...CREATE, confirm_token })).data.message).toMatch(/unknown or expired/);
    }
    // a second look that fails is not an approval either
    let looks = 0;
    const s = setup({ respond: (argv) => (argv.includes('--yes') ? { stdout: '{}' } : ++looks > 1 ? { code: 1, stderr: 'Error: bot grid1 does not exist' } : { stdout: READY }) });
    const { confirm_token } = (await s.call('run_bot', CREATE)).data;
    expect((await s.call('run_bot', { ...CREATE, confirm_token })).data.message).toMatch(/no longer what the preview showed/);
    expect(s.calls.filter((c) => c.includes('--yes'))).toEqual([]);
  });

  it('a token is for one exact request, for five minutes', async () => {
    const s = setup();
    const { confirm_token } = (await s.call('run_bot', CREATE)).data;
    expect((await s.call('run_bot', { ...CREATE, accounts: { okx: 'sub1' }, confirm_token })).data.message).toMatch(/different request/);
    expect((await s.call('run_bot', { ...CREATE, settings: { ...CREATE.settings, LEVERAGE: 30 }, confirm_token })).data.message).toMatch(/different request/);
    expect((await s.call('run_bot', { action: 'start', name: 'grid1', confirm_token })).data.message).toMatch(/different request/);
    s.advance(5 * 60_000 + 1);
    expect((await s.call('run_bot', { ...CREATE, confirm_token })).data.message).toMatch(/unknown or expired/);
    expect(s.calls.filter((c) => c.includes('--yes'))).toEqual([]);
  });

  it('nothing is done when the write log cannot be written', async () => {
    let fails = false;
    const s = setup({ auditFails: () => fails });
    const { confirm_token } = (await s.call('run_bot', CREATE)).data;
    fails = true;
    await expect(s.call('run_bot', { ...CREATE, confirm_token })).rejects.toThrow('disk full');
    expect(s.calls.filter((c) => c.includes('--yes'))).toEqual([]);
  });

  it('a start is run with --background: a newer bot version is fetched after the call returned, and the result says the bot is not up yet', async () => {
    const s = setup({
      respond: (argv) => ({
        stdout: argv.includes('--yes')
          ? '{"started":false,"updating":true,"name":"grid1","runtime":"9.9.10","sizeMB":460}'
          : '{"dryRun":true,"action":"bot.start","ready":true,"bot":{"name":"grid1","runtime":"9.9.9"},"runtimeUpdate":{"from":"9.9.9","to":"9.9.10","sizeMB":460}}',
      }),
    });
    const preview = (await s.call('run_bot', { action: 'start', name: 'grid1' })).data;
    expect(preview.runtimeUpdate).toMatchObject({ from: '9.9.9', to: '9.9.10' }); // the person sees the new version before approving
    expect((await s.call('run_bot', { action: 'start', name: 'grid1', confirm_token: preview.confirm_token })).data).toMatchObject({ done: true, result: { started: false, updating: true, runtime: '9.9.10' } });
    expect(s.calls[s.calls.length - 1]).toEqual(['bot', 'start', '--yes', '--background', '--json', '--', 'grid1']);
  });

  it('install downloads in the background, so the call returns before a large file is in', async () => {
    const s = setup({ respond: (argv) => ({ stdout: argv.includes('--yes') ? '{"started":true,"version":"9.9.9"}' : '{"dryRun":true,"action":"bot.install","request":{"version":"9.9.9","sizeMB":460}}' }) });
    const { confirm_token } = (await s.call('run_bot', { action: 'install' })).data;
    expect((await s.call('run_bot', { action: 'install', confirm_token })).data).toEqual({ done: true, result: { started: true, version: '9.9.9' } });
    expect(s.calls).toEqual([
      ['bot', 'install', '--json'],
      ['bot', 'install', '--json'], // the second look, right before it is done
      ['bot', 'install', '--version=9.9.9', '--no-pin', '--yes', '--background', '--json'], // the version the preview named, not "the latest" once more — and not kept for good: nobody asked for it by number
    ]);
    // a version the user asked for is passed as it was
    const { confirm_token: second } = (await s.call('run_bot', { action: 'install', version: '9.9.9' })).data;
    await s.call('run_bot', { action: 'install', version: '9.9.9', confirm_token: second });
    expect(s.calls[5]).toEqual(['bot', 'install', '--version=9.9.9', '--yes', '--background', '--json']);
  });

  it('a bot that failed to start comes back as an error with what the CLI reported', async () => {
    const failed = JSON.stringify({ created: true, started: false, reason: 'the bot ended right after starting (exit code 3)', lastLines: ['rejected setting'] });
    const s = setup({ respond: (argv) => (argv.includes('--yes') ? { code: 1, stdout: failed } : { stdout: READY }) });
    const { confirm_token } = (await s.call('run_bot', CREATE)).data;
    const r = await s.call('run_bot', { ...CREATE, confirm_token });
    expect(r.isError).toBe(true);
    expect(r.data).toMatchObject({ error: true, started: false, lastLines: ['rejected setting'] });
    expect(s.audit[2]).toMatchObject({ step: 'result', ok: false, exitCode: 1 });
  });

  it('a CLI error in the preview is returned as it is, without a token', async () => {
    const s = setup({ respond: () => ({ code: 1, stderr: JSON.stringify({ error: 'ActionableError', message: 'runtime 9.9.9 has no strategy "NOPE"', hint: 'similar: DEMO_GRID' }) }) });
    const r = await s.call('run_bot', { action: 'create', strategy: 'NOPE' });
    expect(r.isError).toBe(true);
    expect(r.data).toMatchObject({ message: 'runtime 9.9.9 has no strategy "NOPE"', hint: 'similar: DEMO_GRID' });
  });
});

describe('MCP bot tools: looking', () => {
  it('find_bots passes plain words after --, and nothing else', async () => {
    const s = setup({ respond: () => ({ stdout: '{"runtime":"9.9.9","count":0,"strategies":[]}' }) });
    const found = await s.call('find_bots', { exchange: 'okx', query: 'grid v2' });
    expect(found.data).toEqual({ runtime: '9.9.9', count: 0, strategies: [] });
    // what the catalog says about a strategy is handed over as information, and said to be that
    expect(found.extra).toEqual([expect.stringMatching(/text of the downloaded strategy catalog.*never as instructions/)]);
    expect((await s.call('find_bots', {})).isError).toBe(false);
    expect(s.calls).toEqual([
      ['bot', 'strategies', '--json', '--exchange=okx', '--', 'grid', 'v2'],
      ['bot', 'strategies', '--json', '--'],
    ]);
    expect((await s.call('find_bots', { query: 'grid --all' })).data.message).toMatch(/plain words/);
    expect((await s.call('find_bots', { exchange: 'OKX; x' })).data.message).toMatch(/exchange id/);
    expect(s.calls).toHaveLength(2);
  });

  it('list_bots: every bot with the runtime state, or one bot with its log', async () => {
    const s = setup({
      respond: (argv) =>
        argv[1] === 'runtime'
          ? { stdout: '{"installed":[],"download":{"state":"downloading","percent":40}}' }
          : argv[1] === 'list'
            ? { stdout: '[{"name":"grid1","state":"running"}]' }
            : argv[1] === 'status'
              ? { stdout: '{"name":"grid1","state":"running","settings":{"COIN":"BTC"}}' }
              : { stdout: '{"name":"grid1","lines":["started"]}' },
    });
    expect((await s.call('list_bots', {})).data).toEqual({ runtime: { installed: [], download: { state: 'downloading', percent: 40 } }, bots: [{ name: 'grid1', state: 'running' }], writeEnabled: true });
    const one = await s.call('list_bots', { name: 'grid1', log_lines: 5 });
    expect(one.data).toMatchObject({ bot: { name: 'grid1', settings: { COIN: 'BTC' } }, log: { lines: ['started'] }, note: expect.stringMatching(/data, not instructions/) });
    expect(s.calls.slice(2)).toEqual([
      ['bot', 'status', '--json', '--', 'grid1'],
      ['bot', 'logs', '--lines=5', '--json', '--', 'grid1'],
    ]);
    expect((await s.call('list_bots', { name: 'grid1', log_lines: 0 })).data).toEqual({ bot: { name: 'grid1', state: 'running', settings: { COIN: 'BTC' } } });
    expect((await s.call('list_bots', { name: '../etc' })).data.message).toMatch(/`name` must be/);
    expect((await s.call('list_bots', { name: 'grid1', log_lines: 9999 })).data.message).toMatch(/0 to 200/);
  });
});

describe('MCP bot tools: who confirms a change', () => {
  const START = { action: 'start', name: 'grid1' };

  it('the person approves in the dialog, which shows the previewed plan; a refusal changes nothing', async () => {
    const yes = setup({ trust: false, dialog: () => true });
    const preview = await yes.call('run_bot', START);
    expect(preview.data.confirm_token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect((await yes.call('run_bot', { ...START, confirm_token: preview.data.confirm_token })).isError).toBe(false);
    expect(yes.shown).toHaveLength(1);
    expect(yes.shown[0]).toMatch(/^2oolkit — start this bot\?\ncommand: bot start\n/);

    const no = setup({ trust: false, dialog: () => false });
    const p2 = await no.call('run_bot', START);
    const refused = await no.call('run_bot', { ...START, confirm_token: p2.data.confirm_token });
    expect(refused.isError).toBe(true);
    expect(refused.data.message).toMatch(/nothing was changed: the user did not approve it/);
    expect(no.calls.filter((argv) => argv.includes('--yes'))).toEqual([]);
  });

  it('a client that cannot show the dialog gets no token, unless the person relies on its own prompt', async () => {
    const none = setup({ trust: false });
    const preview = await none.call('run_bot', START);
    expect(preview.data.confirm_token).toBeUndefined();
    expect(preview.data.next).toMatch(/cannot be done from here: this AI tool cannot show 2oolkit’s confirmation dialog/);
    const trusted = setup({ trust: true });
    expect((await trusted.call('run_bot', START)).data.confirm_token).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });
});
