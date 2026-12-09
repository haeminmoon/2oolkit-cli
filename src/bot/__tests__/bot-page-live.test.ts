import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { setConfigValue, unsetConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { startSetupSession, type SetupSession } from '../../setup/session';
import { parseCatalog } from '../catalog';
import type { BotControl } from '../control';
import { saveBotFromPage } from '../forms';
import { botStatus, settingsFile, startBot, stopBot } from '../launch';
import { currentRuntime, fetchRelease, installRuntime } from '../runtime';
import { botDir } from '../paths';
import { requireStrategy } from '../plan';
import { findBot, listBots } from '../store';
import { KEYS, TEST_REPO, addOkxProfile, fakeReleaseServer, tempHome, testCatalog } from './fixture';

/**
 * Opt-in: the bot page in a real browser — `LIVE_BROWSER=1 npx vitest run src/bot/__tests__/bot-page-live.test.ts`.
 * A headless Chrome with a throwaway profile, driven over the DevTools protocol; a stand-in bot program in a temp
 * home; made-up keys. First the bot program as it was published at first, without a list of its strategies
 * (everything by name); then with one — where a bot is also started, watched and stopped from the page (the
 * stand-in program, a real process).
 */
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const enabled = !!process.env.LIVE_BROWSER && fs.existsSync(CHROME);
const PASTED_KEY = 'made-up-key-in-a-pasted-file-000777';

describe.skipIf(!enabled)('bot page in headless Chrome', () => {
  let home: string;
  let profileDir: string;
  let chrome: ChildProcess;
  let ws: WebSocket;
  let session: SetupSession;
  let nextId = 0;
  const waiting = new Map<number, (result: any) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any

  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> => // eslint-disable-line @typescript-eslint/no-explicit-any
    new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression: string): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`page script failed: ${JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)}`);
    return r.result.value;
  };
  const waitFor = async (expression: string, what: string) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      if (await evaluate(`!!(${expression})`)) return;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; message: ${await evaluate(`document.getElementById('msg').textContent + ' / ' + document.getElementById('mon-msg').textContent`)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const rows = () =>
    evaluate(`Array.prototype.map.call(document.querySelectorAll('#bot-list .bot'), function (row) {
      return { name: row.getAttribute('data-bot'), shown: row.querySelector('.name').firstChild.textContent, what: row.querySelector('.what').textContent, state: row.querySelector('.st').textContent, open: row.classList.contains('on') };
    })`);
  const settings = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#setting-rows .line'), function (line) { var i = line.querySelectorAll('input'); return i[0].value + '=' + i[1].value; })`);
  const accounts = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#account-rows .line'), function (line) { var s = line.querySelectorAll('select'); return s[0].value + ':' + s[1].value; })`);
  const press = (bot: string, act: string) => evaluate(`document.querySelector('.bot[data-bot="${bot}"] [data-act="${act}"]').click()`);
  const saved = () => waitFor(`document.querySelectorAll('#msg p.ok, #mon-msg p.ok').length >= 1 && !document.getElementById('save').disabled`, 'the save to finish');
  const said = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#msg p, #mon-msg p'), function (p) { return p.textContent; }).join(' | ')`);
  const hidden = (id: string) => evaluate(`document.getElementById('${id}').classList.contains('hidden')`);
  const removeForTest = (name: string) => fs.rmSync(botDir(name), { recursive: true, force: true });
  /** Type into the n-th setting row. */
  const SET = `function type(e, v) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }
               function row(n) { return document.querySelectorAll('#setting-rows .line')[n].querySelectorAll('input'); }`;

  beforeAll(async () => {
    home = tempHome('bot-page-home-');
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-page-chrome-'));
    const server = fakeReleaseServer({});
    await installRuntime({ release: await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl }), fetchImpl: server.fetchImpl });
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-id-000111', { secret: true });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000222', { secret: true });
    chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const devtools = await new Promise<string>((resolve, reject) => {
      let buf = '';
      chrome.stderr!.on('data', (d: Buffer) => {
        buf += d.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) resolve(m[1]);
      });
      chrome.once('exit', () => reject(new Error('Chrome ended before it was ready')));
    });
    const targets = (await (await fetch(`http://127.0.0.1:${new URL(devtools).port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((r) => ws.once('open', r));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { id?: number; result?: unknown };
      const w = msg.id === undefined ? undefined : waiting.get(msg.id);
      if (w) {
        waiting.delete(msg.id!);
        w(msg.result ?? msg);
      }
    });
    await send('Page.enable');
    await send('Runtime.enable');
    const userAgent = await evaluate('navigator.userAgent');
    await send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: 'en-US' });
    session = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', kind: 'bots', strategy: 'DEMO_GRID' });
    await send('Page.navigate', { url: session.url });
    await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden')`, 'the page');
  }, 60_000);

  afterAll(async () => {
    session?.close();
    ws?.close();
    chrome?.kill();
    await new Promise((r) => setTimeout(r, 300));
    for (const dir of [home, profileDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('opens on a new bot of the strategy it was asked for, takes the token out of the address bar, and creates the bot', async () => {
    expect(await evaluate('location.href')).toBe(`http://127.0.0.1:${session.port}/`);
    // without a list of strategies the strategy is a name that is typed
    expect(await evaluate(`[document.title, document.getElementById('bot-strategy').value, document.getElementById('editor').classList.contains('hidden')]`)).toEqual(['2oolkit bots', 'DEMO_GRID', false]);
    expect([await hidden('bot-strategy'), await hidden('bot-strategy-pick'), await hidden('body')]).toEqual([false, true, false]);
    await evaluate(`(function () { ${SET}
      type(document.getElementById('bot-label'), 'BTC grid, small');
      document.getElementById('add-account').click();
      var ex = document.querySelector('#account-rows select'); ex.value = 'bybit'; ex.dispatchEvent(new Event('change'));
      document.getElementById('add-setting').click(); type(row(0)[0], 'coin'); type(row(0)[1], 'BTC');
      document.getElementById('add-setting').click(); type(row(1)[0], 'TRADING_MARGIN'); type(row(1)[1], '100');
    })()`);
    // the one account the exchange has is chosen without asking, and shown by its key's ends
    expect(await accounts()).toEqual(['bybit:default']);
    expect(await evaluate(`document.querySelectorAll('#account-rows select')[1].selectedOptions[0].textContent`)).toBe('Default account · made…0111');
    await evaluate(`document.getElementById('save').click()`);
    await saved();
    // the person gave it a label; the name commands use is made from the strategy
    expect(findBot('demo-grid-1')).toMatchObject({ label: 'BTC grid, small', strategy: 'DEMO_GRID', accounts: { bybit: { exchange: 'bybit', profile: 'default' } }, settings: { COIN: 'BTC', TRADING_MARGIN: '100' } });
    expect(await rows()).toEqual([{ name: 'demo-grid-1', shown: 'BTC grid, small', what: 'DEMO_GRID — Bybit · Default account', state: 'not started', open: true }]);
    expect(await evaluate(`document.querySelector('.bot .name .id').textContent`)).toBe('demo-grid-1');
    // it is shown with its monitor — on a page opened without the right to start bots, with no Start but how to start it
    expect(await said()).toMatch(/^Bot BTC grid, small was created\. You can start it right here\. \| runtime 9\.9\.9 came without a list of its strategies/);
    expect([await hidden('monitor'), await hidden('mon-start'), await hidden('mon-stop'), await hidden('mon-restart'), await hidden('editor')]).toEqual([false, true, true, true, true]);
    expect(await evaluate(`document.getElementById('mon-off').textContent`)).toBe('This page was opened by an AI tool with read-only access, so it cannot start or stop bots. Start it in a terminal: 2oolkit bot start demo-grid-1 --yes');
    expect(botStatus('demo-grid-1').state).toBe('new');
    const html = await evaluate('document.documentElement.outerHTML');
    for (const key of ['made-up-bybit-key-id-000111', 'made-up-bybit-secret-000222']) expect(html).not.toContain(key);
  });

  it('edits a bot under its row, and copies it for another symbol', async () => {
    await press('demo-grid-1', 'edit');
    // the strategy of a bot that exists is not asked for again; its label is there to change
    expect(await evaluate(`[document.getElementById('editor').previousElementSibling.getAttribute('data-bot'), document.getElementById('bot-label').value]`)).toEqual(['demo-grid-1', 'BTC grid, small']);
    expect([await hidden('strategy-row'), await hidden('monitor')]).toEqual([true, true]);
    expect([await settings(), await accounts()]).toEqual([['COIN=BTC', 'TRADING_MARGIN=100'], ['bybit:default']]);
    await evaluate(`(function () { ${SET} type(row(1)[1], '250'); document.getElementById('save').click(); })()`);
    await saved();
    expect(findBot('demo-grid-1')).toMatchObject({ label: 'BTC grid, small', settings: { COIN: 'BTC', TRADING_MARGIN: '250' } });
    expect(fs.readFileSync(settingsFile('demo-grid-1'), 'utf8')).toMatch(/^TRADING_MARGIN=250$/m);

    await press('demo-grid-1', 'copy');
    expect(await evaluate(`[document.getElementById('bot-label').value, document.getElementById('bot-strategy').value]`)).toEqual(['BTC grid, small 2', 'DEMO_GRID']);
    await evaluate(`(function () { ${SET} type(document.getElementById('bot-label'), 'ETH grid'); type(row(0)[1], 'ETH'); document.getElementById('save').click(); })()`);
    await saved();
    expect(listBots().map((b) => `${b.name}:${b.label}:${b.settings.COIN}:${b.settings.TRADING_MARGIN}`)).toEqual(['demo-grid-1:BTC grid, small:BTC:250', 'demo-grid-2:ETH grid:ETH:250']);
    expect((await rows()).map((r: { name: string; shown: string }) => `${r.name}=${r.shown}`)).toEqual(['demo-grid-1=BTC grid, small', 'demo-grid-2=ETH grid']);
  });

  it('fills a bot in from a pasted setting file without one key leaving the page', async () => {
    await evaluate(`(function () {
      window.__bodies = [];
      var real = window.fetch;
      window.fetch = function (address, options) { window.__bodies.push(String(address) + ' ' + String((options && options.body) || '')); return real(address, options); };
      document.getElementById('add-bot').click();
      document.getElementById('paste').open = true;
      document.getElementById('paste-text').value = ${JSON.stringify(`# my setting file\nTRADING_TYPE=DEMO_ARB\nexport COIN="SOL"\nTRADING_MARGIN=50 # comment\nBYBIT_API_KEY=${PASTED_KEY}\nBYBIT_SECRET_KEY=${PASTED_KEY}-secret\nTELEGRAM_BOT_TOKEN=${PASTED_KEY}-token\nPORT=3000\nEMPTY=\nMY_SIGNER="-----BEGIN PRIVATE KEY-----\nMadeUpLine0001zz==\nMADEUPLINE0002ZZ=\n-----END PRIVATE KEY-----"\nGRID_COUNT="20" # how many\n`)};
      document.getElementById('paste-apply').click();
    })()`);
    await waitFor(`document.getElementById('paste-note').textContent.length > 0 && !document.getElementById('save').disabled`, 'the pasted text to be taken apart');
    expect(await evaluate(`[document.getElementById('bot-strategy').value, document.getElementById('paste-text').value, document.getElementById('paste-note').textContent]`)).toEqual([
      'DEMO_ARB',
      '', // the text, keys and all, is gone from the box
      'Filled in: 3 settings · Lines not taken: BYBIT_API_KEY, BYBIT_SECRET_KEY, TELEGRAM_BOT_TOKEN, MY_SIGNER (keys come from the account)',
    ]);
    // a value in quotes comes without them and without the comment after it, as the CLI reads the same file
    expect([await settings(), await accounts()]).toEqual([['COIN=SOL', 'TRADING_MARGIN=50', 'GRID_COUNT=20'], ['bybit:default']]);
    await evaluate(`document.getElementById('save').click()`);
    await saved();
    expect(findBot('demo-arb-1')).toMatchObject({ strategy: 'DEMO_ARB', settings: { COIN: 'SOL', TRADING_MARGIN: '50', GRID_COUNT: '20' } });
    // what went to the server: the names of the lines, and then the settings — never a value of a key line
    const bodies = ((await evaluate('window.__bodies')) as string[]).join('\n');
    expect(bodies).toContain('/api/bots/names');
    expect(bodies).toContain('BYBIT_API_KEY');
    expect(bodies).not.toContain(PASTED_KEY);
    expect(bodies).not.toMatch(/MadeUpLine|MADEUPLINE|BEGIN PRIVATE/); // nor a line of a key that ran over several lines
    expect(await evaluate('document.documentElement.outerHTML')).not.toContain(PASTED_KEY);
    for (const file of fs.readdirSync(home, { recursive: true }) as string[]) {
      const full = path.join(home, file);
      if (fs.statSync(full).isFile() && fs.statSync(full).size < 100_000) expect(fs.readFileSync(full, 'utf8'), file).not.toContain(PASTED_KEY);
    }
  });

  it('changes nothing behind the person’s back: the account a bot names, its slot, and what was changed elsewhere', async () => {
    const reload = async () => {
      await send('Page.reload');
      await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.querySelectorAll('#bot-list .bot').length >= 2`, 'the reloaded page');
    };
    // A bot on the second account of an exchange only (slot "-b"), and a bot whose account then loses a key.
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-id-000333', { profile: 'sub1', secret: true });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000444', { profile: 'sub1', secret: true });
    saveBotFromPage(EXCHANGES, { name: 'only-b', create: true, strategy: 'DEMO_GRID', accounts: { 'bybit-b': 'sub1' }, settings: { COIN: 'XRP' } });
    saveBotFromPage(EXCHANGES, { name: 'on-sub1', create: true, strategy: 'DEMO_GRID', accounts: { bybit: 'sub1' }, settings: { COIN: 'ADA' } });
    await reload();

    // its B account stays B: opened and saved as it is, the keys do not move to other variables
    await press('only-b', 'edit');
    expect(await evaluate(`[document.querySelector('#account-rows .slot').textContent, document.querySelector('#account-rows .slot').title]`)).toEqual(['B', 'bybit-b']);
    await evaluate(`(function () { ${SET} document.getElementById('add-setting').click(); type(row(1)[0], 'LEVERAGE'); type(row(1)[1], '2'); document.getElementById('save').click(); })()`);
    await saved();
    expect(findBot('only-b')).toMatchObject({ accounts: { 'bybit-b': { exchange: 'bybit', profile: 'sub1' } }, settings: { COIN: 'XRP', LEVERAGE: '2' } });

    // the account a bot is bound to loses a key: the row still names that account — it is not swapped for the one
    // that happens to be complete, not at first and not after the editor is drawn again — and the save says why not
    unsetConfigValue('bybit', 'secretKey', 'sub1');
    await reload();
    await press('on-sub1', 'edit');
    expect(await accounts()).toEqual(['bybit:sub1']);
    await evaluate(`document.getElementById('add-setting').click()`);
    expect(await accounts()).toEqual(['bybit:sub1']);
    await evaluate(`document.getElementById('save').click()`);
    await waitFor(`document.getElementById('bar-msg').textContent && !document.getElementById('save').disabled`, 'the refusal');
    // said at the bar, and at the account it is about
    expect(await evaluate(`[document.getElementById('bar-msg').textContent, document.querySelector('#account-rows .acct').classList.contains('has-error')]`)).toEqual([expect.stringMatching(/bybit:sub1 is missing secretKey/), true]);
    expect(findBot('on-sub1')!.accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'sub1' } });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000444', { profile: 'sub1', secret: true });

    // changed elsewhere while the page was open on it: the page's old copy is not saved over it, and the page shows the bot as it is
    await reload();
    await press('demo-grid-1', 'edit');
    saveBotFromPage(EXCHANGES, { name: 'demo-grid-1', accounts: { bybit: 'default' }, settings: { COIN: 'BTC', TRADING_MARGIN: '999', LEVERAGE: '4' }, updatedAt: findBot('demo-grid-1')!.updatedAt });
    // text that was pasted and never used must not survive the save either
    await evaluate(`(function () { ${SET} document.getElementById('paste').open = true; document.getElementById('paste-text').value = 'BYBIT_SECRET_KEY=${PASTED_KEY}'; type(row(1)[1], '1'); document.getElementById('save').click(); })()`);
    await waitFor(`/changed elsewhere/.test(document.getElementById('bar-msg').textContent) && !document.getElementById('save').disabled`, 'the conflict');
    expect(await evaluate(`[document.getElementById('bar-msg').textContent, document.getElementById('paste-text').value]`)).toEqual([expect.stringMatching(/was changed elsewhere since this page read it/), '']);
    expect(findBot('demo-grid-1')!.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '999', LEVERAGE: '4' });
    expect(await settings()).toEqual(['COIN=BTC', 'TRADING_MARGIN=999', 'LEVERAGE=4']);
    await evaluate(`document.getElementById('cancel').click()`);

    // a first answer that fails is said on the page, not left as an empty one
    const broken = path.join(botDir('on-sub1'), 'bot.json');
    const kept = fs.readFileSync(broken, 'utf8');
    fs.writeFileSync(broken, '{ not a bot');
    await send('Page.reload');
    await waitFor(`document.readyState === 'complete' && !document.getElementById('final').classList.contains('hidden')`, 'the error');
    expect(await evaluate(`[document.getElementById('final').textContent.slice(0, 22), document.getElementById('app').classList.contains('hidden')]`)).toEqual(['Something went wrong: ', true]);
    fs.writeFileSync(broken, kept);
    removeForTest('only-b');
    removeForTest('on-sub1');
    // that page is over (its token is gone with it): the address is opened anew
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: session.url });
    await waitFor(`document.readyState === 'complete' && document.getElementById('bot-list') && document.querySelectorAll('#bot-list .bot').length === 3`, 'the page again');
  });

  it('deletes a bot after asking, and ends on Done with the names of what changed', async () => {
    await evaluate(`(function () { window.confirm = function () { return false; }; })()`);
    await press('demo-arb-1', 'remove');
    expect(findBot('demo-arb-1')).toBeDefined();
    await evaluate(`(function () { window.__asked = ''; window.confirm = function (q) { window.__asked = q; return true; }; })()`);
    await press('demo-arb-1', 'remove');
    await saved();
    expect(await evaluate('window.__asked')).toBe('Delete bot demo-arb-1? Its settings, its logs and the files it wrote are deleted too.');
    expect(listBots().map((b) => b.name)).toEqual(['demo-grid-1', 'demo-grid-2']);
    await evaluate(`document.getElementById('finish').click()`);
    await waitFor(`!document.getElementById('final').classList.contains('hidden')`, 'the closing message');
    const summary = await session.done;
    expect(summary.reason).toBe('finished');
    expect(summary.bots).toEqual([
      { name: 'demo-grid-1', what: ['created', 'changed'] },
      { name: 'demo-grid-2', what: ['created'] },
      { name: 'demo-arb-1', what: ['created', 'removed'] },
      { name: 'only-b', what: ['changed'] }, // changed on the page; that it was removed afterwards happened outside of it
    ]);
  });

  // ---- the bot program with a list of its strategies: chosen from it, started, watched and stopped on the page
  describe('with the bot program’s list of strategies', () => {
    const catalog = parseCatalog(testCatalog(), 'test catalog');
    const SECRETS = [...Object.values(KEYS.main), ...Object.values(KEYS.sub1)];
    const calls: string[] = [];
    const started = new Set<string>();
    // what `2oolkit bot start` / `bot stop` do, without a second program: the stand-in bot program is started for real
    const control: BotControl = {
      preview: async (name) => {
        calls.push(`preview ${name}`);
        return { dryRun: true, ready: true, bot: { name, accounts: [{ slot: 'okx', account: 'okx:main', keyId: 'made…0001' }] }, warnings: ['running now on the same account: another-bot'], notSet: [{ name: 'ALIAS' }] };
      },
      start: async (name) => {
        calls.push(`start ${name}`);
        const def = findBot(name)!;
        const r = await startBot(def, { runtime: currentRuntime()!, strategy: requireStrategy(catalog, def.strategy), modules: EXCHANGES, settleMs: 300 });
        if (r.started) started.add(name);
        return { started: r.started, name };
      },
      stop: async (name) => (calls.push(`stop ${name}`), { stopped: (await stopBot(name, { graceMs: 200 })).stopped, name }),
    };
    let listed: SetupSession;
    const pick = (id: string) => evaluate(`(function () { var p = document.getElementById('bot-strategy-pick'); p.value = '${id}'; p.dispatchEvent(new Event('change')); })()`);
    const fixedRows = () =>
      evaluate(`Array.prototype.map.call(document.querySelectorAll('#account-rows .line'), function (line) {
        var selects = line.querySelectorAll('select');
        return { exchange: line.querySelector('.ex') ? line.querySelector('.ex').textContent : '', selects: selects.length, choices: Array.prototype.map.call(selects[selects.length - 1].options, function (o) { return o.value; }), chosen: selects[selects.length - 1].value };
      })`);
    // each shown setting: its name (and * when required), its value as the widget shows it, the hint inside it, what it means
    const fields = () =>
      evaluate(`Array.prototype.map.call(document.querySelectorAll('#setting-fields .set:not(.hidden)'), function (set) {
        var name = set.querySelector('.set-key').textContent + (set.querySelector('.req') ? '*' : '');
        var box = set.querySelector('input[type=checkbox]');
        var seg = set.querySelector('.seg');
        var chips = set.querySelector('.chips');
        var input = set.querySelector('.set-ctl input, .set-ctl select');
        var value = box ? (box.checked ? 'on' : 'off') : seg ? (seg.querySelector('[aria-checked=true]') || { textContent: '' }).textContent
          : chips ? Array.prototype.map.call(chips.querySelectorAll('.chip'), function (c) { return c.firstChild.textContent; }).join(' ') : input.value;
        var hint = input && input.tagName === 'SELECT' ? input.options[0].textContent : input && input.type === 'text' ? input.placeholder : '';
        return [name, value, hint, set.querySelector('.desc') ? set.querySelector('.desc').textContent : ''];
      })`);
    const monitor = () => evaluate(`[document.getElementById('mon-state').textContent, document.getElementById('mon-log').textContent]`);
    const confirmLines = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#mon-confirm-text p'), function (p) { return p.textContent; })`);

    beforeAll(async () => {
      // the same version again, now with its list (as a release that got one later)
      const server = fakeReleaseServer({ withCatalog: true });
      await installRuntime({ release: await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl }), fetchImpl: server.fetchImpl });
      addOkxProfile('main', KEYS.main);
      addOkxProfile('sub1', KEYS.sub1);
      listed = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', kind: 'bots', allowControl: true, botControl: control });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: listed.url });
      await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.querySelectorAll('#bot-list .bot').length === 2`, 'the page with the list');
    }, 60_000);
    afterAll(async () => {
      for (const name of started) await stopBot(name, { graceMs: 200 });
      listed?.close();
    });

    it('a strategy is chosen from the list, by the exchanges it trades on', async () => {
      // bots exist and nothing was asked for: the list alone
      expect([await hidden('editor'), await hidden('monitor')]).toEqual([true, true]);
      await evaluate(`document.getElementById('add-bot').click()`);
      // first the strategy, and until one is chosen nothing else is asked — but the way back is there
      expect([await hidden('bot-strategy-pick'), await hidden('bot-strategy'), await hidden('body'), await hidden('save'), await hidden('cancel')]).toEqual([false, true, true, true, false]);
      const groups = (await evaluate(`Array.prototype.map.call(document.querySelectorAll('#bot-strategy-pick optgroup'), function (g) {
        return [g.label, Array.prototype.map.call(g.children, function (o) { return o.value; }).sort()];
      })`)) as Array<[string, string[]]>;
      expect(groups).toEqual([
        ['Bybit', ['DEMO_MULTI']],
        ['Bybit + OKX', ['DEMO_CROSS']],
        ['OKX', ['DEMO_GRID', 'DEMO_GRID_SIMULATOR', 'DEMO_GRID_V2', 'DEMO_HEDGE']],
        ['No account', ['DEMO_OPEN', 'DEMO_WATCH_MONITOR']], // what needs no account comes last; what cannot be run is not offered
      ]);
      expect(await evaluate(`document.querySelector('#bot-strategy-pick option[value="DEMO_GRID"]').textContent`)).toBe('Demo Grid  (DEMO_GRID)');
    });

    it('the accounts to choose from are those of the exchanges the strategy trades on, and no other', async () => {
      await pick('DEMO_CROSS');
      // one row per account of the strategy, the exchange fixed; each offers that exchange's accounts only
      expect(await fixedRows()).toEqual([
        { exchange: 'Bybit', selects: 1, choices: ['', 'default', 'sub1'], chosen: '' },
        { exchange: 'OKX', selects: 1, choices: ['', 'main', 'sub1'], chosen: '' },
      ]);
      expect(await hidden('add-account')).toBe(true);
      // two accounts of one exchange
      await pick('DEMO_HEDGE');
      expect((await fixedRows()).map((r: { exchange: string; choices: string[] }) => `${r.exchange}:${r.choices.join(',')}`)).toEqual(['OKX A:,main,sub1', 'OKX B:,main,sub1']);
      // an account is shown by its key's ends, never by a key
      expect(await evaluate(`document.querySelector('#account-rows select').options[1].textContent`)).toBe('main · made…0001');
    });

    it('its settings are there with what they mean and a value to start from, and the bot is made with them', async () => {
      await pick('DEMO_GRID');
      expect(await evaluate(`[document.querySelector('#strategy-about .desc').textContent, document.getElementById('strategy-caution-text').textContent]`)).toEqual([
        'Rests buy and sell orders at set distances around the price of one coin.',
        'Give the bot an account of its own: a fresh start cancels every open order there.',
      ]);
      expect(await fields()).toEqual([
        ['COIN*', 'BTC', '', 'The coin to trade, by its ticker.'],
        ['TRADING_MARGIN', '100', '', 'Margin per order, in the quote currency. Higher = larger orders.'],
        ['LEVERAGE', '', 'empty means 1', 'Leverage set at start.'],
        ['USE_HEDGE', 'off', '', 'Whether the other side is opened as well.'], // a switch, at the bot program's default
      ]);
      // an exchange with two accounts: the person chooses; nothing is saved without that
      expect((await fixedRows())[0]).toMatchObject({ exchange: 'OKX', chosen: '' });
      await evaluate(`(function () { ${SET} type(document.getElementById('bot-label'), 'Grid main'); document.getElementById('save').click(); })()`);
      // said where it is, and nothing is sent
      expect(await evaluate(`[document.getElementById('bar-msg').textContent, document.querySelector('#account-rows .acct .err').textContent, document.activeElement.id]`)).toEqual(['Check the marked fields (1).', 'Choose an account.', 'a-0']);
      expect(findBot('demo-grid-3')).toBeUndefined();
      await evaluate(`(function () { ${SET}
        var account = document.querySelector('#account-rows select'); account.value = 'main'; account.dispatchEvent(new Event('change'));
        type(document.getElementById('s-COIN'), 'eth');
        document.getElementById('s-USE_HEDGE').click();
        document.getElementById('save').click();
      })()`);
      await saved();
      // the values it started from are its settings; what was left empty is left to the bot program's own default
      expect(findBot('demo-grid-3')).toMatchObject({ label: 'Grid main', strategy: 'DEMO_GRID', accounts: { okx: { exchange: 'okx', profile: 'main' } }, settings: { COIN: 'ETH', TRADING_MARGIN: '100', USE_HEDGE: 'true' } });
      expect(findBot('demo-grid-3')!.settings).not.toHaveProperty('LEVERAGE');
      expect(await rows()).toContainEqual({ name: 'demo-grid-3', shown: 'Grid main', what: 'Demo Grid — OKX · main', state: 'not started', open: true });
      // opened again, it shows what it has — not the values a new bot starts from
      await press('demo-grid-3', 'edit');
      expect((await fields()).map((f: string[]) => `${f[0]}=${f[1]}`)).toEqual(['COIN*=ETH', 'TRADING_MARGIN=100', 'LEVERAGE=', 'USE_HEDGE=on']);
      expect((await fixedRows())[0]).toMatchObject({ exchange: 'OKX', chosen: 'main' });
      await evaluate(`document.getElementById('cancel').click()`);
    });

    it('a pasted setting file chooses its strategy from the list, fills the fields in, and says so when it is for another one', async () => {
      const paste = async (text: string) => {
        await evaluate(`(function () { document.getElementById('paste').open = true; document.getElementById('paste-text').value = ${JSON.stringify(text)}; document.getElementById('paste-apply').click(); })()`);
        await waitFor(`document.getElementById('paste-note').textContent.length > 0 && !document.getElementById('paste-apply').disabled`, 'the pasted text to be taken apart');
        return evaluate(`document.getElementById('paste-note').textContent`);
      };
      await evaluate(`document.getElementById('add-bot').click()`);
      // before a strategy is chosen: a file that names none of the list fills nothing in, and says what to do
      expect(await paste('TRADING_TYPE=NOT_A_STRATEGY\nCOIN=XRP\n')).toBe('The strategy of this file (NOT_A_STRATEGY) is not in the list. Choose a strategy first, then paste again.');
      expect(await paste('COIN=XRP\n')).toBe('Choose a strategy first, then paste again: the file has no TRADING_TYPE line.');
      expect(await hidden('body')).toBe(true);
      // a file of a strategy of the list: the strategy, its account rows, its fields — the file's values over the starting ones
      expect(await paste(`TRADING_TYPE=demo_hedge\nTRADING_MARGIN=77\nNOTE_TO_SELF=x\nOKX_API_KEY_A=${PASTED_KEY}\nOKX_SECRET_KEY_A=${PASTED_KEY}-secret\n`)).toBe(
        'Filled in: 2 settings · Lines not taken: OKX_API_KEY_A, OKX_SECRET_KEY_A (keys come from the account)',
      );
      expect(await evaluate(`[document.getElementById('bot-strategy-pick').value, document.getElementById('paste-text').value]`)).toEqual(['DEMO_HEDGE', '']);
      expect((await fixedRows()).map((r: { exchange: string }) => r.exchange)).toEqual(['OKX A', 'OKX B']);
      expect((await fields()).map((f: string[]) => `${f[0]}=${f[1]}`)).toEqual(['TRADING_MARGIN=77', 'LEVERAGE=', 'USE_HEDGE=off']);
      expect(await settings()).toEqual(['NOTE_TO_SELF=x']); // what the list does not show is kept in sight, by name
      // a file for another strategy than the one that is chosen: said, not hidden
      expect(await paste('TRADING_TYPE=DEMO_GRID\nLEVERAGE=3\n')).toBe('Filled in: 1 settings · This file is for another strategy (DEMO_GRID): check what was filled in.');
      expect(await evaluate('document.documentElement.outerHTML')).not.toContain(PASTED_KEY);
      await evaluate(`document.getElementById('cancel').click()`);
    });

    it('a start is asked about with what it would do, and nothing starts before the yes', async () => {
      await press('demo-grid-3', 'watch');
      await waitFor(`!document.getElementById('monitor').classList.contains('hidden') && document.getElementById('mon-log').textContent.length > 0`, 'the monitor');
      expect(await monitor()).toEqual(['Not started', 'Nothing printed yet.']);
      await evaluate(`document.getElementById('mon-start').click()`);
      await waitFor(`!document.getElementById('mon-confirm').classList.contains('hidden')`, 'the question');
      expect(await confirmLines()).toEqual([
        'Start bot Grid main?',
        'Accounts: OKX · main (made…0001)',
        'running now on the same account: another-bot',
        'Settings without a value: ALIAS',
        'Once started it places real orders on these accounts.',
      ]);
      expect([calls, botStatus('demo-grid-3').state]).toEqual([['preview demo-grid-3'], 'new']);
      // no: nothing happens
      await evaluate(`document.getElementById('mon-no').click()`);
      expect([await hidden('mon-confirm'), await hidden('mon-start'), botStatus('demo-grid-3').state, calls.length]).toEqual([true, false, 'new', 1]);
    });

    it('starts it on the yes, shows what it prints with every key masked, and stops it after asking', async () => {
      await evaluate(`document.getElementById('mon-start').click()`);
      await waitFor(`!document.getElementById('mon-confirm').classList.contains('hidden')`, 'the question');
      await evaluate(`document.getElementById('mon-yes').click()`);
      await waitFor(`/^running/i.test(document.getElementById('mon-state').textContent) && /started DEMO_GRID/.test(document.getElementById('mon-log').textContent)`, 'the bot to run and print');
      expect(botStatus('demo-grid-3').state).toBe('running');
      expect(await said()).toBe('Bot Grid main was started.');
      expect((await rows()).find((r: { name: string }) => r.name === 'demo-grid-3')).toMatchObject({ state: 'running' });
      const [, log] = await monitor();
      // each line with the time it was printed in front
      expect(log).toMatch(/^\d\d:\d\d:\d\d setting COIN=ETH$/m);
      // the stand-in prints the keys it was given: the lines are there, the keys are not — anywhere on the page
      expect(log).toMatch(/^\d\d:\d\d:\d\d debug OKX_SECRET_KEY=/m);
      const html = await evaluate('document.documentElement.outerHTML');
      for (const secret of SECRETS) expect(html).not.toContain(secret);
      // a running bot is not started again, and not deleted
      expect([await hidden('mon-start'), await hidden('mon-stop')]).toEqual([true, false]);

      await evaluate(`document.getElementById('mon-stop').click()`);
      expect(await confirmLines()).toEqual(['Stop bot Grid main?', 'Open orders and positions stay as they are when it stops. Check them at the exchange.']);
      expect(botStatus('demo-grid-3').state).toBe('running');
      await evaluate(`document.getElementById('mon-yes').click()`);
      await waitFor(`/^stopped/i.test(document.getElementById('mon-state').textContent) && !document.getElementById('mon-start').disabled`, 'the bot to stop');
      expect(botStatus('demo-grid-3').state).not.toBe('running');
      expect(await said()).toMatch(/^Bot Grid main was stopped\. Open orders and positions are as they were/);
      // asked when Start was pressed, and once more at the yes — the start is made only if the answer is the same
      expect(calls).toEqual(['preview demo-grid-3', 'preview demo-grid-3', 'preview demo-grid-3', 'start demo-grid-3', 'stop demo-grid-3']);
    });

    it('a bot that was changed elsewhere after the question is not the one the person said yes to: it is not started', async () => {
      calls.length = 0;
      await evaluate(`document.getElementById('mon-start').click()`);
      await waitFor(`!document.getElementById('mon-confirm').classList.contains('hidden')`, 'the question');
      // another account, from a terminal or an AI tool, while the question is on the screen
      saveBotFromPage(EXCHANGES, { name: 'demo-grid-3', label: 'Grid main', accounts: { okx: 'sub1' }, settings: { COIN: 'ETH' }, updatedAt: findBot('demo-grid-3')!.updatedAt });
      await evaluate(`document.getElementById('mon-yes').click()`);
      await waitFor(`document.querySelector('#mon-msg p.bad') && !document.getElementById('mon-start').disabled`, 'the refusal');
      expect(await said()).toMatch(/was changed elsewhere since this page read it/);
      expect([calls, botStatus('demo-grid-3').state]).toEqual([['preview demo-grid-3'], 'stopped']);
      // and the page shows the bot as it is now
      expect((await rows()).find((r: { name: string }) => r.name === 'demo-grid-3')).toMatchObject({ what: 'Demo Grid — OKX · sub1' });
      expect(await hidden('mon-confirm')).toBe(true);
    });

    const reloadListed = async () => {
      await send('Page.reload');
      await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.querySelectorAll('#bot-list .bot').length >= 2`, 'the reloaded page');
    };
    const chips = (name: string) => evaluate(`Array.prototype.map.call(document.querySelectorAll('[data-setting=${name}] .chip'), function (c) { return c.firstChild.textContent; }).join(' ')`);
    const typeChips = (name: string, text: string) =>
      evaluate(`(function () { var i = document.getElementById('s-${name}'); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    const problems = () =>
      evaluate(`Array.prototype.map.call(document.querySelectorAll('#editor .has-error'), function (e) { return e.getAttribute('data-err') + ': ' + e.querySelector('.err').textContent; })`);

    it('several coins are chips, a setting shows only with the choice it belongs to, and a wrong value is said where it is', async () => {
      unsetConfigValue('bybit', 'secretKey', 'sub1'); // one Bybit account with keys: it is chosen by itself
      await reloadListed();
      await evaluate(`document.getElementById('add-bot').click()`);
      await pick('DEMO_MULTI');
      expect((await fixedRows())[0]).toMatchObject({ exchange: 'Bybit', chosen: 'default' });
      // the parts the strategy's sample names, open, each with how many settings it shows
      expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#setting-fields .group'), function (g) { return g.querySelector('.g-title').textContent + ':' + g.querySelector('.g-count').textContent + ':' + g.open; })`)).toEqual([
        'Coins & size:2:true',
        'Direction:3:true', // TREND_EMA_PERIODS is read only with START_POSITION=AUTO: not shown yet
        'Stop:1:true',
      ]);
      expect(await fields()).toEqual([
        ['COIN*', 'BTC ETH', '', 'The coins to trade, one cycle each.'],
        ['TRADING_MARGIN', '100', '', 'Margin per cycle.'],
        ['START_POSITION', 'LONG', '', 'Where a cycle starts.'], // the default, shown as chosen
        ['RSI_RANGE', '30', 'low', 'Low and high RSI.'],
        ['CHART_TIME', '', 'empty means 5 minutes', 'Candle size.'],
        ['STOP_ON_LOSS', 'off', '', 'Stop a cycle at the loss line.'],
      ]);
      expect(await evaluate(`[document.querySelector('[data-setting=TRADING_MARGIN] .unit').textContent, document.querySelector('[data-setting=TRADING_MARGIN] .meta').textContent, document.querySelectorAll('[data-setting=RSI_RANGE] input')[1].value]`)).toEqual(['USDT', 'Allowed: > 0 and <= 10000', '70']);

      // coins: typed in any case and with any separator, each once; × and Backspace take one away
      await typeChips('COIN', 'xrp, doge eth');
      expect(await chips('COIN')).toBe('BTC ETH XRP DOGE');
      await evaluate(`document.querySelectorAll('[data-setting=COIN] .chip')[1].querySelector('button').click()`);
      await evaluate(`(function () { var i = document.getElementById('s-COIN'); i.value = ''; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })); })()`);
      expect(await chips('COIN')).toBe('BTC XRP');
      await typeChips('COIN', 'bt$c');
      expect(await evaluate(`[document.querySelector('[data-setting=COIN] .err').textContent, document.getElementById('s-COIN').value]`)).toEqual(['"bt$c" cannot be a symbol (letters and digits).', 'bt$c']);
      // text left in the box is not lost at a save: it is said, and nothing is sent
      await evaluate(`document.getElementById('save').click()`);
      expect(await problems()).toContainEqual('COIN: "bt$c" cannot be a symbol (letters and digits).');
      expect(listBots().map((b) => b.name)).not.toContain('demo-multi-1');
      await evaluate(`document.getElementById('s-COIN').value = ''`);
      // a symbol written in mixed case is the exchange's own (kPEPE): kept as typed; small letters become capitals
      await typeChips('COIN', 'kPEPE');
      expect(await chips('COIN')).toBe('BTC XRP kPEPE');
      await evaluate(`document.querySelectorAll('[data-setting=COIN] .chip button')[2].click()`);

      // the choice that a setting belongs to shows it, with the sample's values
      await evaluate(`document.querySelector('[data-setting=START_POSITION] button[data-v=AUTO]').click()`);
      expect(await evaluate(`[document.querySelector('[data-setting=TREND_EMA_PERIODS]').classList.contains('hidden'), document.querySelectorAll('#setting-fields .g-count')[1].textContent]`)).toEqual([false, '4']);
      expect(await chips('TREND_EMA_PERIODS')).toBe('20 50 100');

      // a number out of its range is said when the field is left; a missing value of two, and a missing required one, at the save
      await evaluate(`(function () { ${SET} var m = document.getElementById('s-TRADING_MARGIN'); type(m, '0'); m.dispatchEvent(new Event('blur')); })()`);
      expect(await evaluate(`document.querySelector('[data-setting=TRADING_MARGIN] .err').textContent`)).toBe('Out of the allowed range (> 0 and <= 10000).');
      await evaluate(`(function () { ${SET} type(document.querySelectorAll('[data-setting=RSI_RANGE] input')[1], ''); })()`);
      await evaluate(`(function () { var x = document.querySelectorAll('[data-setting=COIN] .chip button'); x[1].click(); document.querySelectorAll('[data-setting=COIN] .chip button')[0].click(); })()`);
      await evaluate(`document.getElementById('save').click()`);
      expect(await evaluate(`document.getElementById('bar-msg').textContent`)).toBe('Check the marked fields (3).');
      expect(await problems()).toEqual(['COIN: This value is required.', 'TRADING_MARGIN: Out of the allowed range (> 0 and <= 10000).', 'RSI_RANGE: Enter 2 values.']);
      expect(await evaluate('document.activeElement.id')).toBe('s-COIN'); // the first one, in view
      expect(listBots().map((b) => b.name)).not.toContain('demo-multi-1');

      // put right, it is saved in the form the bot program reads; what was left empty is left to its default
      await typeChips('COIN', 'btc,xrp');
      await evaluate(`(function () { ${SET} type(document.getElementById('s-TRADING_MARGIN'), '50'); type(document.querySelectorAll('[data-setting=RSI_RANGE] input')[1], '75'); document.getElementById('save').click(); })()`);
      await saved();
      expect(findBot('demo-multi-1')!.settings).toEqual({ COIN: '[BTC,XRP]', TRADING_MARGIN: '50', START_POSITION: 'AUTO', TREND_EMA_PERIODS: '20,50,100', RSI_RANGE: '[30,75]' });
      expect(fs.readFileSync(settingsFile('demo-multi-1'), 'utf8')).toMatch(/^COIN=\[BTC,XRP\]$/m);
    });

    it('a value typed loosely is read as it was meant, what cannot be read is said and left alone, and only what was typed is changed', async () => {
      await reloadListed();
      await evaluate(`document.getElementById('add-bot').click()`);
      await pick('DEMO_MULTI');
      const field = (name: string, input = `document.getElementById('s-${name}')`) =>
        evaluate(`[${input}.value, document.querySelector('[data-setting=${name}] .fix').textContent, document.querySelector('[data-setting=${name}] .err').textContent]`);
      const margin = (text: string) => evaluate(`(function () { ${SET} var m = document.getElementById('s-TRADING_MARGIN'); type(m, ${JSON.stringify(text)}); })()`);
      const leave = (input: string) => evaluate(`${input}.dispatchEvent(new Event('blur'))`);
      const M = `document.getElementById('s-TRADING_MARGIN')`;
      // full-width digits, a thousands comma and the field's own unit are read when the field is left, and said
      await margin('１,２００ usdt');
      expect(await field('TRADING_MARGIN')).toEqual(['１,２００ usdt', '', '']);
      await leave(M);
      expect(await field('TRADING_MARGIN')).toEqual(['1200', 'Read as 1200.', '']);
      // above the most it takes: set to that, and said; below a bound it does not include (> 0): said, not changed
      await margin('20000');
      await leave(M);
      expect(await field('TRADING_MARGIN')).toEqual(['10000', 'The most it takes is 10000, so it was set to 10000.', '']);
      await margin('0');
      await leave(M);
      expect(await field('TRADING_MARGIN')).toEqual(['0', '', 'Out of the allowed range (> 0 and <= 10000).']);
      // what is not part of a number is said while it is typed and nothing is taken out of it: 1e3 or 10k must not
      // quietly become 13 or 10; 1,5 (15 or 1.5?) and 0,500 are not guessed at
      for (const [typed, said] of [['1e3', 'Not part of a number: e. Enter digits only.'], ['10k', 'Not part of a number: k. Enter digits only.'], ['25 ㅁ', 'Not part of a number: ㅁ. Enter digits only.']]) {
        await margin(typed);
        expect(await field('TRADING_MARGIN'), typed).toEqual([typed, '', said]);
        await leave(M);
        expect(await field('TRADING_MARGIN'), typed).toEqual([typed, '', said]);
      }
      for (const typed of ['1,5', '0,500', '25 30']) {
        await margin(typed);
        await leave(M);
        expect(await field('TRADING_MARGIN'), typed).toEqual([typed, '', 'Enter a number.']);
      }
      // each of two numbers is read the same way; a comma in one box is said
      const high = `document.querySelectorAll('[data-setting=RSI_RANGE] input')[1]`;
      const low = `document.querySelectorAll('[data-setting=RSI_RANGE] input')[0]`;
      await evaluate(`(function () { ${SET} type(${high}, '７０.'); })()`);
      await leave(high);
      expect(await field('RSI_RANGE', high)).toEqual(['70', 'Read as 70.', '']);
      await evaluate(`(function () { ${SET} type(${low}, '30,70'); })()`);
      expect(await field('RSI_RANGE', low)).toEqual(['30,70', '', 'One number in each box.']);
      await evaluate(`(function () { ${SET} type(${low}, '30'); })()`);
      await evaluate(`(function () { ${SET} type(${low}, '25 30'); })()`);
      await leave(low);
      expect(await field('RSI_RANGE', low)).toEqual(['25 30', '', 'Enter a number.']);
      await evaluate(`(function () { ${SET} type(${low}, '30'); })()`);
      // a character that shows nothing is named by its code
      await margin('12​5');
      expect((await field('TRADING_MARGIN'))[2]).toBe('Not part of a number: [U+200B]. Enter digits only.');
      await margin('125');
      // the unit beside a number is shown whole
      expect(await evaluate(`(function () { var u = document.querySelector('[data-setting=TRADING_MARGIN] .unit'); return [u.textContent, u.scrollWidth <= u.clientWidth]; })()`)).toEqual(['USDT', true]);
      // symbols typed while the keyboard was set to Korean are the keys that were pressed (x r p, s o l), in capitals
      // also when Shift was held (b T c)
      await typeChips('COIN', 'ㅌ게 내ㅣ ㅠㅆㅊ');
      expect([await chips('COIN'), await evaluate(`document.querySelector('[data-setting=COIN] .fix').textContent`)]).toEqual(['BTC ETH XRP SOL', 'Typed with the Korean keyboard layout: read as XRP, SOL, BTC.']);
      // the name of a row of buttons names it: clicking it presses nothing
      await evaluate(`document.querySelector('[data-setting=START_POSITION] button[data-v=SHORT]').click()`);
      await evaluate(`document.querySelector('[data-setting=START_POSITION] .set-name').click()`);
      expect(await evaluate(`document.querySelector('[data-setting=START_POSITION] [aria-checked=true]').textContent`)).toBe('SHORT');
      // each setting is named in words, with the name a setting file uses under it
      expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#setting-fields .set:not(.hidden)'), function (s) { return s.querySelector('.set-name').firstChild.textContent + ' / ' + s.querySelector('.set-key').textContent; })`)).toEqual([
        'Coin / COIN', 'Trading margin / TRADING_MARGIN', 'Start position / START_POSITION', 'RSI range / RSI_RANGE', 'Chart time / CHART_TIME', 'Stop on loss / STOP_ON_LOSS',
      ]);
      // a value nobody typed here (a pasted file, a bot's own, an example) is said to be wrong, never changed
      await evaluate(`(function () { document.getElementById('paste').open = true; document.getElementById('paste-text').value = ${JSON.stringify('TRADING_TYPE=DEMO_MULTI\nTRADING_MARGIN=20000\n')}; document.getElementById('paste-apply').click(); })()`);
      await waitFor(`document.getElementById('s-TRADING_MARGIN') && document.getElementById('s-TRADING_MARGIN').value === '20000'`, 'the pasted value');
      await evaluate(`(function () { var m = document.getElementById('s-TRADING_MARGIN'); m.focus(); m.dispatchEvent(new Event('blur')); })()`);
      expect(await field('TRADING_MARGIN')).toEqual(['20000', '', 'Out of the allowed range (> 0 and <= 10000).']);
      // a list of two stored with an empty place shows its two numbers, and the save says what is wrong with it
      await evaluate(`(function () { document.getElementById('paste').open = true; document.getElementById('paste-note').textContent = ''; document.getElementById('paste-text').value = ${JSON.stringify('TRADING_TYPE=DEMO_MULTI\nRSI_RANGE=[30,70,]\n')}; document.getElementById('paste-apply').click(); })()`);
      await waitFor(`/^Filled in/.test(document.getElementById('paste-note').textContent)`, 'the pasted pair'); // the high box showed 70 already: wait for the paste itself
      await evaluate(`document.getElementById('save').click()`);
      expect(await problems()).toContainEqual('RSI_RANGE: It is stored as [30,70,], which is not 2 values: type the numbers again.');
      await evaluate(`document.getElementById('cancel').click()`);
    });

    it('a running bot is edited with what a change does while it runs, and is restarted after asking', async () => {
      calls.length = 0;
      const def = findBot('demo-multi-1')!;
      const r = await startBot(def, { runtime: currentRuntime()!, strategy: requireStrategy(catalog, def.strategy), modules: EXCHANGES, settleMs: 300 });
      expect(r.started).toBe(true);
      started.add('demo-multi-1');
      await reloadListed();
      await press('demo-multi-1', 'edit');
      expect(await evaluate(`[document.getElementById('running-banner').classList.contains('hidden'), document.getElementById('running-banner').textContent]`)).toEqual([false, expect.stringMatching(/^This bot is running\. When you save, it reads the new settings at its next checkpoint/)]);
      expect(await evaluate(`[document.querySelector('[data-setting=STOP_ON_LOSS] .change').textContent, document.querySelector('#account-rows .change').textContent]`)).toEqual(['Changing it while it runs: Read at the next cycle.', 'A changed account takes effect when the bot is started again.']);
      // a change is saved, and the bot is shown with its monitor, where it can be restarted
      await evaluate(`(function () { document.getElementById('s-STOP_ON_LOSS').click(); document.getElementById('save').click(); })()`);
      await saved();
      expect(findBot('demo-multi-1')!.settings.STOP_ON_LOSS).toBe('true');
      expect(await said()).toMatch(/If you changed an account, press "Restart"/);
      expect([await hidden('monitor'), await hidden('mon-restart'), await hidden('mon-stop'), await hidden('mon-start')]).toEqual([false, false, false, true]);
      await evaluate(`document.getElementById('mon-restart').click()`);
      expect(await confirmLines()).toEqual(['Restart bot demo-multi-1?', 'It is stopped first; before it starts, you see once more what it starts with.']);
      await evaluate(`document.getElementById('mon-yes').click()`);
      // stopped, and the start is asked about like any other
      await waitFor(`!document.getElementById('mon-confirm').classList.contains('hidden') && /^Start bot/.test(document.getElementById('mon-confirm-text').textContent)`, 'the start question after the stop');
      expect(botStatus('demo-multi-1').state).not.toBe('running');
      await evaluate(`document.getElementById('mon-yes').click()`);
      await waitFor(`/^running/i.test(document.getElementById('mon-state').textContent) && !document.getElementById('mon-stop').disabled`, 'the bot to run again');
      expect(botStatus('demo-multi-1').state).toBe('running');
      expect(calls).toEqual(['stop demo-multi-1', 'preview demo-multi-1', 'preview demo-multi-1', 'start demo-multi-1']);
    });

    it('a pasted file for a test environment leaves the account to the person, also one that was chosen by itself', async () => {
      const paste = async (text: string) => {
        await evaluate(`(function () { document.getElementById('paste').open = true; document.getElementById('paste-text').value = ${JSON.stringify(text)}; document.getElementById('paste-apply').click(); })()`);
        await waitFor(`document.getElementById('paste-note').textContent.length > 0 && !document.getElementById('paste-apply').disabled`, 'the pasted text to be taken apart');
        return evaluate(`document.getElementById('paste-note').textContent`);
      };
      const demo = 'TRADING_TYPE=DEMO_MULTI\nBYBIT_TESTNET=true\nCOIN=[SOL]\n';
      // the strategy was chosen first: its one Bybit account was chosen by itself — and is taken back
      await evaluate(`document.getElementById('cancel').click()`);
      await evaluate(`document.getElementById('add-bot').click()`);
      await pick('DEMO_MULTI');
      expect((await fixedRows())[0]).toMatchObject({ chosen: 'default' });
      expect(await paste(demo)).toMatch(/The lines that choose an environment \(BYBIT_TESTNET\) were not taken/);
      expect((await fixedRows())[0]).toMatchObject({ chosen: '' });
      expect(await chips('COIN')).toBe('SOL');
      // the file chooses the strategy itself: no account is chosen for it
      await evaluate(`document.getElementById('cancel').click()`);
      await evaluate(`document.getElementById('add-bot').click()`);
      await paste(demo);
      expect([await evaluate(`document.getElementById('bot-strategy-pick').value`), (await fixedRows())[0].chosen]).toEqual(['DEMO_MULTI', '']);
      // and the pasted text is gone when the editor goes away without a save
      await evaluate(`(function () { document.getElementById('paste').open = true; document.getElementById('paste-text').value = 'BYBIT_SECRET_KEY=${PASTED_KEY}'; document.querySelector('.bot [data-act=watch]').click(); })()`);
      expect(await evaluate(`document.getElementById('paste-text').value`)).toBe('');
    });

    it('an exchange with no account yet: the key page opens beside this one, and the account is there when the person comes back', async () => {
      // no Bybit account any more (made-up keys of the earlier tests taken away)
      for (const profile of ['default', 'sub1']) for (const key of ['apiKey', 'secretKey']) unsetConfigValue('bybit', key, profile);
      const opened: string[] = [];
      const beside = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', kind: 'bots', allowControl: true, botControl: control, openKeys: async (exchange) => void opened.push(exchange) });
      try {
        await send('Page.navigate', { url: 'about:blank' });
        await send('Page.navigate', { url: beside.url });
        await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden')`, 'the page');
        await evaluate(`document.getElementById('add-bot').click()`);
        await pick('DEMO_MULTI');
        await waitFor(`document.querySelector('#account-rows [data-act=register]')`, 'the button that opens the key page');
        expect(await evaluate(`document.querySelector('#account-rows [data-act=register]').textContent`)).toBe('Register Bybit keys ↗');
        await evaluate(`document.querySelector('#account-rows [data-act=register]').click()`);
        await waitFor(`/key registration page opened in a new window/.test(document.getElementById('account-rows').textContent)`, 'the note');
        expect(opened).toEqual(['bybit']);
        // what was typed meanwhile stays
        await evaluate(`(function () { var i = document.getElementById('bot-label'); i.value = 'typed before'; i.dispatchEvent(new Event('input')); })()`);
        // the person registers the keys there (made-up values), then comes back to this page
        setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-id-000555', { secret: true });
        setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000666', { secret: true });
        await evaluate(`window.dispatchEvent(new Event('focus'))`);
        await waitFor(`!document.querySelector('#account-rows [data-act=register]')`, 'the account to be there');
        expect((await fixedRows())[0].choices).toContain('default');
        expect(await evaluate(`document.getElementById('bot-label').value`)).toBe('typed before');
        // where no browser can be opened (\`--no-open\`) the page says which command registers them
        unsetConfigValue('bybit', 'apiKey', 'default');
        unsetConfigValue('bybit', 'secretKey', 'default');
      } finally {
        beside.close();
      }
    });
  });
});
