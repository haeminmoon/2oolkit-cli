# @2oolkit/cli

A trading toolkit: one CLI and one library for your exchange and brokerage accounts.

Supported:
Hyperliquid, Lighter, GRVT, Pacifica, Backpack, Flipster, QFEX, Arcus, Variational, OKX, Bybit, Binance,
Upbit, Bithumb, Kiwoom Securities (키움증권), Toss Securities (토스증권).

```bash
npm i -g @2oolkit/cli
2oolkit exchanges                         # supported exchanges + credential status
2oolkit okx market ticker BTC-USDT-SWAP
2oolkit upbit market candles KRW-BTC -i 240m --count 5
2oolkit bybit order create --help
```

## Credentials & profiles

Keys never leave this machine. On macOS, secrets and API-key ids are stored in the login Keychain and
`~/.2oolkit/config.json` (0600) keeps only non-secret settings plus a `@keychain` marker; on Linux and Windows
everything is in that file. Market data never needs credentials (except exchanges whose API requires a key for
everything, e.g. Flipster, Kiwoom, Toss).

```bash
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
2oolkit profiles remove okx:sub --yes            # deletes its keychain items too
```

- The `default` profile resolves each setting as environment variable (e.g. `OKX_API_KEY`) → stored value → default.
  A named profile ignores environment variables, so keys exported in a shell cannot leak into another account, and
  a profile that does not exist is an error — never a silent fall-back to the default account.
- When an exchange has more than one profile, every write preview shows the profile it would use.
- A secret is read from the keychain only when a command actually uses it; public market data never does.
  `config` and `profiles` never print any part of a stored secret (key ids show their first and last four characters).
- `2oolkit profiles secure --yes` moves keys that an older config file holds in plain text into the keychain.
- `TOOLKIT_HOME` changes the directory; `TOOLKIT_SECRET_STORE=file|keychain` overrides where secrets go.

What the keychain buys: no plaintext keys on disk (backups, synced folders, an accidentally committed file) and no
access while the keychain is locked. What it does not: a program already running as your user can ask the keychain
the same way this CLI does. Give API keys the narrowest permissions the exchange offers (no withdrawal, IP allowlist).

## Safety

Every state-changing command (orders, cancels, leverage, transfers, withdrawals, key management) is a **dry run**
that prints the exact request unless `--yes` is given. Add `--json` to any command for machine-readable output.

## Library

```ts
import { OkxClient, BybitClient, lighter } from '@2oolkit/cli';

const okx = new OkxClient({ apiKey, secretKey, passphrase });
const ticker = await okx.getTicker({ instId: 'BTC-USDT-SWAP' });
```

Clients never read files or environment variables themselves. To use a profile stored by the CLI:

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
