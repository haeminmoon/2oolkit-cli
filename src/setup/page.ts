/**
 * The key registration page: one self-contained document (no external script, style, font or image), served only by
 * the local session server. Text is in English only, whatever the browser's language.
 *
 * The session token arrives in the URL fragment, which is never sent to a server or in a Referer header; the script
 * moves it to sessionStorage and clears the address bar, then sends it as an Authorization header. Stored secrets are
 * never sent to this page — it only learns whether each one exists.
 *
 * Kept as a raw string so the script below reaches the browser byte for byte: it must not contain a backtick or a
 * dollar-brace sequence. `page.test.ts` compiles the script and checks that.
 */
const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>2oolkit</title>
<style nonce="__NONCE__">
:root { --bg:#e9e7e1; --card:#fbfaf7; --sunken:#efede7; --text:#151515; --muted:#6b675f; --line:#cfcbc2; --accent:#151515; --accent-text:#fbfaf7; --accent-soft:#e6e3db; --signal:#e85d04; --signal-strong:#c2410c; --signal-text:#c2410c; --ring:rgba(232,93,4,.3); --ok:#137a3a; --ok-soft:#dcefe1; --warn:#b93d0a; --warn-soft:#fbe8dc; --bad:#c81e1e; --bad-soft:#fbe4e4; --field:#fff; --bar:#151515; --bar-ink:#fbfaf7; --sans:"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif; --mono:ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#111110; --card:#1a1918; --sunken:#222120; --text:#efede7; --muted:#a39e94; --line:#3a3834; --accent:#efede7; --accent-text:#151515; --accent-soft:#2c2b28; --signal:#ff7a1a; --signal-strong:#c2410c; --signal-text:#ff8a3d; --ring:rgba(255,122,26,.35); --ok:#4cc38a; --ok-soft:#12261b; --warn:#ff9a4d; --warn-soft:#2e1d10; --bad:#ff6b6b; --bad-soft:#2e1414; --field:#141413; --bar:#2c2b28; --bar-ink:#f1efe9; }
}
* { box-sizing: border-box; }
body { margin:0; padding:28px 16px 56px; background:var(--bg); color:var(--text); font:14px/1.5 var(--sans); -webkit-font-smoothing:antialiased; }
main { max-width:620px; margin:0 auto; }
.brand { margin:0 0 16px; font:800 19px/1 var(--sans); letter-spacing:-.03em; }
.brand b { color:var(--signal); font-weight:800; }
h1 { font-size:36px; line-height:1.05; letter-spacing:-.045em; font-weight:800; margin:0 0 14px; }
.safe { display:flex; gap:10px; align-items:flex-start; margin:0 0 20px; padding:11px 14px; border-radius:2px; background:var(--ok-soft); color:var(--ok); border-left:3px solid var(--ok); }
.safe svg { flex:0 0 auto; margin-top:1px; }
.lead { margin:0; color:var(--text); font-size:13.5px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:2px; padding:20px; margin-bottom:16px; }
.row { display:flex; gap:12px; flex-wrap:wrap; }
.row > div { flex:1 1 200px; min-width:0; }
label { display:block; font-weight:700; font-size:13.5px; margin-bottom:5px; }
select, input[type=text], input[type=password] { width:100%; padding:8px 10px; border:1px solid var(--line); border-radius:2px; background:var(--field); color:var(--text); font:inherit; transition:border-color .12s, box-shadow .12s; }
#fields input { font-family:var(--mono); font-size:13.5px; }
select:focus, input:focus { outline:none; border-color:var(--text); box-shadow:0 0 0 3px var(--ring); }
button:focus-visible, summary:focus-visible, a:focus-visible { outline:2px solid var(--signal); outline-offset:2px; }
.field { margin-top:14px; }
.field .state { font-size:12px; margin-top:5px; color:var(--muted); overflow-wrap:anywhere; }
.field .state:empty { display:none; }
.field .state.err { color:var(--bad); font-weight:600; }
label.req::after { content:' *'; color:var(--signal-text); }
.field .warn { font-size:12.5px; font-weight:600; margin-top:5px; color:var(--warn); overflow-wrap:anywhere; }
.field .warn::before { content:'! '; font-weight:800; }
.field .warn:empty { display:none; }
.field.has-warn input { border-color:var(--warn); }
input::placeholder { color:var(--muted); opacity:1; }
.badge { display:inline-block; font-size:10px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; padding:1px 6px; border-radius:2px; background:var(--sunken); color:var(--muted); margin-left:6px; vertical-align:middle; }
.head { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin-bottom:5px; }
.head label { margin:0; white-space:nowrap; }
.signup { font-size:13px; color:var(--muted); text-align:right; }
.signup a { color:var(--text); font-weight:700; text-decoration:underline; text-decoration-color:var(--signal); text-decoration-thickness:2px; text-underline-offset:3px; }
.signup .badge { margin-left:4px; }
.help { border:1px solid var(--line); border-left:3px solid var(--signal); border-radius:2px; padding:12px 14px; margin:14px 0 0; background:var(--sunken); font-size:13.5px; }
.editor.known .help { margin-top:12px; }
.help summary { cursor:pointer; font-weight:700; color:var(--text); }
.help ol { margin:10px 0 12px; padding-left:22px; }
.help li { margin:4px 0; }
.help a { color:var(--text); text-decoration-color:var(--signal); }
.help-links { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; }
.help a.go { display:inline-block; padding:7px 13px; border-radius:2px; background:var(--accent); color:var(--accent-text); text-decoration:none; font-weight:700; }
.help a.go:hover { background:var(--signal-strong); color:#fff; }
.help-links .more { margin-left:auto; display:flex; gap:14px; font-size:12.5px; }
/* closed, it is one quiet line: the how-to is a click away, not a box in the way */
.help:not([open]) { border:0; background:none; padding:0; }
.help:not([open]) summary { font-weight:500; font-size:13px; color:var(--muted); }
.accounts { margin-top:18px; }
.accounts-title { margin:0 -20px 10px; padding:7px 20px; background:var(--bar); color:var(--bar-ink); font-size:11px; letter-spacing:.1em; text-transform:uppercase; font-weight:700; }
.acct { display:flex; gap:6px 8px; flex-wrap:wrap; align-items:center; margin:0 0 8px; padding:10px 10px 10px 14px; border:1px solid var(--line); border-radius:2px; background:var(--card); }
.acct.on { border-color:var(--text); box-shadow:inset 0 0 0 1px var(--text); }
.acct .name { font-weight:700; flex:0 0 auto; }
.acct .id { color:var(--muted); font-size:12px; font-family:var(--mono); flex:1 1 auto; min-width:0; overflow-wrap:anywhere; }
.acct .st { display:inline-flex; align-items:center; gap:6px; flex:0 0 auto; font-size:10.5px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; line-height:1.5; border-radius:2px; padding:3px 8px; }
.acct .st::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor; }
.acct .st.ok { color:var(--ok); background:var(--ok-soft); }
.acct .st.bad { color:var(--warn); background:var(--warn-soft); }
.acct .acts { display:flex; gap:6px; flex:0 0 auto; margin-left:auto; }
.acct button { flex:0 0 auto; padding:5px 10px; font-size:12.5px; }
.acct button.danger { border-color:transparent; }
button { font:inherit; font-weight:650; padding:7px 14px; border-radius:2px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; transition:background .12s, border-color .12s; }
button:hover:not(:disabled) { background:var(--sunken); border-color:var(--text); }
button.primary { background:var(--accent); border-color:var(--accent); color:var(--accent-text); font-weight:700; }
button.primary:hover:not(:disabled) { background:var(--signal-strong); border-color:var(--signal-strong); color:#fff; }
button.danger { color:var(--bad); }
button.danger:hover:not(:disabled) { background:var(--bad-soft); border-color:var(--bad); }
button.link { border:0; background:none; color:var(--text); padding:4px 0; font-weight:700; text-decoration:underline; text-decoration-color:var(--signal); text-decoration-thickness:2px; text-underline-offset:4px; }
button.link:hover:not(:disabled) { background:none; color:var(--signal-text); }
button:disabled { opacity:.5; cursor:default; }
.editor.inline, .editor.boxed { border:1px solid var(--text); border-radius:2px; padding:4px 16px 16px; background:var(--card); }
.editor.inline { margin:-4px 0 12px; }
.editor.boxed { margin-top:12px; }
/* the picture of a stored value reads like a value, not like a hint */
input.stored::placeholder { color:var(--text); opacity:1; }
input.locked { background:var(--sunken); color:var(--muted); }
.form-title { font-size:17px; font-weight:800; letter-spacing:-.01em; margin:20px 0 0; }
details { margin-top:18px; }
summary { cursor:pointer; color:var(--muted); }
.actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:18px; }
.spacer { flex:1; }
.msg { margin-top:14px; font-size:14px; overflow-wrap:anywhere; }
.msg.ok { color:var(--ok); }
.msg.bad { color:var(--bad); }
.msg p { margin:0 0 4px; }
.msg p.ok { color:var(--ok); }
.msg p.bad { color:var(--bad); }
.foot { color:var(--muted); font-size:12.5px; text-align:center; }
.hidden { display:none !important; }
.final { text-align:center; padding:36px 20px; }
@media (max-width:520px) { h1 { font-size:30px; } .head { flex-wrap:wrap; } .signup { text-align:left; } .acct .id { flex-basis:100%; order:3; } }
</style>
</head>
<body>
<main>
  <p class="brand" aria-hidden="true"><b>2</b>oolkit</p>
  <h1 id="title">2oolkit</h1>
  <div class="safe hidden" id="safe"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg><p class="lead" id="lead"></p></div>
  <div id="app" class="hidden">
    <div class="card">
      <div>
        <div class="head">
          <label for="exchange" id="l-exchange"></label>
          <span class="signup hidden" id="signup-row"><span id="help-signup-q"></span> <a id="help-signup" target="_blank" rel="noopener noreferrer"></a><span class="badge hidden" id="help-partner"></span></span>
        </div>
        <select id="exchange"></select>
      </div>
      <div class="accounts hidden" id="accounts">
        <div class="accounts-title" id="accounts-title"></div>
        <div id="account-list"></div>
        <button class="link" id="add-account" type="button"></button>
      </div>
      <div id="editor-home">
        <div class="editor hidden" id="editor">
          <h2 class="form-title hidden" id="form-title"></h2>
          <div class="field hidden" id="new-profile-row">
            <label for="new-profile" id="l-new-profile"></label>
            <input type="text" id="new-profile" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32">
            <div class="state" id="new-profile-note"></div>
          </div>
          <details class="help hidden" id="help">
            <summary id="help-summary"></summary>
            <ol id="help-steps"></ol>
            <div class="help-links"><a class="go hidden" id="help-manage" target="_blank" rel="noopener noreferrer"></a><span class="more"><a class="hidden" id="help-guide" target="_blank" rel="noopener noreferrer"></a><a class="hidden" id="docs" target="_blank" rel="noopener noreferrer"></a></span></div>
          </details>
          <div id="fields"></div>
          <div class="actions">
            <button class="primary" id="save" type="button"></button>
            <button id="cancel" type="button"></button>
          </div>
        </div>
      </div>
      <div class="msg" id="msg" role="status" aria-live="polite"></div>
      <div class="actions"><span class="spacer"></span><button id="finish" type="button"></button></div>
    </div>
    <p class="foot" id="foot"></p>
  </div>
  <div id="final" class="card final hidden" role="status"></div>
</main>
<script nonce="__NONCE__">
(function () {
  'use strict';
  // English only: the product speaks one language, whatever the browser's.
  var TEXT = {
    title: '2oolkit key registration', heading: 'Exchange keys',
    lead_keychain: 'Keys you enter are stored only in the macOS Keychain of this computer. They are never sent to an AI conversation or to any server.',
    lead_dpapi: 'Keys you enter are stored only on this computer, encrypted for the Windows account that is signed in. They are never sent to an AI conversation or to any server.',
    lead_file: 'Keys you enter are stored only on this computer, in a file that only you can read. They are never sent to an AI conversation or to any server.',
    exchange: 'Exchange', default_account: 'Default account', new_account: '+ Add another account', new_account_title: 'New account',
    accounts: 'Registered accounts', acct_ready: 'ready', acct_missing: 'missing: {keys}', acct_items: 'stored settings: {n}',
    edit: 'Edit', close: 'Close', delete_account: 'Delete', cancel: 'Cancel',
    new_account_name: 'New account name', new_account_hint: 'e.g. sub1 (lowercase letters, digits, - and _)',
    bad_account_name: 'An account name starts with a lowercase letter or digit and may use lowercase letters, digits, - and _ (up to 32 characters).',
    stored_replace: 'Type a new value to replace it',
    locked: 'Changed in a terminal: 2oolkit config set {id} {key}',
    from_env: 'An environment variable currently overrides this',
    chars: '{n} characters', lines: 'multi-line key, {n} lines',
    docs: 'API docs ↗',
    help_summary: '{name}: how to get a key', help_manage: 'Create the key at {name} ↗', help_guide: 'Official guide ↗',
    help_signup_q: 'No account yet?', help_signup: 'Sign up at {name} ↗',
    help_partner: 'partner link',
    save: 'Save', saving: 'Saving…', saved_ok: 'Saved: {keys}', cleared_ok: 'Cleared: {keys}', nothing: 'Nothing was entered.',
    ready: 'Every required item is registered. Press Done below, then go back to where you were (Claude or the terminal).', missing: 'Required items still missing: {keys}',
    failed: 'Could not save — {key}: {message}',
    remove_confirm: 'Delete every stored key of {name}? This cannot be undone.', removed: 'Deleted.',
    finish: 'Done', finished: 'Done. You can close this window.',
    expires: 'This page closes in about {n} min.',
    expired: 'This page has expired or was already closed. Ask Claude to "register keys" again, or run 2oolkit setup in a terminal.',
    warn_korean: 'It has Korean letters, and keys use Latin ones. Was the keyboard set to Korean?',
    warn_quotes: 'It starts and ends with quotes. If they came with the copy, remove them.',
    warn_assign: 'It starts with a name and =. Enter only what comes after the =.',
    warn_space: 'It has a space inside. Check that nothing else was copied with it.',
    warn_same: 'Same as {name}. Each field takes its own value.',
    name_fixed: 'Written as {v}: lowercase letters, digits, - and _.',
    name_taken: 'An account named {v} is already registered here. To change its keys, press Edit on its row.',
    error: 'Something went wrong: {message}'
  };
  function t(key, vars) {
    var s = TEXT[key] || key;
    Object.keys(vars || {}).forEach(function (k) { s = s.split('{' + k + '}').join(String(vars[k])); });
    return s;
  }
  function $(id) { return document.getElementById(id); }
  // A setting as a person reads it: "apiKey" is "API Key", "subAccountId" is "Sub Account ID" — the words an
  // exchange's own page uses. The name in the program stays in the tooltip, for the command line.
  var UPPER = { api: 'API', id: 'ID', url: 'URL', rpc: 'RPC', ip: 'IP', pem: 'PEM', eth: 'ETH', ws: 'WS', l1: 'L1' };
  function nameOf(key) {
    return String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_-]+/).map(function (word) {
      var lower = word.toLowerCase();
      return UPPER[lower] || lower.charAt(0).toUpperCase() + lower.slice(1);
    }).join(' ');
  }
  // ... unless the exchange's own page calls it something else, which the module then says (its label).
  function labelOf(key) {
    var x = state && currentExchange();
    var field = x ? x.fields.filter(function (f) { return f.key === key; })[0] : null;
    return (field && field.label) || nameOf(key);
  }
  function namesOf(keys) { return keys.map(labelOf).join(', '); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var token = '';
  try { token = location.hash.slice(1); } catch (e) { /* no address to read */ }
  if (token) {
    // Out of the address bar first, whatever the storage does: the token must not stay where a glance, a screenshot
    // or the history shows it.
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* stays until the tab closes */ }
    try { sessionStorage.setItem('2oolkit-setup', token); } catch (e) { /* storage disabled: the token lives until the tab reloads */ }
  } else {
    try { token = sessionStorage.getItem('2oolkit-setup') || ''; } catch (e) { /* storage disabled */ }
  }

  window.addEventListener('hashchange', function () {
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* stays until the tab closes */ }
  });

  var state = null;      // answer of /api/state
  var status = null;     // answer of /api/profile for the selection
  var selected = null;   // the account whose settings are open: a profile name, NEW, or null — the list alone
  var statuses = {};     // profile name -> answer of /api/profile, for the registered accounts of the exchange shown
  var turns = 0;         // a later choice of exchange makes the answers to an earlier one stale
  var shown = null;      // the exchange the list and the fields on the screen were drawn for; null while they are being fetched
  var inputs = {};       // key -> { input, field, kind }
  var raw = {};          // key -> pasted multi-line value, kept exactly
  var expiresAt = 0;
  var closed = false;
  var NEW = '+new';      // not a valid account name, so it cannot collide with one
  var NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

  function final(message) {
    closed = true;
    try { sessionStorage.removeItem('2oolkit-setup'); } catch (e) { /* nothing to clear */ }
    $('app').classList.add('hidden');
    $('lead').classList.add('hidden');
    $('safe').classList.add('hidden');
    var box = $('final');
    box.textContent = message;
    box.classList.remove('hidden');
  }

  function api(path, body) {
    var options = { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' };
    if (body) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(path, options).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) { final(t('expired')); throw new Error('expired'); }
        if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
        if (data.expiresAt) expiresAt = data.expiresAt;
        return data;
      });
    }, function () {
      final(t('expired'));
      throw new Error('expired');
    });
  }

  function showMessage(lines, kind) {
    var box = $('msg');
    box.className = 'msg ' + (kind || '');
    box.textContent = '';
    lines.forEach(function (line) { box.appendChild(el('p', line.kind || '', line.text)); });
  }

  function currentExchange() {
    return state.exchanges.filter(function (x) { return x.id === $('exchange').value; })[0];
  }
  function currentProfile() {
    return selected === NEW ? $('new-profile').value.trim() : selected;
  }
  function nameTaken(name) { return storedProfiles(currentExchange()).some(function (p) { return p.name === name; }); }
  function profileLabel(name) { return name === 'default' ? t('default_account') : name; }

  function fillExchanges(selected) {
    var sel = $('exchange');
    sel.textContent = '';
    state.exchanges.forEach(function (x) {
      var stored = x.profiles.some(function (p) { return p.stored; });
      // a list's own lines take no colour of the page: the mark is one that is green by itself
      var o = el('option', '', x.name + (stored ? '  ✅' : ''));
      o.value = x.id;
      sel.appendChild(o);
    });
    if (selected && state.exchanges.some(function (x) { return x.id === selected; })) sel.value = selected;
  }

  function storedProfiles(x) {
    return x.profiles.filter(function (p) { return p.stored; });
  }

  // Whose settings are open when an exchange is shown. With accounts registered: none — the list is what one came
  // to see, and Edit or Add opens the fields. They open by themselves only where something is to be entered: nothing
  // is registered yet, or the account that was asked for (a command found its keys missing) is not complete — or
  // cannot be told to be complete, on an exchange where no single setting is required.
  function pickProfile(wanted) {
    var x = currentExchange();
    var known = wanted ? x.profiles.filter(function (p) { return p.name === wanted; })[0] : null;
    var required = x.fields.some(function (f) { return f.required; });
    if (known && known.stored) selected = !statuses[wanted] || !statuses[wanted].ready || !required ? wanted : null;
    else if (known) selected = wanted;
    else if (wanted && NAME.test(wanted)) {
      selected = NEW;
      $('new-profile').value = wanted;
    } else selected = storedProfiles(x).length ? null : 'default';
  }

  // What tells one registered account from another: a key identifier by its ends, else a plain setting it holds.
  function accountLine(x, st) {
    if (!st) return '';
    var ids = [];
    var plain = [];
    var held = 0;
    x.fields.forEach(function (field) {
      var f = st.fields[field.key];
      if (!f) return;
      if (f.source === 'config' || f.source === 'keychain' || f.source === 'dpapi') held += 1;
      if (f.shown === undefined || field.kind === 'secret') return;
      if (field.kind === 'id') ids.push(labelOf(field.key) + ' ' + f.shown);
      else if (field.main && f.source === 'config') plain.push(labelOf(field.key) + ' ' + f.shown);
    });
    return ids[0] || plain[0] || t('acct_items', { n: held });
  }

  function renderAccounts() {
    var x = currentExchange();
    var stored = storedProfiles(x);
    var editor = $('editor');
    $('editor-home').appendChild(editor); // out of the list before the list is built again
    var list = $('account-list');
    list.textContent = '';
    var open = null;
    stored.forEach(function (p) {
      var st = statuses[p.name];
      var row = el('div', 'acct' + (selected === p.name ? ' on' : ''));
      row.setAttribute('data-profile', p.name);
      row.appendChild(el('span', 'name', profileLabel(p.name)));
      row.appendChild(el('span', 'id', accountLine(x, st)));
      if (st) row.appendChild(el('span', 'st ' + (st.ready ? 'ok' : 'bad'), st.ready ? t('acct_ready') : t('acct_missing', { keys: namesOf(st.missing) })));
      var edit = el('button', '', selected === p.name ? t('close') : t('edit'));
      edit.type = 'button';
      edit.setAttribute('data-act', 'edit');
      edit.setAttribute('aria-expanded', selected === p.name ? 'true' : 'false');
      edit.addEventListener('click', function () { choose(selected === p.name ? null : p.name); });
      var acts = el('span', 'acts');
      acts.appendChild(edit);
      row.appendChild(acts);
      var del = el('button', 'danger', t('delete_account'));
      del.type = 'button';
      del.setAttribute('data-act', 'delete');
      del.addEventListener('click', function () { removeAccount(x.id, p.name); });
      acts.appendChild(del);
      list.appendChild(row);
      if (selected === p.name) open = row;
    });
    // The fields of an account open right under its row; those of a new or a first account, below the list.
    if (open) list.insertBefore(editor, open.nextSibling);
    editor.classList.toggle('inline', !!open);
    editor.classList.toggle('boxed', !open && stored.length > 0); // next to a list, the fields are a box of their own
    editor.classList.toggle('hidden', selected === null);
    $('accounts').classList.toggle('hidden', stored.length === 0);
    renderSignup(x);
    $('add-account').classList.toggle('hidden', selected === NEW);
    $('new-profile-row').classList.toggle('hidden', selected !== NEW);
    var title = $('form-title');
    title.textContent = selected === NEW ? t('new_account_title') : selected ? profileLabel(selected) : '';
    // a title only where nothing else says whose fields these are: not under a row, not next to the name of a new account
    title.classList.toggle('hidden', !!open || selected === null || selected === NEW || stored.length === 0);
    // Cancel goes back to the list; a first account has no list to go back to.
    $('cancel').classList.toggle('hidden', stored.length === 0);
    $('finish').classList.toggle('primary', selected === null);
  }

  // What a field shows of a value that is stored, so that an account that is opened looks loaded and a person can
  // tell which key it is: a key identifier by its ends, a long secret by its first and last four characters, a
  // passphrase or a short secret as dots. It is a picture, not the value — the page never gets a stored secret — and
  // it lives in the input's placeholder, never in its value: what is sent is only ever what was typed.
  var DOTS = '••••••••••••';
  function storedPicture(field, st) {
    if (!st || field.kind === 'setting') return '';
    if (st.source !== 'config' && st.source !== 'keychain' && st.source !== 'dpapi') return '';
    return st.shown ? st.shown : DOTS;
  }

  function renderField(field) {
    var st = status && status.fields[field.key];
    var wrap = el('div', 'field');
    var label = el('label', '', labelOf(field.key));
    label.htmlFor = 'f-' + field.key;
    if (field.required) label.classList.add('req'); // a mark drawn by the style sheet: the label's text stays the setting's name
    // what the setting is in the program's own words, for whoever wants it: on hover, not on the page
    label.title = field.key + (field.description ? ' — ' + field.description : '');
    wrap.appendChild(label);
    var input = el('input');
    input.id = 'f-' + field.key;
    input.type = field.kind === 'secret' ? 'password' : 'text';
    input.autocomplete = field.kind === 'secret' ? 'new-password' : 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('autocorrect', 'off');
    if (field.required) input.setAttribute('aria-required', 'true');
    // A key field counts as filled in only once an input or a paste was seen in it. A value that got there in
    // silence (a fill-in tool) shows as dots just like the picture of a stored secret, with no line under it — it
    // must not replace the key that is stored.
    var item = { input: input, field: field, entered: field.kind === 'setting' };
    var picture = storedPicture(field, st);
    function picture_on(on) { // at rest the picture of what is stored; while the field is in use, what typing does
      if (!picture) return;
      input.placeholder = on ? picture : t('stored_replace');
      input.classList.toggle('stored', on);
    }
    if (field.kind === 'setting') {
      if (st && st.source === 'config' && st.shown !== undefined) input.value = st.shown;
      if (field.default !== undefined) input.placeholder = field.default;
    } else picture_on(true);
    wrap.appendChild(input);
    var note = el('div', 'state');
    wrap.appendChild(note);
    var warn = el('div', 'warn');
    warn.setAttribute('role', 'status');
    wrap.appendChild(warn);
    // an environment, a host, a builder or referral setting: shown as it is, changed in a terminal only
    if (field.locked) {
      input.readOnly = true;
      input.classList.add('locked');
      item.entered = false;
      item.locked = true;
      note.textContent = t('locked', { id: currentExchange().id, key: field.key });
      inputs[field.key] = item;
      return wrap;
    }
    function refresh() {
      var typed = '';
      if (field.kind !== 'setting' && input.value) {
        var value = raw[field.key] !== undefined ? raw[field.key].trim() : input.value.trim();
        typed = t('chars', { n: value.length });
        if (raw[field.key] !== undefined) typed += ' · ' + t('lines', { n: value.split(/\r?\n/).length });
      }
      // a line under the input only where there is something to say: what was typed, or that the environment overrides it
      note.textContent = typed || (st && st.source === 'env' ? t('from_env') : '');
      // what looks like a slip of the copy or of the keyboard is said, never changed: what is sent is what was typed
      var said = field.kind === 'setting' || !input.value ? '' : slipOf(field, raw[field.key] !== undefined ? raw[field.key].trim() : input.value);
      warn.textContent = said;
      wrap.classList.toggle('has-warn', !!said);
    }
    item.refresh = refresh;
    input.addEventListener('focus', function () { picture_on(false); });
    input.addEventListener('blur', function () { picture_on(true); });
    input.addEventListener('paste', function (e) {
      var data = e.clipboardData || window.clipboardData;
      var text = data ? data.getData('text') : '';
      // A one-line input drops line breaks, which would corrupt a PEM key: keep the pasted text aside, untouched.
      if (text && /[\r\n]/.test(text.trim())) {
        e.preventDefault();
        raw[field.key] = text;
        item.entered = true;
        input.value = text.trim().replace(/\s+/g, ' ');
        refreshAll();
      }
    });
    input.addEventListener('input', function () {
      delete raw[field.key];
      item.entered = true;
      refreshAll();
    });
    refresh();
    inputs[field.key] = item;
    return wrap;
  }

  // A key that looks miscopied or mistyped: Korean letters (the keyboard was set to Korean), quotes around it, a
  // NAME= in front, a space inside (not in a passphrase or a phrase of words), or the same value as another field.
  function slipOf(field, value) {
    var v = value.trim();
    if (/[\u1100-\u11FF\u3131-\u318E\uAC00-\uD7A3]/.test(v)) return t('warn_korean');
    if (/^(["']).+\1$/.test(v)) return t('warn_quotes');
    if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\s*=\s*\S/.test(v)) return t('warn_assign');
    if (!/phrase|password|mnemonic|seed|words/i.test(field.key) && raw[field.key] === undefined && /\S\s+\S/.test(v)) return t('warn_space');
    var same = Object.keys(inputs).filter(function (key) {
      var other = inputs[key];
      if (key === field.key || other.field.kind === 'setting' || !other.entered) return false;
      var w = raw[key] !== undefined ? raw[key].trim() : other.input.value.trim();
      return w.length >= 8 && w === v;
    })[0];
    return same ? t('warn_same', { name: labelOf(same) }) : '';
  }
  function refreshAll() { Object.keys(inputs).forEach(function (key) { if (inputs[key].refresh) inputs[key].refresh(); }); }

  function setLink(a, address, text) {
    if (address && /^https:\/\//.test(address)) {
      a.href = address;
      a.textContent = text;
      a.classList.remove('hidden');
    } else {
      a.removeAttribute('href');
      a.classList.add('hidden');
    }
  }

  // Where to sign up, next to the exchange: for somebody who has no account there — so not once an account is registered.
  function renderSignup(x) {
    var help = x.help || {};
    var signup = help.signup && help.signup.url;
    $('signup-row').classList.toggle('hidden', !signup || storedProfiles(x).length > 0);
    $('help-signup-q').textContent = t('help_signup_q');
    setLink($('help-signup'), signup, t('help_signup', { name: x.name }));
    var partner = $('help-partner');
    partner.textContent = t('help_partner');
    partner.classList.toggle('hidden', !(help.signup && help.signup.partner));
  }

  // Whether the fields that are open are those of an account with no key yet, or with one missing: only there is
  // the how-to of any use (not for an account whose keys are in). While the answer for a
  // registered account is on its way, nothing is said.
  function keysWanted(x) {
    if (selected === NEW) return true;
    var p = x.profiles.filter(function (q) { return q.name === selected; })[0];
    if (!p || !p.stored) return true;
    return !!status && !status.ready;
  }

  // How to get the key of this exchange: the steps, one button to the exchange's key page, and its guide and the
  // developer documentation as small links. Open and first for the first account of an exchange; for another account
  // that still needs a key, one quiet line under the fields; for an account that has its keys, nothing.
  function renderHelp(x) {
    var help = x.help || {};
    var steps = help.steps || [];
    var guide = help.guide;
    var first = storedProfiles(x).length === 0;
    var box = $('help');
    box.classList.toggle('hidden', !(help.manage || guide || steps.length || (x.docs && x.docs[0])) || !keysWanted(x));
    box.open = first;
    // First for a first account; under the fields, as one quiet line, where an account is registered already. Moved
    // in the page itself, not by style: the keyboard goes through the page in the order it is written.
    var fields = $('fields');
    fields.parentNode.insertBefore(box, first ? fields : fields.nextSibling);
    $('editor').classList.toggle('known', !first);
    $('help-summary').textContent = t('help_summary', { name: x.name });
    var list = $('help-steps');
    list.textContent = '';
    steps.forEach(function (step) { list.appendChild(el('li', '', step)); });
    list.classList.toggle('hidden', steps.length === 0);
    setLink($('help-manage'), help.manage, t('help_manage', { name: x.name }));
    setLink($('help-guide'), guide, t('help_guide'));
    setLink($('docs'), x.docs && x.docs[0], t('docs'));
  }

  function renderFields() {
    var x = currentExchange();
    inputs = {};
    raw = {};
    var main = $('fields');
    main.textContent = '';
    x.fields.forEach(function (field) {
      var st = status && status.fields[field.key];
      // Up front: what the usual way to use the exchange needs. Any other setting appears only when it holds a value
      // (stored, or overridden by an environment variable), so that nothing in effect is out of sight.
      var held = !!st && (st.source === 'config' || st.source === 'keychain' || st.source === 'dpapi' || st.source === 'env');
      if (field.main || held) main.appendChild(renderField(field));
    });
    renderHelp(x);
  }

  function loadProfile() {
    var x = currentExchange();
    var profile = selected;
    status = null;
    if (profile === null) { // the list alone: no fields, nothing typed is kept
      inputs = {};
      raw = {};
      $('fields').textContent = '';
      return Promise.resolve();
    }
    if (profile === NEW) {
      renderFields();
      return Promise.resolve();
    }
    if (statuses[profile]) {
      status = statuses[profile];
      renderFields();
      return Promise.resolve();
    }
    // until the answer is there: the how-to of this exchange, and no field of another
    inputs = {};
    raw = {};
    $('fields').textContent = '';
    renderHelp(x);
    return api('/api/profile?exchange=' + encodeURIComponent(x.id) + '&profile=' + encodeURIComponent(profile)).then(function (data) {
      if (currentExchange().id !== x.id || selected !== profile) return; // another choice was made meanwhile
      status = data.status;
      renderFields();
    });
  }

  function choose(name) {
    showMessage([], '');
    selected = name;
    renderAccounts();
    loadProfile().catch(fail);
    if (name === NEW) $('new-profile').focus();
  }

  // The registered accounts of the exchange that is selected, then the settings of one of them. Until they are
  // there the screen shows neither list nor fields: what was drawn for the exchange before must not be acted on.
  function showExchange(wanted) {
    var x = currentExchange();
    var turn = ++turns;
    var found = {};
    shown = null;
    selected = null;
    statuses = {};
    status = null;
    inputs = {};
    raw = {};
    $('editor-home').appendChild($('editor'));
    $('editor').classList.add('hidden');
    $('accounts').classList.add('hidden');
    $('account-list').textContent = '';
    $('fields').textContent = '';
    $('signup-row').classList.add('hidden');
    return Promise.all(storedProfiles(x).map(function (p) {
      return api('/api/profile?exchange=' + encodeURIComponent(x.id) + '&profile=' + encodeURIComponent(p.name)).then(function (data) { found[p.name] = data.status; });
    })).then(function () {
      if (turn !== turns) return;
      statuses = found;
      shown = x.id;
      pickProfile(wanted);
      renderAccounts();
      return loadProfile();
    });
  }

  function reloadState(exchange, profile) {
    return api('/api/state').then(function (data) {
      state = data;
      fillExchanges(exchange);
      return showExchange(profile);
    });
  }

  function readinessLines(st) {
    if (!st) return [];
    if (st.missing.length) return [{ text: t('missing', { keys: namesOf(st.missing) }), kind: 'bad' }];
    return [{ text: t('ready'), kind: 'ok' }];
  }

  function busy(on) {
    ['save', 'cancel', 'finish', 'exchange', 'add-account'].forEach(function (id) { $(id).disabled = on; });
    Array.prototype.forEach.call(document.querySelectorAll('.acct button'), function (b) { b.disabled = on; });
    $('save').textContent = on ? t('saving') : t('save');
  }

  function fail(err) {
    if (closed) return;
    showMessage([{ text: t('error', { message: err && err.message ? err.message : String(err) }) }], 'bad');
  }

  function save() {
    var x = currentExchange();
    // The fields on the screen belong to one exchange: while another one is being fetched, or after that failed,
    // nothing typed for the first may be stored under the second.
    if (selected === null || shown !== x.id) return;
    var profile = currentProfile();
    if (selected === NEW && !NAME.test(profile)) {
      showMessage([{ text: t('bad_account_name') }], 'bad');
      $('new-profile').focus();
      return;
    }
    // a new account never goes into one that is there already (its fields show none of its keys, so nothing on the
    // screen would warn that they are replaced); the server refuses it as well
    if (selected === NEW && nameTaken(profile)) {
      showMessage([{ text: t('name_taken', { v: profile }) }], 'bad');
      $('new-profile').focus();
      return;
    }
    var values = {};
    var clear = [];
    Object.keys(inputs).forEach(function (key) {
      var item = inputs[key];
      if (item.locked) return; // set in a terminal: the page sends nothing for it
      var st = status && status.fields[key];
      var value = raw[key] !== undefined ? raw[key] : item.input.value;
      if (item.field.kind === 'setting') {
        var before = st && st.source === 'config' && st.shown !== undefined ? st.shown : '';
        if (value.trim() === before) return;
        if (value.trim() === '') clear.push(key);
        else values[key] = value;
      } else if (item.entered && value.trim() !== '') values[key] = value;
    });
    if (!Object.keys(values).length && !clear.length) {
      showMessage([{ text: t('nothing') }].concat(readinessLines(status)), '');
      return;
    }
    busy(true);
    api('/api/save', { exchange: x.id, profile: profile, values: values, clear: clear, create: selected === NEW }).then(function (res) {
      var lines = [];
      if (res.saved.length) lines.push({ text: t('saved_ok', { keys: namesOf(res.saved) }), kind: 'ok' });
      if (res.cleared.length) lines.push({ text: t('cleared_ok', { keys: namesOf(res.cleared) }), kind: 'ok' });
      res.failed.forEach(function (f) { lines.push({ text: t('failed', { key: labelOf(f.key), message: f.message + (f.hint ? ' (' + f.hint + ')' : '') }), kind: 'bad' }); });
      lines = lines.concat(readinessLines(res.status));
      showMessage(lines, '');
      // a complete account goes back into the list; one that still lacks something, or failed in part, stays open
      var done = res.status.ready && !res.failed.length;
      return reloadState(x.id, done ? undefined : profile).then(function () { showMessage(lines, ''); });
    }).catch(fail).then(function () { busy(false); });
  }

  function removeAccount(exchange, profile) {
    var x = currentExchange();
    // Only an account of the exchange that is on the screen: a row drawn for another exchange deletes nothing.
    if (shown !== exchange || x.id !== exchange) return;
    if (!window.confirm(t('remove_confirm', { name: x.name + ' / ' + profileLabel(profile) }))) return;
    busy(true);
    api('/api/remove', { exchange: x.id, profile: profile }).then(function () {
      // back to the list (or, when that was the last account, to the fields of a first one)
      return reloadState(x.id).then(function () { showMessage([{ text: t('removed'), kind: 'ok' }], ''); });
    }).catch(fail).then(function () { busy(false); });
  }

  function finish() {
    busy(true);
    api('/api/finish', {}).then(function () { final(t('finished')); }, function (err) { busy(false); fail(err); });
  }

  function tick() {
    if (closed || !expiresAt) return;
    var left = expiresAt - Date.now();
    if (left <= 0) { final(t('expired')); return; }
    $('foot').textContent = t('expires', { n: Math.max(1, Math.round(left / 60000)) });
  }

  $('title').textContent = t('heading');
  document.title = t('title');
  if (!token) { final(t('expired')); return; }

  api('/api/state').then(function (data) {
    state = data;
    $('lead').textContent = t(data.store.backend === 'keychain' ? 'lead_keychain' : data.store.backend === 'dpapi' ? 'lead_dpapi' : 'lead_file');
    $('safe').classList.remove('hidden');
    // Which file, for whoever wants to know: on hover, not in the sentence.
    if (data.store.backend === 'file' && data.store.path) $('lead').title = data.store.path;
    $('l-exchange').textContent = t('exchange');
    $('accounts-title').textContent = t('accounts');
    $('add-account').textContent = t('new_account');
    $('l-new-profile').textContent = t('new_account_name');
    $('new-profile').placeholder = t('new_account_hint');
    $('save').textContent = t('save');
    $('cancel').textContent = t('cancel');
    $('finish').textContent = t('finish');
    fillExchanges(data.preselect && data.preselect.exchange);
    $('exchange').addEventListener('change', function () {
      showMessage([], '');
      showExchange().catch(fail);
    });
    $('add-account').addEventListener('click', function () {
      $('new-profile').value = '';
      $('new-profile-note').textContent = '';
      choose(NEW);
    });
    // an account name is lowercase letters, digits, - and _: "Sub 1" is written as sub-1, and the page says so
    $('new-profile').addEventListener('input', function () { $('new-profile-note').textContent = ''; $('new-profile-note').classList.remove('err'); });
    $('new-profile').addEventListener('blur', function () {
      var input = $('new-profile');
      var note = $('new-profile-note');
      var v = input.value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '-');
      var fixed = v !== input.value;
      input.value = v;
      // still not a name it can be, or the name of an account that is there already: said now, not only at the save
      var bad = v !== '' && !NAME.test(v) ? t('bad_account_name') : nameTaken(v) ? t('name_taken', { v: v }) : '';
      note.classList.toggle('err', !!bad);
      note.textContent = bad || (fixed && v ? t('name_fixed', { v: v }) : '');
    });
    $('save').addEventListener('click', save);
    $('cancel').addEventListener('click', function () { choose(null); });
    $('finish').addEventListener('click', finish);
    $('app').classList.remove('hidden');
    tick();
    setInterval(tick, 15000);
    return showExchange(data.preselect && data.preselect.profile);
  }).catch(function (err) {
    // nothing is on the screen yet that an error line could appear in
    if (!state && !closed) final(t('error', { message: err && err.message ? err.message : String(err) }));
    else fail(err);
  });
})();
</script>
</body>
</html>
`;

/** The page with a fresh CSP nonce for its one script and one style block. */
export function renderPage(nonce: string): string {
  return PAGE.split('__NONCE__').join(nonce);
}

/** Content-Security-Policy for the page: only its own nonce-tagged script and style run, and it can talk only to this server. */
export function pagePolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
