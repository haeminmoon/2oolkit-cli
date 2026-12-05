# Flipster — coverage

Spec: <https://api-docs.flipster.io> (GitBook). Audited 2026-12-05 against all 40 pages in `sitemap-pages.xml`,
the full text at `/llms-full.txt`, and the 31 OpenAPI blocks embedded in it. Each page's own `.md` was diffed against
`llms-full.txt` and they were identical. The docs have no separate error-code, rate-limit or changelog page. Rate limits
are described in the Introduction; error types appear in the endpoint prose and the OpenAPI `400/401/403` descriptions.

**Inventory:** 31 REST operations (30 with an OpenAPI block, plus Adjust Position Margin, whose page embeds the
Set Position Leverage block by mistake). The WebSocket has one endpoint, subscribe/unsubscribe, 3 public topic patterns
and 4 private topics. Auth is HMAC-SHA256. All 31 operations and every topic are implemented: 38 CLI leaf commands,
of which 11 are write commands.

Verification legend
- **live**: called against production without credentials (only `/public/*` is open).
- **probe**: an unauthenticated request (no credentials at all) that shows whether a route exists. The gateway answers `401 {"error":"api.unauthorized"}`
  for a routed method+path and `403 text/plain "Invalid Origin"` for an unknown one.
- **unit**: offline test with mocked `fetch`. It checks method, URL as sent, body bytes, and the signature over exactly those bytes
  (`__tests__/endpoints.test.ts` › "every documented operation").
- **doc-sig**: signature equals the output of the docs' own Python `generate_api_key_signature` (Quick Tutorial), run
  verbatim on 2026-12-05.
- **cli**: CLI flags → dry-run preview, and with `--yes` → the exact wire request (mocked fetch).
- **no key**: the response shape can't be checked without an API key. Types follow the OpenAPI blocks.

## Auth / transport

| Doc item | Implementation | Verified |
|---|---|---|
| HMAC-SHA256 hex over `METHOD + path(?query) + expires + body` (Quick Tutorial Python/JS) | `signing.ts` `signFlipster` | doc-sig: 12 vectors (GET, GET+query, POST ×6 incl. all 5 Place Order body examples, DELETE+body, PUT per-slot, WS) |
| Headers `api-key`, `api-expires` (absolute Unix s), `api-signature` | `flipsterAuthHeaders` (expires = now + 30 s) | unit |
| Signed path == bytes on the wire | `buildSortedQuery` uses RFC 3986 encoding (`encodeRfc3986`); the URL is passed whole to core/http, so nothing is re-encoded | unit (URL round-trip with `' ( ) ! * / +`) |
| Clock sync via Get Server Time | `client.syncTime()` offsets `api-expires` | unit + live |
| Error body `{error:{type,message,code}}` | `FlipsterApiError` (`status`, `type`, `errorCode`, `retryAfter`, `headers`) | unit + live (401) |
| 429 + `Retry-After` (Introduction › Rate Limiting) | `FlipsterApiError.retryAfter`, plus `retry after Ns` in the message; no automatic retry | unit |
| WebSocket handshake auth: `GET` + `/api/v1/stream` + expires | `FlipsterStream.authHeaders()`, `client.wsAuthHeaders()` | doc-sig + local server; live 401 without headers |

## REST endpoints

| Doc page | Endpoint | Client method | CLI | Verified |
|---|---|---|---|---|
| Public › Check Service Liveliness | GET /api/v1/public/ping | `ping()`, `isAlive()` | `market ping` | live, unit, cli |
| Public › Get Server Time | GET /api/v1/public/time | `getServerTime()`, `syncTime()` | `market time` | live (19-digit ns **string**), unit, cli |
| Trade › Place Order | POST /api/v1/trade/order | `placeOrder()` | `order create` | unit, doc-sig (all 5 doc bodies), cli (doc bodies from flags), no key |
| Trade › Set Leverage/Margin Mode | POST /api/v1/trade/leverage | `setLeverage()` | `position leverage --margin-type …` | unit, cli, no key |
| Trade › Adjust Margin | POST /api/v1/trade/margin (`type` 1 add / 2 reduce) | `adjustMargin()` | `position margin` (no `--slot`) | unit, cli, no key |
| Trade › Set TP/SL | PUT /api/v1/trade/order (incl. `new*OrderType`, `new*LimitPrice`, `new*PriceMatchStrategy`) | `setTpSl()` | `order tpsl` | unit, cli, no key |
| Trade › Get Pending Orders | GET /api/v1/trade/order | `getPendingOrders()` | `order open` (alias `pending`) | unit, cli, no key |
| Trade › Cancel Pending Order | DELETE /api/v1/trade/order (JSON body) | `cancelOrder()` | `order cancel` | unit, doc-sig, cli, no key |
| Trade › Get Tradable Symbols | GET /api/v1/trade/symbol | `getTradableSymbols()`, `assertSymbolsTradable()`, `assertPerpetualSymbolsTradable()` | `market symbols [--check]`; pre-flight in `order create` / `position open` (after `--yes` only) | unit, cli, no key |
| Trade › Get Order History | GET /api/v1/trade/order/history | `getOrderHistory()` | `order history` | unit, cli, no key |
| Trade › Get Execution History | GET /api/v1/trade/execution/history | `getExecutionHistory()`, `getFundingHistory()` | `order fills`, `account funding` | unit, cli, no key |
| Position › Open Position | POST /api/v1/trade/positions/{symbol} | `openPosition()` | `position open` | unit, cli, no key |
| Position › Close Position | DELETE /api/v1/trade/positions/{symbol}/{slot} | `closePosition()` | `position close` | unit, cli, no key |
| Position › Update Position Size | PUT /api/v1/trade/positions/{symbol}/{slot}/size | `updatePositionSize()` | `position resize` | unit, cli, no key |
| Position › Adjust Position Margin | PUT /api/v1/trade/positions/{symbol}/{slot}/margin `{amount: ±}` | `adjustPositionMargin()` | `position margin --slot N` | unit, doc-sig, cli, probe (PUT → 401, POST → 403); body shape not verifiable (see Not in the official docs) |
| Position › Set Position Leverage | PUT /api/v1/trade/positions/{symbol}/{slot}/leverage | `setPositionLeverage()` | `position leverage --slot N` | unit, cli, probe (401), no key |
| Market › Get Contract Info | GET /api/v1/market/contract | `getContractInfo()`, `getContractBySymbol()` | `market contracts [symbol]` | unit, cli, no key |
| Market › Get Tickers | GET /api/v1/market/ticker | `getTicker()` | `market ticker [symbol]` | unit, cli, live (401 without key) |
| Market › Get Funding Info | GET /api/v1/market/funding-info | `getFundingInfo()` | `market funding [symbol]` | unit, cli, no key |
| Market › Get Kline | GET /api/v1/market/kline | `getKline()` | `market kline <symbol> -i --start --end --limit` | unit, doc-sig, cli, no key |
| Market › Get Orderbook | GET /api/v1/market/orderbook | `getOrderbook()` | `market orderbook <symbol> [--limit]` | unit, cli, probe (401), no key |
| Market › Get Trading Fee Rate | GET /api/v1/market/fee-rate | `getFeeRate()` | `account fee-rate` | unit, cli, no key |
| Account › Get Account Info | GET /api/v1/account | `getAccountInfo()` | `account info` | unit, doc-sig, cli, no key |
| Account › Get Margin Info | GET /api/v1/account/margin | `getMarginInfo()` | `account margin` | unit, cli, no key |
| Account › Get Account Balance | GET /api/v1/account/balance | `getBalance()` | `account balance` | unit, cli, no key |
| Account › Get Position Info | GET /api/v1/account/position | `getPositions()` | `position list [symbol]` | unit, cli, no key |
| Account › Set Trade Mode | PUT /api/v1/account/trade-mode | `setTradeMode()` | `account trade-mode <one_way\|multiple_positions>` | unit, cli, no key |
| Affiliate › Get User Info | GET /api/v1/affiliate/user-info | `getAffiliateUserInfo()` | `affiliate user-info` | unit, cli, no key |
| Affiliate › Get Referee Info | GET /api/v1/affiliate/referee-info | `getRefereeInfo()` | `affiliate referees` (`--limit` → `count`) | unit, doc-sig, cli, no key |
| Affiliate › Get Referee History | GET /api/v1/affiliate/overview-referral-history | `getRefereeHistory()` | `affiliate history` | unit, cli, no key |
| Affiliate › Download Referee History | GET /api/v1/affiliate/overview-referral-history-csv (`text/csv`) | `downloadRefereeHistory()` → raw string | `affiliate history-csv` | unit, cli, no key |
| (any) | any method/path | `rawRequest()` | `raw <METHOD> <path> [--params] [--private]` (non-GET: dry run unless `--yes`) | unit, cli, live |

## WebSocket (`wss://trading-api.flipster.io/api/v1/stream`)

| Doc item | Library | CLI | Verified |
|---|---|---|---|
| Authenticated handshake | `FlipsterStream.connect()` | every `stream` command | local server (signature checked server-side); live 401 without headers |
| `{"op":"subscribe"\|"unsubscribe","args":[…]}` | `subscribe()`, `unsubscribe()` | — | local server |
| `ticker.{symbol}` | `topics.ticker` | `stream ticker <symbols>` | local server, no key |
| `kline.{interval}.{symbol}` | `topics.kline` | `stream kline <symbols> -i` | no key |
| `orderbook.{symbol}` | `topics.orderbook` | `stream orderbook <symbols>` | no key |
| `account`, `account.margin`, `account.balance`, `account.position` | `topics.account/margin/balance/position` | `stream account [--channels]` | no key |
| Envelope `{topic, ts, data:[{actionType, rows}]}` | `StreamMessage`, `mergeStreamRow()` | NDJSON, one frame per line; `--count` counts frames with a `topic` | local server |
| any topic | `isDocumentedTopic()` | `stream topics <list> [--strict]` | unit |
| Heartbeat / stale / reconnect + resubscribe | `FlipsterStream` options | — | local server (reconnect, stale timeout) |

## Composite helpers (no native endpoint)

| Helper | What |
|---|---|
| `cancelAllOrders({symbol?})` / `order cancel-all` | GET pending orders, then DELETE each in turn; reports failures per order |
| `getAccountEquity()` / `account equity`, pure `computeAccountEquity()` | production balance formula (see below) |
| `getFundingHistory()` / `account funding` | Get Execution History with `execType=FUNDING` |
| `assertSymbolsTradable` / `assertPerpetualSymbolsTradable`, `getContractBySymbol` | checks against GET /trade/symbol; contract object/array normalisation |
| `snapToStep`, `stepDecimals`, `getPriceDigitFromTickSize`, `getAmountDigitFromUnitOrderQty`, `convertMinutesToInterval`, `parseKlineInterval`, `msToNs`, `nsToMs` | precision with decimal.js (no float math); interval and nanosecond conversions |
| `getRateLimit()` | last `x-ratelimit-*` counters |

## Not in the official docs

| Behaviour | Source | Why kept |
|---|---|---|
| Query keys sorted before signing | production practice | harmless: the signature covers whatever is sent; it makes the signed string deterministic |
| `api-expires` = now + 30 s | production practice (`DEFAULT_EXPIRES_OFFSET_SEC = 30`) | absorbs clock drift; `syncTime()` available too |
| Error body is also the bare string `{"error":"api.unauthorized"}`, with header `x-prex-error-type` | live probe 2026-12-05 | parsed alongside the documented object form; the header is the fallback when the body has none |
| Unknown method/path → `403 text/plain "Invalid Origin"` | live probe 2026-12-05 | mapped to an `ActionableError` ("does not serve …"). Otherwise the generic 403 handler prints a misleading "check credentials" hint |
| `x-ratelimit-limit` (100) / `-remaining` / `-reset` (Unix s) on every response | live probe 2026-12-05 | exposed via `getRateLimit()` |
| Adjust Position Margin = `PUT …/{symbol}/{slot}/margin` with body `{amount}` (signed, positive adds / negative removes) | page prose ("A positive `amount` adds margin…") + probe 2026-12-05 (PUT → 401, POST → 403) | the page's OpenAPI block is a copy of Set Position Leverage. The body field name is unverified until tried with a key |
| `STOP_LIMIT` + `limitPrice` on Place Order | Place Order field descriptions (`price`, `limitPrice`), absent from the `OrderType` enum | accepted (`-t stop_limit --trigger-price X -p Y`); the server may reject it |
| Orderbook `limit` | Get Orderbook prose only ("Optional parameters such as limit") | sent only when given |
| Referee History / Download `userId` filter | page prose only ("filtering by date range, `username`, and `userId`") | sent only when given (`--user-id`) |
| Leverage 1–100 also enforced on Open Position / Set Position Leverage | Set Leverage spec gives `min 1 max 100`; the position specs give no bounds; production practice | same server-side leverage range |
| `/account/margin` returns a bare array, not `{margins}` | production observation | payload returned unchanged; `marginRows()` / equity accept both |
| Equity = max([A] `/account` totalWalletBalance + totalUnrealizedPnl, [B] Σ marginBalance + Σ reservedForIsolatedMargin + isolated uPnL); `totalMarginBalance` actually holds the isolated *available* amount, and `availableBalance` misses collateral (use Σ `crossMarginAvailable`) | production observation (2026-08 measurements: D1 A=3303/B=5924/app 5912, D2 A=5892/B=5466/app 5890) | only formula that matched the app; [B] is dropped when an isolated uPnL is null |
| Open Position takes the **lowest free slot, slot 0 included** | production observation (measured 2026-08-28); the docs say Open Position "never allocates slot 0" | shown in the `position open` preview; decide ownership by symbol, not slot |
| API-tradable symbols differ from the app/contract list → pre-flight check | production observation | `order create` / `position open` check GET /trade/symbol after `--yes` (`--no-check-tradable` skips) |
| No automatic retries (Update Position Size adds quantity, so a retried 5xx doubles the fill) | production practice | core/http never retries; `position resize` preview warns |
| Ticker frames: `SNAPSHOT` then `UPDATE`; UPDATE rows can be partial | production observation | `mergeStreamRow()` keeps previous values for absent/blank fields |
| WS heartbeat: ping 20 s, pong timeout 10 s, open timeout 15 s, reconnect 3 s, "no message for 30 s" → reconnect | production practice | production defaults; stale detection is the opt-in `staleTimeoutMs` (account topics can be legitimately quiet) |
| Kline row = `[startTime(ns), open, high, low, close, volume, turnover]` | production observation (the docs list the fields, but not their order) | typing only |

## Exchange-specific semantics

- **Host / environments**: production `https://trading-api.flipster.io` only. The docs say a sandbox "will be introduced in
  future updates". API access is a private launch (keys start with `3|`).
- **Auth everywhere**: every route except `/public/ping` and `/public/time` needs HMAC headers. That includes market
  data (live: `GET /market/ticker` → 401) and the WebSocket handshake (live: 401). So `market` reads other than `time`/`ping`
  and all `stream` commands need credentials. Permission scopes are `read` (GETs) and `trade` (writes).
- **Symbols**: perpetuals `BTCUSDT.PERP`, spot without a suffix (pattern `^[A-Z0-9]+(\.[A-Z0-9]+)?$`). Only symbols in
  Get Tradable Symbols (`spot`, `perpetualSwap`) can be traded through the API.
- **Size**: give exactly one of `quantity` (base asset) or `amount` (quote notional). The Place Order prose and the Position specs
  ("Notional size") say quote. The Place Order OpenAPI description of `amount` says "base asset units", which looks like a copy error.
- **Order types**: MARKET (internally IOC; *any* `timeInForce` → 400), LIMIT (`price`, or `priceMatchStrategy`
  `PRICE_MATCH_STRATEGY_COUNTERPARTY_1` = counterparty best price; `timeInForce` GTC default or IOC), STOP_MARKET (`price` is the
  **trigger** price; `timeInForce` is "only applicable when orderType is LIMIT", so the client rejects it). An IOC remainder is
  cancelled: the response `quantity` is the filled amount and the status is cancelled. `reduceOnly` never opens the opposite side.
  `maxSlippagePrice` caps the execution price. Only TP/SL can be modified (Set TP/SL). Omitted or null fields stay unchanged,
  and a TP/SL on the wrong side of the price can trigger immediately.
- **Trade modes**: One-Way (one position per symbol; close with `reduceOnly`) or Multiple-Position (positions in `slot`s;
  Position endpoints). The mode can only change while no position is open (`RemainingPositionsExist`). Position endpoints in
  One-Way return `InvalidAccountTradeMode`. Open Position's `marginType` must match other positions on the symbol
  (`InvalidMarginType`). Close Position's `side` must oppose the position. Update Position Size increases with the same side
  and reduces with the opposite side.
- **Leverage / margin**: leverage and margin mode are per symbol (Set Leverage sets both, 1–100, capped by the contract's
  `maxLeverage`). Its prose mentions a slot, as does Adjust Margin's, but neither body has one: use the per-slot Position endpoints.
  Adjust Margin `type` is 1 add / 2 reduce. The per-slot margin call takes a signed `amount`.
- **Precision**: `tickSize`, `unitOrderQty`, `notionalMin/MaxOrderAmount`, `notionalMaxPositionAmount` from Get Contract Info.
  Decimals are strings end to end (`snapToStep` uses decimal.js).
- **Timestamps**: nanosecond integers encoded as **strings** (live: `serverTime` is 19 digits, quoted). History and kline
  `startTime`/`endTime` are nanoseconds (kline: both required; `limit` 100–1000, default 100). Affiliate dates are `YYYY-MM-DD`;
  `signedUpFrom` is inclusive and `signedUpTo` exclusive. `api-expires` is in Unix **seconds**.
- **Pagination**: order and execution history use the cursor `before`/`after` (uuid) and `count` (default 64, min 1), returning `hasPrev`/`hasNext`.
  Referee Info is offset-based: `count` 1–100 (required) and 1-indexed `page`; a short page is the last. Referee History uses the cursor
  `lastDate` and returns ≤ 25 days per page, newest first.
- **Responses**: no envelope. Get Contract Info / Tickers / Funding Info return an object when `symbol` is given and an array otherwise.
  Cancel returns `{}`. Close Position's `position` is null while a GTC limit close is unfilled. DELETE requests carry a JSON body.
- **Rate limits**: per-key RPS/RPM quotas; 429 + `Retry-After` (docs). Live headers show `x-ratelimit-limit: 100`. The docs
  also describe intentional adaptive delays after order/margin requests.
- **Affiliate**: only registered affiliates (otherwise `400 UserNotKol`). Get User Info works for any key and lazily *creates*
  the uid/referral code if missing: a GET with a side effect, kept as a read.

## Excluded

| Item | Tag |
|---|---|
| Wallet: deposit, withdraw, internal transfer, convert | *not in the API* (no such page or route in the docs) |
| Sub-accounts | *not in the API* |
| API-key management | *not in the API* (keys are created on flipster.io › API management) |
| Batch orders, amend price/qty, native cancel-all, single-order lookup by id | *not in the API* (cancel-all offered as a composite) |
| Public trades, open-interest history, funding-rate history | *not in the API* (funding *settlements* via execution history) |
| Reading the current trade mode | *not in the API* (`GET /account/trade-mode` → 403 Invalid Origin, probe 2026-12-05) |
| Order/fill WebSocket topics, WebSocket order entry | *not in the API* (only the 7 topics above are documented) |
| Sandbox/testnet | *not in the API* (announced for the future) |
| Browser (puppeteer) automation | *out of scope* (CLAUDE.md decision) |
| 2OOLKIT sign-up-code (affiliate) gate | *out of scope* (CLAUDE.md: license/referral gates are not implemented) |
| Response shapes of authenticated endpoints; Adjust Position Margin body; whether the server accepts our signatures | *not verifiable* without a key (HMAC: a fake key proves nothing, so no signature probes) |

## Verification

- **Tests**: 159 in `src/exchanges/flipster/__tests__/`. Offline: 154 pass and 5 skip (`npx vitest run src/exchanges/flipster`).
  `LIVE=1`: 159 pass (the 5 live tests cover ping, server time as a 19-digit string, `syncTime`, unauthenticated market data → `FlipsterApiError` 401,
  and `x-ratelimit-*` capture).
  - `endpoints.test.ts` (114): every documented operation (33 cases covering all 31 operations) → method/URL/body/signature. All 5 Place Order doc bodies:
    flags → body, and body → doc-sig. Strict encoding round-trip, rate-limit capture, 429 `Retry-After`, header error fallback,
    403 Invalid Origin, raw CSV. 23 read commands → native request. 14 write invocations → preview with no request, and with `--yes` →
    the exact signed wire request. Flag rejection. `mergeStreamRow`; stale timeout.
  - `flipster.test.ts` (42): signing vectors, request building, transport, guards, equity helper, utils, builders, WS auth.
  - `stream.test.ts` (3): local WS server checks the handshake signature, subscribe, `--count`, and reconnect + resubscribe.
    One run on 2026-12-05 failed this file's first test once under parallel load; 40 reruns did not reproduce it.
- **Dry-run sweep** (`SWEEP_ONLY=flipster`, offline and `LIVE=1`): 11/11 write commands REACHED the preview, with 0 requests and 0 WebSocket
  frames, and nothing skipped (`__tests__/dry-run.fixture.ts` supplies realistic argv; no canned reads needed).
- **Signature probes**: none. Flipster is HMAC, so a self-generated key proves nothing.
- **Unauthenticated probes, 2026-12-05** (no credentials; nothing can change state):
  1. `GET /public/time` → 200 `{"serverTime":"1796416069844295323"}` (string) + `x-ratelimit-limit: 100`.
  2. `GET /public/ping` → 200 `{}`.
  3. `GET /market/ticker?symbol=BTCUSDT.PERP` → 401 `{"error":"api.unauthorized"}`, `x-prex-error-type: api.unauthorized`.
  4. `PUT /trade/positions/BTCUSDT.PERP/1/margin` → 401 (routed). 5. `POST` same path → 403 Invalid Origin.
  6. `PUT /trade/positions/BTCUSDT.PERP/1/leverage` → 401. 7. `PUT /trade/positions/BTCUSDT.PERP/1/nonexistent` → 403.
  8. `GET /trade/nonexistent` → 403 `text/plain` "Invalid Origin". 9. WS handshake without headers → 401 `api.unauthorized`.
  10. `GET /account/trade-mode` → 403 (no read endpoint). 11. `GET /market/orderbook?symbol=…&limit=5` → 401 (routed).
