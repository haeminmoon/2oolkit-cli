# 2oolkit-cli

One npm package (`@2oolkit/cli`), a trading toolkit: the `2oolkit` command for exchange and brokerage accounts (one
module per exchange) and a library that trading bots import directly.

- TypeScript 5.9, CommonJS output (consuming bots are CJS), Node ≥ 20, tsup build, vitest tests, commander 14.
- `npm run typecheck` · `npm test` (offline) · `npm run test:live` (public endpoints, `LIVE=1`) · `npm run build`
- `npx tsx src/index.ts <exchange> …` runs the full CLI; `npx tsx src/dev.ts <exchange> …` loads one exchange only.

## Layout

```
src/
├── index.ts               CLI entry: `exchanges`, `config`, `profiles`, then one command group per exchange (each with `-P/--profile`)
├── lib.ts                 library exports: core, a namespace per exchange (`okx.*`), main clients by name, `loadCredentials`
├── credentials.ts         `loadCredentials(exchange, profile?)` for bots (the only library entry that reads stored keys)
├── dev.ts                 single-exchange dev entry
├── commands/config.ts     `2oolkit config set|unset|list|path` (`--profile`), `2oolkit exchanges`
├── commands/profiles.ts   `2oolkit profiles list|import <.env>|secure|rename|remove`
├── core/
│   ├── http.ts            request()/requestRaw() over fetch, buildQuery(), compact(); HttpError keeps status, body, headers;
│   │                      `responseType: 'text'` returns the raw body (integers > 2^53, custom parsers)
│   ├── errors.ts          ActionableError (user-fixable, with hint), ExchangeError(exchange, code, msg, data, status), handleError()
│   ├── config.ts          ~/.2oolkit/config.json (0600), profiles (`<exchange>:<name>` sections), env overrides for the default
│   │                      profile; resolveCredentials()/requireCredentials(); getConfigDir(); maskSecret()/maskId()
│   ├── secrets.ts         secret store: macOS login Keychain via `/usr/bin/security` (value on stdin), else the config file
│   ├── cli.ts             readCommand/writeCommand/action/confirmWrite (+ `redact` for secrets in previews, profile line) + parsers
│   ├── output.ts          table / --json output
│   ├── jwt.ts             HS256/384/512 JWT, sha512Hex, uuid
│   └── types.ts           ExchangeModule, CredentialSpec, MarketKind
└── exchanges/
    ├── registry.ts        static list of all 16 modules
    └── <id>/              one folder per exchange (contract below). `upbit/` is the model module.
```

## Exchange module contract

Each `src/exchanges/<id>/` is self-contained. Suggested files (split further when large, e.g. `commands/order.ts`):

| file | role |
|---|---|
| `index.ts` | exports `exchange: ExchangeModule` plus the client class(es) and public types |
| `client.ts` | API client. **No commander, no console, no process.env** — bots import it as a library |
| `credentials.ts` | `CredentialSpec[]` (env vars named `<EXCHANGE>_<KEY>`) |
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
- WebSocket clients never throw from a socket callback: emit `'error'` only when `listenerCount('error') > 0`, and drop
  frames that arrive after `close()` (a bot without an error listener must keep running). `src/__tests__/ws-robustness.test.ts`.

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

### Credentials and profiles
- A profile is a self-contained credential set of one exchange. `default` resolves env var → stored → spec default; a
  named profile (`--profile`, `TOOLKIT_PROFILE=okx:corp,lighter:bot1`) ignores env vars, and an unknown one is an error,
  never a fall-back to another account. Always resolve through `resolveCredentials` / `requireCredentials` (they apply
  the active profile); a command must not read a credential from `process.env` itself.
- Sensitive settings = every `secret: true` spec plus key identifiers (`isSensitiveSpec`). On macOS they live in the
  login Keychain (`@keychain` marker in the file) and are fetched lazily, the first time the property is read — so
  don't spread or serialise a credentials object in a path that does not sign. Status output (`credentialSource`,
  `profiles list`, `exchanges`) checks existence only.
- Flag every secret `secret: true` in `credentials.ts` (a test checks key names that look secret). Show a secret with
  `maskSecret` (nothing of it) and a key id with `maskId`; hints say `2oolkit config set <ex> <key>` with no value
  placeholder (the value is typed hidden or piped, never an argument).
- Keychain facts the store depends on are in `core/secrets.ts` and reproduced by `core/__tests__/fake-keychain.ts`
  (live probe 2026-12-05): `security -w` returns non-printable values as unmarked hex, and `security -i` executes only
  the first 4095 characters of a line. Change the storage format only together with that fake and
  `LIVE_KEYCHAIN=1 npx vitest run src/core/__tests__/keychain-live.test.ts` (real keychain, throwaway service, made-up values).

### Testing
- `src/__tests__/setup-env.ts` runs before every test file: empty temp `TOOLKIT_HOME`, credential env vars and
  `TOOLKIT_PROFILE` removed — tests can never resolve the developer's stored keys. A new env prefix goes into its
  `CREDENTIAL_ENV` (checked by `cli-structure.test.ts`).
- Signing: unit tests with fixed vectors — official doc examples when published, otherwise outputs cross-checked
  against an independent implementation (official SDK, a second library, openssl).
- Request building and CLI flag → payload mapping: unit tests (export the pure builder functions, see upbit).
- Live: public endpoints only, behind `LIVE=1`. **Never send authenticated requests with real credentials.**
  Exception: signature-acceptance probes with keys generated on the spot (never a user's key), preferably on
  testnet, against accounts that cannot hold funds, at most ~10 per exchange — record each in COVERAGE.md.
- Keys in tests are only published vectors (exchange docs, RFC 8032, SDK test keys) or generated from fixed seeds,
  each with a comment naming its source. Never paste a real key, address or account id, even a funded testnet one.
- Dry-run sweep (`src/__tests__/dry-run-sweep.test.ts`): runs every write command without `--yes` with all network
  intercepted. Offline it must report zero state-changing requests; with `LIVE=1` every write command must also
  reach its preview. It also fails if any command prints a secret credential value (throwaway secrets must stay
  unique and ≥ 8 chars so they can be detected). Per-exchange argv / canned private reads / skips go in
  `src/exchanges/<id>/__tests__/dry-run.fixture.ts` (`DryRunFixture`, see `src/__tests__/dry-run-types.ts`).
  `SWEEP_ONLY=<id>` limits it to one exchange.

### COVERAGE.md sections (every exchange)
1. Endpoint tables: documented endpoint/channel → client method → CLI command → how verified.
2. `## Not in the official docs`: every behaviour the docs do not back (production workaround, live probe
   finding, builder/referral defaults) with its source and why it is kept.
3. `## Exchange-specific semantics`: symbol format, quantity units, market-order semantics, precision/tick rules,
   timestamps/nonces, rate limits, environments — what a caller must know that differs between exchanges.
4. `## Excluded`: each item tagged *not in the API*, *out of scope (reachable via raw)* or *not verifiable*.
5. `## Verification`: unit/live test counts, dry-run sweep result, signature probes.

## Decisions
- No license or registration gates: the CLI never checks a 2oolkit license or referral registration.
- Keys stay on the user's machine: OS keychain where there is one (macOS today), otherwise the 0600 config file. No
  hosted service ever holds a user's keys, and nothing in the CLI prints a stored secret.
- No puppeteer / browser automation.
- Builder/referral fee codes have defaults and are exposed as a non-secret setting.
- Binance is built from the current official docs.
- ethers is a devDependency bundled into `dist` (`tsup.config.ts` `noExternal`), so consumers never install it or its
  pinned `ws`; published types use the local EIP-712 types in `core/types.ts`. Bundled licenses: `THIRD_PARTY_NOTICES.md`
  (regenerate when ethers is upgraded). `npm audit` must stay at 0.

## Private notes
Maintainer-only notes live in `CLAUDE.local.md` and `private/` (both gitignored). Committed files describe behaviour
only; provenance and migration notes stay private.
- Never read credential files (`.env`, `*.env`, key JSON files, `~/.2oolkit`, `~/.<id>-cli`).
