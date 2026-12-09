import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { listProfiles, resolveCredentials, setConfigValue } from '../../core/config';
import { EXCHANGES, findExchange } from '../../exchanges/registry';
import { startSetupSession, type SetupSession } from '../session';

/**
 * Opt-in: the registration page in a real browser — `LIVE_BROWSER=1 npx vitest run src/setup/__tests__/browser-live.test.ts`.
 * Starts a headless Chrome (`CHROME_PATH`, default: the macOS install location) with a throwaway profile directory and
 * drives it over the DevTools protocol (no browser-automation dependency). Values are made up; the store is a temp home.
 */
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const enabled = !!process.env.LIVE_BROWSER && fs.existsSync(CHROME);

const API_KEY = 'made-up-api-key-0123456789';
const SECRET = 'made-up-secret-key-ABCDEFGH';
const PASSPHRASE = 'made-up-passphrase-42';
const PEM = '-----BEGIN PRIVATE KEY-----\nMADEUPmadeupMADEUPmadeup0123\nmadeupMADEUPmadeupMADEUP4567\n-----END PRIVATE KEY-----';

describe.skipIf(!enabled)('key registration page in headless Chrome', () => {
  let home: string;
  let profileDir: string;
  let chrome: ChildProcess;
  let ws: WebSocket;
  let session: SetupSession;
  let other: http.Server;
  let otherHits = 0;
  let userAgent = '';
  let nextId = 0;
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>(); // eslint-disable-line @typescript-eslint/no-explicit-any

  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> => // eslint-disable-line @typescript-eslint/no-explicit-any
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, { resolve, reject });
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
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; message: ${await evaluate(`document.getElementById('msg').textContent + ' / ' + document.getElementById('final').textContent`)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const setLanguage = (acceptLanguage: string) => send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage });
  const openPage = async (url: string) => {
    await send('Page.navigate', { url });
    await waitFor(`document.readyState === 'complete' && (!document.getElementById('app').classList.contains('hidden') || !document.getElementById('final').classList.contains('hidden'))`, 'the page to load');
  };
  const SET = `function set(id, v) { var e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }
               function pick(id, v) { var e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }`;
  const saved = () => waitFor(`document.querySelectorAll('#msg p.ok').length >= 1 && !document.getElementById('save').disabled`, 'the save to finish');
  /** The registered accounts the page lists for the exchange that is selected. */
  const accounts = () =>
    evaluate(`Array.prototype.map.call(document.querySelectorAll('#account-list .acct'), function (row) {
      var text = function (cls) { var e = row.querySelector('.' + cls); return e ? e.textContent : null; };
      return { profile: row.getAttribute('data-profile'), name: text('name'), id: text('id'), state: text('st'), open: row.classList.contains('on'), buttons: Array.prototype.map.call(row.querySelectorAll('button'), function (b) { return b.textContent; }).join(' | ') };
    })`);
  const hidden = (id: string) => evaluate(`document.getElementById(${JSON.stringify(id)}).classList.contains('hidden')`);
  /** Where the fields are: closed, right under an account's row, or below the list (a new or a first account). */
  const editor = () =>
    evaluate(`(function () {
      var e = document.getElementById('editor');
      if (e.classList.contains('hidden')) return 'closed';
      var before = e.previousElementSibling;
      return e.classList.contains('inline') ? 'under ' + (before && before.getAttribute('data-profile')) : 'below the list';
    })()`);
  const press = (profile: string, act: 'edit' | 'delete') => evaluate(`document.querySelector('.acct[data-profile="${profile}"] [data-act="${act}"]').click()`);

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-browser-home-'));
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-browser-chrome-'));
    process.env.TOOLKIT_HOME = home;

    other = http.createServer((_req, res) => {
      otherHits += 1;
      res.end('other');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));

    chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const browserWs = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error(`Chrome did not report a DevTools address: ${buf.slice(-400)}`)), 20_000);
      chrome.stderr!.on('data', (c: Buffer) => {
        buf += c.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      chrome.on('error', reject);
    });
    const port = new URL(browserWs).port;
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as { id?: number; result?: unknown; error?: { message: string } };
      const w = msg.id === undefined ? undefined : waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id!);
      if (msg.error) w.reject(new Error(msg.error.message));
      else w.resolve(msg.result);
    });
    await send('Page.enable');
    await send('Runtime.enable');
    userAgent = await evaluate('navigator.userAgent');
    await setLanguage('en-US');
    session = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', exchange: 'okx' });
  }, 60_000);

  afterAll(async () => {
    session?.close();
    ws?.close();
    chrome?.kill();
    await new Promise<void>((r) => (other ? other.close(() => r()) : r()));
    await new Promise((r) => setTimeout(r, 300)); // Chrome lets go of its profile directory
    for (const dir of [home, profileDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('loads, takes the token out of the address bar and shows the requested exchange', async () => {
    await openPage(session.url);
    await waitFor(`document.getElementById('f-secretKey')`, 'the fields');
    expect(await evaluate('location.href')).toBe(`http://127.0.0.1:${session.port}/`);
    expect(await evaluate('document.title')).toBe('2oolkit key registration');
    expect(await evaluate(`document.getElementById('exchange').value`)).toBe('okx');
    expect(await evaluate(`document.getElementById('exchange').options.length`)).toBe(16);
    expect(await evaluate(`[document.getElementById('f-apiKey').type, document.getElementById('f-secretKey').type, document.getElementById('f-passphrase').type]`)).toEqual(['text', 'password', 'password']);
    // where the keys go, in one plain sentence; which file is a hover away, not in the text
    expect(await evaluate(`[document.getElementById('lead').textContent, document.getElementById('lead').title]`)).toEqual([
      'Keys you enter are stored only on this computer, in a file that only you can read. They are never sent to an AI conversation or to any server.',
      path.join(home, 'config.json'),
    ]);
    // Only what the usual way to use the exchange needs: no environment switch, no host, and no "advanced" part.
    expect(await evaluate(`[!!document.getElementById('f-env'), !!document.getElementById('f-baseUrl'), !!document.getElementById('advanced'), !!document.getElementById('profile')]`)).toEqual([false, false, false, false]);
    // Nothing is registered yet: no list, no choice to make and nothing to go back to — only the fields of a first account.
    expect([await hidden('accounts'), await hidden('form-title'), await hidden('cancel'), await accounts(), await editor()]).toEqual([true, true, true, [], 'below the list']);
  });

  it('says how to get the key of the exchange that is shown: steps, the exchange’s own pages, and the partner link named as one', async () => {
    const help = () =>
      evaluate(`(function () {
        var a = function (id) { var e = document.getElementById(id); return e.classList.contains('hidden') ? null : { text: e.textContent, href: e.href, target: e.target, rel: e.rel }; };
        return {
          shown: !document.getElementById('help').classList.contains('hidden'),
          open: document.getElementById('help').open,
          summary: document.getElementById('help-summary').textContent,
          steps: Array.prototype.map.call(document.querySelectorAll('#help-steps li'), function (li) { return li.textContent; }),
          manage: a('help-manage'), guide: a('help-guide'), docs: a('docs'),
          signup: document.getElementById('signup-row').classList.contains('hidden') ? null : a('help-signup'),
          partner: document.getElementById('help-partner').classList.contains('hidden') ? null : document.getElementById('help-partner').textContent,
        };
      })()`);
    const pick = async (exchange: string) => {
      await evaluate(`(function () { var s = document.getElementById('exchange'); s.value = ${JSON.stringify(exchange)}; s.dispatchEvent(new Event('change')); })()`);
      await waitFor(`document.getElementById('help-summary').textContent.indexOf(${JSON.stringify(EXCHANGES.find((ex) => ex.id === exchange)!.name)}) >= 0`, `the help of ${exchange}`);
      return help();
    };
    const okx = EXCHANGES.find((ex) => ex.id === 'okx')!.keyHelp!;
    const shown = await pick('okx');
    expect(shown).toMatchObject({
      shown: true,
      open: true, // nothing is registered yet
      steps: okx.steps,
      manage: { href: okx.manage, text: 'Create the key at OKX ↗', target: '_blank', rel: 'noopener noreferrer' },
      guide: { href: okx.guide, text: 'Official guide ↗' },
      // where to sign up sits next to the exchange, with its two-word tag; the box is about the key only
      signup: { href: okx.signup!.url, text: 'Sign up at OKX ↗' },
      partner: 'partner link',
      summary: 'OKX: how to get a key',
      // one button to the exchange's key page; its guide and the developer documentation are small links beside it
      docs: { text: 'API docs ↗', target: '_blank', rel: 'noopener noreferrer' },
    });
    // a field is named the way the exchange writes it; its name in the program and what it is are a hover away
    expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#fields label'), function (l) { return [l.textContent, l.title.split(' — ')[0]]; })`)).toEqual([['API Key', 'apiKey'], ['Secret Key', 'secretKey'], ['Passphrase', 'passphrase']]);
    expect(await evaluate(`document.querySelectorAll('#fields .badge, #fields .desc, #help .safety').length`)).toBe(0);
    // for a first account the how-to comes before the fields — in the page itself, so the keyboard goes the way the eye does
    expect(await evaluate(`document.getElementById('help').nextElementSibling === document.getElementById('fields')`)).toBe(true);
    expect(await evaluate(`[!!document.querySelector('.tip'), document.getElementById('signup-row').parentElement.className, document.getElementById('help').contains(document.getElementById('help-signup'))]`)).toEqual([false, 'head', false]);
    // an exchange whose sign-up link is its own: no partner note
    const upbit = EXCHANGES.find((ex) => ex.id === 'upbit')!.keyHelp!;
    expect(await pick('upbit')).toMatchObject({ steps: upbit.steps, guide: { href: upbit.guide }, signup: { href: new URL(upbit.signup!.url).href }, partner: null });
    await pick('okx');
  });

  it('saves typed keys to the store and keeps none of them on the page', async () => {
    await evaluate(`(function () { ${SET} set('f-apiKey', ${JSON.stringify(API_KEY)}); set('f-secretKey', ${JSON.stringify(SECRET)}); set('f-passphrase', ${JSON.stringify(PASSPHRASE)});
      var note = document.querySelector('#f-secretKey + .state').textContent; document.getElementById('save').click(); return note; })()`).then((note) => expect(note).toBe(`${SECRET.length} characters`));
    await saved();
    const creds = resolveCredentials('okx', findExchange('okx')!.credentials, 'default');
    expect([creds.apiKey, creds.secretKey, creds.passphrase]).toEqual([API_KEY, SECRET, PASSPHRASE]);
    expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#msg p'), function (p) { return p.textContent; })`)).toEqual(['Saved: API Key, Secret Key, Passphrase', 'Every required item is registered. Press Done below, then go back to where you were (Claude or the terminal).']);
    // The account is complete: the fields close, and the list shows it with what tells it apart and what can be done with it.
    expect(await editor()).toBe('closed');
    expect(await accounts()).toEqual([{ profile: 'default', name: 'Default account', id: 'API Key made…6789', state: 'ready', open: false, buttons: 'Edit | Delete' }]);
    expect(await evaluate(`document.getElementById('fields').children.length`)).toBe(0);
    const html = await evaluate('document.documentElement.outerHTML');
    for (const value of [API_KEY, SECRET, PASSPHRASE]) expect(html).not.toContain(value);

    // Edit opens the fields right under the row. A stored value is never in them: a key id by its ends, a long secret
    // by its ends, a passphrase not at all.
    await press('default', 'edit');
    await waitFor(`document.getElementById('f-secretKey') && document.getElementById('f-apiKey').placeholder === 'made…6789'`, 'the fields of the account');
    expect(await editor()).toBe('under default');
    expect((await accounts())[0]).toMatchObject({ open: true, buttons: 'Close | Delete' });
    // The account looks loaded and tells which key it is: its key id and its secret key by their ends, its passphrase
    // as dots. A picture of what is stored, shown in the place of a value — the page has no value, and the inputs
    // themselves are empty.
    const dots = '•'.repeat(12);
    const secretPicture = `${SECRET.slice(0, 4)}••••••••${SECRET.slice(-4)}`;
    const fields = () => evaluate(`['f-apiKey', 'f-secretKey', 'f-passphrase'].map(function (id) { var e = document.getElementById(id); return [e.placeholder, e.type, e.classList.contains('stored'), e.value]; })`);
    expect(await fields()).toEqual([['made…6789', 'text', true, ''], [secretPicture, 'password', true, ''], [dots, 'password', true, '']]);
    expect(await evaluate(`[getComputedStyle(document.getElementById('f-secretKey'), '::placeholder').color === getComputedStyle(document.getElementById('f-secretKey')).color, getComputedStyle(document.querySelector('#f-apiKey + .state')).display]`)).toEqual([true, 'none']);
    // a field in use says what typing does; left again, the picture is back
    expect(await evaluate(`(function () { var e = document.getElementById('f-secretKey'); e.dispatchEvent(new Event('focus')); var during = [e.placeholder, e.classList.contains('stored')]; e.dispatchEvent(new Event('blur')); return [during, [e.placeholder, e.classList.contains('stored')]]; })()`)).toEqual([['Type a new value to replace it', false], [secretPicture, true]]);
    // an account whose keys are in is not told how to get one, and nobody who has an account is asked to sign up
    expect(await evaluate(`[document.getElementById('help').classList.contains('hidden'), document.getElementById('signup-row').classList.contains('hidden')]`)).toEqual([true, true]);
    // the exchange is marked in the list with a mark that is green by itself
    expect(await evaluate(`document.getElementById('exchange').selectedOptions[0].textContent`)).toBe('OKX  ✅');
    // Saving with nothing typed changes nothing and says so.
    await evaluate(`document.getElementById('save').click()`);
    expect(await evaluate(`document.querySelector('#msg p').textContent`)).toBe('Nothing was entered.');
    // A value that got into a key field in silence (a fill-in tool) looks like the picture next to it: it is not sent.
    await evaluate(`(function () { document.getElementById('f-passphrase').value = 'made-up-filled-in-0000'; document.getElementById('save').click(); })()`);
    expect(await evaluate(`document.querySelector('#msg p').textContent`)).toBe('Nothing was entered.');
    await evaluate(`(function () { document.getElementById('f-passphrase').value = ''; })()`);
    const after = resolveCredentials('okx', findExchange('okx')!.credentials, 'default');
    expect([after.apiKey, after.secretKey, after.passphrase]).toEqual([API_KEY, SECRET, PASSPHRASE]);
    // one field typed in replaces that one alone
    await evaluate(`(function () { ${SET} set('f-passphrase', 'made-up-new-passphrase-77'); document.getElementById('save').click(); })()`);
    await saved();
    const replaced = resolveCredentials('okx', findExchange('okx')!.credentials, 'default');
    expect([replaced.apiKey, replaced.secretKey, replaced.passphrase]).toEqual([API_KEY, SECRET, 'made-up-new-passphrase-77']);
    await press('default', 'edit');
    await waitFor(`document.getElementById('f-passphrase')`, 'the fields again');
    await evaluate(`(function () { ${SET} set('f-passphrase', ${JSON.stringify(PASSPHRASE)}); document.getElementById('save').click(); })()`);
    await saved();
    await press('default', 'edit');
    await waitFor(`document.getElementById('f-secretKey')`, 'the fields once more');
    await evaluate(`document.getElementById('cancel').click()`);
    expect(await editor()).toBe('closed');
  });

  it('adds another account, which stays open while something required is missing', async () => {
    await evaluate(`document.getElementById('add-account').click()`);
    expect([await editor(), await hidden('new-profile-row'), await evaluate(`document.getElementById('l-new-profile').textContent`), await hidden('form-title'), await hidden('cancel')]).toEqual(['below the list', false, 'New account name', true, false]);
    // a new account has no key yet: the how-to is one quiet line under its fields (an account is registered already)
    const quietLine = `[document.getElementById('help').classList.contains('hidden'), document.getElementById('help').open, document.getElementById('editor').classList.contains('known'), document.getElementById('fields').nextElementSibling === document.getElementById('help')]`;
    expect(await evaluate(quietLine)).toEqual([false, false, true, true]);
    await evaluate(`(function () { ${SET} set('new-profile', 'sub1'); set('f-apiKey', 'made-up-second-key-id-0042'); set('f-secretKey', ${JSON.stringify(SECRET)}); document.getElementById('save').click(); })()`);
    await saved();
    expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'sub1').apiKey).toBe('made-up-second-key-id-0042');
    expect(await accounts()).toEqual([
      { profile: 'default', name: 'Default account', id: 'API Key made…6789', state: 'ready', open: false, buttons: 'Edit | Delete' },
      { profile: 'sub1', name: 'sub1', id: 'API Key made…0042', state: 'missing: Passphrase', open: true, buttons: 'Close | Delete' },
    ]);
    expect(await editor()).toBe('under sub1');
    // it still lacks a key: the quiet line stays
    expect(await evaluate(quietLine)).toEqual([false, false, true, true]);
    const html = await evaluate('document.documentElement.outerHTML');
    for (const value of [API_KEY, SECRET, PASSPHRASE, 'made-up-second-key-id-0042']) expect(html).not.toContain(value);
    await press('sub1', 'edit'); // "Close"
    expect(await editor()).toBe('closed');

    // A name that is not allowed never reaches the server.
    await evaluate(`(function () { ${SET} document.getElementById('add-account').click(); set('new-profile', 'Bad Name'); set('f-apiKey', 'x'); document.getElementById('save').click(); })()`);
    expect(await evaluate(`document.querySelector('#msg p').textContent`)).toMatch(/^An account name starts with/);
    expect(listProfiles().map((p) => `${p.exchange}:${p.profile}`).sort()).toEqual(['okx:default', 'okx:sub1']);
    await evaluate(`document.getElementById('cancel').click()`);
    expect(await editor()).toBe('closed');
  });

  it('says under a key what looks like a slip of the copy or of the keyboard, and still sends what was typed', async () => {
    await evaluate(`document.getElementById('add-account').click()`);
    const warn = (id: string) => evaluate(`document.querySelector('#${id} ~ .warn').textContent`);
    const put = (id: string, value: string) => evaluate(`(function () { ${SET} set('${id}', ${JSON.stringify(value)}); })()`);
    await put('f-apiKey', '"made-up-quoted-key-id-0099"');
    expect(await warn('f-apiKey')).toBe('It starts and ends with quotes. If they came with the copy, remove them.');
    await put('f-apiKey', 'OKX_API_KEY=made-up-key-id-0099');
    expect(await warn('f-apiKey')).toBe('It starts with a name and =. Enter only what comes after the =.');
    await put('f-apiKey', 'made-up key-id-0099');
    expect(await warn('f-apiKey')).toBe('It has a space inside. Check that nothing else was copied with it.');
    await put('f-apiKey', '\u3141\u3141made-up-key-id-0099'); // typed while the keyboard was set to Korean
    expect(await warn('f-apiKey')).toBe('It has Korean letters, and keys use Latin ones. Was the keyboard set to Korean?');
    // the same value in two fields: both say so; a passphrase may have spaces
    await put('f-apiKey', 'made-up-same-value-0099');
    await put('f-secretKey', 'made-up-same-value-0099');
    await put('f-passphrase', 'two made-up words');
    expect([await warn('f-apiKey'), await warn('f-secretKey'), await warn('f-passphrase')]).toEqual(['Same as Secret Key. Each field takes its own value.', 'Same as API Key. Each field takes its own value.', '']);
    await put('f-secretKey', 'made-up-other-value-0099');
    expect([await warn('f-apiKey'), await warn('f-secretKey')]).toEqual(['', '']);
    // nothing in a key is changed by the page: what is in the field is what was typed
    expect(await evaluate(`document.getElementById('f-passphrase').value`)).toBe('two made-up words');
    // the name of a new account is written the way it has to be, and the page says so
    await evaluate(`(function () { ${SET} set('new-profile', 'Sub 2'); document.getElementById('new-profile').dispatchEvent(new Event('blur')); })()`);
    expect(await evaluate(`[document.getElementById('new-profile').value, document.getElementById('new-profile-note').textContent]`)).toEqual(['sub-2', 'Written as sub-2: lowercase letters, digits, - and _.']);
    // a name that still cannot be one is said when the field is left, not only at the save
    await evaluate(`(function () { ${SET} set('new-profile', '\ubd80\uacc4\uc815'); document.getElementById('new-profile').dispatchEvent(new Event('blur')); })()`);
    expect(await evaluate(`[document.getElementById('new-profile-note').classList.contains('err'), document.getElementById('new-profile-note').textContent.slice(0, 27)]`)).toEqual([true, 'An account name starts with']);
    // the name of an account that is there already: said when the field is left, and Save sends nothing — a new
    // account's fields show none of that account's keys, so nothing else would warn that they are replaced
    await evaluate(`(function () { ${SET} set('new-profile', 'Default'); document.getElementById('new-profile').dispatchEvent(new Event('blur')); })()`);
    expect(await evaluate(`[document.getElementById('new-profile').value, document.getElementById('new-profile-note').textContent]`)).toEqual(['default', 'An account named default is already registered here. To change its keys, press Edit on its row.']);
    await evaluate(`document.getElementById('save').click()`);
    expect(await evaluate(`document.querySelector('#msg p').textContent`)).toBe('An account named default is already registered here. To change its keys, press Edit on its row.');
    expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'default').apiKey).toBe(API_KEY);
    // the required fields are marked (by the style sheet: the label's text stays the setting's name)
    expect(await evaluate(`Array.prototype.map.call(document.querySelectorAll('#fields label.req'), function (l) { return l.textContent; })`)).toEqual(['API Key', 'Secret Key', 'Passphrase']);
    await evaluate(`document.getElementById('cancel').click()`);
    expect(await editor()).toBe('closed');
    expect(listProfiles().map((p) => `${p.exchange}:${p.profile}`).sort()).toEqual(['okx:default', 'okx:sub1']);
  });

  it('shows a setting that is not on the page only where it holds a value, and keeps a pasted multi-line key whole', async () => {
    // A PEM key is not offered for a new Binance account (it is set in a terminal) ...
    await evaluate(`(function () { ${SET} pick('exchange', 'binance'); })()`);
    await waitFor(`document.getElementById('help-summary').textContent.indexOf('Binance') >= 0 && document.getElementById('f-secretKey')`, 'the Binance fields');
    expect(await evaluate(`[!!document.getElementById('f-privateKey'), !!document.getElementById('f-futuresApiKey')]`)).toEqual([false, false]);
    expect([await hidden('accounts'), await editor()]).toEqual([true, 'below the list']);
    // ... but one that is stored is shown with the account, and can be replaced there.
    setConfigValue('binance', 'apiKey', API_KEY, { profile: 'sub1', secret: true });
    setConfigValue('binance', 'privateKey', '-----BEGIN PRIVATE KEY-----\nmade-up-earlier-key\n-----END PRIVATE KEY-----', { profile: 'sub1', secret: true });
    await send('Page.reload');
    await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.getElementById('exchange').options.length === 16`, 'the reloaded page');
    await evaluate(`(function () { ${SET} pick('exchange', 'binance'); })()`);
    await waitFor(`document.querySelector('.acct[data-profile="sub1"]')`, 'the stored Binance account');
    // an exchange with an account shows the list alone: nothing opens by itself
    expect(await accounts()).toEqual([{ profile: 'sub1', name: 'sub1', id: 'API Key made…6789', state: 'ready', open: false, buttons: 'Edit | Delete' }]);
    expect(await editor()).toBe('closed');
    await press('sub1', 'edit');
    await waitFor(`document.getElementById('f-privateKey')`, 'the fields of the stored account');
    expect(await evaluate(`[!!document.getElementById('f-privateKey'), !!document.getElementById('f-futuresApiKey')]`)).toEqual([true, false]);
    const pasted = await evaluate(`(function () {
      var input = document.getElementById('f-privateKey');
      var data = new DataTransfer(); data.setData('text', ${JSON.stringify(`${PEM}\n`)});
      var ev = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      input.dispatchEvent(ev);
      return [ev.defaultPrevented, input.value.indexOf('\\n'), document.querySelector('#f-privateKey + .state').textContent];
    })()`);
    expect(pasted).toEqual([true, -1, `${PEM.length} characters · multi-line key, 4 lines`]);
    await evaluate(`document.getElementById('save').click()`);
    await saved();
    expect(resolveCredentials('binance', findExchange('binance')!.credentials, 'sub1').privateKey).toBe(PEM);
    expect(await editor()).toBe('closed');
  });

  it('Save and Delete act only on the exchange the screen was drawn for — not on the one that was picked a moment ago', async () => {
    // Two exchanges with an account of the same name and the same field names.
    setConfigValue('bybit', 'apiKey', 'made-up-bybit-key-id-2222', { profile: 'sub1', secret: true });
    setConfigValue('bybit', 'secretKey', 'made-up-bybit-secret-3333', { profile: 'sub1', secret: true });
    await send('Page.reload');
    await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.getElementById('exchange').options.length === 16`, 'the reloaded page');
    await evaluate(`(function () { ${SET} pick('exchange', 'bybit'); })()`);
    // the list is emptied the moment another exchange is picked: a row that is there belongs to the one that is selected
    await waitFor(`document.getElementById('exchange').value === 'bybit' && (document.querySelector('.acct[data-profile="sub1"] .id') || {}).textContent === 'API Key made…2222'`, 'the Bybit account');
    await press('sub1', 'edit');
    await waitFor(`document.getElementById('f-apiKey')`, 'the Bybit fields');
    // A key is typed for Bybit; then Binance is picked, and its answer is slow.
    await evaluate(`(function () { ${SET}
      set('f-apiKey', 'typed-for-bybit-key-0000'); set('f-secretKey', 'typed-for-bybit-secret-1111');
      window.__save = document.getElementById('save');
      window.__delete = document.querySelector('.acct[data-profile="sub1"] [data-act="delete"]');
      window.confirm = function () { return true; };
      window.__sent = []; window.__held = [];
      var real = window.__realFetch = window.fetch;
      window.fetch = function (address, options) {
        window.__sent.push(String(address));
        if (String(address).indexOf('/api/profile') === 0) return new Promise(function (resolve) { window.__held.push(function () { resolve(real(address, options)); }); });
        return real(address, options);
      };
      pick('exchange', 'binance');
    })()`);
    // Until the answer is there the screen shows neither the old list nor the old fields ...
    expect([await editor(), await accounts(), await evaluate(`document.getElementById('fields').children.length`)]).toEqual(['closed', [], 0]);
    // ... and the buttons that were drawn for Bybit do nothing, however they are reached.
    await evaluate(`(function () { window.__save.click(); window.__delete.click(); })()`);
    await new Promise((r) => setTimeout(r, 150));
    expect(((await evaluate('window.__sent')) as string[]).filter((address) => /\/api\/(save|remove)/.test(address))).toEqual([]);
    await evaluate(`(function () { window.__held.forEach(function (go) { go(); }); window.__held = []; })()`);
    await waitFor(`document.getElementById('exchange').value === 'binance' && (document.querySelector('.acct[data-profile="sub1"] .id') || {}).textContent === 'API Key made…6789'`, 'the Binance account');
    expect(await accounts()).toEqual([{ profile: 'sub1', name: 'sub1', id: 'API Key made…6789', state: 'ready', open: false, buttons: 'Edit | Delete' }]);
    // nothing typed for Bybit reached Binance, and neither account was deleted
    expect(resolveCredentials('binance', findExchange('binance')!.credentials, 'sub1').apiKey).toBe(API_KEY);
    expect(resolveCredentials('bybit', findExchange('bybit')!.credentials, 'sub1').apiKey).toBe('made-up-bybit-key-id-2222');
    // The same when the answer never comes: the screen stays empty, and Save has nothing to save.
    await evaluate(`(function () { ${SET} pick('exchange', 'bybit'); })()`);
    await evaluate(`(function () { window.__save.click(); })()`);
    expect([await editor(), await accounts()]).toEqual(['closed', []]);
    expect(((await evaluate('window.__sent')) as string[]).filter((address) => /\/api\/(save|remove)/.test(address))).toEqual([]);
    await evaluate(`(function () { ${SET} window.__held = []; pick('exchange', 'binance'); window.__held.forEach(function (go) { go(); }); })()`);
    await waitFor(`document.getElementById('exchange').value === 'binance' && (document.querySelector('.acct[data-profile="sub1"] .id') || {}).textContent === 'API Key made…6789'`, 'the Binance account again');
    // An exchange with no account opens the fields of a first one at once: until its answer is there the box says how
    // to get this exchange's key, not the one before, and no field of another exchange is on the screen.
    await evaluate(`(function () { ${SET} window.__held = []; pick('exchange', 'upbit'); })()`);
    expect([await editor(), await evaluate(`document.getElementById('help-summary').textContent`), await evaluate(`document.getElementById('fields').children.length`)]).toEqual(['below the list', 'Upbit: how to get a key', 0]);
    await evaluate(`(function () { window.__held.forEach(function (go) { go(); }); window.__held = []; })()`);
    await waitFor(`document.getElementById('f-accessKey')`, 'the Upbit fields');
    await evaluate(`(function () { ${SET} pick('exchange', 'binance'); window.__held.forEach(function (go) { go(); }); window.__held = []; })()`);
    await waitFor(`document.getElementById('exchange').value === 'binance' && (document.querySelector('.acct[data-profile="sub1"] .id') || {}).textContent === 'API Key made…6789'`, 'the Binance account once more');
    await evaluate(`(function () { window.fetch = window.__realFetch; })()`); // the page talks to its server directly again
  });

  it('runs under its content policy: no outside request, no injected script', async () => {
    const outcome = await evaluate(`fetch('http://127.0.0.1:${(other.address() as AddressInfo).port}/').then(function () { return 'sent'; }, function () { return 'blocked'; })`);
    expect(outcome).toBe('blocked');
    expect(otherHits).toBe(0);
    expect(await evaluate(`(function () { var s = document.createElement('script'); s.textContent = 'window.__injected = 1'; document.body.appendChild(s); return typeof window.__injected; })()`)).toBe('undefined');
  });

  it('deletes an account from its row, after asking', async () => {
    await evaluate(`(function () { window.confirm = function () { return false; }; })()`);
    await press('sub1', 'delete');
    expect(listProfiles().some((p) => p.exchange === 'binance')).toBe(true);
    await evaluate(`(function () { window.__asked = ''; window.confirm = function (q) { window.__asked = q; return true; }; })()`);
    await press('sub1', 'delete');
    await saved();
    expect(await evaluate('window.__asked')).toBe('Delete every stored key of Binance / sub1? This cannot be undone.');
    expect(await evaluate(`document.querySelector('#msg p').textContent`)).toBe('Deleted.');
    expect(listProfiles().map((p) => `${p.exchange}:${p.profile}`).sort()).toEqual(['bybit:sub1', 'okx:default', 'okx:sub1']);
    // nothing is registered for the exchange any more: the list is gone, the fields of a first account are shown
    await waitFor(`document.getElementById('accounts').classList.contains('hidden') && document.getElementById('f-secretKey') && !document.getElementById('f-privateKey')`, 'the empty exchange');
    expect([await accounts(), await editor()]).toEqual([[], 'below the list']);
  });

  it('survives a reload (token kept for the tab), speaks English in a Korean browser too, and closes on Done', async () => {
    await setLanguage('ko-KR');
    await send('Page.reload');
    await waitFor(`document.readyState === 'complete' && !document.getElementById('app').classList.contains('hidden') && document.getElementById('save').textContent === 'Save'`, 'the reloaded page');
    expect(await evaluate('document.title')).toBe('2oolkit key registration');
    expect(await evaluate('document.documentElement.lang')).toBe('en');
    // the product speaks English only (owner, 2026-12-08): not a word of Korean in the page, whatever the browser's language
    expect(await evaluate(`/[\\uac00-\\ud7a3]/.test(document.documentElement.outerHTML)`)).toBe(false);
    await evaluate(`document.getElementById('finish').click()`);
    await waitFor(`!document.getElementById('final').classList.contains('hidden')`, 'the closing message');
    expect(await evaluate(`[document.getElementById('final').textContent, document.getElementById('app').classList.contains('hidden'), document.getElementById('safe').classList.contains('hidden')]`)).toEqual(['Done. You can close this window.', true, true]);
    expect((await session.done).reason).toBe('finished');
    expect(await evaluate(`sessionStorage.getItem('2oolkit-setup')`)).toBe(null);
  });

  it('an address without a token, or one whose session is over, only says so', async () => {
    const next = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test' });
    try {
      await openPage(`http://127.0.0.1:${next.port}/`);
      expect(await evaluate(`[document.getElementById('app').classList.contains('hidden'), document.getElementById('final').textContent.slice(0, 12)]`)).toEqual([true, 'This page ha']);
      await openPage(`http://127.0.0.1:${next.port}/#${'x'.repeat(43)}`);
      await waitFor(`!document.getElementById('final').classList.contains('hidden')`, 'the expired message');
      expect(await evaluate(`document.getElementById('app').classList.contains('hidden')`)).toBe(true);
    } finally {
      next.close();
    }
  });

  it('takes the token out of the address bar also when the browser refuses to store anything', async () => {
    const next = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', exchange: 'okx' });
    // A browser with site data blocked: every access to the tab's storage throws.
    const blocked = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(window, 'sessionStorage', { get: function () { throw new DOMException('blocked', 'SecurityError'); } });`,
    });
    try {
      await setLanguage('en-US');
      await openPage(next.url);
      await waitFor(`document.querySelector('.acct[data-profile="default"]')`, 'the list of accounts');
      await press('default', 'edit');
      await waitFor(`document.getElementById('f-secretKey')`, 'the fields');
      expect(await evaluate(`(function () { try { return typeof sessionStorage; } catch (e) { return 'throws'; } })()`)).toBe('throws');
      expect(await evaluate('location.href')).toBe(`http://127.0.0.1:${next.port}/`); // no token left in the address
      // and the page works for as long as the tab is not reloaded
      await evaluate(`${SET} set('f-apiKey', ${JSON.stringify(API_KEY)}); set('f-secretKey', ${JSON.stringify(SECRET)}); set('f-passphrase', ${JSON.stringify(PASSPHRASE)}); document.getElementById('save').click();`);
      await saved();
      expect(resolveCredentials('okx', findExchange('okx')!.credentials, 'default').secretKey).toBe(SECRET);
    } finally {
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocked.identifier });
      next.close();
    }
  });

  it('opened for one account (a command found its keys missing): its fields are open at once — but only where something is to be entered', async () => {
    const open = async (profile: string | undefined, ready: string) => {
      const next = await startSetupSession({ modules: EXCHANGES, version: '0.0.0-test', exchange: 'okx', ...(profile ? { profile } : {}) });
      try {
        await openPage(next.url);
        await waitFor(ready, `the page for ${profile ?? 'no account'}`);
        return [await editor(), (await evaluate(`[document.getElementById('form-title').classList.contains('hidden') ? null : document.getElementById('form-title').textContent, document.getElementById('new-profile').value]`)) as unknown[]];
      } finally {
        next.close();
      }
    };
    const listed = `document.querySelectorAll('#account-list .acct').length === 2`;
    await setLanguage('en-US');
    // an account that lacks a required item: open under its row
    expect(await open('sub1', `${listed} && document.getElementById('f-passphrase')`)).toEqual(['under sub1', [null, '']]);
    // a complete one, or no account named: the list alone
    expect(await open('default', listed)).toEqual(['closed', [null, '']]);
    expect(await open(undefined, listed)).toEqual(['closed', [null, '']]);
    // a name that is not registered yet: a new account under that name
    expect(await open('corp', `${listed} && document.getElementById('f-secretKey')`)).toEqual(['below the list', [null, 'corp']]);
  });
});
