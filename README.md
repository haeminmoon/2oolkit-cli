# @2oolkit/cli

A trading toolkit: one CLI, one library and an MCP server for your exchange and brokerage accounts — market data,
orders, positions and trading bots. Ask your AI assistant to check markets, place orders and run bots: 2oolkit never
shows it your API keys.

Supported: Hyperliquid, Lighter, GRVT, Pacifica, Backpack, Flipster, QFEX, Arcus, Variational, OKX, Bybit, Binance,
Upbit, Bithumb, Kiwoom Securities, Toss Securities.

## Your keys never reach the AI

- **You type keys into a page in your own browser**, served by 2oolkit on your computer for a few minutes — never
  into the chat. The AI can only ask for that page to be opened.
- **No AI tool of 2oolkit takes or returns a key.** What 2oolkit shows an AI — command output, errors, a bot's log —
  goes through a filter that masks keys first.
- **Keys stay on your computer**, in the operating system's secret store (macOS Keychain, Windows data protection;
  on Linux a file only you can read). They sign requests to the exchange, and a bot gets them only in its own
  process's environment. There is no 2oolkit server.
- **Nothing is sent without you.** An order or a bot start needs your approval in a dialog the AI cannot answer.
  Withdrawals, transfers and key management cannot be reached through the AI at all.
- **Open source**, and each of these protections has a test.

One limit, plainly: an AI tool that you also let run shell commands on your computer can run any program you can,
including the one that reads your keychain. 2oolkit never hands it a key; keep that tool's approval for shell
commands on.

## Install

One line, no administrator rights. macOS and Linux, in Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/haeminmoon/2oolkit-cli/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/haeminmoon/2oolkit-cli/main/install.ps1 | iex
```

The script (read it first: [install.sh](install.sh), [install.ps1](install.ps1)) does four things:

1. finds Node.js 22+ on the machine, or downloads the official one from nodejs.org for 2oolkit's own use;
2. downloads the 2oolkit program — one file — from the latest [release](https://github.com/haeminmoon/2oolkit-cli/releases)
   and checks it against the release's checksum;
3. creates the `2oolkit` command (in `~/.2oolkit/bin`, added to your PATH);
4. connects 2oolkit to **Claude Code** and **Codex** when they are installed — read-only.

Then, in a **new** terminal window:

```bash
2oolkit setup            # register your exchange keys on a page in your browser; they stay on this computer
```

> **`command not found: 2oolkit`?** Nothing went wrong: the window you ran the install line in was open before the
> command existed, and a script cannot change a window that is already open. Open a new terminal window (Windows: a
> new PowerShell window) — or stay in the same one and paste `export PATH="$HOME/.2oolkit/bin:$PATH"`. The command
> also always works by its full path: `~/.2oolkit/bin/2oolkit setup`.

and ask the AI tool, for example, "show my balances on OKX". Letting it place orders and run bots is a separate step
you take yourself: `2oolkit connect --allow-write --yes` (each change is still shown to you and needs your approval).
**Updating:** `2oolkit update` (or run the install line again). It downloads the latest release, checks the file
against the release's checksums, tries that it starts, and only then puts it in place of the old one; your keys and
settings are not touched. When a newer version is out, 2oolkit says so in the terminal after every command. For this
it asks GitHub's release list — at most once in ten minutes, with nothing of your machine in the request, and only
when a person is at the terminal; `TOOLKIT_NO_UPDATE_CHECK=1` turns it off.

Without the script: `npm i -g https://github.com/haeminmoon/2oolkit-cli/releases/latest/download/2oolkit-cli.tgz`
(needs Node.js 22+), then `2oolkit connect --yes`.

```bash
2oolkit exchanges                         # supported exchanges + credential status
2oolkit okx market ticker BTC-USDT-SWAP
2oolkit upbit market candles KRW-BTC -i 240m --count 5
2oolkit bybit order create --help
```

## Credentials & profiles

Keys never leave this machine. Secrets and API-key ids go to the secret store of the operating system, and
`~/.2oolkit/config.json` (0600) keeps only non-secret settings plus a marker:

| | where secrets are kept |
|---|---|
| macOS | the login Keychain (`@keychain` marker) |
| Windows | encrypted for the signed-in Windows account by Windows data protection, in `secrets.dpapi.json` next to the config file (`@dpapi` marker) |
| Linux | the config file itself (0600) |

Market data never needs credentials (except exchanges whose API requires a key for everything, e.g. Flipster,
Kiwoom, Toss).

```bash
2oolkit setup                                    # register keys on a page in your browser (see below)
2oolkit config set okx apiKey                    # value omitted → typed hidden, stays out of shell history
pbpaste | 2oolkit config set okx secretKey       # or piped in; `< key.pem` stores a multi-line PEM key whole
2oolkit config list okx                          # where each setting comes from; secrets only as set / not set

2oolkit profiles import .env                     # dry run: which variable goes where (values are never printed)
2oolkit profiles import .env --yes               # store them — then delete the .env
2oolkit profiles list                            # every profile, where its settings live, whether it is complete
```

**Profiles** hold several accounts of one exchange side by side:

```bash
2oolkit config set okx apiKey --profile corp     # or in a .env: OKX_API_KEY_CORP=…, OKX_API_KEY_2=… → okx:corp, okx:2
2oolkit okx --profile corp account balance       # -P corp; or TOOLKIT_PROFILE=okx:corp (comma-separated per exchange)
2oolkit profiles rename okx:2 sub --yes
2oolkit profiles remove okx:sub --yes            # deletes what the secret store holds for it too
```

- The `default` profile resolves each setting as environment variable (e.g. `OKX_API_KEY`) → stored value → default.
  A named profile ignores environment variables, so keys exported in a shell cannot leak into another account, and
  a profile that does not exist is an error — never a silent fall-back to the default account.
- When an exchange has more than one profile, every write preview shows the profile it would use. Every write
  preview also names the environment the request goes to (`mainnet`, `testnet`, `demo`, …). A switch for a test
  environment (`OKX_DEMO`, the `testnet` setting of Arcus or Bybit) is yes, no, or an error — never a quiet "live".
  When a named profile is used while a variable such as `BYBIT_ENV` asks for another environment, a note says that
  the variable was not read.
- A secret is read from the secret store only when a command actually uses it; public market data never does.
  `config` and `profiles` never print any part of a stored secret (key ids show their first and last four characters).
- `2oolkit profiles secure --yes` moves keys that an older config file holds in plain text into the secret store.
- `TOOLKIT_HOME` changes the directory; `TOOLKIT_SECRET_STORE=file|keychain|dpapi` overrides where secrets go.
  The directory has to be your own: one that belongs to another user, or that everyone can write to, is refused.
- An address setting (`baseUrl` and the like) must be `https` and one of the exchange's own hosts, so that a
  prepared config or `.env` file cannot send your signed requests elsewhere. `TOOLKIT_ALLOW_CUSTOM_HOSTS=1` allows
  another host (a proxy of your own); the write preview then names it.
- Removing or replacing a key also removes the login tokens that were cached with it.

**`2oolkit setup [exchange] [--profile <name>]`** opens a key registration page in the default browser: pick the
exchange and account, paste the keys, press Save. The page is served by the CLI itself on `127.0.0.1` (random port,
one-time token, closes on Done, after 10 idle minutes, or after 30 minutes at most) and loads nothing from the
network; what you type goes straight to the secret store. On Linux it answers only to programs of your own user. It can add, replace and delete keys but never shows a stored one. On a machine without
a browser use `config set`, or `2oolkit setup --no-open --port 8765` through an SSH tunnel (`ssh -L 8765:127.0.0.1:8765`).

You do not have to run it first. When a command needs keys that are not registered yet, 2oolkit asks whether to open
the page — in a terminal (`okx needs keys that are not registered yet (apiKey, …). Open the key registration page …?
[Y/n]`), and the command you typed goes on once you press Done there; through an AI tool, the AI offers to open it.
Only Done counts: after Ctrl-C, or a page left alone until it closes, nothing more is run. And a command that would
send something (`--yes`) is never sent on its own afterwards — the keys are in, you run it again. For the exchange
you pick, the page says how to get the key: a button to the exchange's own key page, its own guide, the steps there,
and where to sign up if you have no account. A sign-up link marked "partner link" is 2oolkit's referral link: the
exchange pays 2oolkit a reward when an account is opened through it, and nothing is attached to your account or
your orders.

What the secret store buys: no plaintext keys on disk (backups, synced folders, an accidentally committed file, a
copied profile folder), and on macOS no access while the keychain is locked. What it does not: a program already
running as your user can ask the store the same way this CLI does. Give API keys the narrowest permissions the exchange offers (no withdrawal, IP allowlist).

## Safety

Every state-changing command (orders, cancels, leverage, transfers, withdrawals, key management) is a **dry run**
that prints the exact request unless `--yes` is given. Add `--json` to any command for machine-readable output.

- The preview names the account and the environment, and never echoes a password, passphrase, one-time code,
  recovery key or private key that was typed as an option. A private key can be piped in instead of typed
  (`--private-key -`).
- Requests go to `https` hosts of the exchange only, a redirect is refused rather than followed with your
  signature, and a response has a size and a time limit.
- What an exchange sends is printed as text: escape sequences and other control characters in a symbol name or an
  error message are shown as `\u001b…`, not acted on by the terminal.
- A request that timed out says that its outcome is unknown and what to check before sending it again.

## AI tools (Claude Code, Codex)

`2oolkit mcp` serves this CLI to an AI tool over the Model Context Protocol (stdin/stdout). It uses the profiles
stored on the machine it runs on; keys never pass through the chat. `2oolkit connect` registers it with the tools
installed on the machine, through each tool's own command:

```bash
2oolkit connect --yes                  # Claude Code and Codex, whichever is installed: read-only
2oolkit connect --allow-write --yes    # + orders, positions and bots; you approve each change in a dialog of the AI tool
2oolkit connect claude --yes           # only one of them
2oolkit connect --remove --yes         # disconnect
```

A change is sent only after you approved it yourself: the server asks the AI tool to show you the request (account,
environment, the exact payload) in a dialog — the model cannot answer it. Claude Code supports that dialog. With a
tool that does not, changes are refused unless you connect with `--allow-write --trust-client-approval`, which relies on
that tool's own "allow this tool call?" prompt instead — keep that prompt on.

Any other MCP client: run `2oolkit mcp` as a stdio server.

### 2oolkit and the bots on a server, the AI tool on your own computer

Install 2oolkit on the server (the install line, in an SSH session), register the keys there, and point the AI tool on
your computer at it through SSH. Nothing but SSH is opened: the AI tool starts `2oolkit mcp` on the server through
your SSH login and talks to it over that connection.

```bash
# on your computer — the full path, because a command run through ssh does not read the server's shell profile
claude mcp add 2oolkit-server -- ssh user@server '~/.2oolkit/bin/2oolkit mcp'                 # read-only
claude mcp add 2oolkit-server -- ssh user@server '~/.2oolkit/bin/2oolkit mcp --allow-write'   # + orders, positions, bots
```

- **Login**: an SSH key (or agent) that needs no typing — the AI tool cannot answer a password prompt.
- **Keys** stay on the server and never pass through the connection or the chat. Register them in an SSH session
  (`2oolkit config set <exchange> <key>`, value typed hidden or piped; `2oolkit profiles import <setting.env>`), or
  on the page through a tunnel: `2oolkit setup --no-open --port 8765` on the server and
  `ssh -L 8765:127.0.0.1:8765 user@server` on your computer. `open_key_setup` cannot open a browser on a server.
  On Linux the keys are kept in `~/.2oolkit/config.json`, readable by that user only — there is no keychain there, so
  whoever can read the server's disk (its administrator, a backup, a snapshot) can read them. Use keys without
  withdrawal permission and with the server's address in the exchange's IP allowlist.
- **Approval**: the dialog for an order or a bot appears on your computer, in the AI tool, as with a local install.
- **Bots** run on the server and keep running when your computer disconnects or is switched off.
- **The server's firewall matters**: the bot program opens a port of its own that has no login (see Bots). On a
  server with a public address, allow incoming SSH only.
- A small server image may lack a system library the downloaded Node.js needs; the installer names the package to
  install (`libatomic1` on Debian/Ubuntu).

| tool | what it does |
|---|---|
| `list_exchanges` | exchanges, whether credentials are set, the profiles of each — never a key |
| `find_commands` | search the commands of an exchange; arguments and options of one command |
| `run_read` | run any read command (market data, balances, positions, orders, history) |
| `run_write` | only with `--allow-write`: orders and positions. First call previews and returns a one-time token bound to that exact request; the second call, with the token, sends it once you approved it in the dialog |
| `open_key_setup` | opens the key registration page (`2oolkit setup`) in the browser of the machine the server runs on. Takes no key and returns none: the user types the keys on that page |
| `find_bots` | strategies of the installed bot runtime; for one strategy, the accounts it needs (with the profiles registered for each) and its settings |
| `list_bots` | the bots on that machine, whether they run, and the last lines one printed (keys masked) |
| `run_bot` | only with `--allow-write`: install the runtime, create / start / stop / change / remove a bot. Previewed and approved like `run_write`; when an account or a required setting is undecided the preview says so and gives nothing to confirm, and when the bot or its accounts changed since the preview nothing is done |

Not reachable through MCP at all: key values (`config`, `profiles`, key creation, login and session commands — the
model can only ask for the registration page to be opened), withdrawals and transfers, account-level settings,
options that read a file or borrow on your behalf, `raw`, and streams — those stay with the person at the machine. Bot commands are reachable only through the three bot tools, each with a fixed
argument shape. Every write preview and execution is appended to
`~/.2oolkit/mcp-audit.log`. Each command runs in its own child process of the CLI, so the server's protocol stream
and state stay untouched by whatever a command does.

## Bots

`2oolkit bot` runs automated strategies on this machine with the accounts registered here. The strategies live in a
separate program, the bot runtime: one executable that contains every strategy and picks one from its settings. The CLI
downloads it, binds a strategy to accounts by profile name, and starts, watches and stops it.

```bash
2oolkit bot install                                # download the runtime for this platform (dry run; --yes to do it)
2oolkit bot setup                                  # bots on a page in your browser: set up, start, stop, watch
2oolkit bot create my-grid -s <strategy> -a bithumb=main --set COIN=BTC --start    # preview; --yes creates and starts
2oolkit bot create my-grid --settings-file ./setting.env -a bithumb=main --start   # the same from a setting file
2oolkit bot strategies grid -e okx                 # with a strategy list: what is in it, accounts and settings of one
2oolkit bot list | status my-grid | logs my-grid   # state, settings, what it printed (keys masked)
2oolkit bot set my-grid --set LEVERAGE=3           # change settings (a running bot re-reads them at its checkpoints)
2oolkit bot settings my-grid                       # its settings as the text of a setting file (no key is in it)
2oolkit bot edit my-grid                           # edit them in your editor ($EDITOR): save and close to apply
2oolkit bot copy my-grid grid-eth --set COIN=ETH   # the same bot for another symbol
2oolkit bot stop my-grid --yes                     # open orders and positions stay as they are: check them
```

- **The bot page** (`2oolkit bot setup [name]`; an AI tool opens it when you want to set up or watch a bot): the bots
  of this computer in a list, each with Monitor, Edit, Copy and Delete. A new bot is four steps: choose the strategy
  (grouped by exchange), give it a name of your own ("BTC grid, small"), choose the account of each exchange that
  strategy trades on (only those exchanges are asked for; an account is shown by the ends of its key id), and look
  over its settings — filled in with values to start from, each with what it means, under the strategy's own
  headings. On/off is a switch, a few choices are buttons, several coins are chips (type `BTC, ETH, XRP`), numbers
  show their unit and allowed range, and a setting that only matters for one choice appears with that choice.
  Before saving, the page marks what is missing or wrong where it is. Or paste the `setting.env` you already use —
  lines that hold keys are dropped in the page and never sent anywhere. Copy a bot to run the same strategy on
  another symbol. A running bot can be edited too: it reads new settings at its next checkpoint, and the page says
  which changes need a restart.
- **Start, stop and watch** on the same page: a bot's monitor shows whether it runs and what it prints (keys masked,
  as in `bot logs`), with Start, Stop and Restart. Before a start the page says what it would do — the accounts,
  which keys of each account the bot gets, what else runs on them, settings without a value — and nothing starts
  until you say yes. These buttons work when you opened the page in a terminal, or when your AI tool may place
  orders (`2oolkit connect --allow-write`): then a start, a stop and a change to a running bot are approved once more
  in your AI tool's own confirmation dialog, which the AI cannot answer for you. A page opened by a read-only AI
  connection, or by an AI tool that cannot show that dialog, shows bots and changes stopped ones only. A start that
  waits for a newer bot program can be cancelled (Stop). When a strategy needs an account you have not registered,
  the page opens the key registration page for that exchange next to it. The page closes after 30 minutes at most
  (10 without activity); bots keep running, and `2oolkit bot setup` opens it again.
- The strategy list, with its descriptions and starting values, comes from the bot program itself: 2oolkit asks the
  installed program once (it lists its strategies and ends; it trades nothing and gets no key for it). With a bot
  program that cannot say it, a strategy is entered by its name (what `TRADING_TYPE` is set to) and settings as
  name = value.
- **Without a browser** (a server you reach over SSH): `2oolkit bot edit <name>` opens the settings in your editor;
  `2oolkit bot settings <name> > grid.env` writes them out and `2oolkit bot set <name> --settings-file grid.env` takes
  the file back as the whole of the settings; `bot copy` makes the next bot. Or use the page from your own computer:
  `2oolkit bot setup --no-open --port 8765` prints the page's address and the `ssh -L …` line that brings it to your
  browser (the same for `2oolkit setup`, the key page).
- **Download**: the release file for this platform, kept only if its size and SHA-256 are the ones the release
  lists (`TOOLKIT_BOT_REPO=<owner>/<repo>` selects another release repository). The program is all that is needed.
- **Which bot**: you say it — the strategy name (what `TRADING_TYPE` is set to) and its settings, as options or as the
  `setting.env` you already use. The settings are written to a `setting.env` in that bot's own folder, where the
  program reads them. Keys in your file are **not** copied (the preview names what was left out): they come from the
  account you name, so register them once with `2oolkit profiles import ./setting.env` or `2oolkit setup`.
  When a strategy list (catalog) comes with the release or is given with `bot install --catalog <file>`, strategies
  can also be searched, and a bot's accounts and settings are checked against it before it starts.
- **Which account**: `--account <exchange>=<profile>` (`grvt-a=…` and `grvt-b=…` for two accounts of one exchange).
  Without a strategy list no account is ever picked for you; with one, a slot is filled automatically only when the
  exchange has exactly one profile with keys. An account that is set for a test environment is refused when the
  program cannot be told so — with a wallet key it would otherwise trade for real. A profile that a bot is bound to
  cannot be deleted or renamed.
- **Keys**: a bot definition holds profile names only. At each start the keys are read from the profile and passed
  to that one process as environment variables; they are not written to the bot's settings file, definition or logs.
  The process inherits a minimal environment, not the shell's. A key goes only into a variable named after its own
  exchange, whatever the catalog says. `bot logs` shows a line only when every key the bot ran with can be masked in
  it: after a key was replaced, the output is withheld until the bot is restarted.
- **Several bots**: each bot is its own process with its own folder, settings file, port and log, so any number can
  run side by side — also the same strategy twice with different settings. Every command names the bot it is for
  (`bot stop my-grid`); `bot list` shows them all with their state and port. Changing, stopping or removing one does
  not touch another. Two bots on the same account are allowed, with a warning: they would trade against each other's
  positions.

  ```
  ~/.2oolkit/bots/
    runtime/<version>/        the downloaded program (one copy, however many bots use it)
    instances/<name>/
      bot.json                strategy, accounts by profile name, settings — never a key
      run.json                the last start: process, port, version
      work/                   the folder the program runs in: its setting.env and whatever the strategy writes
      logs/<YYYY-MM-DD>.log   what it printed, one file per day with the time of each line; 7 days are kept
  ```
- **Logs**: what a bot prints goes to a file of the day (`logs/2026-12-08.log`), each line with the time it was
  printed, each start marked with a line `bot <name> started (bot program <version>)`, and the end of its output
  with another. Files older than seven days are removed by themselves. `bot logs <name>` shows the last lines since
  the bot's last start with every key masked; the files themselves are as the bot printed them — send what
  `bot logs` shows, not a file, when you share one. A day keeps at most 64 MB of output.
- **The program's own port**: the bot program serves an HTTP port for each bot, and that port has no login. Where it
  answers is up to the program; `bot start`, `bot status` and `bot list` check and say so when it answers to other
  machines on your network. Run bots on a computer behind a firewall or on a network you trust.
- **Updates**: when you start a bot, 2oolkit looks for a newer version of the bot program, downloads and verifies
  it first, and starts the bot with it (`bot start` shows `runtimeUpdate` in its preview). A bot that is already
  running keeps its version until it is started again. `--no-update` starts what is installed; a version installed
  by number (`bot install --version 1.0.70`) is kept until `bot install` is run without one. If the release server
  cannot be reached, the bot starts with the installed version and says so.
- A bot runs detached: it survives the terminal or AI client that started it, and stops when the machine sleeps or
  restarts.

## Library

```ts
import { OkxClient, BybitClient, lighter } from '@2oolkit/cli';

const okx = new OkxClient({ apiKey, secretKey, passphrase });
const ticker = await okx.getTicker({ instId: 'BTC-USDT-SWAP' });
```

Add it to a project with `npm i https://github.com/haeminmoon/2oolkit-cli/releases/latest/download/2oolkit-cli.tgz`
(or a version: `…/releases/download/v0.1.0/2oolkit-cli.tgz`), or straight from the repository with
`npm i github:haeminmoon/2oolkit-cli`; the package name stays `@2oolkit/cli`.

Clients never read files or environment variables themselves, and printing one (`console.log(client)`) does not
print its keys. To use a profile stored by the CLI:

```ts
import { OkxClient, loadCredentials } from '@2oolkit/cli';

const c = loadCredentials('okx', 'corp');        // omit the name for the default profile / TOOLKIT_PROFILE
const okx = new OkxClient({ apiKey: c.apiKey, secretKey: c.secretKey, passphrase: c.passphrase });
```

Each exchange is also available as a namespace (`okx`, `lighter`, …) with its WebSocket clients, signers and helpers.
Per-exchange coverage: `src/exchanges/<id>/COVERAGE.md`.

## Development

```bash
npm run typecheck
npm test                 # offline: unit tests, signing vectors, dry-run sweep of every write command
npm run test:live        # + public endpoints of every exchange, and every write command must reach its preview
npm run build
npx tsx src/dev.ts okx market ticker BTC-USDT   # run one exchange from source
```

The dry-run sweep (`src/__tests__/dry-run-sweep.test.ts`) runs all write commands without `--yes` with the
network intercepted and fails if any state-changing request would leave the process.

Before the first commit in a clone: `node scripts/install-hooks.mjs`. It installs the commit and push hooks that keep
credentials, private paths and unexamined key-shaped values out of the repository (`scripts/publish-guard.mjs`).

## Builder codes and fees

To support the project, orders placed through 2oolkit on **Hyperliquid** pay a builder fee of
**1 bp (0.01% of the order's notional)** on top of the exchange's own fees. It is optional: the row says how to turn
it off.

| exchange | what 2oolkit adds by default | cost to you | turn it off |
|---|---|---|---|
| Hyperliquid | Builder `0x49f9293df6c85a86dacc2677032a92d86c7bc828` on every order, fee 1 bp. Before your first order 2oolkit signs two one-time actions with your key: `approveBuilderFee` for that builder (up to 0.01%, the fee itself) and, if your account has no referrer yet, `setReferrer` with the code `MOON333`. | 1 bp per order. The referral costs you nothing. | `2oolkit config set hyperliquid builderAddress none` (no builder, no fee) · `referralCode none` · `autoSetup false` (nothing is approved or set for you) · `--no-builder` on one order |

Where another exchange has a builder or broker program, 2oolkit names itself there too. Pacifica: builder code
`2oolkit` with fee rate `0.0001` (1 bp) on perp orders, charged only after you approve it yourself
(`2oolkit pacifica account builder-approve`); off with `2oolkit config set pacifica builderCode none`. QFEX: builder
code `cb07663a-bcf5-49c5-acc2-96f5d5b062de`, no extra fee (it takes the place of referral rebates on those trades);
off with `2oolkit config set qfex builderCode none`. GRVT: broker tag `2OOLKIT`, attribution only; off with
`2oolkit config set grvt broker none`. On every other exchange nothing is added.

The same defaults apply through `2oolkit mcp` and the library clients: `HyperliquidClient` options `builder: null`,
`referralCode: null`, `autoSetup: false`; `QfexClient` `builderCode: null`; `GrvtClient` `broker: ''`; `PacificaClient`
attaches a code only when you pass `builderCode`. The dry-run preview of a Hyperliquid order names the builder, the fee
and the one-time setup before anything is sent.
