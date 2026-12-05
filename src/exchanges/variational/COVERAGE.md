# Variational — coverage

Audited 2026-12-05 against the official docs, read as Markdown from https://docs.variational.io/llms.txt:
API Documentation (overview, usage, authentication, examples + Python/TypeScript/Go/Rust), API Specification
(authentication, data formats, pagination, errors and retries, compatibility, API information, instruments, ticker,
account, orders, fills, models), Legacy API, Trade and Transfer History, and the Omni trading pages (order types,
TP/SL, slippage, leverage, risk/rate limits). The API Specification pages embed the OpenAPI 3.1 document
"Variational Omni API" v1.0.0. Merging every embedded block gives **16 operations**. Three need the `trade` scope
(`POST /v1/orders`, `DELETE /v1/orders`, `DELETE /v1/orders/batch`); the other 13 need `read`. The Legacy API adds
**2 public GETs**. The docs have no changelog page. The live `GET /v1/openapi.json` cannot be fetched without a
registered key.

Inventory: **18 documented operations**. All 18 were already implemented and all 18 still are. The audit changed
correctness and validation; it added no endpoints. 22 CLI commands (3 writes + `raw`).

| Surface | Auth | Status |
|---|---|---|
| **Omni API** `/v1`: `https://api.omni.variational.io` (mainnet), `https://api.omni.testnet.variational.io` (testnet) | Ed25519-signed request on **every** route, market data included. Keys are created in the Omni web app with scope `read` or `read`+`trade`, and are bound to one deployment | Early access. Testnet is open. Mainnet answers `403 ip_not_allowed` ("not on the beta allowlist"), probed 2026-12-04/05 |
| **Legacy public read API** `https://omni-client-api.prod.ap-northeast-1.variational.io` | none | Live. Slated for deprecation in favour of the Omni API. Limit: 10 req / 10 s per IP and 1000/min globally |
| WebSocket | n/a | Not offered yet. The docs say "a websocket API will be released after early access" |

## Endpoint → client → CLI

Every command is under `2oolkit variational`. `--env mainnet|testnet` picks the host and the signed environment
name. It can also come from config `env` or `VARIATIONAL_ENV`; the default is `mainnet`, and the flag works before
or after the subcommand.
Verification legend: **unit** = offline test of the exact URL, method, query, body and signature, with the signature
re-derived from the bytes on the wire and checked with tweetnacl. **cli** = the commander-level test in
`__tests__/cli.test.ts`. **route** = an unsigned live request answered `401 missing_credentials`, which shows the
route is deployed on testnet (unknown routes answer `404 not_found`). **live** = a live call returning data.

### Omni API (spec operationId → method)

| Endpoint (operationId, scope) | Client method | CLI | Verified |
|---|---|---|---|
| `GET /v1/openapi.json` (get_openapi_document, read) | `getOpenApiDocument()` | `api openapi` | unit, cli, route (live test) |
| `GET /v1/status` (get_status, read) | `getStatus()` | `api status` | unit, cli, route (live test) |
| `GET /v1/instruments` (list_instruments, read) | `listInstruments()` | `market instruments` | unit, cli, route (live test) |
| `GET /v1/instruments/{symbol}` (get_instrument, read) | `getInstrument(symbol)` | `market instrument <symbol>` | unit, cli, route (live test) |
| `GET /v1/tickers` (list_tickers, read) | `listTickers()` | `market tickers` | unit, cli, route (live test) |
| `GET /v1/tickers/{symbol}` (get_ticker, read) | `getTicker(symbol)` | `market ticker <symbol>` | unit, cli, route (live test) |
| `GET /v1/account` (get_account, read) | `getAccount()` | `account summary` (alias `balance`) | unit, cli, route (live test) |
| `GET /v1/positions` (list_positions, read) | `listPositions()` | `position list` | unit, cli, route (live test) |
| `GET /v1/positions/{symbol}` (get_position, read) | `getPosition(symbol)` | `position get <symbol>` | unit, cli, route (live test) |
| `GET /v1/orders` `symbol` \| `client_order_id` (list_orders, read) | `listOrders({symbol, clientOrderId})` (combining them is refused locally) | `order list [-s] [--client-id]` | unit, cli, route (live test) |
| `GET /v1/orders/{order_id}` (get_order, read) | `getOrder(orderId)` | `order get <uuid>` (validated as a UUID) | unit, cli, route (live test) |
| `GET /v1/orders/history` `symbol,start,end,limit,cursor` (list_order_history, read) | `listOrderHistory(params)` | `order history [-s] [--start] [--end] [--limit 1-500] [--cursor]` | unit, cli, route (live test) |
| `GET /v1/fills` `symbol,start,end,limit,cursor` (list_fills, read) | `listFills(params)` | `order fills` (same flags) | unit, cli, route (live test) |
| `POST /v1/orders` (place_order, **trade**). Body is `PlaceMarketOrder` \| `PlaceLimitOrder` \| `PlaceTakeProfitOrder` \| `PlaceStopLossOrder`, with attached `take_profit` / `stop_loss` (`ChildOrderBody`) | `placeOrder(params \| nativeBody)`, `buildPlaceOrderBody()` | `order create` (**write**) | unit (builder, body bytes, signature), cli (flags → body, dry run, `--yes`), sweep, route (manual probe) |
| `DELETE /v1/orders` `order_id` \| `client_order_id` (cancel_order, **trade**) | `cancelOrder({orderId \| clientOrderId})` | `order cancel --order-id <uuid> \| --client-id <id>` (**write**) | unit, cli, sweep, route (manual probe) |
| `DELETE /v1/orders/batch` `all=true` \| `symbol` (cancel_orders, **trade**) | `cancelAllOrders({all \| symbol})` | `order cancel-all --all \| -s` (**write**) | unit, cli, sweep, route (manual probe) |

### Legacy public read API

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `GET /metadata/v2/stats` | `getStats()` | `market stats [--full]`, `market listings [--contract-type] [--sort] [--limit]`, `market listing <ticker>`, `market funding [ticker]`, `market quotes <ticker>`: views over one payload (helpers in `stats.ts`) | live test + CLI smoke; unit tests on the doc's sample |
| `GET /metadata/stats` (legacy v1, "not recommended") | `getStatsV1()` | `market stats --v1` | live test |

### Escape hatch and transport

| Feature | Client | CLI | Verified |
|---|---|---|---|
| Any route | `request(method, path, {query, body, signed})`, `publicGet(path, query)` | `raw <METHOD> <path> [--params] [--private]`. `/metadata/*` goes unsigned to the stats host. Non-GET is a `withWrite` dry run unless `--yes` | cli (dry run, signed POST bytes, routing), sweep |
| Signing (`signing.ts`): the 7-line canonical string, Ed25519 (no pre-hash), `0x`-hex headers `x-variational-key` / `x-request-timestamp-ms` / `x-variational-signature`, SHA-256 of the exact body bytes (empty string when there is no body) | `prepare()` builds the URL, body and headers | n/a | unit: both official vectors (`test` → `0x9f0f…`, `testnet` → `0x220c…`), plus the worked example **through `prepare()`** with the query built from an object |
| Request target = the WHATWG serialisation fetch sends (`requestTarget()`) | `prepare()` | `raw` preview shows the normalised path | unit (spaces, `'`, dot segments, `#`, empty `?`, leading `//`) |
| Clock skew: on `timestamp_out_of_window`, take `server_time_ms`, store the offset and re-sign **once** | `timeOffsetMs`, `autoClockSync` | n/a | unit + live probe P4/P5 |
| Errors: `ErrorBody` becomes `ExchangeError(code = error_code, data = body, status = HTTP status)`. The stats host's 429 `{retry_after_seconds}` becomes `rate_limited`. `retry_after_ms` / `retry_after_seconds` also set `retryAfter` (whole seconds, rounded up) so the CLI prints "Rate limited — retry after Ns" | `toExchangeError()` | hints for auth, scope, account, `outcome_unknown`, `duplicate_client_order_id`, `replayed_request`, `ip_not_allowed` | unit |
| Rate-limit budget `X-RateLimit-Limit/Remaining/Reset`, taken from every response, refusals included | `client.rateLimit` | n/a | unit + live test |

## Not in the official docs

| Behaviour | Source | Why it is kept |
|---|---|---|
| Error code `ip_not_allowed` (`403`, "This address is not on the beta allowlist.", no `request_id`) on mainnet | live probe 2026-12-04 and again 2026-12-05 (P6) | Mapped like any `ErrorBody`, typed in `ErrorCode`, and the CLI explains the allowlist and suggests `--env testnet` |
| Routing comes before authentication: unknown routes answer `404 {"error_code":"not_found","error_message":"No such endpoint."}` with no `request_id`. Unsupported methods (`PUT /v1/orders`, `PATCH /v1/status`) also answer **404 `not_found`**, though the docs say `405 method_not_allowed` | live probe 2026-12-05 | Lets the live test show that every documented GET route is deployed. Nothing in the code depends on 404 versus 405 |
| No undocumented `/v1` routes among `/v1/leverage`, `/v1/positions/{s}/leverage`, `/v1/funding`, `/v1/transfers`, `/v1/trades`, `/v1/orderbook/{s}`, `/v1/quotes`, `/v1/candles`, `/v1/fees`, `/v1/api-keys`: all `404 not_found` | live probe 2026-12-05 (unsigned) | Supports "nothing missing": the deployment's surface matches the spec as far as probed |
| `X-RateLimit-*` headers also come on unauthenticated refusals (`limit 60`) | live probe 2026-12-05 | `rateLimit` is now updated from error responses too |
| A 64-byte `seed‖publicKey` secret (NaCl format) is accepted and reduced to the seed. A configured `apiKey` is checked against the derived key | convenience | Catches a pasted key pair or a mismatched key before the server answers `unknown_key` |
| CLI: `--trigger-by` is **required** for limit orders. TP/SL (standalone and attached) default to `mark` | TP/SL page: trigger price is "mark price (default)". The order-types page: web-app limit orders fill "once OLP's quoted price crosses the set limit price" | The API requires `trigger_by`. For a limit order the choice changes behaviour (a mark-triggered limit whose quote is on the wrong side of the limit can be rejected with `price_check_failed`), so the CLI does not guess |
| CLI: attached TP/SL inherit the parent's `--max-slippage` unless `--tp-max-slippage` / `--sl-max-slippage` are given | TP/SL page: "all of the bundled orders will have the same slippage limit applied" | Matches the web app |
| CLI: generates a UUID `client_order_id` when `--client-id` is absent | Usage page: "We recommend all interactions include a `client_order_id`" | The order can always be looked up and a placement retried without a duplicate |
| `market listings/funding/quotes/listing`: client-side views (sort, filter, flatten) over `/metadata/v2/stats` | derived | Decimals are passed through untouched; only Unix-second funding times are rendered as ISO |

## Exchange-specific semantics

- **Symbols**: `BTC-PERP` for perpetuals and `XAU-SWAP` for swaps, case-insensitive on every route. Legacy v1 stats use
  unsuffixed tickers (`BTC`, `XAUS`). `Instrument.underlying` is the asset (`XAU`), not the swap product code.
- **Sizes** are in underlying-asset units and must be positive multiples of `size_step` (which "may change with the
  mark price"; null when no price is available). `contract_multiplier` is informational, so don't apply it again.
  Notional = `abs(size) * price`. `min_notional` applies.
- **Decimals**: request decimals are JSON strings matching `^[0-9]{1,16}(\.[0-9]{1,12})?$` (no sign, no exponent).
  Responses may carry more places. Prices must satisfy `price_precision`, otherwise `invalid_price_increment`;
  `priceMeetsPrecision()` implements the doc's table.
- **Order types**: `market` (RFQ against the OLP quote; filled in full or rejected; `max_slippage` required and
  non-null), `limit` (all-or-nothing, no partial fills), `take_profit` / `stop_loss` (always reduce-only, so
  `reduce_only` is refused; `size` may be `"position"`, with at most one such TP and one SL per market). Market and
  limit orders take attached `take_profit` / `stop_loss`, all accepted or none. Child `size` is `parent` (default) or
  `position`. `max_slippage` is a fraction of the mark price in (0, 1], or `null` (no cap) except on market orders.
  Execution is still blocked beyond 20% deviation. Limit and trigger orders expire after 120 days. `stop_limit`
  orders appear in reads but can be placed only in the web app.
- **`trigger_by`**: `mark` compares the limit/trigger price with the mark price; `quote` compares it with the price
  the order would fill at.
- **Lifecycle**: `202 {placed:[parent, tp, sl]}` means accepted, not filled. Statuses are `queued` (executing, cannot be
  cancelled), `open`, `untriggered`, `filled`, `rejected` (with `RejectReason`), and `canceled` (with
  `CancelReason`). Execution failures never produce an HTTP error. Cancelling an already-cancelled order succeeds.
  Attached orders follow their parent (`parent_canceled`). `cancel-all` skips orders that are already executing; they
  may still fill while their TP/SL are cancelled.
- **Retries**: `outcome_unknown` (504) means the write may have happened, so check `GET /v1/orders/{id}` or
  `?client_order_id=` first. `request_timeout` changed nothing. Placement retries reuse the same `client_order_id`;
  `duplicate_client_order_id` returns the existing order in `error.order`. Trade routes refuse a reused signature
  (`replayed_request`); every retry is re-signed with a fresh timestamp.
- **Auth**: one Ed25519 key per deployment. The environment name (`mainnet` / `testnet`) is part of the signed string.
  The timestamp must be at most 5000 ms behind and at most 1000 ms ahead of the server. Checks run in this order:
  missing → malformed → timestamp → unknown key → signature → revoked/expired → scope. New keys can answer
  `unknown_key` for a few seconds. `Content-Type: application/json` is required with a body and is not signed.
- **Timestamps**: the Omni API uses epoch **milliseconds** everywhere. Legacy stats use Unix **seconds** for
  `funding.next_timestamp` and ISO 8601 for `quotes.updated_at`.
- **Pagination**: only `/v1/fills` and `/v1/orders/history` paginate, newest first. `next` = older, `prev` = newer.
  Keep the same filters with `cursor`. `limit` is 1–500 (default 100). Other lists return everything. To follow new
  fills, poll with `start` 10 s before the newest `created_at` and dedupe on `trade_id`. The CLI prints cursors to
  stderr in table mode and returns the whole page with `--json`.
- **Rate limits**: 60 weight per sliding minute per user, most routes 1–5 weight. `429 rate_limited` carries
  `retry_after_ms` and a `Retry-After` header (seconds). The web app's 429 strike system can ban order placement
  from 15 s up to 24 h. Legacy stats: 10 req / 10 s per IP.
- **Margin**: `Position.margin_mode` (`cross` / `isolated`, swaps are isolated) and `leverage` are read-only. The
  account summary splits `cross` and per-market `isolated` balances. Omni charges no trading fee (spec `Fill`).
- **Funding** (legacy stats): perpetuals pay per interval (`interval_rate`, positive = longs pay). Swaps pay once per
  trading day with separate long/short rates (annualized / 360), about 3× over weekends.

## Excluded

| Item | Tag | Notes |
|---|---|---|
| `stream` (WebSocket) | *not in the API* | Ships "after early access" per the overview page |
| Set leverage, margin mode, isolated collateral | *not in the API* | Read-only in `Position`. The web app uses `/api/settlement_pools/{leverage,set_leverage}` (production observation). That host is behind a Cloudflare managed challenge (`403`, `cf-mitigated: challenge`, re-checked 2026-12-05) and needs a wallet-signature browser session, so it is browser-only and excluded |
| Arbitrary-size indicative quote, quote-then-execute, portfolio, referrals, supported assets, funding history (`/api/quotes/indicative`, `/api/orders/new/market`, `/api/portfolio`, `/api/positions`, `/api/referrals/summary`, `/api/metadata/supported_assets`, `/api/funding/v2`) | *not in the API* | The same private web-app API (source: production observation). Official equivalents are implemented: `POST /v1/orders`, `/v1/account`, `/v1/positions`, and stats `quotes` / `funding` |
| Stop-limit placement | *not in the API* | "Can be placed only through the web app". They are listed by order reads (`OrderType` includes `stop_limit`) |
| Scale orders | *not in the API* | A web-app composite of up to 10 all-or-nothing limits. Use several `order create -t limit` |
| Deposits, withdrawals, transfers | *not in the API* | USDC moves on-chain into the user's settlement pool through the web app |
| Sub-accounts, API-key creation/revocation | *not in the API* | Web app only |
| Funding-payment / transfer / realized-PnL history, CSV exports | *not in the API* | Web-app CSV downloads (Trade and Transfer History page). Fills and order history are in the API |
| Points, referrals, rewards, competitions, VAR token | *out of scope* | No API |
| Variational Pro (institutional RFQ) | *not in the API* | "Currently not live" |
| Authenticated behaviour beyond the auth gate (account data, order acceptance) | *not verifiable* | No registered key may be used; mainnet is IP-allowlisted. Covered offline against the spec |

## Verification

- **Unit/offline**: 56 tests (`variational.test.ts` 43 cover signing vectors, transport, error mapping, order
  builder, flag mapping and stats helpers; `cli.test.ts` 13 cover commander flags → exact request plus dry runs).
  `npx tsc --noEmit` is clean for this folder.
- **Live (`LIVE=1`)**: 4 tests. v2 stats, v1 stats, the testnet error envelope with `status` and rate-limit headers,
  and route existence for all 13 documented GET routes (unsigned, `401 missing_credentials`) plus an unknown route
  (`404 not_found`). All pass.
- **Dry-run sweep** (`SWEEP_ONLY=variational`, offline and `LIVE=1`): 4/4 write commands **REACHED** their preview
  (`order create`, `order cancel`, `order cancel-all`, `raw`) with **0 requests** sent and no skips. `raw` is now a
  `withWrite` command, so the sweep covers it.
- **Manual route probes 2026-12-05** (unsigned, testnet, no key): `POST /v1/orders`, `DELETE /v1/orders` and
  `DELETE /v1/orders/batch` each answered `401 missing_credentials`, so all three write routes are deployed.
- **Signature probes 2026-12-05**: 6 signed requests with an Ed25519 key generated on the spot
  (`0xb737c8dc…dbacd6a`, never registered, cannot hold funds), all `GET /v1/status`:

  | # | Request | Answer | What it proves |
  |---|---|---|---|
  | P1 | testnet, correct signature | `401 unknown_key` | The three headers are well-formed (past `malformed_credentials`) and the timestamp is in the window |
  | P2 | testnet, last hex digit of the signature flipped (still well-formed) | `401 unknown_key` | The key is looked up **before** the signature is verified, so an unregistered key cannot tell a good signature from a bad one |
  | P3 | testnet, signature shortened by one byte | `401 malformed_credentials` | The format check exists, and P1's format passes it |
  | P4 | testnet, client clock set 60 s behind | `401 timestamp_out_of_window` with `server_time_ms` | The documented skew answer |
  | P5 | the automatic re-sign after P4 | `401 unknown_key`, offset corrected to −15 ms | `autoClockSync` works end to end |
  | P6 | mainnet, correct signature | `403 ip_not_allowed` | Mainnet is still allowlisted (the edge answers before auth) |

  Signature *correctness* therefore rests on offline proof: both official vectors, the worked example reproduced
  through `prepare()`, and tweetnacl verification of every mocked request rebuilt from the bytes on the wire.
