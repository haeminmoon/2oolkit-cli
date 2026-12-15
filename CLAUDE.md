# 2oolkit-cli

One npm package (`@2oolkit/cli`), a trading toolkit: the `2oolkit` command for exchange and brokerage accounts (one
module per exchange), a library that trading bots import directly, an MCP server (`2oolkit mcp`) and bot management
(`2oolkit bot`).

- TypeScript 5.9, CommonJS output (consuming bots are CJS), Node ≥ 22, tsup build, vitest tests, commander 14.
- `npm run typecheck` · `npm test` (offline) · `npm run test:live` (public endpoints, `LIVE=1`) · `npm run build` ·
  `npm run build:release` (the files of a release → `build/release/`)
- `npx tsx src/index.ts <exchange> …` runs the full CLI; `npx tsx src/dev.ts <exchange> …` loads one exchange only.

## Layout

```
src/
├── index.ts               CLI entry: `exchanges`, `config`, `profiles`, `setup`, `connect`, `update`, `bot`, `mcp`, then one command group per exchange (each with `-P/--profile`)
├── lib.ts                 library exports: core, a namespace per exchange (`okx.*`), main clients by name, `loadCredentials`
├── credentials.ts         `loadCredentials(exchange, profile?)` for bots (the only library entry that reads stored keys)
├── dev.ts                 single-exchange dev entry
├── commands/config.ts     `2oolkit config set|unset|list|path` (`--profile`), `2oolkit exchanges`
├── commands/profiles.ts   `2oolkit profiles list|import <.env>|secure|rename|remove`
├── commands/setup.ts      `2oolkit setup [exchange]`: key registration page in the browser
├── commands/bot.ts        `2oolkit bot install|runtime|strategies|create|setup|settings|edit|copy|set|start|stop|remove|list|status|logs`
├── commands/mcp.ts        `2oolkit mcp [--allow-write] [--trust-client-approval]`: wires the MCP server to the registry, runner, audit log and key setup
├── commands/connect.ts    `2oolkit connect [claude|codex] [--allow-write] [--trust-client-approval] [--remove]`: registers the MCP server with AI tools
├── commands/update.ts     `2oolkit update [--check]`: replaces this program with the latest release, checked and tried first
├── bot/                   bots: catalog.ts (strategy catalog format + search), describe.ts (the program's own list), runtime.ts (release lookup, verified download),
│                          store.ts (bot definitions), plan.ts (request → definition or what is undecided),
│                          launch.ts (environment, settings file, detached process, status, logs), log-writer.ts (one log file a day), paths.ts,
│                          forms.ts + page.ts (the bot page: what it shows and stores, and the page itself),
│                          control.ts (start and stop for the page: this program's own `bot start` / `bot stop`)
├── setup/                 key registration page: session.ts (127.0.0.1 server + token), page.ts (the one self-contained page),
│                          forms.ts (what is shown and stored), browser.ts (open the default browser), launcher.ts (one page at a time),
│                          peer.ts (Linux: whose connection it is)
├── mcp/                   MCP server over stdio (no SDK): server.ts (JSON-RPC), tools.ts (6 tools), bot-tools.ts (3 bot tools),
│                          catalog.ts (command tree → access policy), argv.ts (validated input → argv), runner.ts (one child
│                          process per command)
├── core/
│   ├── http.ts            request()/requestRaw() over fetch, buildQuery(), compact(); HttpError keeps status, body, headers;
│   │                      `responseType: 'text'` returns the raw body (integers > 2^53, custom parsers)
│   ├── errors.ts          ActionableError (user-fixable, with hint), ExchangeError(exchange, code, msg, data, status), handleError()
│   ├── config.ts          ~/.2oolkit/config.json (0600), profiles (`<exchange>:<name>` sections), env overrides for the default
│   │                      profile; resolveCredentials()/requireCredentials(); getConfigDir(); maskSecret()/maskId()
│   ├── secrets.ts         secret store: macOS login Keychain via `/usr/bin/security` (value on stdin), Windows data protection
│   │                      (`dpapi.ts`: PowerShell, value on stdin, ciphertext in `secrets.dpapi.json`), else the config file
│   ├── cli.ts             readCommand/writeCommand/action/confirmWrite (profile and environment line, typed secrets masked) +
│   │                      parsers, `readInputFile` (the one way a command reads a file), `secretOption` (a secret given as an option)
│   ├── output.ts          table / --json output; `installTerminalGuard` (control characters in anything printed are shown as text)
│   ├── redaction.ts       the secret net: values resolved as secrets are masked in everything printed (`rememberSecret`, `scrub`)
│   ├── update.ts          "a newer version is out": the release list asked beside a command, the note after it; where this program runs from
│   ├── files.ts           `privateDir` / `writePrivateFile`: the one way keys, settings and caches are written to disk
│   ├── inspect.ts         `hideFromInspection`: fields that hold keys are not listed when an object is printed
│   ├── ws-guard.ts        `guarded` / `dropFurtherFrames` / `isObject`: what every WebSocket frame handler is wrapped in
│   ├── keys.ts            `hexPrivateKey`: a key is checked before a signing library sees it (its errors would print the key)
│   ├── codes.ts           `namedCode`: a builder code or broker tag that is named, or none (`none`, `off` … never go out as a code)
│   ├── windows.ts         system programs by absolute path (PowerShell, tasklist, taskkill)
│   ├── jwt.ts             HS256/384/512 JWT, sha512Hex, uuid
│   └── types.ts           ExchangeModule (`environment`), CredentialSpec (`endpoint`), MarketKind
└── exchanges/
    ├── registry.ts        static list of all 16 modules
    └── <id>/              one folder per exchange (contract below). `upbit/` is the model module.
```

Outside `src/`: `install.sh` / `install.ps1` (what users run), `scripts/build-release.mjs` (the release files),
`.github/workflows/` (tests on three platforms; a version tag publishes a release), and `scripts/publish-guard.mjs`
with `.githooks/` and `scripts/install-hooks.mjs` (what may not be committed, see Testing).

## Exchange module contract

Each `src/exchanges/<id>/` is self-contained. Suggested files (split further when large, e.g. `commands/order.ts`):

| file | role |
|---|---|
| `index.ts` | exports `exchange: ExchangeModule` plus the client class(es) and public types |
| `client.ts` | API client. **No commander, no console, no process.env** — bots import it as a library |
| `credentials.ts` | `CredentialSpec[]` (env vars named `<EXCHANGE>_<KEY>`; `label` where the exchange's own key page has another word for the setting) |
| `key-help.ts` | `KEY_HELP: KeyHelp` — where a person signs up, where the key is made, the exchange's own guide, and the steps there (in English) |
| `commands.ts` | CLI groups built with `readCommand` / `writeCommand` / `action` |
| `signing.ts`, `types.ts`, `constants.ts` | as needed |
| `__tests__/*.test.ts` | offline unit tests + `describe.skipIf(!process.env.LIVE)` live public tests |
| `COVERAGE.md` | every documented endpoint/feature → client method → CLI command → verified how; plus exclusions |

### Client rules
- Constructor takes a credentials object and options (`env`/`baseUrl`); never reads env or files itself.
  Token caches (OAuth) take an injectable store; the CLI passes a file store under `getConfigDir()/cache/`.
- Use `core/http` (`request`, `requestRaw`, `buildQuery`). When a signature covers the exact query/body bytes,
  build the string yourself and pass it as a string so nothing is re-encoded.
- One method per API operation, named after it; camelCase param objects mapped to the native names.
  Return the exchange's payload (unwrap the envelope once) — don't reshape fields.
- Envelope errors (`{code≠0,msg}` in a 2xx) → throw `ExchangeError(exchange, code, msg, data)`.
- Prices/quantities are decimal strings end to end; use `decimal.js` for any arithmetic. No float math on order values.
- When adding to an exchange, also add the new public names to `src/lib.ts` if they belong in the main-client list.
- WebSocket clients never throw from a socket callback: every `on('message', …)` is wrapped in `guarded(…)`
  (`core/ws-guard.ts`), a handler checks `isObject` before reaching into a decoded frame, `'error'` is emitted only
  when `listenerCount('error') > 0`, and `close()` calls `dropFurtherFrames(socket)` (or removes its listeners) so no
  frame is handled after it — a bot without an error listener must keep running. A request that times out says its
  outcome is unknown. `src/__tests__/ws-robustness.test.ts` checks every client file for these.
- What a client gets with its keys once used — a bearer token, a session cookie, a secret derived from a wallet key
  (also told to the masking net: `rememberSecret`) — is hidden the same way, and a token store hides its tokens;
  `client-inspection.test.ts` prints clients after use too. A credentials object (`resolveCredentials`,
  `loadCredentials`) printed or serialised whole shows `[hidden]` for every key; `HttpError.url` holds no query.
- A constructor's first statement is `hideFromInspection(this, …)` with the fields that hold credentials, signers,
  sessions or tokens: `console.log(client)` must not print a key (`src/__tests__/client-inspection.test.ts` prints
  every main client with made-up keys — add a new client there).
- A private key goes through `hexPrivateKey` (`core/keys.ts`) before a signing library gets it, and a base-URL
  setting carries `endpoint: { hosts }` in its `CredentialSpec` so `checkEndpoint` holds it to the exchange's hosts.

### CLI rules
- Command groups, where they apply: `market`, `account`, `order`, `position`, `wallet` (deposit/withdraw/transfer),
  `subaccount`, `stream` (WebSocket, NDJSON), `raw`; plus exchange-specific groups (`vault`, `twap`, …).
- Read commands: `readCommand(...)`. **Every state-changing command** (orders, cancels, leverage/margin changes,
  transfers, withdrawals, key creation, …): `writeCommand(...)` and call `confirmWrite(opts, {exchange, action, request})`
  before any network call that changes state. Without `--yes` it prints the payload and exits 0.
- Flag names: `-s, --symbol` (native symbol format), `--side buy|sell`, `-t, --type`, `-q, --qty`, `-p, --price`,
  `--trigger-price`, `--tif`, `--reduce-only`, `--client-id`, `--start`/`--end` (`parseTime`), `--limit`, `--cursor`.
  Validate with `parseDecimal`, `parseInteger`, `oneOf`, `parseList`, `parseJson`. A positional for the main
  identifier of a read is fine (`ticker <symbol>`).
- `raw <METHOD> <path> [--params <json>] [--private]`: escape hatch reaching any documented endpoint, signed when
  `--private`. Non-GET (or any state-changing endpoint) goes through `confirmWrite`.
- `stream`: public channels print one JSON object per line; exit after `--count <n>` messages or `--duration <sec>`.
- An exchange with more than one environment implements `environment(settings, options)` in its `ExchangeModule`
  (the name of the one in use; an unknown name throws). `confirmWrite` prints it in every preview. A yes/no setting
  that selects a test environment is read with `parseSwitch` — never `=== 'true'`.
- A preview never echoes a typed secret: field names such as `password`, `passphrase`, `totp`, `proof`,
  `private_key` are masked by `confirmWrite` itself (`TYPED_SECRET` in `core/cli.ts`); name other fields with `redact`.
  A secret that must be an option goes through `secretOption` (`-` reads it from stdin).
- A command reads a file only through `readInputFile` (it is switched off for AI tools), writes one only through
  `core/files.ts`, and takes an id that may exceed 2^53 as digits, not as a number (`parseInteger` refuses those).
- When the destination or the amount of a signed transfer comes from an exchange's answer, bound it by what the user
  asked for and offer an option that pins it (GRVT `bridge-withdraw`, Lighter `fast-withdraw`).

### Credentials and profiles
- A profile is a self-contained credential set of one exchange. `default` resolves env var → stored → spec default; a
  named profile (`--profile`, `TOOLKIT_PROFILE=okx:corp,lighter:bot1`) ignores env vars, and an unknown one is an error,
  never a fall-back to another account. Always resolve through `resolveCredentials` / `requireCredentials` (they apply
  the active profile); a command must not read a credential from `process.env` itself.
- Sensitive settings = every `secret: true` spec plus key identifiers (`isSensitiveSpec`). They live in the secret
  store of the machine — macOS: the login Keychain (`@keychain` marker in the file); Windows: encrypted under the
  signed-in account by Windows data protection (`@dpapi` marker, ciphertext in `secrets.dpapi.json`); Linux: the config
  file — and are fetched lazily, the first time the property is read, so don't spread or serialise a credentials
  object in a path that does not sign. The marker names the store (`markStore`): code asks the marker, never the
  platform. Status output (`credentialSource`, `profiles list`, `exchanges`) checks existence only.
- Windows store (`core/dpapi.ts`): the value reaches PowerShell inside a script on stdin, never on a command line;
  every write is decrypted again and compared before it is kept; an error carries the exception's type name only.
  `dpapi.test.ts` runs the store logic everywhere against a stand-in and the real encryption on Windows (CI).
- Flag every secret `secret: true` in `credentials.ts` (a test checks key names that look secret). Show a secret with
  `maskSecret` (nothing of it) and a key id with `maskId`; hints say `2oolkit config set <ex> <key>` with no value
  placeholder (the value is typed hidden or piped, never an argument).
- Keychain facts the store depends on are in `core/secrets.ts` and reproduced by `core/__tests__/fake-keychain.ts`
  (live probe 2026-12-05): `security -w` returns non-printable values as unmarked hex, and `security -i` executes only
  the first 4095 characters of a line. Change the storage format only together with that fake and
  `LIVE_KEYCHAIN=1 npx vitest run src/core/__tests__/keychain-live.test.ts` (real keychain, throwaway service, made-up values).

### Key registration page (`src/setup/`)
- `2oolkit setup` and the MCP tool `open_key_setup` show the same page: a short-lived HTTP server on 127.0.0.1 (random
  port) that stores what the user types through `setConfigValue`. It can add, replace and delete credentials and never
  returns one: a long secret is reported by its first and last four characters (`secretEnds`, a third of it at
  most, so that keys can be told apart), a passphrase, a phrase of words, an address, a short secret or a PEM
  block as present/absent, a key id through `maskId`, only plain settings in full (`forms.ts`). A secret whose name
  rules out its ends (`mayShowEnds`) is not even read, and a page that opens reads the store anew
  (`forgetCachedSecrets`: the MCP server lives long). Keep it that way — no endpoint that reads a secret back, and
  never more of one than its ends.
- Access (all in `session.ts`, each covered by `session.test.ts`): the session token travels in the URL fragment and
  then in an `Authorization` header; the `Host` header must be the server's own address; a stated `Origin` /
  `Sec-Fetch-Site` must be same-origin; the connection must come from 127.0.0.1 itself (not 127.0.0.2, …); on Linux it
  must belong to this user (`peer.ts`, the kernel's connection tables `tcp` and `tcp6` — there the address is an
  argument of `xdg-open`, which other users can read), and where the tables list the page but not the connection it
  is refused (fail closed; tables that list nothing of the page are not relied on); the page runs under
  a nonce CSP and loads nothing external. The session ends on Done, after 10 idle minutes, or 30 minutes at most — by
  the clock at every request, not only by a timer, and no caller can ask for longer.
- The session address carries the token: it goes to the browser only (`browser.ts` hands it over on stdin on macOS and
  Windows, since a command line is visible to other users) — never to a log, and never into an MCP tool result.
  `--no-open` prints it for the person at the terminal. Tests never open a browser (`VITEST`, `TOOLKIT_NO_BROWSER=1`).
- `page.ts` is one raw string: no backtick or `${` inside, no inline handlers, DOM built with `textContent` (never
  `innerHTML`), every text in English and in English only — whatever the browser's language, no Korean in a page
  (owner, 2026-12-08: the product speaks English; `page.test.ts`, the bot page's `forms.test.ts`, and a step of
  `KeyHelp` names a Korean button only for an exchange whose site has Korean menus only). After changing the page run
  `LIVE_BROWSER=1 npx vitest run src/setup/__tests__/browser-live.test.ts` — headless Chrome driven over the DevTools
  protocol with `ws`, no browser-automation dependency. Both pages wear one look, the "trading desk" the owner chose
  (2026-12-09): warm grey paper, near-black bars over the setting groups, square corners, numbers right-aligned with
  their unit beside them, one orange signal colour, a dark log box. Light only, whatever the system's setting (owner, 2026-12-09: the dark
  version did not look right): `color-scheme: light`, no `prefers-color-scheme` rule. System fonts only: a page loads
  nothing from outside, fonts included.
- For the exchange that is selected the page says how to get the key (`KeyHelp` of the module, `renderHelp` in
  `page.ts`): the exchange's own key page and guide, the steps, and where to sign up — open while a required item is
  missing. Addresses reach the page only as plain `https` (`pageHelp`), must be on the exchange's own hosts
  (`key-help.test.ts`) and were read on the exchange's site, not written from memory; a step that could not be
  confirmed there stays general. A sign-up link that is 2oolkit's partner link carries `partner: true`: the page puts
  a short tag next to it ("partner link", no sentence) and the README says in one sentence what that means and
  lists no link; the README has no Korean either (owner's decision, 2026-12-08; `fee-disclosure.test.ts`).
- Keys that are missing when a command needs them (`MissingCredentialsError`): a person at a terminal is asked and
  shown this page on that exchange and account, and the command they typed then goes on (`keySetupOffer`, set by the
  CLI entry only; never for `--json`, a pipe, an AI tool's child process, CI or a test); an AI tool is told to offer
  `open_key_setup` (`withKeySetup` in `mcp/tools.ts`, for this program's own error only). What keeps that from
  sending anything nobody is looking at (`action` in `core/cli.ts`, each with a test): only Done on the page lets a
  command go on — not Ctrl-C, not a page that closed by itself; a command with `--yes` is never run again, it says
  the keys are in and exits 1; no answer to the question (input ended, two minutes of silence) is a no. The question
  is plain line input (`askLine`): readline's cursor control would be printed as text by the terminal guard.
- Every exchange reports missing keys with that error (`missing-keys.test.ts` runs one account read per exchange):
  `requireCredentials` for a fixed list, `missingCredentials` (`core/config.ts`) where the requirement is one of two
  keys or depends on the login method, and the error itself, without a profile, in a client that finds out only when
  an operation signs (Arcus, Pacifica) — `action` fills in the account in use.
- The page stays simple (owner's decision, 2026-12-07). Which settings it offers is `isMainField` in `forms.ts`:
  required ones, plus `MAIN_OPTIONAL` — what the steps of the exchange's `KeyHelp` tell a person to copy (one of two
  keys, the account address or id that goes with a key). There is no "advanced" part: environment switches, hosts,
  fee codes and alternative key formats are set in a terminal, and the page shows such a setting only where it holds
  a value (stored, or overridden by an environment variable), so nothing in effect is out of sight. A new exchange
  whose steps name an optional setting gets an entry in `MAIN_OPTIONAL`. The server holds the page to that
  (`applySave`, from a security review 2026-12-08): it writes or clears only a field the page shows (main, or one
  that holds a value), and never one that is set in a terminal (`isTerminalOnly`: environment, hosts, a key file
  path, builder / broker / referral / partner fee settings and their approval) — such a field is shown read-only with
  the command that changes it. A script with the page's token cannot point an account at another environment or
  send a builder fee to its own address.
- For the exchange that is selected the page lists its registered accounts (`renderAccounts`): the account's name,
  what tells it from the others (a key identifier by its ends through `maskId`, else a plain setting — never a
  secret), whether a required item is missing, and an Edit and a Delete button of its own. The fields are one editor
  that opens on demand — under the row for Edit, below the list for a new account — and by itself only where
  something is to be entered (`pickProfile`): nothing is registered for the exchange yet, or the account the page
  was opened for lacks a required item (or cannot be told to be complete: an exchange without a required setting).
  A complete save closes it again. The help box is open only for the first account of an exchange, and is not there
  at all for an account whose keys are in (`keysWanted`). An exchange with keys is marked in the
  picker with a mark that is green by itself (an option takes no colour of the page).
- What is on the screen belongs to one exchange (`shown`): the moment another one is picked, list and fields are
  taken away until its answer is there, and Save and each row's Delete refuse to act for any exchange but the one
  they were drawn for — keys typed for one exchange must never be stored under another whose settings have the same
  names (`browser-live.test.ts` holds the answer back and presses the old buttons).
- One thing is said once on the page, each in its place (owner's decision, 2026-12-07):
  where to sign up sits next to the exchange picker and only while no account is registered there; the how-to box
  holds the steps, one button to the exchange's key page and its guide and the developer documentation as small
  links — open and first for a first account, one quiet line under the fields of another account that still lacks a key, and
  nothing for an account whose keys are in (moved in the page itself,
  not by CSS `order`: the keyboard follows the page as written); a field is the word the exchange's own key page
  uses and the input, with no badge and no advice line. That word is the `label` of the `CredentialSpec` where the
  module gives one (Arcus "API Signing Key", Pacifica "Wallet Private Key"), else the setting's name read aloud
  (`nameOf`: "API Key", "Sub Account ID"); the program's name and description are the label's tooltip. The steps of
  the module's `KeyHelp` name the fields by the same words, in the order the page shows them (`pageOrder`:
  `FIELD_ORDER`, required, `MAIN_OPTIONAL`) — a new exchange gets labels and order checked against its steps. After a
  change look at every state (also with the system set to dark: the page must stay light), not only at the tests: drive headless Chrome over DevTools
  (`Emulation.setEmulatedMedia`, `Page.captureScreenshot`) against `2oolkit setup <exchange> --no-open`.
- An account that is opened looks loaded (`storedPicture`): a key identifier by its ends, a long secret by its ends
  with dots between (`abcd••••••••wxyz`), a passphrase or a short secret as dots. It is a
  picture in the input's placeholder — never in its value — and the page still gets no stored secret (the
  stored values are not read back, by the rule above). A key field is
  sent only once an input or a paste was seen in it (`entered`): a value a fill-in tool put there in silence looks
  like the picture beside it and must not replace the stored key. `applySave` refuses, before anything is written, a
  key made of the picture's characters or of what the terminal prints for a masked value.
- A key that looks miscopied or mistyped is said under its field and never changed (`slipOf`): Korean letters (the
  keyboard was set to Korean), quotes around it, a `NAME=` in front, a space inside (not in a passphrase or a phrase
  of words), the same value as another field. What is sent is what was typed. A new account's name is written in the
  form it must have (lowercase, a space as `-`) when the field is left, and the page says so — or says at once that it
  still cannot be a name, or is the name of an account that is there: a new account never goes into one that exists
  (the page refuses it, and `applySave` with `create` refuses it again — the fields of a new account show none of the
  other's keys, so nothing on the screen would warn that they are replaced). A required field is marked by the style sheet (`label.req`), so its label's text stays the
  setting's name.

### Bots (`src/bot/`, `commands/bot.ts`)
- The strategies are not in this repository. They are in the bot runtime: one executable per platform that contains
  every strategy, picks one from the `TRADING_TYPE` setting, reads `setting.env` next to its own executable (and
  re-reads it at its own checkpoints), reads credentials from its environment, opens an HTTP port (`PORT`) and updates
  itself unless `AUTO_UPDATE=false`. The CLI downloads it, binds a strategy to profiles and runs it; it knows the
  catalog format, never a strategy. Committed files (tests included) use made-up strategy names.
- Download (`runtime.ts`): the release file of this platform from the release repository (`DEFAULT_RELEASE_REPO`,
  `TOOLKIT_BOT_REPO`), streamed to disk while hashed and kept only when size and SHA-256 equal what the release API
  lists; no checksum → no install; only download URLs under that repository's own releases are accepted. The digest
  comes from the same place as the file: it proves the download is the published file, not who published it.
- Catalog (`catalog.ts`): per strategy a title, what it does, a caution, the account slots (`okx`, `okx-a`/`okx-b`;
  credential key → runtime variable) and settings (type, default, `required`, `ask`, what it means, and `example` —
  a value people start from, which is not the runtime's default). A setting may also say how a page asks for it:
  its heading (`group`), `unit`, `range` (with `min`/`max` where that is all it says), `integer`, `list` (several
  values: of what, in brackets or not, how many), `requires` (read only when another setting has a value) and
  `change` (what a change does while the bot runs). Those fields only shape the page; a CLI that does not know them
  ignores them, so `type` stays within `string|number|boolean|list` for older versions. It is downloaded data: `parseCatalog` rejects anything malformed,
  any variable name that changes how a process starts, where its traffic goes or what its child programs do
  (`isReservedVariable`), any setting whose name says it holds a secret, and text with control characters. A catalog also cannot
  choose freely where a key lands: `credentialDestinationProblem` (checked at plan and at launch) lets a credential
  go only into a variable named after its own exchange, a secret only into one whose name says it is one, and never
  into the variable of another setting of the exchange (the secret key as `OKX_API_KEY`). Which keys of an account
  the program gets is in every start preview (`keys` per account) and in the page's start question.
- A catalog is optional (owner's decision, 2026-12-06: the program is installed alone and the person says which bot
  to run). Without one (`BotCatalog.absent`) a strategy is its name plus the
  accounts that were named (`strategyWithoutCatalog`), and its keys go into the variables the runtime reads for that
  exchange — `RUNTIME_ACCOUNT` in `catalog.ts`, the same for every strategy (`_A` / `_B` for two accounts of one
  exchange, one environment setting for both). The table is what bot programs up to 1.2.2 read (OKX and Lighter came
  with 1.2); later programs say it themselves (below), so it is not extended any more; an
  environment switch is listed only where the runtime reads the same setting with the same values, so that an account
  for a demo or test environment is refused rather than run on the real one. No account is ever filled in, settings are passed on as given under
  the same refusals (reserved, account variables, secret-looking names), and `bot create --settings-file` takes a
  `setting.env` without its keys (`settingsFromFile`). A new exchange in the runtime is one entry in that table.
- Where the list comes from (owner's decision, 2026-12-07: the bot describes itself, so the CLI depends on it less;
  the CLI only makes the bot easy to use): the bot program itself. It makes the list from its own
  setting samples when it is built and prints it when started with `--describe-strategies`, before it reads a setting
  file, updates itself or opens a connection. `ensureDescribed` (`bot/describe.ts`) asks the installed program —
  after an install, before a command plans with the list, when the bot page is opened — through a link in an empty
  folder of its own, with `baseEnvironment()` and `AUTO_UPDATE=false`, no key, 30 s at most (then its whole process
  tree is ended), without blocking the process that asks. What it printed is kept as printed (`described.json`, with
  the program's checksum and this CLI's version) and `catalogOf` reads it through `parseCatalog` strategy by strategy
  (`listFrom`): one this CLI refuses is offered as not runnable with the reason, the rest stay usable, and a newer CLI
  reads the same answer with its own rules. The installed version is the list's version, whatever number the
  program prints. A program that ran and ended without a list (versions before it end with "TRADING_TYPE is not set",
  or with nothing) is remembered for that file and that CLI version; one that could not be asked (no answer in time,
  a folder that could not be made) is asked again next time. Nothing about a bot version is written into the CLI: no
  list file is published or synced. A list given with `bot install --catalog <file>` (or a release file
  `2oolkit-bot-catalog.json`) is still used where there is one. Which variables take which account comes from the
  same answer; the page offers accounts of every exchange the list names. `RUNTIME_ACCOUNT` is for programs that
  cannot describe themselves and is not extended any more; an environment switch of any exchange
  (`<X>_ENV|_ENVIRONMENT|_TESTNET|_DEMO|_MAINNET`) is never a setting.
- An account set for a test environment is handed only to a bot that can be told so (`environmentNotDelivered`, at
  plan and at launch, with or without a catalog): a wallet key is valid on both networks. It is told in the form a
  program compares with (`deliveredEnvironment`): a switch as `true` / `false` (this program reads `1`, `yes`, `on`
  as true; the bot program only `true`), a named environment as the module names it; a value that cannot be read is
  refused.
- Nothing guesses an account (`plan.ts`): a slot is filled automatically only when the exchange has exactly one
  profile with keys; otherwise the plan lists it under `needs` with the choices (profile name + `maskId`), and a
  create/start with open `needs` is refused. A setting must be one the strategy lists (unless the catalog marks the
  strategy `openSettings`), never a reserved name, a credential variable or a secret.
- Keys (`launch.ts`): a definition (`bots/instances/<name>/bot.json`) holds profile names only. At each start the
  profile is resolved and its values go into the environment of that one process — not into `setting.env`, `bot.json`,
  `run.json` or anything printed. The process gets `baseEnvironment()` (a short pass-through list), not this process's
  environment.
- Logs (`log-writer.ts`: one file per day, a week kept): a bot's output goes through a pipe to a
  small program of its own (`LOG_WRITER`, this Node.js with `-e`, detached, with no key in its environment) that puts
  the time in front of each line, writes `logs/<YYYY-MM-DD>.log` by the computer's date, marks each start and the end
  of the output, removes files older than `KEEP_DAYS`, keeps at most `DAY_LIMIT_BYTES` of a day (its own start and
  end lines are written past that, and start a line of their own after a line that was cut off), opens without
  following a link, ignores the signals a broad kill sends, and never throws (a writer that is gone makes the bot's
  next line fail). It runs in the root folder of the drive, not one of ours (Windows keeps the folder a program runs
  in), and `stopBot` returns once it has written the end line (3 s at most; `logWriter` in `run.json`). `readLog` shows the
  lines since the last start only — an earlier start may have run with keys that can no longer be masked — and
  reads only plain files of the log folder. `bot list`, `bot logs` and the bot page tidy the folders of bots that do
  not run. `bot logs` goes through `showableLog`: a line is shown only when every key the bot ran with can still
  be masked in it (`run.json` keeps salted fingerprints of them, never a key); otherwise nothing is shown. Masking
  covers URL, JSON, base64 and hex forms of a value (`redact`).
- Process: started detached in `instances/<name>/work/` through a hard link of the executable (the runtime locates
  its folder by its own path), on a free port, with `AUTO_UPDATE=false`; one start at a time per bot (`start.lock`);
  no runtime older than `MIN_RUNTIME_VERSION` (earlier ones update themselves). What the runtime's own updating does
  for a bot run by hand, the CLI does at a start (`newerRelease` in `commands/bot.ts`): a newer release is downloaded
  through the same verified install and the bot starts with it — in the same call, or with `--background` (what
  `run_bot` passes) by a detached run of this CLI while the bot shows as `updating`. Not when a version was asked
  for by number (`bot install --version`, `runtimePinned`) or with `--no-update`; a release server that does not
  answer or a failed download is a note, and the installed version starts. `start` waits `DEFAULT_SETTLE_MS` and
  reports a bot that ended meanwhile as a failure with its last lines. State is `run.json` + a check that the pid
  still runs that executable in that folder (`isOurs`); a record whose log is outside the bot's `logs/` is ignored. `stop` signals the process group, then kills it; the runtime has no shutdown step, so open
  orders and positions stay — every stop says so.
- Bots run side by side: everything of one bot is under `instances/<name>/` (definition, start record, `work/`,
  `logs/`), it has its own process, port and start lock, and every command takes the bot's name. Nothing of one bot
  may be read or written through another's folder; the one thing they share is the runtime download (hard-linked into
  each `work/`). Two bots on one account are allowed and warned about.
- The runtime's HTTP port has no login, and whether it answers beyond this machine is the runtime's doing. The CLI
  looks (`reachableFromNetwork`: a connect to each of the machine's network addresses, nothing sent) and says so in
  `bot start`, `status` and `list` (`networkWarning`). It cannot close the port; that is a change to the runtime.
- A profile that a bot is bound to cannot be deleted or renamed (`assertProfileUnused`, called by `profiles`,
  `config unset` and the registration page).
- The bot page (`2oolkit bot setup`, MCP tool `open_bot_setup`; `bot/page.ts`, `bot/forms.ts`): a second page of the
  same local server as the key registration page (`setup/session.ts`, `kind: 'bots'` — same token, Host, Origin,
  peer and CSP rules; a session serves one page and answers only that page's requests). It lists the bots; creates,
  changes, copies and deletes definitions and their setting files through `planBot` — the rules of `bot create` /
  `bot set`, checked before anything is written; and shows one bot at work (below). It holds no key: an account is
  a profile name with `accountChoices`' masked identifier. A pasted `setting.env` is taken apart in the page; only
  the names of its lines go to the server (`sortSettingNames`: settings, what is left out, and the account slots the
  file was written for) — the value of a key line never leaves the text box, which is emptied at once
  (`bot-page-live.test.ts` records every request body). A change sends the bot's whole accounts and settings, so
  what is no longer listed is removed.
- The page is guided where the bot program came with a list of its strategies (most people do
  not know the settings): the strategy is chosen from the list, grouped by the exchanges it trades on; the account
  rows are that strategy's slots and nothing else, each offering the accounts of its own exchange; the settings its
  sample names are fields with what they mean (`StrategyOption` in `forms.ts` — what the page is told of a strategy
  holds no variable name of a key). A new bot starts from the `example` values; a bot that exists shows what it
  has. A setting left empty is not sent: the bot program's own default applies. Whatever the list does not show is
  still settable by name, and without a list everything is (name = value, and a pasted file). A bot's account in a
  slot the strategy does not name stays on the screen — it is refused at the save, not dropped in silence.
- A bot has a name and may have a label. The name is what commands and folders use and is made from the strategy
  (`suggestBotName`) when the page creates a bot; the label is what the person calls it (`label` in `bot.json`,
  `isBotLabel`: up to 60 characters of plain text; `--label` in `bot create|copy|set`). Nothing but showing it is
  done with a label.
- How the page asks for a value: a switch for
  on/off (one whose default is not known says so rather than "off"), buttons for up to four short choices, a list for
  more, a number field with its unit, one chip per value for a list (numbers as numbers; a symbol typed in small
  letters in capitals, one in mixed case such as `kPEPE` as typed, each once), two fields for a list of two, written
  in the form the list says (brackets or not). A setting whose `requires` is not met is not shown: a bot that exists
  keeps its value, a new bot gets none (the person never saw it), and the plan needs a required one only while it is
  read. Settings stand under their headings, all open. Text left in a list's box is a problem at the save, not lost.
  An optional account is used only when it is chosen — neither the page nor `planBot` fills one in. The page
  checks before it sends — a required value, a number, a range that is only bounds, a list's count, an account not
  chosen, a setting written twice — and marks each where it is, with the count at the save bar (which stays at the
  bottom of the screen) and the first one in view; what the server still refuses comes back with the names it is
  about (`BotInputError.fields`) and is marked the same way. A bot that runs is edited under a line that says how a
  change reaches it, with the setting's `change` note and the account note. After a save the bot's monitor opens.
- What the page reads for the person, each said in a line under the field (`.fix`) and each with a browser test
  (owner, 2026-12-09: validate and correct input by itself). Only a value the person typed in that field is corrected —
  a value from a pasted file, a bot's own value or an example is said to be wrong, never changed. A number field says
  at once what in it cannot be part of a number (`strayChars`) and takes nothing out (1e3 or 10k must not become 13 or
  10); when it is left, it writes plainly what it can read without a guess (`readNumber`: full-width digits, a
  thousands comma after a first group of 1–9, the field's own unit after it, `.5`, `5.`; never 1,5, 0,500 or 25 30)
  and sets a value past an edge the range includes to that edge (an edge that cannot be written plainly is not used).
  A box of a two-number setting takes one number; a list of a fixed count counts its empty places. A symbol typed in
  the Korean keyboard layout is read as the keys that were pressed (`fromKorean`) and put in capitals — Hangul says
  nothing reliable about case; elsewhere Hangul stays what it is (a setting name and a strategy name are capitals
  anyway). A Korean letter being put together (IME composition) is looked at when it is done, and the Enter or space
  that ends it is not a separator. A setting is named in words (`humanName`) with the name a setting file uses under
  it; the name of a row of buttons or a switch only names it (a `for` would press the first button when clicked).
- The page starts and stops a bot (owner's decision, 2026-12-07), but only where whoever opened it could start a
  bot anyway (`allowControl`): `bot setup` at a terminal, or an MCP server started with `--allow-write`. A
  read-only server's page shows bots, makes them and changes stopped ones; its routes for start and stop answer 404 and it does not change a running bot (that changes
  what it trades at its next checkpoint) — a model that drives a browser could otherwise press the button. Starts and
  stops from a page the MCP server opened are written to its audit log (`onControl`; nothing is done when the
  `execute` line cannot be written).
  What keeps a start the person's own act, each with a test: the buttons are in the page, behind its token — no
  tool has an input for it; a start is asked about inside the page with what `bot start` itself says it would do
  (`POST /api/bots/preview`: the accounts by key id, what else runs on them, what is not set, a newer bot program)
  and nothing starts before the yes; the yes is to that answer — at the start it is asked again and must be the same
  (`questionOf`: a changed key id, setting, release, or another bot now on the account is a 409), it holds five
  minutes and for one start, a newer
  bot program is fetched only when the question showed one (`--no-update` otherwise), and the bot must still be the
  one the page read (`assertUnchanged`, not while a start waits for a download); and what is done is
  `2oolkit bot start --yes --background` / `bot stop --yes` run once more (`control.ts`: fixed arguments, the name
  last after `--`, no terminal, no file input, its own process group so that Ctrl-C at `bot setup` does not cut a
  start off) — a start is written in one place only. The start is held to what was asked about by the start itself
  (hidden options `--expect-updated`, the bot's change time, and `--expect-version`, the one newer bot program the
  question showed; a background run is given both), so a change from a terminal between the question and the start
  is not started. Restart is a stop, then the
  start question. Only POST starts anything. A session that ends while a start or stop is under way lets it finish
  and answer, and its summary lists every action per bot (`BotChange.what`).
  A page the MCP server opened (security review 2026-12-08: a model that drives a browser can press the page's
  buttons, the page's own question included): a start, a stop and a change to a running bot are done only after the
  person approved them in the AI tool's dialog (`approve` → `McpServer.askPerson`, elicitation outside a tool call;
  the page says to look there), and a change to a running bot is in the audit log too. An AI tool that cannot show
  that dialog gets a page that starts nothing (`controlOff: 'no-dialog'`, and the page says why). `bot setup` at a
  terminal asks nothing more: the person there could type `--yes`.
- A start that waits for a newer bot program (`starting`) is cancelled by `bot stop` and by the page's Stop ("cancel
  start"): a file in the bot's folder (`start.cancel`) that the detached run looks for right before it would start
  the bot; a start that is not that run clears a cancel left over.
- A strategy whose exchange has no account yet: where the page can open a browser (`openKeys`: `bot setup` without
  `--no-open`, and the MCP server) its account row has a button that opens the key registration page for that
  exchange beside it — the terminal that opened the bot page is busy with it — and the bot page reads the accounts
  again when the person comes back to it, keeping what was typed; otherwise it says the command.
- The monitor of a bot (`monitorBot`): its state and the last lines it printed, masked like `bot logs`
  (`maskValues` + `readLog`), or nothing. The page asks every few seconds; the values it masks with are read from the
  secret store once per run of the bot and kept by the page session for five minutes at most (`MaskCache`, memory
  of that process only) — they are the keys that run is using, so they mask it also after the account got other
  keys; a session that had not read them then shows nothing (and asks again a minute later, not at every look). A
  request the page makes by itself does not keep the
  session open (`here=1` only after the person did something in the page) — the 10 idle minutes and the 30 minutes
  hold for a page left open on a monitor. Bots keep running whatever happens to the page, and the page says so.
- What keeps the bot page from changing a bot behind the person's back (each from a review, each with a test): an
  account row keeps the profile and the slot it was read with — the one complete account of an exchange is chosen
  only at the moment the person picks that exchange for its only row, never on a redraw, and never when a pasted
  file names an environment; a save carries the `updatedAt` the page read and is refused with 409 when the bot was
  changed elsewhere (the page then shows the bot as it is); a bot whose start waits for a download is `starting` and
  is neither changed nor deleted, here and in `bot set` / `edit` / `remove` (`startPending`).
- What may be a key is never a setting, wherever a setting comes from — also when a list names it as one
  (`listedLooksSecret` in `parseCatalog` and `planBot`: the wide rule, a token being a coin there) — (`looksSecret`, `isCredentialName`,
  `isEnvironmentVariable` in `plan.ts` / `catalog.ts`; `planBot`, `settingsFromFile` and `sortSettingNames` all use
  them): a wide list of words at a word boundary, the environment name of any exchange credential, and the names by
  which the bot program is told an account's environment — that comes from the account. In the page a value that
  runs over several lines or is a PEM block is a key whatever its name says, and only names that look like setting
  names are asked about; text that was pasted is emptied on apply, on save, on close and when the page ends.
- Without a browser the same reading and writing is done in the terminal (as smooth
  on a server as with a browser): `bot settings <name>` prints the settings as the text of a setting file, `bot edit <name>` opens that
  text in `$VISUAL` / `$EDITOR` and applies it on close (a terminal is required; the file is in the bot's own folder
  and removed afterwards; the file path is an argument of the editor, never part of the command text),
  `bot set --settings-file` takes such a text as the whole of the settings, `bot copy` makes a second bot. All of
  them go through `planBot`; none takes a key from the text. A page that has to be opened by hand is printed with
  the `ssh -L` line that reaches it (`tunnelCommand`: host and port from `SSH_CONNECTION` when they are plain, else
  placeholders).
- Tests use a stand-in runtime and release server (`bot/__tests__/fixture.ts`): real downloads through an injected
  `fetch`, real detached processes, made-up keys. After changing `launch.ts` also try the real runtime with a strategy
  that needs no account, in a scratch `TOOLKIT_HOME`. The page's start and stop are tested against a stand-in
  program (`control.test.ts`) and an in-process control (`page-server.test.ts`, `bot-page-live.test.ts`); the real
  thing — the built program starting a bot from its own page — is tried by hand the same way after a change to
  `control.ts` or the start command's answer.

### MCP (`src/mcp/`)
- Five tools wrap the whole CLI: `list_exchanges`, `find_commands`, `run_read`, `run_write` (only with `--allow-write`
  or `TOOLKIT_MCP_ALLOW_WRITE=true`) and `open_key_setup` (opens the key registration page; its only inputs are which
  exchange and account to show first, its result is that the page opened — no key ever passes through a tool).
  `open_bot_setup` does the same for the bot page (inputs: a bot name, a strategy name): what the person enters or
  does there does not come back through a tool, the tool itself starts nothing, and the page's Start and Stop work
  only when the server was started with `--allow-write`.
  A new CLI command is reachable through MCP with no MCP change; what it may do is decided by
  `classify()` in `catalog.ts` from its path: reads run; a write runs only if a *group* segment (not the command's own
  name) is one of `order|position|algo|twap|stop|conditional`; every other write is blocked. Blocked whether read or
  write, at any depth (`NEVER_SEGMENTS`): `stream`, `raw`, `raw-ws` and everything that makes, shows or uses a key or a
  login (`apikey`, `api-key(s)`, `special-key`, `auth`, `agent`, `twofa`, `session`, `login`, `logout`, `export`).
  `NEVER_COMMANDS` names single commands that sit under a trading group but act on the whole account or move funds;
  `WITHHELD_OPTIONS` are options no tool offers (`--file`, borrowing and lending switches, `--spot-margin`), and a
  value that is a request as JSON (`--orders`, `--extra`, `--params`) is refused when a field or value in it asks for
  borrowing or lending (`noBorrowing` in `argv.ts`). `config`, `profiles`,
  `setup`, `connect`, `update`, `bot` and `mcp` itself are not under an exchange and so are never reachable through these tools.
  Keep it that way: name a new trading write group with one of those segments, put a command that returns a
  credential under one of the never-segments, and never widen the list to a group that moves funds or manages keys
  (`catalog.test.ts` scans every exposed command and option for such names).
- A change is sent only after the person approved it: the server asks the client to show the previewed request in a
  dialog (`elicitation/create`, `server.ts`), which the model cannot answer. A client that cannot show one gets no
  token — unless the server was started with `--trust-client-approval`, which relies on the client's own per-call
  prompt. A declined dialog is an audit line (`declined`). Previews name the account and the environment.
- Commands run by the server cannot read files (`TOOLKIT_NO_FILE_INPUT` in the child's environment, honoured by
  `readInputFile`), and at most four run at a time (`limitConcurrency`).
- Three more tools reach `2oolkit bot` (`bot-tools.ts`): `find_bots`, `list_bots` and — with `--allow-write` —
  `run_bot` (install, create, start, stop, set, remove). Each action has one fixed argv shape built by `botArgv` from
  checked names and values (`--option=value`, the bot name last after `--`); previews, tokens and the dialog work as
  for `run_write`, and a preview with `ready: false` gets no token. Before it is done the preview is taken again and
  must equal what was shown (the bot, its accounts or the release may have changed); install uses the version the
  preview named. Install runs with `--background` so the call returns before the download ends. No bot tool has an
  input for a key, and text that comes from the catalog or a bot's log is marked as data.
- The model never supplies argv. `buildArgv` validates option names against the command, sends values as
  `--name=value`, positionals after `--`, and adds `--json` / `--yes` itself; `--yes` only for an execution whose
  one-time token matches the hash of the previewed argv (5 minutes). The `execute` audit line is written before the
  request; if it cannot be written nothing is sent.
- Commands run in a child process of the same CLI entry (`process.execPath` + `process.execArgv` + `process.argv[1]`),
  never in the server process, whose stdout is the protocol stream. Nothing in `src/mcp/` or `commands/mcp.ts` may
  write to stdout; diagnostics go to stderr.
- The protocol layer is hand-written on purpose (no runtime dependency in the process that reaches keys).
  `sdk-client.test.ts` drives the real server with the official SDK client, a devDependency used only there.
- `2oolkit connect` (`commands/connect.ts`) registers the server with the AI command-line tools on the machine (Claude
  Code, Codex) through each tool's own `mcp add`, by absolute path of this installation (its Node and its entry file),
  read-only unless `--allow-write`. It is a top-level command, so no AI tool reaches it through the server. A new tool
  is one entry in `AGENT_TOOLS`; check its real command in a throwaway config folder (`CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`) before adding it.

### Distribution (`install.sh`, `install.ps1`, `scripts/build-release.mjs`, `.github/workflows/release.yml`)
- Users install with one line that runs `install.sh` (macOS, Linux) or `install.ps1` (Windows) from this repository.
  The script uses the machine's Node.js 22+ or downloads the official one from nodejs.org into `~/.2oolkit/app`
  (checked against nodejs.org's checksums), downloads `2oolkit.cjs` from the release (checked against the release's
  `SHA256SUMS`), writes the `2oolkit` command into `~/.2oolkit/bin`, puts it on the PATH and runs `2oolkit connect`.
  No administrator rights; nothing is installed system-wide. Keep both scripts doing the same steps in the same order,
  each short enough to read before running, and wrapped in one function called on the last line.
- The program has no `--version` option of its own in the command tree (`main` in `index.ts` answers `2oolkit
  --version`): commander takes a parent's option also after a subcommand, so a subcommand that reuses a parent's flag
  never sees it. `cli-structure.test.ts` fails when any
  command reuses a flag of a command above it. A command that starts this CLI again passes each option and its value
  as one argument (`--name=value`).
- "A newer version is out" (`core/update.ts`, called by `main` only): a note on stderr after every command for as
  long as a newer release exists (owner's decision, 2026-12-07), with the line that updates this installation
  (`2oolkit update`; the npm line for the package). The command itself never talks to the network for it: it reads
  `<config dir>/cache/update.json`, and when that is older than ten minutes it starts a detached copy of this program
  (`2oolkit update --remember`, a hidden option) that asks the release list and writes the answer down. A command
  that has ended looks for that answer for at most `UPDATE_GRACE_MS` — a resolver or server that does not answer
  cannot hold it (an in-process request could: a name lookup under way cannot be cancelled). Only for a person at the
  terminal — never from a script, a pipe, an AI tool's child process, CI, a test or a run from source, and not with
  `TOOLKIT_NO_UPDATE_CHECK`; where the file cannot be written nothing is asked; the request carries nothing of the
  machine; only a plain `x.y.z` is believed, printed or kept. The note downloads and runs nothing.
- `2oolkit update` (`commands/update.ts`) replaces the program file of an installation the install scripts set up
  (`<folder>/app/2oolkit.cjs`; for the npm package or a run from source it only says how). Same trust as the install
  line and no more: the file comes from this repository's own releases (`fetchRelease`, `downloadVerified` of
  `bot/runtime.ts`), is kept only when size and SHA-256 equal the release's `SHA256SUMS` — and the digest of the
  release list, when it reports one — is started once with this Node.js and must answer with the release's version,
  and only then replaces the old file with one rename. The download goes to a file of a random name that this run
  created itself (`wx`) in the same folder; nothing of a release list answer is printed but plain characters. It
  never installs a release that is not newer. A top-level command: no AI tool reaches it. `update.test.ts` has a
  case for every refusal; each leaves the old file in place, and a refused download is never started.
- A release is made by pushing a version tag: the workflow builds on GitHub and publishes `2oolkit.cjs` (the whole CLI
  in one file, licenses of what is compiled in at its end), `2oolkit-cli.tgz` (the npm package) and `SHA256SUMS`. The
  tag must equal the version in `package.json`. Nobody uploads a release file by hand.
- The install scripts run for real on Linux, macOS and Windows in `test.yml` (machine's Node, own Node, a tampered
  download, Windows PowerShell 5.1 and PowerShell 7). There is no Claude Desktop extension (owner's decision,
  2026-12-06).

### Testing
- `src/__tests__/setup-env.ts` runs before every test file: empty temp `TOOLKIT_HOME`, credential env vars and
  `TOOLKIT_PROFILE` removed, the secret store set to the plain file of that temp folder
  (`setDefaultBackendForTests` — the shipped program takes no such hint from the environment) — tests can never
  resolve the developer's stored keys. A test that starts processes stops them, also when it fails. A new env prefix goes into its
  `CREDENTIAL_ENV` (checked by `cli-structure.test.ts`).
- Signing: unit tests with fixed vectors — official doc examples when published, otherwise outputs cross-checked
  against an independent implementation (official SDK, a second library, openssl).
- Request building and CLI flag → payload mapping: unit tests (export the pure builder functions, see upbit).
- Live: public endpoints only, behind `LIVE=1`. **Never send authenticated requests with real credentials.**
  Exception: signature-acceptance probes with keys generated on the spot (never a user's key), preferably on
  testnet, against accounts that cannot hold funds, at most ~10 per exchange — record each in COVERAGE.md.
- Keys in tests are only published vectors (exchange docs, RFC 8032, SDK test keys) or generated from fixed seeds,
  each with a comment naming its source. Never paste a real key, address or account id, even a funded testnet one.
- Publish guard (`scripts/publish-guard.mjs`): runs before every commit and merge (`.githooks/pre-commit`,
  `pre-merge-commit`), before every push (`.githooks/pre-push`) and in the test suite (`publish-guard.test.ts`). It
  refuses credential file names (`*.env`, `.envrc`, key files, `.npmrc`, anything under `private/`), service tokens,
  home-directory paths, email addresses that are not examples, and every key-shaped value (long hex, base58, base64,
  UUID, a short value assigned to something named like a key, twelve or more plain words in a row) whose fingerprint
  is not in `scripts/publish-guard.baseline.json`. It checks what will be published: staged content and the staged
  baseline before a commit, the commits themselves — their content and their messages, and an annotated tag's
  message — before a push (the last gate — it also sees a cherry-pick, a
  rebase, a commit from another machine). For a new vector or public constant: write its source next to it, run
  `node scripts/publish-guard.mjs --accept` (it lists what it accepts), commit the baseline with it. Never accept a
  value whose source you cannot name, and never bypass the hook (`--no-verify`).
- Hooks are installed once per clone with `node scripts/install-hooks.mjs`: it copies the hooks and the guard into
  the git folder (`<git dir>/2oolkit-hooks/`, shared by every worktree) and points `core.hooksPath` there. Git must
  not run hooks out of the work tree — a checked-out branch could bring its own. Run the installer again after a
  change to `.githooks/` or the guard that you have read.
- The same hooks decide who a commit is authored as: a commit is made, and pushed, only when its author, committer,
  co-author and tagger addresses are GitHub no-reply addresses (`git config publishguard.allowedemail <regex>` widens
  it for one clone; the no-reply address of the assistant that co-writes here is allowed as a co-author). An address
  in a pushed commit stays public.
- Node.js versions (owner's decision, 2026-12-06): only lines that still get security fixes. `engines` names the oldest
  one (22 today), the test matrix runs every supported line (22, 24, 26), the installers download the current LTS
  line for 2oolkit's own use (`NODE_LINE`). When a line reaches its end of life (nodejs.org release schedule) it
  leaves `engines`, the matrix and the build target together — no workaround is written for an unsupported line.
- Platforms: `.github/workflows/test.yml` runs typecheck, build, the offline suite and the install scripts on Linux,
  macOS and Windows for every push. A test that depends on unix file modes or signals says so with a
  `process.platform` condition; nothing else may skip a platform. The bot tests' stand-in runtime is a script on unix
  and a small compiled executable on Windows (`bot/__tests__/fixture.ts`). `.gitattributes` keeps every checkout on LF.
- Dry-run sweep (`src/__tests__/dry-run-sweep.test.ts`): runs every write command without `--yes` with all network
  intercepted. Offline it must report zero state-changing requests; with `LIVE=1` every write command must also
  reach its preview. It also fails if any command prints a secret credential value (throwaway secrets must stay
  unique and ≥ 8 chars so they can be detected). Per-exchange argv / canned private reads / skips go in
  `src/exchanges/<id>/__tests__/dry-run.fixture.ts` (`DryRunFixture`, see `src/__tests__/dry-run-types.ts`).
  `SWEEP_ONLY=<id>` limits it to one exchange.

### COVERAGE.md sections (every exchange)
1. Endpoint tables: documented endpoint/channel → client method → CLI command → how verified.
2. `## Not in the official docs`: every behaviour the docs do not back (production observation, live probe
   finding, builder/referral defaults) with its source and why it is kept.
3. `## Exchange-specific semantics`: symbol format, quantity units, market-order semantics, precision/tick rules,
   timestamps/nonces, rate limits, environments — what a caller must know that differs between exchanges.
4. `## Excluded`: each item tagged *not in the API*, *out of scope (reachable via raw)* or *not verifiable*.
5. `## Verification`: unit/live test counts, dry-run sweep result, signature probes.

## Decisions
- No license, sign-up or referral checks of any kind.
- Keys stay on the user's machine: the operating system's secret store where there is one (macOS Keychain, Windows
  data protection), otherwise the 0600 config file. No
  hosted service ever holds a user's keys, and nothing in the CLI prints a stored secret.
- AI access is local stdio MCP only (`2oolkit mcp`, or `ssh host '~/.2oolkit/bin/2oolkit mcp'` for a server — by
  full path: a command run through ssh does not read the shell profile that puts `2oolkit` on the PATH): read-only by default,
  orders/positions behind preview + token + the person's own approval in a dialog the model cannot answer, no funds
  operations, no key value in or out of a tool, no file of the machine read on the model's request, no HTTP endpoint
  for the model. The only HTTP listener in the product is the local page server (127.0.0.1, token, minutes) with its
  two pages: key registration and bots. A bot is started by the person — `--yes` in a terminal, the approval dialog
  of `run_bot`, or the Start button of the bot page after its own question — never by a model alone.
- Bots are run, not contained: the CLI downloads the bot runtime (verified against its release), gives it the keys
  of the profiles the user chose, and starts and stops it. What the runtime then does — its trading, its own HTTP
  port, its files — is that program's. Strategies that drive a browser session are not offered.
- No puppeteer / browser automation.
- Only Hyperliquid has a builder code and a referral code of 2oolkit's: they are defaults, each exposed as a
  non-secret setting that turns it off; the builder fee is 1 bp, and the approval the CLI asks for is that fee, not
  more. No other exchange gets a code, a tag or a fee from 2oolkit (owner's decision, 2026-12-15): where an exchange
  has a builder or broker program, an order carries a code only when the account names its own (a setting without a
  default, or an option on the order), and nothing is approved on a built-in rate. A code is read through `namedCode`
  (`core/codes.ts`), applied where each exchange's payload gets the field, so that `none` and the other words an
  account wrote to switch an old default off never go out as a code, whoever passed them; each module has a test that
  an order leaves without a code or a tag. A fee-rate setting is checked when it is about to be used, never when
  settings are read: a setting that cannot be read must not stand in the way of a cancel. Everything the Hyperliquid
  defaults attach, what it costs and how to turn it off is stated in the README section "Builder codes and fees" and
  in what the install scripts print; `fee-disclosure.test.ts` fails when a default is not named there, and when a
  setting of any other exchange has one or its source defines a constant named like one. Change a default, the README
  section and that test together. The section sits at the end of the README (owner's decision, 2026-12-07); the
  install scripts link to its heading, so the heading keeps its name.
- Binance is built from the current official docs.
- ethers is a devDependency bundled into `dist` (`tsup.config.ts` `noExternal`), so consumers never install it or its
  pinned `ws`; published types use the local EIP-712 types in `core/types.ts`. Bundled licenses: `THIRD_PARTY_NOTICES.md`
  (regenerate when ethers is upgraded). `npm audit` must stay at 0.

## Private notes
Maintainer-only notes live in `CLAUDE.local.md` and `private/` (both gitignored); committed files describe behaviour
only.
- Never read credential files (`.env`, `*.env`, key JSON files, `~/.2oolkit`).
