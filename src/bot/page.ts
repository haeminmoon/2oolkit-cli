/**
 * The bot page: one self-contained document, served only by the local session server (`setup/session.ts`, kind
 * `bots`) under the same rules as the key registration page — token in the URL fragment and then in an
 * Authorization header, a nonce Content-Security-Policy, nothing loaded from outside, text put in with
 * `textContent`. Text is in English only, whatever the browser's language.
 *
 * It lists the bots of this computer; makes and changes one — what the person calls it, its strategy, the account
 * of each exchange it trades on, and its settings; and shows one at work: whether it runs, what it printed (keys
 * masked by the server), a Start and a Stop button. Where the bot program came with a list of its strategies, a
 * strategy is chosen from it, the accounts are those of the exchanges that strategy trades on and nothing else, and
 * its settings are there with what they mean and a value to start from; without a list everything is entered by
 * name. It holds no key and asks for none: an account is chosen by name. A setting file that is pasted in is taken
 * apart in the page itself; only the names of its lines are sent to the server, to learn which of them are settings
 * — the values of the others (an account's keys) never leave the text box, which is emptied afterwards. A start is
 * asked about inside the page, with what the start command itself says it would do, before anything is started.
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
:root { --bg:#e9e7e1; --card:#fbfaf7; --sunken:#efede7; --text:#151515; --muted:#6b675f; --line:#cfcbc2; --line-soft:#e1ded6; --accent:#151515; --accent-text:#fbfaf7; --accent-soft:#e6e3db; --signal:#e85d04; --signal-strong:#c2410c; --signal-text:#c2410c; --ring:rgba(232,93,4,.3); --bar:#151515; --bar-ink:#fbfaf7; --ok:#137a3a; --ok-soft:#dcefe1; --warn:#b93d0a; --warn-soft:#fbe8dc; --bad:#c81e1e; --bad-soft:#fbe4e4; --field:#fff; --term:#151515; --term-ink:#ebe9e2; --term-dim:#ff7a1a; --term-line:#151515; --sans:"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif; --mono:ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#111110; --card:#1a1918; --sunken:#222120; --text:#efede7; --muted:#a39e94; --line:#3a3834; --line-soft:#2c2b28; --accent:#efede7; --accent-text:#151515; --accent-soft:#2c2b28; --signal:#ff7a1a; --signal-strong:#c2410c; --signal-text:#ff8a3d; --ring:rgba(255,122,26,.35); --bar:#2c2b28; --bar-ink:#f1efe9; --ok:#4cc38a; --ok-soft:#12261b; --warn:#ff9a4d; --warn-soft:#2e1d10; --bad:#ff6b6b; --bad-soft:#2e1414; --field:#141413; --term:#0b0b0a; --term-ink:#e8e6df; --term-dim:#ff7a1a; --term-line:#3a3834; }
}
* { box-sizing: border-box; }
body { margin:0; padding:28px 16px 56px; background:var(--bg); color:var(--text); font:14px/1.5 var(--sans); -webkit-font-smoothing:antialiased; }
main { max-width:680px; margin:0 auto; }
.brand { margin:0 0 16px; font:800 19px/1 var(--sans); letter-spacing:-.03em; }
.brand b { color:var(--signal); font-weight:800; }
h1 { font-size:36px; line-height:1.05; letter-spacing:-.045em; font-weight:800; margin:0 0 10px; }
h2 { font-size:15px; margin:18px 0 6px; }
.lead { color:var(--muted); margin:0 0 22px; max-width:62ch; }
.card { background:var(--card); border:1px solid var(--line); border-radius:2px; padding:20px; margin-bottom:16px; }
label { display:block; font-weight:650; margin-bottom:4px; }
select, input[type=text], textarea { width:100%; padding:7px 10px; border:1px solid var(--line); border-radius:2px; background:var(--field); color:var(--text); font:inherit; transition:border-color .12s, box-shadow .12s; }
textarea { min-height:110px; font:13px/1.45 var(--mono); }
select:focus, input:focus, textarea:focus { outline:none; border-color:var(--text); box-shadow:0 0 0 3px var(--ring); }
button:focus-visible, summary:focus-visible { outline:2px solid var(--signal); outline-offset:2px; }
input::placeholder, textarea::placeholder { color:var(--muted); opacity:1; }
.title { display:flex; justify-content:space-between; align-items:baseline; gap:12px; font-weight:800; font-size:17px; letter-spacing:-.01em; margin-bottom:10px; }
.title .sub { font-weight:400; font-size:12px; color:var(--muted); font-family:var(--mono); letter-spacing:0; }
.bot { display:grid; grid-template-columns:minmax(0, 1fr) auto auto; gap:6px 10px; align-items:center; margin:0 0 8px; padding:10px 10px 10px 14px; border:1px solid var(--line); border-radius:2px; background:var(--card); }
.bot.on { border-color:var(--text); box-shadow:inset 0 0 0 1px var(--text); }
.bot .info { min-width:0; }
.bot .name { font-weight:700; overflow-wrap:anywhere; }
.bot .name .id { font-weight:400; font-size:12px; color:var(--muted); margin-left:8px; font-family:var(--mono); white-space:nowrap; }
.bot .acts { display:flex; gap:6px; justify-content:flex-end; }
.bot .what { color:var(--muted); font-size:13px; overflow-wrap:anywhere; }
.st { display:inline-flex; align-items:center; gap:6px; flex:0 0 auto; font-size:10.5px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; line-height:1.5; color:var(--muted); background:var(--sunken); border-radius:2px; padding:3px 8px; }
.st::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor; opacity:.6; }
.st.run { color:var(--ok); background:var(--ok-soft); }
.st.run::before { opacity:1; }
.st.wait { color:var(--warn); background:var(--warn-soft); }
button { font:inherit; font-weight:650; padding:7px 14px; border-radius:2px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; transition:background .12s, border-color .12s; }
button:hover:not(:disabled) { background:var(--sunken); border-color:var(--text); }
button.primary { background:var(--accent); border-color:var(--accent); color:var(--accent-text); font-weight:700; }
button.primary:hover:not(:disabled) { background:var(--signal-strong); border-color:var(--signal-strong); color:#fff; }
button.danger { color:var(--bad); }
button.danger:hover:not(:disabled) { background:var(--bad-soft); border-color:var(--bad); }
button.link { border:0; background:none; color:var(--text); padding:4px 0; font-weight:700; text-decoration:underline; text-decoration-color:var(--signal); text-decoration-thickness:2px; text-underline-offset:4px; }
button.link:hover:not(:disabled) { background:none; color:var(--signal-text); }
button:disabled { opacity:.5; cursor:default; }
.bot button, .line button { flex:0 0 auto; padding:5px 10px; font-size:12.5px; }
.bot button.danger { border-color:transparent; }
.editor { border:1px solid var(--text); border-radius:2px; padding:4px 16px 16px; margin:-4px 0 12px; background:var(--card); }
.editor.below { margin-top:12px; }
.field { margin-top:12px; }
.line { display:flex; gap:8px; align-items:center; margin-bottom:6px; }
.line > * { flex:1 1 0; min-width:0; }
.line .eq { flex:0 0 auto; color:var(--muted); }
.line .slot { flex:0 0 auto; font-size:10.5px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; padding:2px 7px; border:1px solid var(--line); border-radius:2px; color:var(--muted); background:var(--sunken); }
.line input.key { flex:0 1 42%; font-family:var(--mono); font-size:13px; }
.hint { color:var(--muted); font-size:13px; margin:6px 0 0; overflow-wrap:anywhere; }
details { margin-top:14px; }
summary { cursor:pointer; color:var(--muted); font-size:13px; }
details[open] summary { margin-bottom:8px; }
.actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:16px; }
.spacer { flex:1; }
.msg { margin-top:14px; font-size:14px; overflow-wrap:anywhere; }
.msg:empty { display:none; }
.monitor .msg { margin-top:10px; }
.msg p { margin:0 0 4px; }
.msg .ok { color:var(--ok); }
.msg .bad { color:var(--bad); }
.msg .note { color:var(--muted); }
.foot { color:var(--muted); font-size:12.5px; text-align:center; }
.hidden { display:none !important; }
.final { text-align:center; padding:36px 20px; }
code { font-family:var(--mono); font-size:13px; }
h2.sub { font-size:11px; letter-spacing:.1em; text-transform:uppercase; color:var(--muted); font-weight:700; margin-top:20px; }
.monitor { border:1px solid var(--text); border-radius:2px; padding:12px 14px 14px; margin:-4px 0 12px; background:var(--card); }
.mon-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.mon-head button { padding:6px 13px; font-size:13px; }
.mon-head .st { flex:0 1 auto; min-width:0; }
.confirm { border:1px solid var(--line); border-left:3px solid var(--signal); border-radius:2px; padding:12px 14px; margin-top:10px; background:var(--sunken); }
.confirm p { margin:0 0 4px; overflow-wrap:anywhere; font-size:14px; }
.confirm .q { font-weight:800; font-size:15px; }
.confirm .warn { color:var(--warn); }
.confirm .bad { color:var(--bad); }
.confirm .note { color:var(--muted); }
.confirm .actions { margin-top:10px; }
button.danger.solid, #mon-yes.danger { border-color:var(--bad); }
.log { margin:12px 0 0; padding:12px 14px; max-height:340px; min-height:72px; overflow:auto; background:var(--term); color:var(--term-ink); border:1px solid var(--term-line); border-radius:2px; font:12.5px/1.6 var(--mono); white-space:pre-wrap; overflow-wrap:anywhere; }
.log .ts { color:var(--term-dim); }
.log:focus-visible { outline:2px solid var(--signal); outline-offset:2px; }
.step { margin-top:22px; }
.step-title { display:flex; align-items:center; gap:10px; font-size:16px; font-weight:800; letter-spacing:-.01em; margin:0 0 10px; }
.step-title .num { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; border-radius:2px; background:var(--signal-strong); color:#fff; font-size:12px; font-weight:800; }
.note { color:var(--muted); font-size:13px; margin:6px 0 0; }
.banner { margin:14px 0 0; padding:10px 12px; border-radius:2px; background:var(--warn-soft); color:var(--text); font-size:14px; border-left:3px solid var(--signal); }
.acct { margin-bottom:8px; }
.acct .line { margin-bottom:0; }
.ex { flex:0 1 34% !important; font-weight:700; overflow-wrap:anywhere; margin:0; }
details.group { margin-top:18px; }
details.group > summary { display:flex; align-items:center; gap:10px; margin:0 -16px; padding:7px 16px; background:var(--bar); color:var(--bar-ink); font-weight:700; font-size:11px; letter-spacing:.1em; text-transform:uppercase; list-style:none; }
details.group > summary::-webkit-details-marker { display:none; }
details.group > summary::after { content:'▾'; margin-left:auto; font-size:12px; letter-spacing:0; }
details.group:not([open]) > summary::after { content:'▸'; }
.g-count { font-weight:700; font-size:10.5px; letter-spacing:0; color:var(--bar-ink); border:1px solid currentColor; border-radius:2px; padding:0 6px; opacity:.75; }
.g-body { padding-bottom:4px; }
.set { padding:10px 0; border-top:1px solid var(--line-soft); }
details.group .set:first-child { border-top:0; }
.set-head { display:flex; gap:14px; align-items:center; }
.set-label { flex:1 1 auto; min-width:0; }
.set-name { display:block; margin:0; font-weight:700; font-size:13.5px; overflow-wrap:anywhere; }
.set-key { display:block; margin-top:1px; font:10.5px/1.4 var(--mono); letter-spacing:.02em; color:var(--muted); overflow-wrap:anywhere; }
.set-ctl { flex:0 0 52%; min-width:0; display:flex; justify-content:flex-end; }
.set-ctl > * { width:100%; }
.set-ctl.wide { margin-top:8px; }
.set-ctl > .switch, .set-ctl > .seg { width:auto; }
.req { color:var(--signal-text); margin-left:3px; }
.desc { color:var(--muted); font-size:12.5px; margin:5px 0 0; overflow-wrap:anywhere; cursor:pointer; }
.desc:focus-visible { outline:2px solid var(--signal); outline-offset:1px; }
.desc.clamp { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.desc.clamp.long { -webkit-line-clamp:3; }
button.link.more { font-size:12px; padding:0; margin:-2px 0 4px; text-decoration-thickness:1px; text-underline-offset:3px; }
.meta { color:var(--muted); font-size:12px; margin:4px 0 0; overflow-wrap:anywhere; }
.change { color:var(--warn); font-size:12px; margin:4px 0 0; overflow-wrap:anywhere; }
.fix { color:var(--ok); font-size:12.5px; font-weight:600; margin:5px 0 0; overflow-wrap:anywhere; }
.fix::before { content:'✓ '; font-weight:800; }
.fix:empty { display:none; }
.err { color:var(--bad); font-size:13px; font-weight:600; margin:4px 0 0; }
.err:empty { display:none; }
.has-error select, .has-error .chips, .has-error .seg, .has-error .box, .has-error .line-row input { border-color:var(--bad) !important; box-shadow:0 0 0 1px var(--bad); }
.has-error select:focus, .has-error .line-row input:focus, .has-error .box:focus-within, .has-error .chips:focus-within, .has-error .seg:focus-within { box-shadow:0 0 0 1px var(--bad), 0 0 0 4px var(--ring); }
.box { display:flex; align-items:stretch; width:100%; border:1px solid var(--line); border-radius:2px; background:var(--field); overflow:hidden; transition:border-color .12s, box-shadow .12s; }
.box:focus-within { border-color:var(--text); box-shadow:0 0 0 3px var(--ring); }
.box input[type=text] { flex:1 1 0; width:auto; min-width:4.5em; border:0; border-radius:0; background:transparent; box-shadow:none !important; }
.box input.numeric { font-family:var(--mono); font-size:13.5px; font-variant-numeric:tabular-nums; text-align:right; }
.box .unit { display:block; flex:0 0 auto; min-width:44px; max-width:45%; padding:7px 9px; border-left:1px solid var(--line); background:var(--sunken); color:var(--text); font-size:12px; font-weight:600; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.pair .box { flex:1 1 7.5em; min-width:0; }
.pair .eq { flex:0 0 auto; color:var(--muted); }
.switch { display:inline-flex; align-items:center; gap:10px; cursor:pointer; margin:0; font-weight:500; }
.switch input { position:absolute; opacity:0; width:1px; height:1px; }
.switch .track { width:38px; height:20px; border-radius:2px; background:var(--line); position:relative; transition:background .15s; flex:0 0 auto; }
.switch .track::after { content:''; position:absolute; top:3px; left:3px; width:14px; height:14px; border-radius:1px; background:#fff; transition:left .15s; }
.switch input:checked + .track { background:var(--ok); }
.switch input:checked + .track::after { left:21px; }
.switch input:indeterminate + .track::after { left:12px; }
.switch input:focus-visible + .track { outline:2px solid var(--signal); outline-offset:2px; }
.sw-text { font-size:12px; font-weight:700; letter-spacing:.05em; text-transform:uppercase; color:var(--muted); min-width:24px; }
.seg { display:inline-flex; flex-wrap:wrap; border:1px solid var(--line); border-radius:2px; overflow:hidden; background:var(--field); }
.seg button { border:0; border-radius:0; padding:6px 13px; font-size:12.5px; font-weight:700; background:transparent; }
.seg button + button { border-left:1px solid var(--line); }
.seg button:focus-visible { outline:2px solid var(--signal); outline-offset:-3px; }
.seg button:hover:not(:disabled) { border-color:var(--line); }
.seg button[aria-checked=true], .seg button[aria-checked=true]:hover:not(:disabled) { background:var(--accent); color:var(--accent-text); }
.chips { display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:6px; border:1px solid var(--line); border-radius:2px; background:var(--field); cursor:text; transition:border-color .12s, box-shadow .12s; }
.chips:focus-within { border-color:var(--text); box-shadow:0 0 0 3px var(--ring); }
.chips input[type=text] { flex:1 1 90px; min-width:80px; border:0; padding:4px; background:transparent; box-shadow:none !important; }
.chip { display:inline-flex; align-items:center; gap:2px; padding:1px 3px 1px 9px; border:1px solid var(--text); border-radius:2px; background:var(--card); font:700 12.5px/1.6 var(--mono); }
.chip button { border:0; background:none; padding:0 6px; font-size:15px; line-height:1; color:var(--muted); }
.chip button:hover:not(:disabled) { background:none; color:var(--bad); }
.line.free { display:block; }
.line-row { display:flex; gap:8px; align-items:center; }
.line-row > * { flex:1 1 0; min-width:0; }
.line-row .eq { flex:0 0 auto; color:var(--muted); }
.line-row input.key { flex:0 1 42%; font-family:var(--mono); font-size:13px; }
.line-row button { flex:0 0 auto; padding:4px 10px; font-size:13px; }
.bar { position:sticky; bottom:0; z-index:2; display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin:18px -16px -16px; padding:12px 16px; background:var(--card); border-top:2px solid var(--text); }
.bar-msg { color:var(--bad); font-size:13px; font-weight:600; flex:1 1 200px; overflow-wrap:anywhere; }
.bar-msg:empty { flex:1 1 0; }
details.paste { margin-top:14px; }
#add-bot.below { margin-top:4px; }
@media (max-width:660px) { .bot { grid-template-columns:minmax(0, 1fr) auto; } .bot .acts { grid-column:1 / -1; flex-wrap:wrap; } }
@media (max-width:520px) { h1 { font-size:30px; } .set-head { flex-wrap:wrap; gap:8px; } .set-ctl { flex-basis:100%; justify-content:flex-start; } .set-ctl > .switch, .set-ctl > .seg { width:auto; } .acct .line { flex-wrap:wrap; } .acct .ex { flex-basis:100% !important; } }
</style>
</head>
<body>
<main>
  <p class="brand" aria-hidden="true"><b>2</b>oolkit</p>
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
            <p class="banner hidden" id="running-banner" role="note"></p>
            <section class="step" id="strategy-row">
              <label class="step-title" for="bot-strategy-pick" id="l-strategy"></label>
              <select id="bot-strategy-pick"></select>
              <input type="text" id="bot-strategy" class="hidden" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64">
              <div id="strategy-about"></div>
              <details class="hidden" id="strategy-caution"><summary id="strategy-caution-summary"></summary><p class="desc" id="strategy-caution-text"></p></details>
            </section>
            <details class="paste" id="paste">
              <summary id="paste-summary"></summary>
              <textarea id="paste-text" autocomplete="off" autocapitalize="none" spellcheck="false"></textarea>
              <div class="actions"><button id="paste-apply" type="button"></button><span class="hint" id="paste-note"></span></div>
            </details>
            <div id="body">
              <section class="step">
                <label class="step-title" for="bot-label" id="l-label"></label>
                <input type="text" id="bot-label" autocomplete="off" spellcheck="false" maxlength="60">
                <p class="note" id="label-note"></p>
              </section>
              <section class="step" id="accounts-step">
                <h3 class="step-title" id="l-accounts"></h3>
                <div id="account-rows"></div>
                <button class="link" id="add-account" type="button"></button>
              </section>
              <section class="step" id="settings-step">
                <h3 class="step-title" id="l-settings"></h3>
                <p class="note" id="settings-note"></p>
                <div id="setting-fields"></div>
                <h2 class="sub" id="l-more"></h2>
                <div id="setting-rows"></div>
                <button class="link" id="add-setting" type="button"></button>
              </section>
            </div>
            <div class="bar" id="bar">
              <span class="bar-msg" id="bar-msg" role="alert"></span>
              <button id="cancel" type="button"></button>
              <button class="primary" id="save" type="button"></button>
            </div>
          </div>
          <div class="monitor hidden" id="monitor">
            <div class="mon-head"><span class="mon-state" id="mon-state"></span><span class="spacer"></span><button class="primary" id="mon-start" type="button"></button><button id="mon-restart" type="button"></button><button id="mon-stop" type="button"></button></div>
            <p class="note hidden" id="mon-off"></p>
            <div class="msg" id="mon-msg" role="status" aria-live="polite"></div>
            <div class="confirm hidden" id="mon-confirm">
              <div id="mon-confirm-text"></div>
              <div class="actions"><button class="primary" id="mon-yes" type="button"></button><button id="mon-no" type="button"></button></div>
            </div>
            <pre class="log" id="mon-log" tabindex="0"></pre>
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
    title: '2oolkit bots', heading: 'Your bots',
    lead: 'Make a bot, change it, start and stop it, and watch it run. No key appears on this page: choose an account, and the bot uses its keys when it starts.',
    none: 'The bot program is not installed yet. Run 2oolkit bot install --yes in a terminal, or ask your AI tool to install it, then open this page again.',
    bots: 'My bots', runtime: 'bot program {v}', add_bot: '+ New bot',
    state_running: 'running', state_stopped: 'stopped', state_exited: 'ended', state_new: 'not started', state_starting: 'starting',
    watch: 'Monitor', edit: 'Edit', close: 'Close', copy: 'Copy', remove: 'Delete',
    step_strategy: 'Choose a strategy', step_label: 'Name', step_accounts: 'Choose accounts', step_settings: 'Settings',
    label_hint: 'e.g. BTC grid, small', label_note_new: 'The name shown in the list. You can leave it empty.', label_note_id: 'Name used in commands: {name}',
    pick_strategy: 'Choose a strategy', strategy_free: 'Strategy name (TRADING_TYPE)', caution: 'Know this before you start it',
    add_account: '+ Add an account', pick_exchange: 'Choose an exchange', pick_account: 'Choose an account', no_use: 'not used',
    default_account: 'Default account', not_ready: 'keys missing', no_account: 'no account registered', used_by: 'used by bot {bots}',
    register_hint: 'Register keys: 2oolkit setup {id} in a terminal', account_change_note: 'A changed account takes effect when the bot is started again.',
    register_keys: 'Register {name} keys ↗', keys_opened: 'The key registration page opened in a new window. Come back here when you are done, and choose the account.',
    settings_note_new: 'Filled in with example values. Change what you want; an empty field uses the bot program’s default.',
    other_group: 'Other', more_settings: 'Other settings', add_setting: '+ Add a setting by name', setting_name: 'name (e.g. TRADING_MARGIN)', setting_value: 'value',
    default_is: 'empty means {v}', default_mark: 'default', unset_default: 'program default',
    running_readonly: 'This bot is running, and this page was opened by an AI tool with read-only access, so it cannot change a running bot. Change it in a terminal (2oolkit bot edit {name}) or stop it first.', pick_one: 'Choose', on: 'On', off: 'Off', required: 'required', more: 'more', less: 'less',
    range: 'Allowed: {range}', list_hint: 'Press Enter or comma after each', list_placeholder: 'e.g. {v}', list_add: 'type and press Enter', chip_remove: 'Remove {v}',
    pair_low: 'low', pair_high: 'high', change_note: 'Changing it while it runs: {text}',
    running_banner: 'This bot is running. When you save, it reads the new settings at its next checkpoint. A changed account takes effect when it is started again.',
    err_required: 'This value is required.', err_number: 'Enter a number.', err_integer: 'Enter a whole number.', err_range: 'Out of the allowed range ({range}).',
    err_choice: 'Choose one of the listed values.', err_bool: 'Must be on or off.', err_count: 'Enter {n} values.', err_item: '"{v}" is not a number.',
    err_symbol: '"{v}" cannot be a symbol (letters and digits).', err_account: 'Choose an account.', err_no_account: 'No {exchange} account is registered. Register its keys first.',
    err_chars: 'Not part of a number: {chars}. Enter digits only.', err_pair: 'One number in each box.',
    err_places: 'It is stored as {v}, which is not {n} values: type the numbers again.', fix_read: 'Read as {v}.',
    fix_min: 'The least it takes is {v}, so it was set to {v}.', fix_max: 'The most it takes is {v}, so it was set to {v}.',
    fix_korean: 'Typed with the Korean keyboard layout: read as {v}.',
    err_dup: 'This setting is already there.', err_name: 'A setting name is capital letters, digits and underscores.', err_value: 'Enter a value or remove this line.', err_server: 'Check this one.',
    bar_problems: 'Check the marked fields ({n}).',
    paste: 'Paste the setting.env you use', paste_hint: 'Paste the setting.env you already use, keys and all: lines that hold keys are dropped here and never leave this page.',
    paste_apply: 'Fill in', pasted: 'Filled in: {n} settings', pasted_left: 'Lines not taken: {names} (keys come from the account)', pasted_none: 'No line that is a setting was found.',
    pasted_unknown: 'The strategy of this file ({strategy}) is not in the list. Choose a strategy first, then paste again.', pasted_pick: 'Choose a strategy first, then paste again: the file has no TRADING_TYPE line.',
    pasted_other: 'This file is for another strategy ({strategy}): check what was filled in.',
    pasted_env: 'The lines that choose an environment ({names}) were not taken. The environment comes from the account: if this file is for a testnet or demo, choose an account registered for it yourself.',
    create: 'Create', save: 'Save', saving: 'Saving…', cancel: 'Cancel', finish: 'Done', finished: 'Done. You can close this window. Bots that run keep running.',
    created: 'Bot {name} was created. You can start it right here.', changed: 'The settings of bot {name} were saved.', removed: 'Bot {name} was deleted.',
    running_note: 'A running bot reads the new settings at its next checkpoint. If you changed an account, press "Restart".',
    remove_confirm: 'Delete bot {name}? Its settings, its logs and the files it wrote are deleted too.',
    too_many: 'A bot can use two {exchange} accounts at most.', need_strategy: 'Choose a strategy.',
    start: 'Start', stop: 'Stop', restart: 'Restart', starting: 'Starting…', stopping: 'Stopping…', checking: 'Checking…',
    start_q: 'Start bot {name}?', start_accounts: 'Accounts: {accounts}', start_keys: 'keys given to the bot: {keys}',
    start_update: 'A newer bot program, {v}, is downloaded first ({mb} MB). The bot starts when that is done.',
    start_notset: 'Settings without a value: {names}', start_real: 'Once started it places real orders on these accounts.',
    start_blocked: 'It cannot be started yet: {why}',
    stop_q: 'Stop bot {name}?', stop_note: 'Open orders and positions stay as they are when it stops. Check them at the exchange.',
    restart_q: 'Restart bot {name}?', restart_note: 'It is stopped first; before it starts, you see once more what it starts with.',
    restart_stopped: 'Bot {name} was stopped.',
    not_running: 'Bot {name} was not running.', no_accounts: 'No account',
    control_off: 'This page was opened by an AI tool with read-only access, so it cannot start or stop bots. Start it in a terminal: 2oolkit bot start {name} --yes',
    control_nodialog: 'This AI tool cannot show an approval dialog, so this page cannot start or stop bots. Open it from a terminal with 2oolkit bot setup to do that here.',
    approve_wait: 'Approve it in your AI tool…', approve_note: 'Your AI tool (Claude, …) is showing an approval request. Nothing happens until you approve it there.',
    not_approved: 'It was not approved in your AI tool, so nothing was done.',
    cancel_start: 'Cancel start', cancel_start_q: 'Cancel the start of bot {name}?', cancel_start_note: 'A newer bot program is being downloaded. If you cancel, the bot is not started when it is done.',
    start_cancelled: 'The start of bot {name} was cancelled.',
    started: 'Bot {name} was started.', start_wait: '{name}: a newer bot program is downloaded first; it starts when that is done. Its state changes shortly.', start_failed: 'Bot {name} ended right after starting. See its output below.',
    stopped: 'Bot {name} was stopped. Open orders and positions are as they were: check them at the exchange.',
    mon_since: '{state} · {time}', time_now: 'just started', time_m: '{m}m', time_hm: '{h}h {m}m', time_dh: '{d}d {h}h', mon_version: 'bot program {v}', mon_empty: 'Nothing printed yet.', mon_withheld: 'The output cannot be shown: {why}',
    expires: 'This page closes in about {n} min. Bots keep running whatever happens to it.',
    expired: 'This page has expired or was already closed. Bots that run keep running. To see them again, ask your AI tool to open the bot page, or run 2oolkit bot setup in a terminal.',
    error: 'Something went wrong: {message}'
  };
  function t(key, vars) {
    var s = TEXT[key] || key;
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
  // What the editor holds, or null (the list alone): { create, name, label, strategy, updatedAt,
  //   accounts: [{ slot, exchange, profile, fixed, optional, auto }], values: { NAME: value } of the settings the
  //   strategy lists, settings: [{ name, value }] of any others, errors: { key: message } }
  var edit = null;
  var watch = null;     // the bot whose monitor is open
  var watched = null;   // the last answer of /api/bots/monitor for it
  var asking = null;    // a start, stop or restart that waits for the person's yes: { kind, name, updatedAt, lines, ok }
  var here = true;      // the person did something in the page since the monitor last asked
  var busyNow = false;  // a start or stop is under way: its button says so
  var working = false;  // a request of the person's is under way: its buttons stay off until it is answered
  var expiresAt = 0;
  var closed = false;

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
          problem.fields = Array.isArray(data.fields) ? data.fields : [];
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

  // Said where the person is looking: in the monitor of the bot it is about when that is open, else under the list.
  function showMessage(lines, about) {
    var box = $(watch && (about === undefined || about === watch) ? 'mon-msg' : 'msg');
    $('msg').textContent = '';
    $('mon-msg').textContent = '';
    lines.forEach(function (line) { box.appendChild(el('p', line.kind || '', line.text)); });
  }
  function fail(err, about) {
    if (closed) return;
    showMessage([{ text: t('error', { message: err && err.message ? err.message : String(err) }), kind: 'bad' }], about);
  }

  function exchangeOf(id) { return state.exchanges.filter(function (x) { return x.id === id; })[0]; }
  function exchangeName(id) { var x = exchangeOf(id); return x ? x.name : id; }
  function strategyOf(id) { return state.strategies.filter(function (s) { return s.id === id; })[0]; }
  function profileLabel(name) { return name === 'default' ? t('default_account') : name; }
  function accountsText(bot) {
    return Object.keys(bot.accounts).sort().map(function (slot) {
      var a = bot.accounts[slot];
      return exchangeName(a.exchange) + ' · ' + profileLabel(a.profile);
    }).join(', ');
  }
  function strategyTitle(id) { var s = strategyOf(id); return s && s.title ? s.title : id; }

  // ---- accounts
  // Which account variable set a row fills: one account of an exchange is "<exchange>"; two are "<exchange>-a" and
  // "<exchange>-b". A row keeps the slot it was read with (a bot's B account stays B whatever is added or removed);
  // a new row takes what is free. Returns the slot of every row, or null when an exchange has more than two.
  function slotsOf(rows) {
    var groups = {};
    rows.forEach(function (r, i) { if (r.exchange) (groups[r.exchange] = groups[r.exchange] || []).push(i); });
    var out = rows.map(function (r) { return r.fixed ? r.slot : ''; });
    var fits = true;
    Object.keys(groups).forEach(function (x) {
      var at = groups[x].filter(function (i) { return !rows[i].fixed; });
      if (!at.length) return;
      if (groups[x].length > 2) { fits = false; return; }
      if (at.length === 1 && groups[x].length === 1) {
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
  // The one account an exchange has needs no choosing — at the moment the exchange (or the strategy) is picked, for
  // the only row of that exchange. Never for a row that already names an account, and never again on a later redraw.
  // It is marked as chosen so: a pasted file that names an environment takes it back.
  function chooseOnly(row) {
    if (row.optional) return; // an account the strategy can do without is used only when it is chosen
    var ready = readyAccounts(row.exchange);
    var rowsOfIt = edit.accounts.filter(function (r) { return r.exchange === row.exchange; }).length;
    if (!row.profile && ready.length === 1 && rowsOfIt === 1) { row.profile = ready[0].profile; row.auto = true; }
  }

  function accountSelect(row, i) {
    var acct = el('select');
    acct.id = 'a-' + i;
    var x = exchangeOf(row.exchange);
    var none = el('option', '', !x ? t('pick_account') : row.optional ? t('no_use') : x.accounts.length ? t('pick_account') : t('no_account'));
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
    acct.addEventListener('change', function () { row.profile = acct.value; row.auto = false; setError('@' + i, ''); });
    return acct;
  }

  function accountRow(row, slot, i, running) {
    var wrap = el('div', 'acct');
    wrap.setAttribute('data-err', '@' + i);
    if (slot) wrap.setAttribute('data-slot', slot);
    var line = el('div', 'line');
    var which = /-([ab])$/.exec(slot || '');
    if (row.fixed) {
      // the strategy says which exchanges it trades on: only the account is chosen
      var name = el('label', 'ex', exchangeName(row.exchange) + (which ? ' ' + which[1].toUpperCase() : ''));
      name.htmlFor = 'a-' + i;
      name.title = slot;
      line.appendChild(name);
      line.appendChild(accountSelect(row, i));
    } else {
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
      ex.addEventListener('change', function () {
        row.exchange = ex.value;
        row.profile = '';
        row.slot = '';
        chooseOnly(row);
        renderEditor();
      });
      var del = el('button', '', '×');
      del.type = 'button';
      del.setAttribute('aria-label', t('remove'));
      del.addEventListener('click', function () { edit.accounts.splice(edit.accounts.indexOf(row), 1); edit.errors = {}; renderEditor(); });
      line.appendChild(ex);
      if (which) {
        var tag = el('span', 'slot', which[1].toUpperCase());
        tag.title = slot;
        line.appendChild(tag);
      }
      line.appendChild(accountSelect(row, i));
      line.appendChild(del);
    }
    wrap.appendChild(line);
    var x = exchangeOf(row.exchange);
    // an exchange with no account here: how to get one, where the choice would be — the key page itself, where this
    // page can open it (the terminal that opened this page is busy with it)
    if (x && !x.accounts.length) {
      if (state.keys) {
        var hint = el('p', 'meta');
        var reg = el('button', 'link', t('register_keys', { name: x.name }));
        reg.type = 'button';
        reg.setAttribute('data-act', 'register');
        reg.addEventListener('click', function () { openKeyPage(x.id); });
        hint.appendChild(reg);
        if (keysOpenedFor === x.id) hint.appendChild(el('span', 'hint', ' ' + t('keys_opened')));
        wrap.appendChild(hint);
      } else wrap.appendChild(el('p', 'meta', t('register_hint', { id: x.id })));
    }
    if (running) wrap.appendChild(el('p', 'change', t('account_change_note')));
    wrap.appendChild(el('p', 'err', edit.errors['@' + i] || ''));
    if (edit.errors['@' + i]) wrap.classList.add('has-error');
    return wrap;
  }

  // ---- settings
  var NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;
  var INTEGER = /^-?\d+$/;
  // what a value of a list is written as, and read back: [BTC,ETH] or 20,50,100 — quotes and brackets optional
  function splitList(value) {
    return String(value == null ? '' : value).trim().replace(/^["']|["']$/g, '').trim().replace(/^\[|\]$/g, '').split(',').map(function (v) { return v.trim().replace(/^["']|["']$/g, ''); }).filter(function (v) { return v !== ''; });
  }
  function joinList(info, items) {
    if (!items.length) return '';
    var text = items.join(',');
    return info.list && info.list.brackets ? '[' + text + ']' : text;
  }
  function unitText(unit) {
    return unit || '';
  }
  function rangeText(info) {
    if (info.range) return info.range;
    var parts = [];
    if (info.min !== undefined) parts.push((info.minExclusive ? '> ' : '>= ') + info.min);
    if (info.max !== undefined) parts.push((info.maxExclusive ? '< ' : '<= ') + info.max);
    return parts.join(', ');
  }
  function looksLikeCoin(info) { return /(^|_)(COIN|COINS|SYMBOL|SYMBOLS|TICKER|TICKERS|BASE)\d*$/.test(info.name); }
  // btc is BTC; kPEPE stays kPEPE — only what is all in small letters is written in capitals
  function symbolCase(v) { return v === v.toLowerCase() ? v.toUpperCase() : v; }
  // A setting's name in words: GRID_LOWER_PRICE is "Grid lower price", RSI_PERIOD "RSI period". The name itself
  // stays under it: that is what a setting file and the commands use.
  var ABBR = { usd: 'USD', usdt: 'USDT', usdc: 'USDC', krw: 'KRW', btc: 'BTC', eth: 'ETH', sol: 'SOL', xrp: 'XRP', rsi: 'RSI', ema: 'EMA', sma: 'SMA', ma: 'MA', atr: 'ATR', macd: 'MACD', vwap: 'VWAP', twap: 'TWAP', dca: 'DCA', tp: 'TP', sl: 'SL', pnl: 'PnL', roi: 'ROI', oi: 'OI', api: 'API', id: 'ID', url: 'URL', ws: 'WS', bb: 'BB', hl: 'HL', bps: 'bps', ms: 'ms' };
  function humanName(name) {
    return String(name).split('_').filter(function (w) { return w !== ''; }).map(function (w, i) {
      var lower = w.toLowerCase();
      if (ABBR[lower]) return ABBR[lower];
      if (/\d/.test(w)) return w.toUpperCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    }).join(' ');
  }
  // Letters typed while the keyboard was set to Korean: each Hangul letter stands for the keys that were pressed, so
  // BTC typed in the Korean layout is three Hangul letters. A symbol or a setting name is never Hangul, so there it
  // is read as those keys.
  var CHO = 'rRseEfaqQtTdwWczxvg';
  var JUNG = ['k', 'o', 'i', 'O', 'j', 'p', 'u', 'P', 'h', 'hk', 'ho', 'hl', 'y', 'n', 'nj', 'np', 'nl', 'b', 'm', 'ml', 'l'];
  var JONG = ['', 'r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'qt', 't', 'T', 'd', 'w', 'c', 'z', 'x', 'v', 'g'];
  var JAMO = ['r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'E', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'Q', 'qt', 't', 'T', 'd', 'w', 'W', 'c', 'z', 'x', 'v', 'g'].concat(JUNG);
  // syllables, letters as typed, and letters as some systems store them (decomposed)
  function hasKorean(text) { return /[\u1100-\u11FF\u3131-\u3163\uAC00-\uD7A3]/.test(text); }
  function fromKorean(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0xAC00 && c <= 0xD7A3) {
        var n = c - 0xAC00;
        out += CHO.charAt(Math.floor(n / 588)) + JUNG[Math.floor((n % 588) / 28)] + JONG[n % 28];
      } else if (c >= 0x3131 && c <= 0x3163) out += JAMO[c - 0x3131];
      else if (c >= 0x1100 && c <= 0x1112) out += CHO.charAt(c - 0x1100);
      else if (c >= 0x1161 && c <= 0x1175) out += JUNG[c - 0x1161];
      else if (c >= 0x11A8 && c <= 0x11C2) out += JONG[c - 0x11A8 + 1];
      else out += text.charAt(i);
    }
    return out;
  }
  // What a symbol or a name was meant to be: Hangul as the keys that were pressed, full-width letters as plain ones.
  // Hangul carries no reliable case (seven keys only have a shifted letter): a symbol read from it is put in capitals.
  function plainLetters(text) {
    var korean = hasKorean(String(text));
    return { value: (korean ? fromKorean(String(text)) : String(text)).normalize('NFKC'), korean: korean };
  }
  // A number as people write it: 1,000 and a full-width 1000 are 1000, .5 is 0.5, 5. is 5, 007 is 7. Nothing else is
  // guessed at — 1,5 (15 or 1.5?), 0,500, 1e3, 10k, 25 30 — : null, and the page says it is not a number.
  function readNumber(raw) {
    var s = String(raw == null ? '' : raw).normalize('NFKC').replace(/[\u2212\u2013\u2014]/g, '-').replace(/\u3002/g, '.').trim();
    if (s.charAt(0) === '+') s = s.slice(1);
    // thousands: groups of three after a first group that does not start with 0
    if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replace(/,/g, '');
    if (!NUMBER.test(s)) return null;
    var neg = s.charAt(0) === '-';
    var body = neg ? s.slice(1) : s;
    if (body.charAt(0) === '.') body = '0' + body;
    if (body.charAt(body.length - 1) === '.') body = body.slice(0, -1);
    body = body.replace(/^0+(?=\d)/, '');
    return (neg ? '-' : '') + body;
  }
  // A number typed with the unit after it (25 USDT, when the field says USDT): the unit is already there.
  function withoutUnit(text, info) {
    var s = String(text).trim();
    var unit = info.unit ? String(info.unit).trim().toLowerCase() : '';
    if (unit && s.length > unit.length && s.slice(-unit.length).normalize('NFKC').toLowerCase() === unit) s = s.slice(0, -unit.length).trim();
    return s; // as typed: what is said about it names the characters the person typed
  }
  // What in a typed number cannot be part of one (a letter, Hangul, a unit other than the field's own), said while it
  // is typed. Nothing is taken out: 1e3 or 10k must not quietly become 13 or 10.
  function strayChars(text, info) {
    var seen = [];
    Array.from(withoutUnit(text, info)).forEach(function (ch) {
      var n = ch.normalize('NFKC').replace(/[\u2212\u2013\u2014]/g, '-').replace(/\u3002/g, '.');
      if (/^[0-9.,\s+-]+$/.test(n) || seen.indexOf(ch) >= 0) return;
      seen.push(ch);
    });
    // a character that shows nothing (a zero-width space from a copy) is named by its code
    return seen.map(function (ch) {
      return /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/.test(ch) ? ' [U+' + ('000' + ch.charCodeAt(0).toString(16).toUpperCase()).slice(-4) + '] ' : ch;
    }).join('').replace(/\s+/g, ' ').trim();
  }
  // A bound written as a number can be (1e-7 is 0.0000001); one that cannot be written plainly is not used to correct.
  function plainBound(n) {
    var s = String(n);
    if (!/e/i.test(s)) return s;
    if (Math.abs(n) >= 1) return null;
    var f = Number(n).toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
    return NUMBER.test(f) && Number(f) === Number(n) ? f : null;
  }
  // A number the person typed, when the field is left: written plainly, and brought inside the allowed range where
  // that range has edges it includes. What was changed is said under the field; what cannot be read is left as it is.
  function tidyNumber(info, value) {
    var n = readNumber(withoutUnit(value, info));
    if (n === null) return null;
    if (info.integer && /^-?\d+\.0*$/.test(n)) n = n.replace(/\.0*$/, '');
    var low = info.min !== undefined && !info.minExclusive ? plainBound(info.min) : null;
    var high = info.max !== undefined && !info.maxExclusive ? plainBound(info.max) : null;
    if (low !== null && NUMBER.test(n) && Number(n) < info.min) return { value: low, note: t('fix_min', { v: low }) };
    if (high !== null && NUMBER.test(n) && Number(n) > info.max) return { value: high, note: t('fix_max', { v: high }) };
    return { value: n, note: n !== String(value).trim() ? t('fix_read', { v: n }) : '' };
  }
  // what is wrong with a number field while it is typed: a character that is not part of a number, said at once
  function numberSlip(text, info) {
    var stray = strayChars(text, info);
    return stray ? t('err_chars', { chars: stray }) : '';
  }
  function fixNote(name, text) {
    var node = document.querySelector('[data-setting="' + name + '"] .fix');
    if (node) node.textContent = text || '';
  }
  function composing(e) { return !!(e && (e.isComposing || e.keyCode === 229)); }
  // The value a setting has on the screen: what was entered, else what the bot program uses when it is left empty.
  function effective(name) {
    var listed = strategyOf(edit.strategy);
    var info = listed ? listed.settings.filter(function (x) { return x.name === name; })[0] : null;
    var v = edit.values[name];
    if (v !== undefined && String(v).trim() !== '') return String(v).trim();
    return info && info.default !== undefined ? info.default : '';
  }
  // A setting that is read only when another one has a value is shown only then; what it holds is kept meanwhile.
  function visible(info, depth) {
    if (!info.requires) return true;
    var listed = strategyOf(edit.strategy);
    var lead = listed ? listed.settings.filter(function (x) { return x.name === info.requires.name; })[0] : null;
    if (lead && (depth || 0) < 5 && !visible(lead, (depth || 0) + 1)) return false;
    return effective(info.requires.name).toUpperCase() === String(info.requires.value).toUpperCase();
  }
  // What is wrong with a value, in a few words — or nothing.
  function problemOf(info, raw) {
    var v = String(raw == null ? '' : raw).trim();
    if (info.list) {
      var items = splitList(v);
      if (!items.length) return info.required ? t('err_required') : '';
      // a list of a fixed count counts its empty places too: [30,70,] is not two values
      var places = v.replace(/^["']|["']$/g, '').trim().replace(/^\[|\]$/g, '').split(',');
      if (info.list.count && items.length === info.list.count && places.length !== info.list.count) return t('err_places', { v: v, n: info.list.count });
      if (info.list.count && items.length !== info.list.count) return t('err_count', { n: info.list.count });
      if (info.list.of === 'number') {
        var bad = items.filter(function (x) { return !NUMBER.test(x) || (info.list.integer && !INTEGER.test(x)); })[0];
        if (bad !== undefined) return t('err_item', { v: bad });
      }
      return '';
    }
    if (v === '') return info.required ? t('err_required') : '';
    if (info.type === 'boolean') return v === 'true' || v === 'false' ? '' : t('err_bool');
    if (info.choices && info.choices.indexOf(v) < 0) return t('err_choice');
    if (info.type === 'number') {
      if (!NUMBER.test(v)) return t('err_number');
      if (info.integer && !INTEGER.test(v)) return t('err_integer');
      var n = Number(v);
      if ((info.min !== undefined && (info.minExclusive ? n <= info.min : n < info.min)) || (info.max !== undefined && (info.maxExclusive ? n >= info.max : n > info.max))) return t('err_range', { range: rangeText(info) });
    }
    return '';
  }
  function setError(key, message) {
    if (message) edit.errors[key] = message; else delete edit.errors[key];
    var node = document.querySelector('[data-err="' + key + '"]');
    if (!node) return;
    node.classList.toggle('has-error', !!message);
    var line = node.querySelector('.err');
    if (line) line.textContent = message || '';
  }
  function changed(info) {
    setError(info.name, '');
    if (strategyOf(edit.strategy).settings.some(function (x) { return x.requires && x.requires.name === info.name; })) refreshConditions();
  }
  function refreshConditions() {
    var listed = strategyOf(edit.strategy);
    if (!listed) return;
    listed.settings.forEach(function (info) {
      var node = document.querySelector('[data-setting="' + info.name + '"]');
      if (node) node.classList.toggle('hidden', !visible(info));
    });
    Array.prototype.forEach.call(document.querySelectorAll('#setting-fields .group'), function (group) {
      var shown = group.querySelectorAll('.set:not(.hidden)').length;
      group.classList.toggle('hidden', shown === 0);
      group.querySelector('.g-count').textContent = String(shown);
    });
  }

  // The widgets: a switch for on/off, buttons for a few choices, a list for many, a number with its unit, one chip
  // per value for a list — so that a value cannot be written in a form the bot program does not read.
  function switchWidget(info) {
    var wrap = el('label', 'switch');
    var box = el('input');
    box.type = 'checkbox';
    box.id = 's-' + info.name;
    box.setAttribute('role', 'switch');
    var word = el('span', 'sw-text');
    function draw() {
      var now = effective(info.name);
      box.checked = now === 'true';
      box.indeterminate = now === '';
      word.textContent = now === '' ? t('unset_default') : t(box.checked ? 'on' : 'off');
    }
    box.addEventListener('change', function () { edit.values[info.name] = box.checked ? 'true' : 'false'; draw(); changed(info); });
    wrap.appendChild(box);
    wrap.appendChild(el('span', 'track'));
    wrap.appendChild(word);
    draw();
    return wrap;
  }
  function segmentsWidget(info) {
    var group = el('div', 'seg');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', info.name);
    function draw() {
      var now = effective(info.name);
      Array.prototype.forEach.call(group.children, function (b) { b.setAttribute('aria-checked', b.getAttribute('data-v') === now ? 'true' : 'false'); });
    }
    info.choices.forEach(function (choice, i) {
      var b = el('button', '', choice);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('data-v', choice);
      if (i === 0) b.id = 's-' + info.name;
      if (info.default === choice) b.title = t('default_mark');
      b.addEventListener('click', function () { edit.values[info.name] = choice; draw(); changed(info); });
      group.appendChild(b);
    });
    draw();
    return group;
  }
  function selectWidget(info) {
    var input = el('select');
    input.id = 's-' + info.name;
    var value = edit.values[info.name] === undefined ? '' : String(edit.values[info.name]);
    var blank = el('option', '', info.default !== undefined ? t('default_is', { v: info.default + (info.unit ? ' ' + unitText(info.unit) : '') }) : t('pick_one'));
    blank.value = '';
    input.appendChild(blank);
    var known = false;
    info.choices.forEach(function (c) {
      var o = el('option', '', c + (info.unit ? ' ' + unitText(info.unit) : ''));
      o.value = c;
      if (c === value) known = true;
      input.appendChild(o);
    });
    if (value !== '' && !known) { // a value the list does not have stays what it is, and is said to be wrong
      var other = el('option', '', value);
      other.value = value;
      input.appendChild(other);
    }
    input.value = value;
    input.addEventListener('change', function () { edit.values[info.name] = input.value; changed(info); });
    return input;
  }
  function textWidget(info) {
    var wrap = el('div', 'box');
    var input = el('input');
    input.type = 'text';
    input.id = 's-' + info.name;
    input.autocomplete = 'off';
    input.spellcheck = false;
    var number = info.type === 'number';
    if (number) { input.setAttribute('inputmode', 'decimal'); input.className = 'numeric'; }
    var coin = !number && looksLikeCoin(info);
    if (coin) input.setAttribute('autocapitalize', 'characters');
    input.value = edit.values[info.name] === undefined ? '' : String(edit.values[info.name]);
    if (info.default !== undefined) input.placeholder = t('default_is', { v: info.default });
    // Only what the person typed here is corrected: a value from a pasted file, a bot's own value or an example is
    // said to be wrong, never changed behind their back.
    var touched = false;
    function typed(e) {
      if (composing(e)) return; // a Korean letter being put together: looked at when it is done
      touched = true;
      fixNote(info.name, '');
      edit.values[info.name] = input.value;
      changed(info);
      if (number) setError(info.name, numberSlip(input.value, info));
    }
    input.addEventListener('input', typed);
    input.addEventListener('compositionend', typed);
    // read and said when the person leaves the field, not at every key
    input.addEventListener('blur', function () {
      if (!edit) return;
      var now = input.value.trim();
      if (touched && number && now !== '') {
        var tidy = tidyNumber(info, now);
        if (tidy && tidy.value !== input.value) { input.value = tidy.value; edit.values[info.name] = tidy.value; changed(info); }
        if (tidy && tidy.note) fixNote(info.name, tidy.note);
      } else if (touched && coin && now !== '') {
        var plain = plainLetters(now);
        var v = plain.korean ? plain.value.toUpperCase() : symbolCase(plain.value);
        if (v !== input.value) { input.value = v; edit.values[info.name] = v; changed(info); }
        if (plain.korean) fixNote(info.name, t('fix_korean', { v: v }));
      }
      setError(info.name, (number && numberSlip(input.value, info)) || problemOf(info, edit.values[info.name]));
    });
    wrap.appendChild(input);
    if (info.unit) wrap.appendChild(unitCell(info.unit));
    return wrap;
  }
  function unitCell(unit) {
    var cell = el('span', 'unit', unitText(unit));
    cell.title = unitText(unit); // a long unit is cut on a narrow screen: all of it on hover
    return cell;
  }
  function pairWidget(info) {
    var wrap = el('div', 'pair');
    var items = splitList(edit.values[info.name]);
    function write() {
      var a = inputs[0].value.trim();
      var b = inputs[1].value.trim();
      var both = a + ',' + b;
      edit.values[info.name] = a === '' && b === '' ? '' : info.list.brackets ? '[' + both + ']' : both;
      changed(info);
    }
    var inputs = [0, 1].map(function (i) {
      var input = el('input', 'numeric');
      input.type = 'text';
      input.setAttribute('inputmode', 'decimal');
      input.autocomplete = 'off';
      input.value = items[i] || '';
      input.placeholder = t(i === 0 ? 'pair_low' : 'pair_high');
      if (i === 0) input.id = 's-' + info.name;
      var touched = false;
      function typed(e) {
        if (composing(e)) return;
        touched = true;
        fixNote(info.name, '');
        write();
        slip();
      }
      // one number in each box, and nothing that is not part of one — said while it is typed
      function slip() {
        var said = inputs.map(function (x) { return numberSlip(x.value, info) || (x.value.indexOf(',') >= 0 ? t('err_pair') : ''); }).filter(Boolean)[0];
        if (said) setError(info.name, said);
      }
      input.addEventListener('input', typed);
      input.addEventListener('compositionend', typed);
      input.addEventListener('blur', function () {
        if (!edit || !touched || input.value.trim() === '') return;
        var n = readNumber(withoutUnit(input.value, info));
        if (n === null) { slip(); if (!edit.errors[info.name]) setError(info.name, t('err_number')); return; }
        if (info.list.integer && /^-?\d+\.0*$/.test(n)) n = n.replace(/\.0*$/, '');
        if (n === input.value) return;
        if (n !== input.value.trim()) fixNote(info.name, t('fix_read', { v: n }));
        input.value = n;
        write();
        slip();
      });
      var box = el('div', 'box');
      box.appendChild(input);
      if (info.unit) box.appendChild(unitCell(info.unit));
      return input;
    });
    wrap.appendChild(inputs[0].parentNode);
    wrap.appendChild(el('span', 'eq', '~'));
    wrap.appendChild(inputs[1].parentNode);
    return wrap;
  }
  function chipsWidget(info) {
    var box = el('div', 'chips');
    var numbers = info.list.of === 'number';
    var input = el('input');
    input.type = 'text';
    input.id = 's-' + info.name;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('inputmode', numbers ? 'decimal' : 'text');
    function items() { return splitList(edit.values[info.name]); }
    function draw() {
      Array.prototype.slice.call(box.querySelectorAll('.chip')).forEach(function (c) { box.removeChild(c); });
      var list = items();
      list.forEach(function (v, i) {
        var chip = el('span', 'chip', v);
        var x = el('button', '', '×');
        x.type = 'button';
        x.setAttribute('aria-label', t('chip_remove', { v: v }));
        x.addEventListener('click', function () {
          var now = items();
          now.splice(i, 1);
          write(now);
          input.focus();
        });
        chip.appendChild(x);
        box.insertBefore(chip, input);
      });
      input.placeholder = list.length ? '' : info.example ? t('list_placeholder', { v: splitList(info.example).join(', ') }) : t('list_add');
    }
    function write(list) {
      edit.values[info.name] = joinList(info, list);
      changed(info);
      draw();
    }
    // what was typed becomes chips: one per value, split at commas and spaces; a symbol in capitals, once
    function commit() {
      var parts = input.value.split(/[\s,\[\]"']+/).filter(function (p) { return p !== ''; });
      if (!parts.length) return;
      var list = items();
      var bad = '';
      var korean = [];
      parts.forEach(function (p) {
        var v;
        if (numbers) {
          v = readNumber(withoutUnit(p, info));
          if (v !== null && info.list.integer && /^-?\d+\.0*$/.test(v)) v = v.replace(/\.0*$/, '');
        } else {
          // Hangul is read as the keys that were pressed only where a symbol is meant; elsewhere it stays what it is
          var plain = plainLetters(p);
          var coin = looksLikeCoin(info);
          v = !coin ? (plain.korean ? p : plain.value) : plain.korean ? plain.value.toUpperCase() : symbolCase(plain.value);
          if (plain.korean && coin) korean.push(v);
        }
        if (v === null || (numbers ? !NUMBER.test(v) || (info.list.integer && !INTEGER.test(v)) : !/^[A-Za-z0-9._-]{1,30}$/.test(v))) { bad = bad || p; return; }
        if (!numbers && list.indexOf(v) >= 0) return;
        list.push(v);
      });
      input.value = bad;
      write(list);
      fixNote(info.name, korean.length ? t('fix_korean', { v: korean.join(', ') }) : '');
      if (bad) setError(info.name, t(numbers ? 'err_item' : 'err_symbol', { v: bad }));
    }
    input.addEventListener('keydown', function (e) {
      if (composing(e)) return; // Enter or a space that ends a Korean letter being put together is not a separator
      if (e.key === 'Enter' || e.key === ',' || (e.key === ' ' && input.value.trim() !== '')) { e.preventDefault(); commit(); }
      else if (e.key === 'Backspace' && input.value === '') { var list = items(); if (list.length) { list.pop(); write(list); } }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('paste', function (e) {
      var pasted = e.clipboardData ? e.clipboardData.getData('text') : '';
      if (/[\s,]/.test(pasted)) { e.preventDefault(); input.value = pasted; commit(); }
    });
    box.addEventListener('click', function (e) { if (e.target === box) input.focus(); });
    box.appendChild(input);
    draw();
    return box;
  }

  // A setting the strategy lists: its name, the widget, what it means, and what is wrong with it.
  function settingField(info, running) {
    var wrap = el('div', 'set');
    wrap.setAttribute('data-setting', info.name);
    wrap.setAttribute('data-err', info.name);
    var head = el('div', 'set-head');
    var names = el('div', 'set-label');
    var label = el('label', 'set-name', humanName(info.name));
    label.htmlFor = 's-' + info.name;
    if (info.required) {
      var mark = el('span', 'req', '*');
      mark.title = t('required');
      label.appendChild(mark);
    }
    names.appendChild(label);
    names.appendChild(el('span', 'set-key', info.name));
    head.appendChild(names);
    var wide = false;
    var widget;
    if (info.list && info.list.count === 2 && info.list.of === 'number') widget = pairWidget(info);
    else if (info.list) { widget = chipsWidget(info); wide = true; }
    else if (info.type === 'boolean') widget = switchWidget(info);
    else if (info.choices && info.choices.length <= 4 && info.choices.every(function (c) { return c.length <= 12; })) widget = segmentsWidget(info);
    else if (info.choices) widget = selectWidget(info);
    else widget = textWidget(info);
    // a label that points at a row of buttons or a switch would press the first button or flip the switch when it is
    // clicked: there it only names them
    if (widget.classList.contains('seg') || widget.classList.contains('switch')) {
      label.removeAttribute('for');
      label.id = 'n-' + info.name;
      var named = widget.classList.contains('seg') ? widget : widget.querySelector('input');
      named.removeAttribute('aria-label');
      named.setAttribute('aria-labelledby', label.id);
    }
    var ctl = el('div', 'set-ctl');
    ctl.appendChild(widget);
    if (wide) { wrap.appendChild(head); wrap.appendChild(ctl); ctl.classList.add('wide'); } else { head.appendChild(ctl); wrap.appendChild(head); }
    if (info.description) wrap.appendChild(describe(info.description, ''));
    var meta = [];
    if (info.list) meta.push(t('list_hint'));
    if (rangeText(info) && info.type !== 'boolean' && !info.choices) meta.push(t('range', { range: rangeText(info) }));
    if (meta.length) wrap.appendChild(el('p', 'meta', meta.join(' · ')));
    if (running && info.change) wrap.appendChild(el('p', 'change', t('change_note', { text: info.change })));
    wrap.appendChild(el('p', 'fix', ''));
    wrap.appendChild(el('p', 'err', ''));
    if (edit.errors[info.name]) { wrap.classList.add('has-error'); wrap.querySelector('.err').textContent = edit.errors[info.name]; }
    if (!visible(info)) wrap.classList.add('hidden');
    return wrap;
  }
  // What something means, as the bot program's own sample says it: two lines of it, all of it on a click or Enter.
  // A description, cut to a few lines; where it is cut, a "more" link under it shows the rest (and folds it again).
  function describe(text, extra) {
    var box = document.createDocumentFragment();
    var p = el('p', 'desc clamp' + (extra ? ' ' + extra : ''), text);
    var more = el('button', 'link more hidden', t('more'));
    more.type = 'button';
    function toggle() {
      p.classList.toggle('clamp');
      more.textContent = t(p.classList.contains('clamp') ? 'more' : 'less');
    }
    more.addEventListener('click', toggle);
    p.addEventListener('click', function () { if (!more.classList.contains('hidden')) toggle(); });
    box.appendChild(p);
    box.appendChild(more);
    // whether it is cut is known once it is on the screen
    window.requestAnimationFrame(function () { if (p.scrollHeight > p.clientHeight + 1) more.classList.remove('hidden'); });
    return box;
  }
  // The settings under the headings the strategy's sample gives them, each part open (it can be folded away), with
  // the number of settings in it.
  function renderSettings(listed, running) {
    var host = $('setting-fields');
    host.textContent = '';
    var groups = [];
    var byTitle = {};
    listed.settings.forEach(function (info) {
      var title = info.group || '';
      if (!byTitle[title]) { byTitle[title] = { title: title, items: [] }; groups.push(byTitle[title]); }
      byTitle[title].items.push(info);
    });
    groups.forEach(function (g) {
      var body = host;
      if (groups.length > 1 || g.title) {
        var box = el('details', 'group');
        var summary = el('summary');
        summary.appendChild(el('span', 'g-title', g.title || t('other_group')));
        summary.appendChild(el('span', 'g-count', ''));
        box.appendChild(summary);
        body = el('div', 'g-body');
        box.appendChild(body);
        box.open = true;
        host.appendChild(box);
      }
      g.items.forEach(function (info) { body.appendChild(settingField(info, running)); });
    });
    refreshConditions();
  }

  function settingRow(row, i) {
    var line = el('div', 'line free');
    line.setAttribute('data-err', '#' + i);
    var name = el('input', 'key');
    name.type = 'text';
    name.placeholder = t('setting_name');
    name.value = row.name;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.setAttribute('autocapitalize', 'characters');
    name.addEventListener('input', function () { row.name = name.value; setError('#' + i, ''); });
    // a setting name is capitals, digits and underscores: "trading margin" (or Hangul typed with the Korean layout) is
    // written as TRADING_MARGIN
    name.addEventListener('blur', function () {
      var v = plainLetters(name.value).value.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (v !== name.value) { name.value = v; row.name = v; }
    });
    var value = el('input');
    value.type = 'text';
    value.placeholder = t('setting_value');
    value.value = row.value;
    value.autocomplete = 'off';
    value.spellcheck = false;
    value.addEventListener('input', function () { row.value = value.value; setError('#' + i, ''); });
    var del = el('button', '', '×');
    del.type = 'button';
    del.setAttribute('aria-label', t('remove'));
    del.addEventListener('click', function () { edit.settings.splice(edit.settings.indexOf(row), 1); edit.errors = {}; renderEditor(); });
    var top = el('div', 'line-row');
    top.appendChild(name);
    top.appendChild(el('span', 'eq', '='));
    top.appendChild(value);
    top.appendChild(del);
    line.appendChild(top);
    line.appendChild(el('p', 'err', edit.errors['#' + i] || ''));
    if (edit.errors['#' + i]) line.classList.add('has-error');
    return line;
  }

  // The strategy a new bot is of was picked: its accounts and its settings, each starting from the strategy's example.
  // choose: false (a pasted file that names an environment) leaves every account to the person.
  function applyStrategy(id, opts) {
    var s = strategyOf(id);
    edit.strategy = id;
    edit.errors = {};
    if (!s) return;
    edit.accounts = s.accounts.map(function (a) { return { slot: a.slot, exchange: a.exchange, profile: '', fixed: true, optional: !!a.optional }; });
    if (!opts || opts.choose !== false) edit.accounts.forEach(chooseOnly);
    edit.values = {};
    s.settings.forEach(function (x) { edit.values[x.name] = x.example !== undefined ? x.example : ''; });
    edit.settings = [];
  }

  function stepTitle(id, n, key) {
    var node = $(id);
    node.textContent = '';
    if (edit.create) node.appendChild(el('span', 'num', String(n)));
    node.appendChild(document.createTextNode(t(key)));
  }

  function renderEditor() {
    var editor = $('editor');
    editor.classList.toggle('hidden', !edit);
    if (!edit) {
      // nothing pasted stays behind an editor that is not on the screen
      $('paste-text').value = '';
      $('paste').open = false;
      return;
    }
    var listed = strategyOf(edit.strategy);
    var hasList = state.strategies.length > 0;
    var bot = edit.create ? null : botOf(edit.name);
    var running = !!bot && bot.state === 'running';
    var locked = running && state.control !== true;
    $('running-banner').classList.toggle('hidden', !running);
    $('running-banner').textContent = locked ? t('running_readonly', { name: edit.name }) : running ? t('running_banner') : '';
    // the strategy: chosen from the bot program's list when it has one; fixed once the bot exists
    $('strategy-row').classList.toggle('hidden', !edit.create);
    stepTitle('l-strategy', 1, 'step_strategy');
    $('bot-strategy-pick').classList.toggle('hidden', !hasList);
    $('bot-strategy').classList.toggle('hidden', hasList);
    if (hasList) $('bot-strategy-pick').value = listed ? edit.strategy : '';
    else $('bot-strategy').value = edit.strategy;
    var about = $('strategy-about');
    about.textContent = '';
    if (listed && listed.description) about.appendChild(describe(listed.description, 'long'));
    $('strategy-caution').classList.toggle('hidden', !(listed && listed.caution));
    $('strategy-caution-text').textContent = listed && listed.caution ? listed.caution : '';
    var chosen = !edit.create || !hasList || !!listed;
    $('body').classList.toggle('hidden', !chosen);
    $('save').classList.toggle('hidden', !chosen || locked);
    // nothing to save and nowhere to go back to: no bar at all, rather than an empty one
    $('bar').classList.toggle('hidden', !chosen && state.bots.length === 0);
    $('save').textContent = t(edit.create ? 'create' : 'save');
    // a file to paste: offered right after the strategy for a new bot, at the end for one that exists
    if (edit.create) editor.insertBefore($('paste'), $('body'));
    else editor.insertBefore($('paste'), $('bar'));
    stepTitle('l-label', 2, 'step_label');
    $('bot-label').value = edit.label;
    $('label-note').textContent = edit.create ? t('label_note_new') : t('label_note_id', { name: edit.name });
    stepTitle('l-accounts', 3, 'step_accounts');
    var accounts = $('account-rows');
    accounts.textContent = '';
    var slots = slotsOf(edit.accounts) || [];
    edit.accounts.forEach(function (row, i) { accounts.appendChild(accountRow(row, slots[i], i, running)); });
    $('accounts-step').classList.toggle('hidden', !!listed && edit.accounts.length === 0);
    $('add-account').classList.toggle('hidden', !!listed);
    stepTitle('l-settings', 4, 'step_settings');
    $('settings-note').textContent = edit.create && listed && listed.settings.length ? t('settings_note_new') : '';
    $('settings-note').classList.toggle('hidden', !(edit.create && listed && listed.settings.length));
    if (listed) renderSettings(listed, running); else $('setting-fields').textContent = '';
    // settings by name: all there is without a list; with one, what the list does not show, where the strategy takes it
    $('l-more').classList.toggle('hidden', !listed || listed.settings.length === 0 || edit.settings.length === 0);
    $('add-setting').classList.toggle('hidden', !!listed && !listed.openSettings && edit.settings.length === 0);
    $('settings-step').classList.toggle('hidden', !!listed && listed.settings.length === 0 && edit.settings.length === 0 && !listed.openSettings);
    var rows = $('setting-rows');
    rows.textContent = '';
    edit.settings.forEach(function (row, i) { rows.appendChild(settingRow(row, i)); });
  }
  // ---- the monitor of a bot: whether it runs, what it printed, and its buttons
  function stateClass(now) { return 'st' + (now === 'running' ? ' run' : now === 'starting' ? ' wait' : ''); }
  function since(seconds) {
    var m = Math.floor(seconds / 60);
    if (m < 1) return t('time_now');
    if (m < 60) return t('time_m', { m: m });
    if (m < 1440) return t('time_hm', { h: Math.floor(m / 60), m: m % 60 });
    return t('time_dh', { d: Math.floor(m / 1440), h: Math.floor((m % 1440) / 60) });
  }
  function botOf(name) { return state.bots.filter(function (b) { return b.name === name; })[0]; }
  function renderMonitor() {
    var box = $('monitor');
    box.classList.toggle('hidden', !watch);
    if (!watch) return;
    var bot = botOf(watch);
    var m = watched && watched.name === watch ? watched : null;
    var now = m ? m.state : bot ? bot.state : 'new';
    var word = t('state_' + now);
    word = word.charAt(0).toUpperCase() + word.slice(1);
    var parts = [m && m.state === 'running' && m.uptimeSeconds !== undefined ? t('mon_since', { state: word, time: since(m.uptimeSeconds) }) : word];
    if (m && m.version) parts.push(t('mon_version', { v: m.version }));
    $('mon-state').textContent = parts.join(' · ');
    $('mon-state').className = 'mon-state ' + stateClass(now);
    var can = state.control === true;
    var ask = asking && asking.name === watch ? asking : null;
    $('mon-start').classList.toggle('hidden', !can || !!ask || now === 'running' || now === 'starting');
    // a bot whose start waits for a newer bot program can still be called off
    $('mon-stop').classList.toggle('hidden', !can || !!ask || (now !== 'running' && now !== 'starting'));
    if (!busyNow) $('mon-stop').textContent = t(now === 'starting' ? 'cancel_start' : 'stop');
    $('mon-restart').classList.toggle('hidden', !can || !!ask || now !== 'running');
    // a page opened by an AI tool that may not place orders, or cannot show its approval dialog, starts nothing
    $('mon-off').classList.toggle('hidden', can);
    $('mon-off').textContent = can ? '' : t(state.controlOff === 'no-dialog' ? 'control_nodialog' : 'control_off', { name: watch });
    $('mon-confirm').classList.toggle('hidden', !ask);
    if (ask) {
      var text = $('mon-confirm-text');
      text.textContent = '';
      ask.lines.forEach(function (line) { text.appendChild(el('p', line.kind || '', line.text)); });
      $('mon-yes').textContent = t(ask.kind);
      $('mon-yes').className = ask.kind === 'start' ? 'primary' : 'danger';
      $('mon-yes').classList.toggle('hidden', !ask.ok);
      $('mon-no').textContent = t(ask.ok ? 'cancel' : 'close');
    }
    var log = $('mon-log');
    var atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    var shown = m ? (m.withheld ? t('mon_withheld', { why: m.withheld }) : m.lines.length ? m.lines.join('\n') : t('mon_empty')) : '';
    if (log.textContent !== shown) {
      log.textContent = '';
      // each line as printed, its time in a quieter colour
      if (m && !m.withheld && m.lines.length) m.lines.forEach(function (line, i) {
        if (i) log.appendChild(document.createTextNode('\n'));
        var hit = /^(\d\d:\d\d:\d\d)(\s[\s\S]*)?$/.exec(line);
        if (hit) { log.appendChild(el('span', 'ts', hit[1])); log.appendChild(document.createTextNode(hit[2] || '')); }
        else log.appendChild(document.createTextNode(line));
      });
      else log.textContent = shown;
    }
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
  // Asked by a timer while a monitor is open. Such a request does not count as someone using the page, unless the
  // person did something in it since the last one.
  function refreshMonitor(byPerson) {
    if (!watch || closed) return Promise.resolve();
    var name = watch;
    var mine = byPerson || here;
    here = false;
    return api('/api/bots/monitor?name=' + encodeURIComponent(name) + (mine ? '&here=1' : '')).then(function (data) {
      if (watch !== name) return;
      watched = data;
      var bot = botOf(name);
      if (bot && bot.state !== data.state) { bot.state = data.state; render(); } else renderMonitor();
    });
  }
  function openMonitor(name) {
    showMessage([]);
    edit = null;
    asking = null;
    watch = name;
    watched = null;
    render();
    if (name) refreshMonitor(true).catch(fail);
  }
  function reload() {
    return api('/api/state').then(function (data) { state = data; render(); });
  }
  // The key page beside this one, for an exchange that has no account yet. When the person comes back to this page
  // its accounts are read again, so the one just registered can be chosen; nothing typed here is lost by that.
  var keysOpenedFor = null;
  function openKeyPage(id) {
    api('/api/keys/open', { exchange: id }).then(function () {
      keysOpenedFor = id;
      if (edit) renderEditor();
    }).catch(function (err) { fail(err); });
  }
  function cameBack() {
    if (!keysOpenedFor || closed || document.visibilityState === 'hidden') return;
    reload().then(function () {
      var x = exchangeOf(keysOpenedFor);
      if (x && x.accounts.length) keysOpenedFor = null; // registered: the note has done its job
      if (edit) renderEditor();
    }).catch(function () { /* asked again at the next return */ });
  }
  window.addEventListener('focus', cameBack);
  document.addEventListener('visibilitychange', cameBack);
  // The bot is not what this page showed (changed in a terminal or by an AI tool meanwhile): shown as it is now.
  function stale(about) {
    return function (err) {
      if (err.status !== 409) throw err;
      asking = null;
      return reload().then(function () { fail(err, about); });
    };
  }
  function text(value) { return typeof value === 'string' ? value : ''; }
  // What a start would do, as the start command itself says it — asked before anything is started.
  function askStart(lead) {
    var bot = botOf(watch);
    if (!bot) return Promise.resolve();
    var name = bot.name;
    showMessage(lead || [], name);
    busy(true);
    $('mon-start').textContent = t('checking');
    return api('/api/bots/preview', { name: name, updatedAt: bot.updatedAt }).then(function (res) {
      var p = res.preview || {};
      var lines = [{ text: t('start_q', { name: bot.label || name }), kind: 'q' }];
      var accounts = (p.bot && Array.isArray(p.bot.accounts) ? p.bot.accounts : []).filter(function (a) { return a && text(a.account); }).map(function (a) {
        var at = a.account.indexOf(':');
        var keys = (Array.isArray(a.keys) ? a.keys : []).filter(function (k) { return text(k); });
        return exchangeName(a.account.slice(0, at)) + ' · ' + profileLabel(a.account.slice(at + 1)) + (text(a.keyId) ? ' (' + a.keyId + ')' : '') + (keys.length ? ' — ' + t('start_keys', { keys: keys.join(', ') }) : '');
      });
      if (accounts.length) lines.push({ text: t('start_accounts', { accounts: accounts.join(', ') }) });
      if (p.runtimeUpdate && text(p.runtimeUpdate.to)) lines.push({ text: t('start_update', { v: p.runtimeUpdate.to, mb: p.runtimeUpdate.sizeMB }), kind: 'note' });
      (Array.isArray(p.warnings) ? p.warnings : []).forEach(function (w) { if (text(w)) lines.push({ text: w, kind: 'warn' }); });
      var unset = (Array.isArray(p.notSet) ? p.notSet : []).map(function (x) { return x && text(x.name); }).filter(Boolean);
      if (unset.length) lines.push({ text: t('start_notset', { names: unset.join(', ') }), kind: 'warn' });
      var ready = p.dryRun === true && p.ready === true;
      if (!ready) lines.push({ text: t('start_blocked', { why: (Array.isArray(p.needs) ? p.needs : []).map(function (n) { return text(n && n.name) + ': ' + text(n && n.reason); }).join(' · ') || '-' }), kind: 'bad' });
      else if (accounts.length) lines.push({ text: t('start_real'), kind: 'warn' });
      asking = { kind: 'start', name: name, updatedAt: res.updatedAt, lines: lines, ok: ready };
      renderMonitor();
    }, stale(name)).catch(function (err) { fail(err, name); }).then(function () {
      busy(false);
      $('mon-start').textContent = t('start');
    });
  }
  function askStop(kind) {
    var bot = botOf(watch);
    if (!bot) return;
    showMessage([]);
    if (kind === 'stop' && bot.state === 'starting') {
      asking = { kind: 'cancel_start', name: bot.name, lines: [{ text: t('cancel_start_q', { name: bot.label || bot.name }), kind: 'q' }, { text: t('cancel_start_note'), kind: 'note' }], ok: true };
      renderMonitor();
      return;
    }
    var restart = kind === 'restart';
    asking = { kind: kind, name: bot.name, lines: [{ text: t(restart ? 'restart_q' : 'stop_q', { name: bot.label || bot.name }), kind: 'q' }, { text: t(restart ? 'restart_note' : 'stop_note'), kind: restart ? 'note' : 'warn' }], ok: true };
    renderMonitor();
  }
  // The person said yes.
  function control() {
    var a = asking;
    if (!a || !a.ok) return;
    var starts = a.kind === 'start';
    var bot = botOf(a.name);
    var shownName = (bot && bot.label) || a.name;
    asking = null;
    renderMonitor();
    busy(true);
    var button = $(starts ? 'mon-start' : 'mon-stop');
    var dialog = state.approval === 'dialog';
    button.textContent = dialog ? t('approve_wait') : t(starts ? 'starting' : 'stopping');
    button.classList.remove('hidden');
    busyNow = true;
    // the AI tool asks the person in a window of its own: say where to look
    if (dialog) showMessage([{ text: t('approve_note'), kind: 'note' }], a.name);
    api(starts ? '/api/bots/start' : '/api/bots/stop', { name: a.name, updatedAt: a.updatedAt }).then(function (res) {
      var r = res.result || {};
      var lines = [];
      if (!starts && r.cancelled === true) lines.push({ text: t('start_cancelled', { name: shownName }), kind: 'ok' });
      else if (!starts) lines.push(r.stopped === true ? { text: t(a.kind === 'restart' ? 'restart_stopped' : 'stopped', { name: shownName }), kind: 'ok' } : { text: t('not_running', { name: shownName }), kind: 'note' });
      else if (r.updating === true) lines.push({ text: t('start_wait', { name: shownName }), kind: 'note' });
      else if (r.started === true) lines.push({ text: t('started', { name: shownName }), kind: 'ok' });
      else lines.push({ text: t('start_failed', { name: shownName }) + (text(r.reason) ? ' (' + r.reason + ')' : ''), kind: 'bad' });
      if (text(r.warning)) lines.push({ text: r.warning, kind: 'note' });
      (Array.isArray(r.notes) ? r.notes : []).forEach(function (n) { if (text(n)) lines.push({ text: n, kind: 'note' }); });
      return reload().then(function () {
        showMessage(lines, a.name);
        return refreshMonitor(true).then(function () {
          // a restart: stopped — the start is asked about like any other, with what it would do
          if (a.kind === 'restart' && r.stopped === true && watch === a.name) { busy(false); return askStart(lines); }
        });
      });
    }, stale(a.name)).catch(function (err) {
      if (err && err.status === 403 && dialog) return showMessage([{ text: t('not_approved'), kind: 'note' }], a.name);
      fail(err, a.name);
    }).then(function () {
      busyNow = false;
      busy(false);
      $('mon-start').textContent = t('start');
      $('mon-stop').textContent = t('stop');
      renderMonitor();
    });
  }

  // ---- the list
  function render() {
    var installed = !!state.runtime;
    $('none').classList.toggle('hidden', installed);
    $('has').classList.toggle('hidden', !installed);
    if (!installed) return;
    $('runtime').textContent = t('runtime', { v: state.runtime.version });
    var editor = $('editor');
    var monitor = $('monitor');
    $('editor-home').appendChild(editor); // out of the list before the list is built again
    $('editor-home').appendChild(monitor);
    var list = $('bot-list');
    list.textContent = '';
    var open = null;
    var openMon = null;
    state.bots.forEach(function (bot) {
      var editing = !!edit && !edit.create && edit.name === bot.name;
      var watching = watch === bot.name;
      var row = el('div', 'bot' + (editing || watching ? ' on' : ''));
      row.setAttribute('data-bot', bot.name);
      var info = el('div', 'info');
      var head = el('div', 'name', bot.label || bot.name);
      if (bot.label) head.appendChild(el('span', 'id', bot.name));
      info.appendChild(head);
      info.appendChild(el('div', 'what', [strategyTitle(bot.strategy), accountsText(bot)].filter(Boolean).join(' — ')));
      row.appendChild(info);
      row.appendChild(el('span', stateClass(bot.state), t('state_' + bot.state)));
      var acts = el('span', 'acts');
      row.appendChild(acts);
      [['watch', watching ? t('close') : t('watch'), function () { openMonitor(watching ? null : bot.name); }],
       ['edit', editing ? t('close') : t('edit'), function () { openEditor(editing ? null : fromBot(bot, false)); }],
       ['copy', t('copy'), function () { openEditor(fromBot(bot, true)); }],
       ['remove', t('remove'), function () { removeBot(bot.name); }]].forEach(function (b) {
        var button = el('button', b[0] === 'remove' ? 'danger' : '', b[1]);
        button.type = 'button';
        button.setAttribute('data-act', b[0]);
        // a start that is under way uses the bot as it was asked for: until it runs, it is neither changed nor deleted
        if (bot.state === 'starting' && (b[0] === 'edit' || b[0] === 'remove')) button.setAttribute('data-locked', '1');
        button.disabled = button.hasAttribute('data-locked');
        button.addEventListener('click', b[2]);
        acts.appendChild(button);
      });
      list.appendChild(row);
      if (editing) open = row;
      if (watching) openMon = row;
    });
    // The settings and the monitor of a bot open right under its row; a new bot's settings, below the list.
    if (open) list.insertBefore(editor, open.nextSibling);
    if (openMon) list.insertBefore(monitor, openMon.nextSibling);
    editor.classList.toggle('below', !open);
    $('bots-title').classList.toggle('hidden', state.bots.length === 0);
    $('add-bot').classList.toggle('hidden', !!edit && edit.create);
    $('cancel').classList.toggle('hidden', state.bots.length === 0 && !!edit && edit.create);
    $('add-bot').classList.toggle('below', state.bots.length > 0);
    $('finish').classList.toggle('primary', !edit);
    var pick = $('bot-strategy-pick');
    pick.textContent = '';
    var first = el('option', '', t('pick_strategy'));
    first.value = '';
    pick.appendChild(first);
    var groups = {};
    state.strategies.forEach(function (s) {
      var seen = [];
      s.accounts.forEach(function (a) { if (seen.indexOf(a.exchange) < 0) seen.push(a.exchange); });
      var group = seen.length ? seen.map(exchangeName).sort().join(' + ') : t('no_accounts');
      (groups[group] = groups[group] || []).push(s);
    });
    Object.keys(groups).sort(function (a, b) { return a === t('no_accounts') ? 1 : b === t('no_accounts') ? -1 : a.localeCompare(b); }).forEach(function (group) {
      var box = document.createElement('optgroup');
      box.label = group;
      groups[group].sort(function (a, b) { return (a.title || a.id).localeCompare(b.title || b.id); }).forEach(function (s) {
        var o = el('option', '', s.title ? s.title + '  (' + s.id + ')' : s.id);
        o.value = s.id;
        box.appendChild(o);
      });
      pick.appendChild(box);
    });
    renderEditor();
    renderMonitor();
    if (working) busy(true);
  }

  function fromBot(bot, copy) {
    var listed = strategyOf(bot.strategy);
    var values = {};
    var others = [];
    if (listed) listed.settings.forEach(function (x) { values[x.name] = bot.settings[x.name] === undefined ? '' : bot.settings[x.name]; });
    Object.keys(bot.settings).forEach(function (k) { if (!(k in values)) others.push({ name: k, value: bot.settings[k] }); });
    var accounts;
    if (listed) {
      accounts = listed.accounts.map(function (a) { return { slot: a.slot, exchange: a.exchange, profile: bot.accounts[a.slot] ? bot.accounts[a.slot].profile : '', fixed: true, optional: !!a.optional }; });
      // an account of the bot that the strategy does not name stays in sight: nothing of a bot goes away unseen
      Object.keys(bot.accounts).sort().forEach(function (slot) {
        if (!listed.accounts.some(function (a) { return a.slot === slot; })) accounts.push({ slot: slot, exchange: bot.accounts[slot].exchange, profile: bot.accounts[slot].profile });
      });
    } else {
      accounts = Object.keys(bot.accounts).sort().map(function (slot) { return { slot: slot, exchange: bot.accounts[slot].exchange, profile: bot.accounts[slot].profile }; });
    }
    return {
      create: copy,
      name: copy ? '' : bot.name,
      label: copy ? ((bot.label || bot.name) + ' 2').slice(0, 60) : bot.label || '',
      strategy: bot.strategy,
      updatedAt: bot.updatedAt,
      accounts: accounts,
      values: values,
      settings: others,
      errors: {}
    };
  }
  function blank(strategy) {
    var fresh = { create: true, name: '', label: '', strategy: '', accounts: [], values: {}, settings: [], errors: {} };
    if (strategy) {
      var was = edit;
      edit = fresh;
      if (strategyOf(strategy)) applyStrategy(strategy); else fresh.strategy = strategy;
      edit = was;
    }
    return fresh;
  }

  function openEditor(next) {
    showMessage([]);
    watch = null;
    watched = null;
    asking = null;
    edit = next;
    $('paste').open = false;
    $('paste-text').value = '';
    $('paste-note').textContent = '';
    render();
    barMessage('');
    if (edit && edit.create) $(state.strategies.length ? 'bot-strategy-pick' : 'bot-strategy').focus();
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
      // the strategy the file names, for a new bot that has none yet
      var norm = function (id) { return String(id || '').trim().toUpperCase().replace(/[ -]+/g, '_'); };
      var named = norm(values.TRADING_TYPE);
      if (edit.create && named && !strategyOf(edit.strategy)) {
        if (strategyOf(named)) applyStrategy(named, { choose: !res.environment.length }); else if (!state.strategies.length) edit.strategy = named;
      }
      var listed = strategyOf(edit.strategy);
      // With a list, settings belong to a strategy of it: a file that names none of them fills nothing in.
      if (state.strategies.length && edit.create && !listed) {
        $('paste-note').textContent = t(named ? 'pasted_unknown' : 'pasted_pick', { strategy: named });
        renderEditor();
        return;
      }
      if (res.environment.length) edit.accounts.forEach(function (row) { if (row.auto) { row.profile = ''; row.auto = false; } });
      var taken = 0;
      res.settings.forEach(function (name) {
        if (values[name] === '') return;
        if (listed && listed.settings.some(function (x) { return x.name === name; })) edit.values[name] = values[name];
        else {
          var row = edit.settings.filter(function (r) { return r.name === name; })[0];
          if (row) row.value = values[name];
          else edit.settings.push({ name: name, value: values[name] });
        }
        taken += 1;
      });
      if (!listed) {
        res.slots.forEach(function (slot) {
          var exchange = slot.replace(/-[ab]$/, '');
          if (edit.accounts.some(function (r) { return r.slot === slot || (r.exchange === exchange && !/-[ab]$/.test(slot)); })) return;
          var row = { slot: slot, exchange: exchange, profile: '' };
          edit.accounts.push(row);
          // A file that says which environment it is for leaves the account to the person: the one registered account
          // may be for another environment than the file was written for.
          if (!res.environment.length) chooseOnly(row);
        });
      }
      var notes = [taken ? t('pasted', { n: taken }) : t('pasted_none')];
      var left = res.leftOut.concat(keys);
      if (odd && left.indexOf('(a name that is not a setting name)') < 0) left.push('(a name that is not a setting name)');
      if (left.length) notes.push(t('pasted_left', { names: left.join(', ') }));
      if (res.environment.length) notes.push(t('pasted_env', { names: res.environment.join(', ') }));
      if (named && norm(edit.strategy) !== named) notes.push(t('pasted_other', { strategy: named }));
      $('paste-note').textContent = notes.join(' · ');
      renderEditor();
    }).catch(function (err) { fail(err); }).then(function () { busy(false); });
  }

  function busy(on) {
    working = on;
    ['save', 'cancel', 'finish', 'add-bot', 'add-account', 'add-setting', 'paste-apply', 'mon-start', 'mon-stop', 'mon-restart', 'mon-yes', 'mon-no', 'bot-strategy-pick'].forEach(function (id) { $(id).disabled = on; });
    // also after the list is drawn again while something is under way (a monitor that refreshes meanwhile)
    Array.prototype.forEach.call(document.querySelectorAll('.bot button, #editor .line button'), function (b) { b.disabled = on || b.hasAttribute('data-locked'); });
    if (edit) $('save').textContent = on ? t('saving') : t(edit.create ? 'create' : 'save');
  }
  function barMessage(message) {
    $('bar-msg').textContent = message || '';
  }
  // The first thing to fix is brought into view, its part of the list opened, its field focused.
  function showFirstProblem() {
    var node = document.querySelector('#editor .has-error');
    if (!node) return;
    var group = node.closest('details');
    if (group) group.open = true;
    node.scrollIntoView({ block: 'center' });
    var field = node.querySelector('input, select, button');
    if (field) field.focus({ preventScroll: true });
  }
  // Everything the page can tell before it asks the server: what must be entered, numbers that are not numbers or
  // out of range, an account not chosen, a setting written twice. Returns how many.
  function checkAll(listed) {
    edit.errors = {};
    var n = 0;
    edit.accounts.forEach(function (row, i) {
      var message = '';
      if (row.fixed) {
        if (!row.optional && !row.profile) message = exchangeOf(row.exchange) && exchangeOf(row.exchange).accounts.length ? t('err_account') : t('err_no_account', { exchange: exchangeName(row.exchange) });
      } else if ((row.exchange || row.profile) && !(row.exchange && row.profile)) message = t('err_account');
      if (message) { edit.errors['@' + i] = message; n += 1; }
    });
    var names = listed ? listed.settings.map(function (x) { return x.name; }) : [];
    if (listed) {
      listed.settings.forEach(function (info) {
        if (!visible(info)) return;
        var message = problemOf(info, edit.values[info.name]);
        // what was typed into a list and not taken (it is still in the box) is not lost without a word
        var box = info.list && !(info.list.count === 2) ? document.getElementById('s-' + info.name) : null;
        if (!message && box && box.value.trim() !== '') message = t(info.list.of === 'number' ? 'err_item' : 'err_symbol', { v: box.value.trim() });
        if (message) { edit.errors[info.name] = message; n += 1; }
      });
    }
    var seen = {};
    edit.settings.forEach(function (row, i) {
      var name = row.name.trim().toUpperCase();
      if (!name && !row.value.trim()) return;
      var message = !/^[A-Z][A-Z0-9_]{0,63}$/.test(name) ? t('err_name') : names.indexOf(name) >= 0 || seen[name] ? t('err_dup') : row.value.trim() === '' ? t('err_value') : '';
      seen[name] = true;
      if (message) { edit.errors['#' + i] = message; n += 1; }
    });
    return n;
  }

  function save() {
    if (!edit) return;
    var target = edit;
    target.label = $('bot-label').value.trim();
    if (target.create && !state.strategies.length) target.strategy = $('bot-strategy').value.trim();
    barMessage('');
    if (target.create && !target.strategy) { barMessage(t('need_strategy')); return; }
    var listed = strategyOf(target.strategy);
    // a symbol typed in small letters is saved in capitals, whether or not its field was left before Save
    if (listed) listed.settings.forEach(function (info) {
      var v = target.values[info.name];
      if (!info.list && info.type !== 'number' && looksLikeCoin(info) && typeof v === 'string' && v.trim() !== '') target.values[info.name] = symbolCase(v.trim());
    });
    var problems = checkAll(listed);
    if (problems) {
      renderEditor();
      barMessage(t('bar_problems', { n: problems }));
      showFirstProblem();
      return;
    }
    var rows = target.accounts.filter(function (r) { return r.fixed ? !!r.profile || !r.optional : r.exchange || r.profile; });
    var slots = slotsOf(rows);
    if (!slots) {
      var counts = {};
      rows.forEach(function (r) { counts[r.exchange] = (counts[r.exchange] || 0) + 1; });
      var crowded = Object.keys(counts).filter(function (x) { return counts[x] > 2; })[0];
      barMessage(t('too_many', { exchange: exchangeName(crowded) }));
      return;
    }
    var accounts = {};
    rows.forEach(function (r, i) { accounts[slots[i]] = r.profile; });
    var settings = {};
    // What is left empty is not sent: the bot program uses its own default. A new bot gets no value for a setting
    // that is not shown (read only with a choice that was not made): the person never saw it. A bot that exists
    // keeps what it has.
    var hiddenNow = {};
    if (listed && target.create) listed.settings.forEach(function (info) { if (!visible(info)) hiddenNow[info.name] = true; });
    Object.keys(target.values).forEach(function (name) { if (!hiddenNow[name] && String(target.values[name]).trim() !== '') settings[name] = String(target.values[name]).trim(); });
    target.settings.forEach(function (r) {
      var name = r.name.trim().toUpperCase();
      if (name && r.value.trim() !== '') settings[name] = r.value.trim();
    });
    $('paste-text').value = ''; // text that was pasted and not used does not stay behind a saved bot
    busy(true);
    var body = { create: target.create, label: target.label, strategy: target.strategy, accounts: accounts, settings: settings, updatedAt: target.updatedAt };
    if (!target.create || target.name) body.name = target.name;
    var shownBot = target.name ? botOf(target.name) : null;
    // a change to a running bot on a page the AI tool opened is approved in the AI tool's own window
    var dialog = state.approval === 'dialog' && !!shownBot && shownBot.state === 'running';
    if (dialog) barMessage(t('approve_note'));
    api('/api/bots/save', body).then(function (res) {
      var lines = [{ text: t(res.created ? 'created' : 'changed', { name: res.bot.label || res.bot.name }), kind: 'ok' }];
      res.warnings.forEach(function (w) { lines.push({ text: w, kind: 'note' }); });
      if (res.bot.state === 'running') lines.push({ text: t('running_note'), kind: 'note' });
      edit = null;
      // a bot that was saved is shown with its monitor: that is where it is started, or started again
      watch = res.bot.name;
      watched = null;
      return api('/api/state').then(function (data) { state = data; busy(false); render(); showMessage(lines, res.bot.name); return refreshMonitor(true); });
    }, function (err) {
      if (err.status === 403 && dialog) {
        busy(false);
        return barMessage(t('not_approved'));
      }
      if (err.status === 409) {
        // The bot was changed elsewhere meanwhile: it is shown as it is now, and nothing of the old copy is saved over it.
        return api('/api/state').then(function (data) {
          state = data;
          var now = data.bots.filter(function (b) { return b.name === target.name; })[0];
          edit = now && now.state !== 'starting' ? fromBot(now, false) : null;
          busy(false);
          render();
          if (edit) barMessage(err.message); else fail(err);
        });
      }
      if (edit !== target) throw err;
      // what the server found: said at the bar, and at the settings and accounts it named
      var slotsNow = slotsOf(target.accounts) || [];
      (err.fields || []).forEach(function (f) {
        var i = slotsNow.indexOf(f);
        if (i >= 0) target.errors['@' + i] = t('err_server');
        else if (listed && listed.settings.some(function (x) { return x.name === f; })) target.errors[f] = t('err_server');
      });
      busy(false);
      renderEditor();
      barMessage(err.message);
      showFirstProblem();
    }).catch(function (err) { fail(err); }).then(function () { if (working) busy(false); });
  }

  function removeBot(name) {
    var bot = state.bots.filter(function (b) { return b.name === name; })[0];
    if (!window.confirm(t('remove_confirm', { name: (bot && bot.label) || name }))) return;
    busy(true);
    api('/api/bots/remove', { name: name }).then(function () {
      if (edit && !edit.create && edit.name === name) edit = null;
      if (watch === name) { watch = null; watched = null; asking = null; }
      return api('/api/state').then(function (data) { state = data; busy(false); render(); showMessage([{ text: t('removed', { name: (bot && bot.label) || name }), kind: 'ok' }]); });
    }).catch(function (err) { fail(err); }).then(function () { busy(false); });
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
    $('lead').textContent = t('lead');
    $('none').textContent = t('none');
    $('bots-title').textContent = t('bots');
    $('add-bot').textContent = t('add_bot');
    $('bot-label').placeholder = t('label_hint');
    $('bot-strategy').placeholder = t('strategy_free');
    $('strategy-caution-summary').textContent = t('caution');
    $('add-account').textContent = t('add_account');
    $('l-more').textContent = t('more_settings');
    $('add-setting').textContent = t('add_setting');
    $('paste-summary').textContent = t('paste');
    $('paste-text').placeholder = t('paste_hint');
    $('paste-apply').textContent = t('paste_apply');
    $('cancel').textContent = t('cancel');
    $('finish').textContent = t('finish');
    $('mon-start').textContent = t('start');
    $('mon-stop').textContent = t('stop');
    $('mon-restart').textContent = t('restart');
    $('add-bot').addEventListener('click', function () { openEditor(blank('')); });
    $('add-account').addEventListener('click', function () { if (edit) { edit.accounts.push({ slot: '', exchange: '', profile: '' }); renderEditor(); } });
    $('add-setting').addEventListener('click', function () { if (edit) { edit.settings.push({ name: '', value: '' }); renderEditor(); } });
    $('bot-label').addEventListener('input', function () { if (edit) edit.label = $('bot-label').value; });
    $('bot-strategy').addEventListener('input', function () { if (edit) edit.strategy = $('bot-strategy').value; });
    $('bot-strategy').addEventListener('blur', function () {
      var v = plainLetters($('bot-strategy').value).value.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (v !== $('bot-strategy').value) { $('bot-strategy').value = v; if (edit) edit.strategy = v; }
    });
    $('bot-strategy-pick').addEventListener('change', function () { if (edit && edit.create) { applyStrategy($('bot-strategy-pick').value); barMessage(''); renderEditor(); } });
    $('paste-apply').addEventListener('click', applyPaste);
    $('paste').addEventListener('toggle', function () { if (!$('paste').open) $('paste-text').value = ''; });
    $('save').addEventListener('click', save);
    $('cancel').addEventListener('click', function () { openEditor(null); });
    $('finish').addEventListener('click', finish);
    $('mon-start').addEventListener('click', function () { askStart(); });
    $('mon-stop').addEventListener('click', function () { askStop('stop'); });
    $('mon-restart').addEventListener('click', function () { askStop('restart'); });
    $('mon-yes').addEventListener('click', control);
    $('mon-no').addEventListener('click', function () { asking = null; renderMonitor(); });
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (kind) { document.addEventListener(kind, function () { here = true; }, { passive: true, capture: true }); });
    // What opens by itself: the bot the page was opened for, a new bot of the strategy that was named, or — with no
    // bot yet — a first one. Otherwise the list alone.
    var wanted = data.preselect || {};
    var known = wanted.bot ? data.bots.filter(function (b) { return b.name === wanted.bot; })[0] : null;
    if (data.runtime) edit = known ? fromBot(known, false) : wanted.strategy || !data.bots.length ? blank(wanted.strategy) : null;
    if (edit && edit.create && wanted.bot && !known) edit.name = wanted.bot; // the name that was asked for, for a bot that is not there yet
    $('app').classList.remove('hidden');
    render();
    tick();
    setInterval(tick, 15000);
    setInterval(function () { if (!document.hidden) refreshMonitor(false).catch(function () { /* said when a button is pressed */ }); }, 4000);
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

/** The bot page with a fresh CSP nonce for its one script and one style block. */
export function renderBotPage(nonce: string): string {
  return PAGE.split('__NONCE__').join(nonce);
}
