/**
 * The bot settings page: one self-contained document, served only by the local session server (`setup/session.ts`,
 * kind `bots`) under the same rules as the key registration page — token in the URL fragment and then in an
 * Authorization header, a nonce Content-Security-Policy, nothing loaded from outside, text put in with
 * `textContent`. Text is Korean or English by browser language.
 *
 * It lists the bots of this computer and edits what a bot is: its name, its strategy, the account of each exchange
 * and its settings. It holds no key and asks for none: an account is chosen by name. A setting file that is pasted
 * in is taken apart in the page itself; only the names of its lines are sent to the server, to learn which of them
 * are settings — the values of the others (an account's keys) never leave the text box, which is emptied afterwards.
 * The page starts and stops nothing.
 *
 * Kept as a raw string so the script reaches the browser byte for byte: it must not contain a backtick or a
 * dollar-brace sequence. `forms.test.ts` compiles the script and checks that.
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
:root { --bg:#f5f6f8; --card:#fff; --text:#16181d; --muted:#667085; --line:#d9dde4; --accent:#2457d6; --accent-text:#fff; --ok:#12805c; --warn:#b54708; --bad:#c0302b; --field:#fff; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#111317; --card:#1a1d23; --text:#eceef2; --muted:#98a2b3; --line:#343a46; --accent:#5b8cff; --accent-text:#0b1020; --ok:#4cc9a0; --warn:#f0a35a; --bad:#ff7a73; --field:#12151a; }
}
* { box-sizing: border-box; }
body { margin:0; padding:24px 16px 48px; background:var(--bg); color:var(--text); font:15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; }
main { max-width:640px; margin:0 auto; }
h1 { font-size:22px; margin:0 0 6px; }
h2 { font-size:15px; margin:18px 0 6px; }
.lead { color:var(--muted); margin:0 0 20px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px; margin-bottom:16px; }
label { display:block; font-weight:600; margin-bottom:4px; }
select, input[type=text], textarea { width:100%; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--field); color:var(--text); font:inherit; }
textarea { min-height:110px; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:13px; }
select:focus, input:focus, textarea:focus, button:focus-visible, summary:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
input::placeholder, textarea::placeholder { color:var(--muted); opacity:.8; }
.title { display:flex; justify-content:space-between; align-items:baseline; gap:12px; font-weight:600; margin-bottom:6px; }
.title .sub { font-weight:400; font-size:13px; color:var(--muted); }
.bot { display:flex; gap:6px 10px; flex-wrap:wrap; align-items:center; margin:0 0 6px; padding:8px 10px 8px 12px; border:1px solid var(--line); border-radius:8px; }
.bot.on { border-color:var(--accent); box-shadow:inset 0 0 0 1px var(--accent); }
.bot .info { flex:1 1 180px; min-width:0; }
.bot .name { font-weight:600; }
.bot .what { color:var(--muted); font-size:13px; overflow-wrap:anywhere; }
.bot .st { font-size:13px; flex:0 0 auto; color:var(--muted); }
.bot .st.run { color:var(--ok); }
.bot button, .line button { flex:0 0 auto; padding:4px 10px; font-size:13px; }
button { font:inherit; padding:9px 16px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; }
button.primary { background:var(--accent); border-color:var(--accent); color:var(--accent-text); font-weight:600; }
button.danger { color:var(--bad); }
button.link { border:0; background:none; color:var(--accent); padding:4px 0; }
button:disabled { opacity:.55; cursor:default; }
.editor { border:1px solid var(--accent); border-radius:8px; padding:2px 14px 16px; margin:-2px 0 10px; }
.editor.below { margin-top:10px; }
.field { margin-top:12px; }
.line { display:flex; gap:8px; align-items:center; margin-bottom:6px; }
.line > * { flex:1 1 0; min-width:0; }
.line .eq { flex:0 0 auto; color:var(--muted); }
.line .slot { flex:0 0 auto; font-size:12px; font-weight:600; padding:1px 7px; border:1px solid var(--line); border-radius:999px; color:var(--muted); }
.line input.key { flex:0 1 42%; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:13px; }
.hint { color:var(--muted); font-size:13px; margin:6px 0 0; overflow-wrap:anywhere; }
details { margin-top:14px; }
summary { cursor:pointer; color:var(--muted); font-size:13px; }
details[open] summary { margin-bottom:8px; }
.actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:16px; }
.spacer { flex:1; }
.msg { margin-top:14px; font-size:14px; overflow-wrap:anywhere; }
.msg p { margin:0 0 4px; }
.msg .ok { color:var(--ok); }
.msg .bad { color:var(--bad); }
.msg .note { color:var(--muted); }
.foot { color:var(--muted); font-size:13px; text-align:center; }
.hidden { display:none !important; }
.final { text-align:center; padding:36px 20px; }
code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:13px; }
</style>
</head>
<body>
<main>
  <h1 id="title">2oolkit</h1>
  <p class="lead" id="lead"></p>
  <div id="app" class="hidden">
    <div class="card">
      <div class="hidden" id="none"></div>
      <div id="has">
        <div class="title"><span id="bots-title"></span><span class="sub" id="runtime"></span></div>
        <div id="bot-list"></div>
        <button class="link" id="add-bot" type="button"></button>
        <div id="editor-home">
          <div class="editor hidden" id="editor">
            <div class="field" id="name-row"><label for="bot-name" id="l-name"></label><input type="text" id="bot-name" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32"></div>
            <div class="field" id="strategy-row"><label for="bot-strategy" id="l-strategy"></label><input type="text" id="bot-strategy" list="strategies" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64"><datalist id="strategies"></datalist></div>
            <h2 id="l-accounts"></h2>
            <div id="account-rows"></div>
            <button class="link" id="add-account" type="button"></button>
            <h2 id="l-settings"></h2>
            <div id="setting-rows"></div>
            <button class="link" id="add-setting" type="button"></button>
            <details id="paste">
              <summary id="paste-summary"></summary>
              <textarea id="paste-text" autocomplete="off" autocapitalize="none" spellcheck="false"></textarea>
              <div class="actions"><button id="paste-apply" type="button"></button><span class="hint" id="paste-note"></span></div>
            </details>
            <div class="actions">
              <button class="primary" id="save" type="button"></button>
              <button id="cancel" type="button"></button>
            </div>
          </div>
        </div>
        <p class="hint" id="start-hint"></p>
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
  var TEXT = {
    ko: {
      title: '2oolkit 봇 설정',
      lead: '봇의 이름, 전략, 계정, 설정을 정하는 화면입니다. 키는 여기에 나오지 않습니다. 계정은 이름으로 고르고, 키는 봇이 시작할 때 그 계정에서 가져옵니다.',
      none: '봇 프로그램이 아직 설치되지 않았습니다. 터미널에서 2oolkit bot install --yes 를 실행하거나, AI 도구에 "봇 프로그램 설치해줘"라고 한 뒤 다시 열어 주세요.',
      bots: '봇 목록', runtime: '봇 프로그램 {v}', add_bot: '+ 새 봇 만들기',
      start_hint: '시작과 정지는 AI 도구에 말하거나(예: "{name} 시작해줘") 터미널에서 합니다: 2oolkit bot start {name} --yes',
      state_running: '실행 중', state_stopped: '정지됨', state_exited: '종료됨', state_new: '시작 전', state_starting: '시작 준비 중',
      edit: '수정', close: '닫기', copy: '복제', remove: '삭제',
      name: '봇 이름', name_hint: '예: grid-btc (영문 소문자, 숫자, -, _)',
      strategy: '전략 (TRADING_TYPE)', strategy_hint: '봇 프로그램의 전략 이름',
      accounts: '계정', add_account: '+ 계정 추가', pick_exchange: '거래소 선택', pick_account: '계정 선택',
      default_account: '기본 계정', not_ready: '키 부족', no_account: '등록된 계정 없음 — 2oolkit setup', used_by: '봇 {bots}에서 사용 중',
      settings: '설정', add_setting: '+ 설정 추가', setting_name: '이름 (예: TRADING_MARGIN)', setting_value: '값',
      paste: 'setting.env 내용 붙여 넣어 채우기', paste_hint: '쓰던 setting.env 내용을 그대로 붙여 넣으세요. 키가 들어 있어도 됩니다: 키 줄은 이 화면 밖으로 나가지 않고 버려집니다.',
      paste_apply: '채우기', pasted: '채웠습니다: 설정 {n}개', pasted_left: '가져오지 않은 줄: {names} (키는 계정에서 가져옵니다)', pasted_none: '설정으로 쓸 줄을 찾지 못했습니다.',
      pasted_env: '환경을 정하는 줄({names})은 가져오지 않았습니다. 환경은 계정에서 정해집니다: 테스트넷·데모용 파일이라면 그 환경으로 등록한 계정을 직접 골라 주세요.',
      save: '저장', saving: '저장 중…', cancel: '취소', finish: '완료', finished: '완료했습니다. 이 창은 닫아도 됩니다.',
      created: '{name} 봇을 만들었습니다.', changed: '{name} 봇의 설정을 저장했습니다.', removed: '{name} 봇을 삭제했습니다.',
      running_note: '실행 중인 봇은 다음 확인 시점에 새 설정을 읽습니다. 계정을 바꿨다면 다시 시작해야 적용됩니다.',
      start_note: '시작하려면 AI 도구에 "{name} 시작해줘"라고 하거나, 터미널에서 2oolkit bot start {name} --yes',
      remove_confirm: '{name} 봇을 삭제할까요? 설정, 로그, 봇이 남긴 파일이 함께 지워집니다.',
      too_many: '{exchange} 계정은 한 봇에 둘까지 쓸 수 있습니다.',
      need_account: '계정 줄마다 거래소와 계정을 골라 주세요.',
      expires: '이 화면은 약 {n}분 뒤 만료됩니다.',
      expired: '이 화면은 만료됐거나 이미 닫혔습니다. AI 도구에 다시 "봇 설정 화면 열어줘"라고 하거나, 터미널에서 2oolkit bot setup 을 실행해 주세요.',
      error: '문제가 생겼습니다: {message}'
    },
    en: {
      title: '2oolkit bot settings',
      lead: 'What a bot is: its name, its strategy, its accounts and its settings. No key appears here. An account is chosen by name, and its keys are read from it when the bot starts.',
      none: 'The bot program is not installed yet. Run 2oolkit bot install --yes in a terminal, or ask your AI tool to install it, then open this page again.',
      bots: 'Bots', runtime: 'bot program {v}', add_bot: '+ New bot',
      start_hint: 'Starting and stopping is done by telling your AI tool ("start {name}") or in a terminal: 2oolkit bot start {name} --yes',
      state_running: 'running', state_stopped: 'stopped', state_exited: 'ended', state_new: 'not started', state_starting: 'starting',
      edit: 'Edit', close: 'Close', copy: 'Copy', remove: 'Delete',
      name: 'Bot name', name_hint: 'e.g. grid-btc (lowercase letters, digits, - and _)',
      strategy: 'Strategy (TRADING_TYPE)', strategy_hint: 'the name of a strategy of the bot program',
      accounts: 'Accounts', add_account: '+ Add an account', pick_exchange: 'Choose an exchange', pick_account: 'Choose an account',
      default_account: 'Default account', not_ready: 'keys missing', no_account: 'no account registered — 2oolkit setup', used_by: 'used by bot {bots}',
      settings: 'Settings', add_setting: '+ Add a setting', setting_name: 'name (e.g. TRADING_MARGIN)', setting_value: 'value',
      paste: 'Fill in from a pasted setting.env', paste_hint: 'Paste the setting.env you already use, keys and all: lines that hold keys are dropped here and never leave this page.',
      paste_apply: 'Fill in', pasted: 'Filled in: {n} settings', pasted_left: 'Lines not taken: {names} (keys come from the account)', pasted_none: 'No line that is a setting was found.',
      pasted_env: 'The lines that choose an environment ({names}) were not taken. The environment comes from the account: if this file is for a testnet or demo, choose an account registered for it yourself.',
      save: 'Save', saving: 'Saving…', cancel: 'Cancel', finish: 'Done', finished: 'Done. You can close this window.',
      created: 'Bot {name} was created.', changed: 'The settings of bot {name} were saved.', removed: 'Bot {name} was deleted.',
      running_note: 'A running bot reads the new settings at its next checkpoint. A changed account takes effect after a restart.',
      start_note: 'To start it, tell your AI tool "start {name}", or run 2oolkit bot start {name} --yes in a terminal.',
      remove_confirm: 'Delete bot {name}? Its settings, its logs and the files it wrote are deleted too.',
      too_many: 'A bot can use two {exchange} accounts at most.',
      need_account: 'Choose an exchange and an account in every account line.',
      expires: 'This page closes in about {n} min.',
      expired: 'This page has expired or was already closed. Ask your AI tool to open the bot settings again, or run 2oolkit bot setup in a terminal.',
      error: 'Something went wrong: {message}'
    }
  };
  var lang = String(navigator.language || 'en').toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en';
  document.documentElement.lang = lang;
  function t(key, vars) {
    var s = TEXT[lang][key] || TEXT.en[key] || key;
    Object.keys(vars || {}).forEach(function (k) { s = s.split('{' + k + '}').join(String(vars[k])); });
    return s;
  }
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var token = '';
  try { token = location.hash.slice(1); } catch (e) { /* no address to read */ }
  if (token) {
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* stays until the tab closes */ }
    try { sessionStorage.setItem('2oolkit.bots', token); } catch (e) { /* storage disabled: the token lives until the tab reloads */ }
  } else {
    try { token = sessionStorage.getItem('2oolkit.bots') || ''; } catch (e) { /* storage disabled */ }
  }
  window.addEventListener('hashchange', function () {
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* stays until the tab closes */ }
  });

  var state = null;     // answer of /api/state
  var edit = null;      // what the editor holds: { create, name, strategy, accounts: [{ exchange, profile }], settings: [{ name, value }] } — or null: the list alone
  var expiresAt = 0;
  var closed = false;
  var NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

  function final(message) {
    closed = true;
    $('paste-text').value = ''; // nothing pasted stays behind in a page that is done
    try { sessionStorage.removeItem('2oolkit.bots'); } catch (e) { /* nothing to clear */ }
    $('app').classList.add('hidden');
    $('lead').classList.add('hidden');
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
        if (!res.ok) {
          var problem = new Error(data.message || ('HTTP ' + res.status));
          problem.status = res.status;
          throw problem;
        }
        if (data.expiresAt) expiresAt = data.expiresAt;
        return data;
      });
    }, function () {
      final(t('expired'));
      throw new Error('expired');
    });
  }

  function showMessage(lines) {
    var box = $('msg');
    box.textContent = '';
    lines.forEach(function (line) { box.appendChild(el('p', line.kind || '', line.text)); });
  }
  function fail(err) {
    if (closed) return;
    showMessage([{ text: t('error', { message: err && err.message ? err.message : String(err) }), kind: 'bad' }]);
  }

  function exchangeOf(id) { return state.exchanges.filter(function (x) { return x.id === id; })[0]; }
  function profileLabel(name) { return name === 'default' ? t('default_account') : name; }
  function accountsText(bot) {
    return Object.keys(bot.accounts).sort().map(function (slot) {
      var a = bot.accounts[slot];
      var x = exchangeOf(a.exchange);
      return (x ? x.name : a.exchange) + ' · ' + profileLabel(a.profile);
    }).join(', ');
  }

  // ---- the editor's rows
  // Which account variable set a row fills: one account of an exchange is "<exchange>"; two are "<exchange>-a" and
  // "<exchange>-b". A row keeps the slot it was read with (a bot's B account stays B whatever is added or removed);
  // a new row takes what is free. Returns the slot of every row, or null when an exchange has more than two.
  function slotsOf(rows) {
    var groups = {};
    rows.forEach(function (r, i) { if (r.exchange) (groups[r.exchange] = groups[r.exchange] || []).push(i); });
    var out = rows.map(function () { return ''; });
    var fits = true;
    Object.keys(groups).forEach(function (x) {
      var at = groups[x];
      if (at.length > 2) { fits = false; return; }
      if (at.length === 1) {
        var own = rows[at[0]].slot;
        out[at[0]] = own === x || own === x + '-a' || own === x + '-b' ? own : x;
        return;
      }
      var free = [x + '-a', x + '-b'];
      at.forEach(function (i) { var k = free.indexOf(rows[i].slot); if (k >= 0) { out[i] = rows[i].slot; free.splice(k, 1); } });
      at.forEach(function (i) { if (!out[i]) out[i] = free.shift(); });
    });
    return fits ? out : null;
  }
  function readyAccounts(exchange) {
    var x = exchangeOf(exchange);
    return x ? x.accounts.filter(function (a) { return a.ready; }) : [];
  }
  // The one account an exchange has needs no choosing — when the person has just picked the exchange for the only
  // row of it. Never for a row that already names an account, and never again on a later redraw.
  function chooseOnly(row) {
    var ready = readyAccounts(row.exchange);
    var rowsOfIt = edit.accounts.filter(function (r) { return r.exchange === row.exchange; }).length;
    if (!row.profile && ready.length === 1 && rowsOfIt === 1) row.profile = ready[0].profile;
  }

  function accountRow(row, slot) {
    var line = el('div', 'line');
    var ex = el('select');
    var first = el('option', '', t('pick_exchange'));
    first.value = '';
    ex.appendChild(first);
    state.exchanges.forEach(function (x) {
      var o = el('option', '', x.name);
      o.value = x.id;
      ex.appendChild(o);
    });
    ex.value = row.exchange || '';
    var acct = el('select');
    function fill() {
      acct.textContent = '';
      var x = exchangeOf(ex.value);
      var none = el('option', '', !x ? t('pick_account') : x.accounts.length ? t('pick_account') : t('no_account'));
      none.value = '';
      acct.appendChild(none);
      var listed = false;
      (x ? x.accounts : []).forEach(function (a) {
        var parts = [profileLabel(a.profile)];
        if (a.keyId) parts.push(a.keyId);
        if (!a.ready) parts.push(t('not_ready'));
        var others = (a.usedBy || []).filter(function (b) { return !edit || b !== edit.name || edit.create; });
        if (others.length) parts.push(t('used_by', { bots: others.join(', ') }));
        var o = el('option', '', parts.join(' · '));
        o.value = a.profile;
        // an account whose keys are missing cannot be chosen — but the one a bot is bound to stays shown as it is
        o.disabled = !a.ready && a.profile !== row.profile;
        if (a.profile === row.profile) listed = true;
        acct.appendChild(o);
      });
      if (row.profile && !listed) { // the account a bot names is gone from this computer: said, not replaced
        var gone = el('option', '', profileLabel(row.profile) + ' · ' + t('not_ready'));
        gone.value = row.profile;
        acct.appendChild(gone);
      }
      acct.value = row.profile || '';
    }
    ex.addEventListener('change', function () {
      row.exchange = ex.value;
      row.profile = '';
      row.slot = '';
      chooseOnly(row);
      renderEditor();
    });
    acct.addEventListener('change', function () { row.profile = acct.value; });
    fill();
    var del = el('button', '', '×');
    del.type = 'button';
    del.setAttribute('aria-label', t('remove'));
    del.addEventListener('click', function () { edit.accounts.splice(edit.accounts.indexOf(row), 1); renderEditor(); });
    line.appendChild(ex);
    var which = /-([ab])$/.exec(slot || '');
    if (which) {
      var tag = el('span', 'slot', which[1].toUpperCase());
      tag.title = slot;
      line.appendChild(tag);
    }
    line.appendChild(acct);
    line.appendChild(del);
    return line;
  }

  function settingRow(row) {
    var line = el('div', 'line');
    var name = el('input', 'key');
    name.type = 'text';
    name.placeholder = t('setting_name');
    name.value = row.name;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.setAttribute('autocapitalize', 'characters');
    name.addEventListener('input', function () { row.name = name.value; });
    var value = el('input');
    value.type = 'text';
    value.placeholder = t('setting_value');
    value.value = row.value;
    value.autocomplete = 'off';
    value.spellcheck = false;
    value.addEventListener('input', function () { row.value = value.value; });
    var del = el('button', '', '×');
    del.type = 'button';
    del.setAttribute('aria-label', t('remove'));
    del.addEventListener('click', function () { edit.settings.splice(edit.settings.indexOf(row), 1); renderEditor(); });
    line.appendChild(name);
    line.appendChild(el('span', 'eq', '='));
    line.appendChild(value);
    line.appendChild(del);
    return line;
  }

  function renderEditor() {
    var editor = $('editor');
    editor.classList.toggle('hidden', !edit);
    if (!edit) return;
    $('name-row').classList.toggle('hidden', !edit.create);
    $('strategy-row').classList.toggle('hidden', !edit.create);
    $('bot-name').value = edit.name;
    $('bot-strategy').value = edit.strategy;
    var accounts = $('account-rows');
    accounts.textContent = '';
    var slots = slotsOf(edit.accounts) || [];
    edit.accounts.forEach(function (row, i) { accounts.appendChild(accountRow(row, slots[i])); });
    var settings = $('setting-rows');
    settings.textContent = '';
    edit.settings.forEach(function (row) { settings.appendChild(settingRow(row)); });
  }

  function render() {
    var installed = !!state.runtime;
    $('none').classList.toggle('hidden', installed);
    $('has').classList.toggle('hidden', !installed);
    if (!installed) return;
    $('runtime').textContent = t('runtime', { v: state.runtime.version });
    var editor = $('editor');
    $('editor-home').appendChild(editor); // out of the list before the list is built again
    var list = $('bot-list');
    list.textContent = '';
    var open = null;
    state.bots.forEach(function (bot) {
      var editing = !!edit && !edit.create && edit.name === bot.name;
      var row = el('div', 'bot' + (editing ? ' on' : ''));
      row.setAttribute('data-bot', bot.name);
      var info = el('div', 'info');
      info.appendChild(el('div', 'name', bot.name));
      info.appendChild(el('div', 'what', [bot.strategy, accountsText(bot)].filter(Boolean).join(' — ')));
      row.appendChild(info);
      row.appendChild(el('span', 'st' + (bot.state === 'running' ? ' run' : ''), t('state_' + bot.state)));
      [['edit', editing ? t('close') : t('edit'), function () { openEditor(editing ? null : fromBot(bot, false)); }],
       ['copy', t('copy'), function () { openEditor(fromBot(bot, true)); }],
       ['remove', t('remove'), function () { removeBot(bot.name); }]].forEach(function (b) {
        var button = el('button', b[0] === 'remove' ? 'danger' : '', b[1]);
        button.type = 'button';
        button.setAttribute('data-act', b[0]);
        // a start that is under way uses the bot as it was asked for: until it runs, it is neither changed nor deleted
        if (bot.state === 'starting' && b[0] !== 'copy') button.setAttribute('data-locked', '1');
        button.disabled = button.hasAttribute('data-locked');
        button.addEventListener('click', b[2]);
        row.appendChild(button);
      });
      list.appendChild(row);
      if (editing) open = row;
    });
    // The settings of a bot open right under its row; a new bot's, below the list.
    if (open) list.insertBefore(editor, open.nextSibling);
    editor.classList.toggle('below', !open);
    $('bots-title').classList.toggle('hidden', state.bots.length === 0);
    $('add-bot').classList.toggle('hidden', !!edit && edit.create);
    var example = state.bots.length ? state.bots[0].name : 'my-bot';
    $('start-hint').textContent = t('start_hint', { name: example });
    $('start-hint').classList.toggle('hidden', state.bots.length === 0);
    $('cancel').classList.toggle('hidden', state.bots.length === 0 && !!edit && edit.create);
    $('finish').classList.toggle('primary', !edit);
    var names = $('strategies');
    names.textContent = '';
    state.strategies.forEach(function (s) {
      var o = el('option');
      o.value = s.id;
      if (s.title) o.label = s.title;
      names.appendChild(o);
    });
    renderEditor();
  }

  function fromBot(bot, copy) {
    var name = bot.name;
    if (copy) {
      var base = bot.name.slice(0, 28);
      for (var i = 2; i < 100; i++) {
        name = base + '-' + i;
        if (!state.bots.some(function (b) { return b.name === name; })) break;
      }
    }
    return {
      create: copy,
      name: name,
      strategy: bot.strategy,
      updatedAt: bot.updatedAt,
      accounts: Object.keys(bot.accounts).sort().map(function (slot) { return { slot: slot, exchange: bot.accounts[slot].exchange, profile: bot.accounts[slot].profile }; }),
      settings: Object.keys(bot.settings).map(function (k) { return { name: k, value: bot.settings[k] }; })
    };
  }
  function blank(strategy) { return { create: true, name: '', strategy: strategy || '', accounts: [], settings: [] }; }

  function openEditor(next) {
    showMessage([]);
    edit = next;
    $('paste').open = false;
    $('paste-text').value = '';
    $('paste-note').textContent = '';
    render();
    if (edit && edit.create) $('bot-name').focus();
  }

  // ---- a pasted setting file: taken apart here; only the names of its lines are sent
  // Read the way the CLI reads a setting file: NAME=value lines, a value in quotes (which may run over several
  // lines) without its quotes, a PEM block as one value, a trailing comment dropped. Whatever belongs to a value
  // never becomes a "name" of its own.
  function parseEnv(text) {
    var lines = String(text).split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(lines[i]);
      if (!m) continue;
      var rest = m[2].replace(/^\s+/, '');
      var quote = rest.charAt(0);
      if (quote === '"' || quote === "'") {
        var body = rest.slice(1);
        var collected = '';
        var value;
        var j = i;
        for (;;) {
          var end = body.indexOf(quote);
          if (end >= 0) {
            var after = body.slice(end + 1).trim();
            if (after === '' || after.charAt(0) === '#') value = collected + body.slice(0, end);
            break;
          }
          collected += body + '\n';
          j += 1;
          if (j >= lines.length) break;
          body = lines[j];
        }
        // no closing quote: none of the lines it ran over is read as a line of its own
        if (value !== undefined) out.push({ name: m[1], value: value, key: j > i || /-----BEGIN /.test(value) });
        i = j;
        continue;
      }
      if (/^-----BEGIN [A-Z0-9 ]+-----\s*$/.test(rest.trim())) {
        var k = i + 1;
        while (k < lines.length && !/^-----END [A-Z0-9 ]+-----$/.test(lines[k].trim())) k += 1;
        out.push({ name: m[1], value: '', key: true }); // a key: its lines are skipped
        i = k;
        continue;
      }
      out.push({ name: m[1], value: rest.replace(/\s+#.*$/, '').trim() });
    }
    return out;
  }
  // What is asked of the server is a setting name as people write one — not a scrap of a key that happened to stand
  // left of an equals sign.
  function looksLikeName(name) {
    return name.length <= 64 && (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name) || /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name));
  }

  function applyPaste() {
    if (!edit) return;
    var pairs = parseEnv($('paste-text').value);
    // The text holds keys: it is gone from the page before anything else happens, whatever the answer is.
    $('paste-text').value = '';
    var values = {};
    var odd = 0;
    var keys = []; // a value over several lines, or a PEM block: a key whatever its name says — never a setting, never sent
    pairs.forEach(function (p) {
      if (!looksLikeName(p.name)) odd += 1;
      else if (p.key) keys.push(p.name);
      else values[p.name] = p.value;
    });
    var target = edit;
    busy(true);
    api('/api/bots/names', { names: Object.keys(values) }).then(function (res) {
      if (edit !== target) return;
      if (edit.create && values.TRADING_TYPE) edit.strategy = values.TRADING_TYPE;
      var taken = 0;
      res.settings.forEach(function (name) {
        if (values[name] === '') return;
        var row = edit.settings.filter(function (r) { return r.name === name; })[0];
        if (row) row.value = values[name];
        else edit.settings.push({ name: name, value: values[name] });
        taken += 1;
      });
      res.slots.forEach(function (slot) {
        var exchange = slot.replace(/-[ab]$/, '');
        if (edit.accounts.some(function (r) { return r.slot === slot || (r.exchange === exchange && !/-[ab]$/.test(slot)); })) return;
        var row = { slot: slot, exchange: exchange, profile: '' };
        edit.accounts.push(row);
        // A file that says which environment it is for leaves the account to the person: the one registered account
        // may be for another environment than the file was written for.
        if (!res.environment.length) chooseOnly(row);
      });
      var notes = [taken ? t('pasted', { n: taken }) : t('pasted_none')];
      var left = res.leftOut.concat(keys);
      if (odd && left.indexOf('(a name that is not a setting name)') < 0) left.push('(a name that is not a setting name)');
      if (left.length) notes.push(t('pasted_left', { names: left.join(', ') }));
      if (res.environment.length) notes.push(t('pasted_env', { names: res.environment.join(', ') }));
      $('paste-note').textContent = notes.join(' · ');
      renderEditor();
    }).catch(fail).then(function () { busy(false); });
  }

  function busy(on) {
    ['save', 'cancel', 'finish', 'add-bot', 'add-account', 'add-setting', 'paste-apply'].forEach(function (id) { $(id).disabled = on; });
    Array.prototype.forEach.call(document.querySelectorAll('.bot button, #editor .line button'), function (b) { b.disabled = on || b.hasAttribute('data-locked'); });
    $('save').textContent = on ? t('saving') : t('save');
  }

  function save() {
    if (!edit) return;
    var target = edit;
    target.name = target.create ? $('bot-name').value.trim() : target.name;
    target.strategy = target.create ? $('bot-strategy').value.trim() : target.strategy;
    if (target.create && !NAME.test(target.name)) { showMessage([{ text: t('name') + ': ' + t('name_hint'), kind: 'bad' }]); $('bot-name').focus(); return; }
    var rows = target.accounts.filter(function (r) { return r.exchange || r.profile; });
    if (rows.some(function (r) { return !r.exchange || !r.profile; })) { showMessage([{ text: t('need_account'), kind: 'bad' }]); return; }
    var slots = slotsOf(rows);
    if (!slots) {
      var counts = {};
      rows.forEach(function (r) { counts[r.exchange] = (counts[r.exchange] || 0) + 1; });
      var crowded = Object.keys(counts).filter(function (x) { return counts[x] > 2; })[0];
      showMessage([{ text: t('too_many', { exchange: (exchangeOf(crowded) || { name: crowded }).name }), kind: 'bad' }]);
      return;
    }
    var accounts = {};
    rows.forEach(function (r, i) { accounts[slots[i]] = r.profile; });
    var settings = {};
    target.settings.forEach(function (r) {
      var name = r.name.trim().toUpperCase();
      if (name && r.value.trim() !== '') settings[name] = r.value.trim();
    });
    $('paste-text').value = ''; // text that was pasted and not used does not stay behind a saved bot
    busy(true);
    api('/api/bots/save', { name: target.name, create: target.create, strategy: target.strategy, accounts: accounts, settings: settings, updatedAt: target.updatedAt }).then(function (res) {
      var lines = [{ text: t(res.created ? 'created' : 'changed', { name: res.bot.name }), kind: 'ok' }];
      res.warnings.forEach(function (w) { lines.push({ text: w, kind: 'note' }); });
      lines.push({ text: res.bot.state === 'running' ? t('running_note') : t('start_note', { name: res.bot.name }), kind: 'note' });
      edit = null;
      return api('/api/state').then(function (data) { state = data; render(); showMessage(lines); });
    }, function (err) {
      if (err.status !== 409) throw err;
      // The bot was changed elsewhere meanwhile: it is shown as it is now, and nothing of the old copy is saved over it.
      return api('/api/state').then(function (data) {
        state = data;
        var now = data.bots.filter(function (b) { return b.name === target.name; })[0];
        edit = now && now.state !== 'starting' ? fromBot(now, false) : null;
        render();
        fail(err);
      });
    }).catch(fail).then(function () { busy(false); });
  }

  function removeBot(name) {
    if (!window.confirm(t('remove_confirm', { name: name }))) return;
    busy(true);
    api('/api/bots/remove', { name: name }).then(function () {
      if (edit && !edit.create && edit.name === name) edit = null;
      return api('/api/state').then(function (data) { state = data; render(); showMessage([{ text: t('removed', { name: name }), kind: 'ok' }]); });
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

  $('title').textContent = t('title');
  document.title = t('title');
  if (!token) { final(t('expired')); return; }

  api('/api/state').then(function (data) {
    state = data;
    $('lead').textContent = t('lead');
    $('none').textContent = t('none');
    $('bots-title').textContent = t('bots');
    $('add-bot').textContent = t('add_bot');
    $('l-name').textContent = t('name');
    $('bot-name').placeholder = t('name_hint');
    $('l-strategy').textContent = t('strategy');
    $('bot-strategy').placeholder = t('strategy_hint');
    $('l-accounts').textContent = t('accounts');
    $('add-account').textContent = t('add_account');
    $('l-settings').textContent = t('settings');
    $('add-setting').textContent = t('add_setting');
    $('paste-summary').textContent = t('paste');
    $('paste-text').placeholder = t('paste_hint');
    $('paste-apply').textContent = t('paste_apply');
    $('save').textContent = t('save');
    $('cancel').textContent = t('cancel');
    $('finish').textContent = t('finish');
    $('add-bot').addEventListener('click', function () { openEditor(blank('')); });
    $('add-account').addEventListener('click', function () { if (edit) { edit.accounts.push({ exchange: '', profile: '' }); renderEditor(); } });
    $('add-setting').addEventListener('click', function () { if (edit) { edit.settings.push({ name: '', value: '' }); renderEditor(); } });
    $('bot-name').addEventListener('input', function () { if (edit) edit.name = $('bot-name').value; });
    $('bot-strategy').addEventListener('input', function () { if (edit) edit.strategy = $('bot-strategy').value; });
    $('paste-apply').addEventListener('click', applyPaste);
    $('paste').addEventListener('toggle', function () { if (!$('paste').open) $('paste-text').value = ''; });
    $('save').addEventListener('click', save);
    $('cancel').addEventListener('click', function () { openEditor(null); });
    $('finish').addEventListener('click', finish);
    // What opens by itself: the bot the page was opened for, a new bot of the strategy that was named, or — with no
    // bot yet — a first one. Otherwise the list alone.
    var wanted = data.preselect || {};
    var known = wanted.bot ? data.bots.filter(function (b) { return b.name === wanted.bot; })[0] : null;
    if (data.runtime) edit = known ? fromBot(known, false) : wanted.strategy || !data.bots.length ? blank(wanted.strategy) : null;
    if (edit && edit.create && wanted.bot && !known) edit.name = wanted.bot;
    $('app').classList.remove('hidden');
    render();
    tick();
    setInterval(tick, 15000);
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

/** The bot settings page with a fresh CSP nonce for its one script and one style block. */
export function renderBotPage(nonce: string): string {
  return PAGE.split('__NONCE__').join(nonce);
}
