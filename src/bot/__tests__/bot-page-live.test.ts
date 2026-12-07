import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { setConfigValue, unsetConfigValue } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';
import { startSetupSession, type SetupSession } from '../../setup/session';
import { saveBotFromPage } from '../forms';
import { settingsFile } from '../launch';
import { fetchRelease, installRuntime } from '../runtime';
import { botDir } from '../paths';
import { findBot, listBots } from '../store';
import { TEST_REPO, fakeReleaseServer, tempHome } from './fixture';

/**
 * Opt-in: the bot settings page in a real browser — `LIVE_BROWSER=1 npx vitest run src/bot/__tests__/bot-page-live.test.ts`.
 * A headless Chrome with a throwaway profile, driven over the DevTools protocol; a stand-in bot program in a temp
 * home; made-up keys. Nothing is started: the page defines bots and writes their setting files.
 */
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const enabled = !!process.env.LIVE_BROWSER && fs.existsSync(CHROME);
const PASTED_KEY = 'made-up-key-in-a-pasted-file-000777';

describe.skipIf(!enabled)('bot settings page in headless Chrome', () => {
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
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; message: ${await evaluate(`document.getElementById('msg').textContent`)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const rows = () =>
    evaluate(`Array.prototype.map.call(document.querySelectorAll('#bot-list .bot'), function (row) {
      return { name: row.querySelector('.name').textContent, what: row.querySelector('.what').textContent, state: row.querySelector('.st').textContent, open: row.classList.contains('on') };
    })`);
  const settings = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#setting-rows .line'), function (line) { var i = line.querySelectorAll('input'); return i[0].value + '=' + i[1].value; })`);
  const accounts = () => evaluate(`Array.prototype.map.call(document.querySelectorAll('#account-rows .line'), function (line) { var s = line.querySelectorAll('select'); return s[0].value + ':' + s[1].value; })`);
  const press = (bot: string, act: string) => evaluate(`document.querySelector('.bot[data-bot="${bot}"] [data-act="${act}"]').click()`);
  const saved = () => waitFor(`document.querySelectorAll('#msg p.ok').length >= 1 && !document.getElementById('save').disabled`, 'the save to finish');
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
    expect(await evaluate(`[document.title, document.getElementById('bot-strategy').value, document.getElementById('editor').classList.contains('hidden')]`)).toEqual(['2oolkit bot settings', 'DEMO_GRID', false]);
    await evaluate(`(function () { ${SET}
      type(document.getElementById('bot-name'), 'grid-btc');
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
    expect(findBot('grid-btc')).toMatchObject({ strategy: 'DEMO_GRID', accounts: { bybit: { exchange: 'bybit', profile: 'default' } }, settings: { COIN: 'BTC', TRADING_MARGIN: '100' } });
    expect(await rows()).toEqual([{ name: 'grid-btc', what: 'DEMO_GRID — Bybit · Default account', state: 'not started', open: false }]);
    // it says how the bot is started, and starts nothing itself
    expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#msg p'), function (p) { return p.textContent; }).join(' | ')`)).toMatch(/Bot grid-btc was created\..*To start it, tell your AI tool "start grid-btc"/);
    expect(await evaluate(`!!document.querySelector('[data-act="start"], [data-act="stop"]')`)).toBe(false);
    const html = await evaluate('document.documentElement.outerHTML');
    for (const key of ['made-up-bybit-key-id-000111', 'made-up-bybit-secret-000222']) expect(html).not.toContain(key);
  });

  it('edits a bot under its row, and copies it for another symbol', async () => {
    await press('grid-btc', 'edit');
    expect(await evaluate(`[document.getElementById('editor').previousElementSibling.getAttribute('data-bot'), document.getElementById('name-row').classList.contains('hidden')]`)).toEqual(['grid-btc', true]);
    expect([await settings(), await accounts()]).toEqual([['COIN=BTC', 'TRADING_MARGIN=100'], ['bybit:default']]);
    await evaluate(`(function () { ${SET} type(row(1)[1], '250'); document.getElementById('save').click(); })()`);
    await saved();
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '250' });
    expect(fs.readFileSync(settingsFile('grid-btc'), 'utf8')).toMatch(/^TRADING_MARGIN=250$/m);

    await press('grid-btc', 'copy');
    expect(await evaluate(`[document.getElementById('bot-name').value, document.getElementById('bot-strategy').value]`)).toEqual(['grid-btc-2', 'DEMO_GRID']);
    await evaluate(`(function () { ${SET} type(document.getElementById('bot-name'), 'grid-eth'); type(row(0)[1], 'ETH'); document.getElementById('save').click(); })()`);
    await saved();
    expect(listBots().map((b) => `${b.name}:${b.settings.COIN}:${b.settings.TRADING_MARGIN}`)).toEqual(['grid-btc:BTC:250', 'grid-eth:ETH:250']);
    expect((await rows()).map((r: { name: string }) => r.name)).toEqual(['grid-btc', 'grid-eth']);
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
    await evaluate(`(function () { ${SET} type(document.getElementById('bot-name'), 'arb-sol'); document.getElementById('save').click(); })()`);
    await saved();
    expect(findBot('arb-sol')).toMatchObject({ strategy: 'DEMO_ARB', settings: { COIN: 'SOL', TRADING_MARGIN: '50', GRID_COUNT: '20' } });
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
    await waitFor(`document.querySelector('#msg p.bad') && !document.getElementById('save').disabled`, 'the refusal');
    expect(await evaluate(`document.querySelector('#msg p.bad').textContent`)).toMatch(/bybit:sub1 is missing secretKey/);
    expect(findBot('on-sub1')!.accounts).toEqual({ bybit: { exchange: 'bybit', profile: 'sub1' } });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-000444', { profile: 'sub1', secret: true });

    // changed elsewhere while the page was open on it: the page's old copy is not saved over it, and the page shows the bot as it is
    await reload();
    await press('grid-btc', 'edit');
    saveBotFromPage(EXCHANGES, { name: 'grid-btc', accounts: { bybit: 'default' }, settings: { COIN: 'BTC', TRADING_MARGIN: '999', LEVERAGE: '4' }, updatedAt: findBot('grid-btc')!.updatedAt });
    // text that was pasted and never used must not survive the save either
    await evaluate(`(function () { ${SET} document.getElementById('paste').open = true; document.getElementById('paste-text').value = 'BYBIT_SECRET_KEY=${PASTED_KEY}'; type(row(1)[1], '1'); document.getElementById('save').click(); })()`);
    await waitFor(`document.querySelector('#msg p.bad') && !document.getElementById('save').disabled`, 'the conflict');
    expect(await evaluate(`[document.querySelector('#msg p.bad').textContent, document.getElementById('paste-text').value]`)).toEqual([expect.stringMatching(/was changed elsewhere since this page read it/), '']);
    expect(findBot('grid-btc')!.settings).toEqual({ COIN: 'BTC', TRADING_MARGIN: '999', LEVERAGE: '4' });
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
    await press('arb-sol', 'remove');
    expect(findBot('arb-sol')).toBeDefined();
    await evaluate(`(function () { window.__asked = ''; window.confirm = function (q) { window.__asked = q; return true; }; })()`);
    await press('arb-sol', 'remove');
    await saved();
    expect(await evaluate('window.__asked')).toBe('Delete bot arb-sol? Its settings, its logs and the files it wrote are deleted too.');
    expect(listBots().map((b) => b.name)).toEqual(['grid-btc', 'grid-eth']);
    await evaluate(`document.getElementById('finish').click()`);
    await waitFor(`!document.getElementById('final').classList.contains('hidden')`, 'the closing message');
    const summary = await session.done;
    expect(summary.reason).toBe('finished');
    expect(summary.bots).toEqual([
      { name: 'grid-btc', what: 'created' },
      { name: 'grid-eth', what: 'created' },
      { name: 'arb-sol', what: 'removed' },
      { name: 'only-b', what: 'changed' }, // changed on the page; that it was removed afterwards happened outside of it
    ]);
  });
});
