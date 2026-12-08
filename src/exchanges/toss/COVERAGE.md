# Toss Securities (`toss`) — coverage

Audited against the official docs fetched **2026-12-05**:
`https://developers.tossinvest.com/llms.txt` (index) →
`openapi.json` (OpenAPI 3.1.0, **v1.2.32**, 43 operations; same list as `api-reference/README.md`),
`asyncapi.json` (AsyncAPI 3.0.0, **v1.2.3**: `connection` + 4 data channels, 12 operations),
`overview.md` (rate limits, error table, WebSocket guide), `faq.md`.
The inventory below was built from those files (parameters, request bodies, enums and response schemas diffed
mechanically against `client.ts` / `types.ts`: no missing or extra field, required/optional/nullable and enum values match).

Every REST call except `GET /oauth2/jwks` needs an OAuth2 bearer token from an allow-listed IP, so nothing private is
live-testable. "unit" = request (method, URL + query encoding, headers, body) asserted against a mocked `fetch`;
"CLI" = flag → payload mapping asserted through the real commander tree; "live" = `LIVE=1` test against the real host.

## REST

| Endpoint (rate-limit group) | Client method | CLI | Verified |
|---|---|---|---|
| POST /oauth2/token (AUTH) | `issueToken()` via `TossTokenManager` (memory + injectable store, coalescing, refresh margin, 429 retry) | `auth token` · `auth refresh` (write) · `auth status` · `auth clear` | unit (form body, no Authorization, OAuth2 + 429 errors, Retry-After, cache, 401 re-read); **live probes 1–3** |
| GET /oauth2/jwks (AUTH) — *not in openapi.json* | `getJwks()` (no Authorization) | `auth jwks`, `raw GET /oauth2/jwks` | unit + CLI + **live** |
| GET /api/v1/orderbook (MARKET_DATA) | `getOrderbook(symbol)` | `market orderbook <symbol>` | unit |
| GET /api/v1/prices (MARKET_DATA) | `getPrices(symbols)` | `market price <symbols>` (`ticker`) | unit + CLI |
| GET /api/v1/trades (MARKET_DATA) | `getTrades({symbol,count})` | `market trades <symbol> [--count]` | unit |
| GET /api/v1/price-limits (MARKET_DATA) | `getPriceLimit(symbol)` | `market price-limits` (`limits`) | unit |
| GET /api/v1/candles (MARKET_DATA_CHART) | `getCandles(...)`, `getCandlesPaged(...)` | `market candles [-i] [--count] [--before] [--no-adjusted] [--paginate]` | unit (`%2B` offset, inclusive-cursor pagination) |
| GET /api/v1/stocks (STOCK) | `getStocks(symbols)` | `stock info <symbols>` | unit |
| GET /api/v1/stocks/all (STOCK_ALL) | `listStocks({market,status,securityType,commonShare})` | `stock list -m …` | unit |
| GET /api/v1/stocks/{symbol}/warnings (STOCK) | `getStockWarnings(symbol)` | `stock warnings` | unit |
| GET /api/v1/stocks/{symbol}/investor-trading (STOCK_TRADING_TREND) | `getStockInvestorTrading({symbol,count,until})` | `stock investor-trading` | unit |
| GET /api/v1/stocks/{symbol}/program-trades | `getStockProgramTrades` | `stock program-trades` | unit |
| GET /api/v1/stocks/{symbol}/short-selling | `getStockShortSelling` | `stock short-selling` | unit |
| GET /api/v1/stocks/{symbol}/credit-trades | `getStockCreditTrades` | `stock credit-trades` | unit |
| GET /api/v1/stocks/{symbol}/securities-lending | `getStockSecuritiesLending` | `stock securities-lending` | unit |
| GET /api/v1/exchange-rate (MARKET_INFO) | `getExchangeRate({baseCurrency,quoteCurrency,dateTime})` | `market exchange-rate` (`fx`) | unit |
| GET /api/v1/market-calendar/KR | `getKrMarketCalendar(date?)` | `market calendar KR [--date]` | unit |
| GET /api/v1/market-calendar/US | `getUsMarketCalendar(date?)` | `market calendar US [--date]` | unit |
| GET /api/v1/rankings (RANKING) | `getRankings(...)` | `market rankings -t … [-m] [-d] [--exclude-caution] [--count]` | unit + `realtime` guard |
| GET /api/v1/rankings/investor-trading | `getInvestorTradingRankings({count})` | `market investor-rankings` | unit |
| GET /api/v1/market-indicators/prices (MARKET_INDICATOR) | `getMarketIndicatorPrices(symbols)` | `indicator prices [symbols]` | unit |
| GET /api/v1/market-indicators/{symbol}/candles (MARKET_INDICATOR_CHART) | `getMarketIndicatorCandles(...)` | `indicator candles` | unit |
| GET /api/v1/market-indicators/{symbol}/investor-trading (MARKET_INDICATOR) | `getMarketIndicatorInvestorTrading(...)` | `indicator investor-trading` | unit |
| GET /api/v1/sectors (SECTOR) | `listSectors()` | `sector list` | unit |
| GET /api/v1/sectors/rankings (SECTOR_RANKING) | `getSectorRankings(...)` | `sector rankings` | unit |
| GET /api/v1/sectors/{sectorId} | `getSector({sectorId,marketCountry})` | `sector get` | unit |
| GET /api/v1/sectors/{sectorId}/stocks | `getSectorStocks(...)` | `sector stocks` | unit |
| GET /api/v1/sectors/{sectorId}/etfs | `getSectorEtfs(...)` | `sector etfs` | unit |
| GET /api/v1/accounts (ACCOUNT) | `getAccounts()`, `resolveAccountSeq()` | `account list` | unit |
| GET /api/v1/holdings (ASSET) | `getHoldings({symbol,accountSeq})` | `account holdings` (`balances`) | unit + CLI table |
| GET /api/v1/transactions (TRANSACTION) | `getTransactions(...)` (`transactionTypes` comma, `style=form, explode=false`) | `account transactions [--types] [--start] [--end] [--cursor] [--limit] [--all]` | unit |
| GET /api/v1/buying-power (ORDER_INFO) | `getBuyingPower({currency})` | `account buying-power [KRW\|USD]` | unit |
| GET /api/v1/sellable-quantity (ORDER_INFO) | `getSellableQuantity({symbol})` | `account sellable <symbol>` | unit |
| GET /api/v1/commissions (ORDER_INFO) | `getCommissions()` | `account commissions` | unit |
| GET /api/v1/orders (ORDER_HISTORY) | `getOrders({status,symbol,from,to,cursor,limit})` | `order list [--status] [-s] [--start] [--end] [--cursor] [--limit] [--all]` | unit + CLI table |
| GET /api/v1/orders/{orderId} | `getOrder(id)` | `order get` | unit |
| POST /api/v1/orders (ORDER) | `createOrder(body)` · `buildTossOrder` | `order create` (write) | unit + CLI dry run + sweep |
| POST /api/v1/orders/{orderId}/modify | `modifyOrder(id, body)` · `buildTossOrderModify` | `order modify` (write) | unit + CLI dry run + sweep |
| POST /api/v1/orders/{orderId}/cancel | `cancelOrder(id)` (body `{}`) | `order cancel` (write) | unit + CLI dry run + sweep |
| POST /api/v1/conditional-orders (CONDITIONAL_ORDER) | `createConditionalOrder(body)` · `buildTossConditionalOrder` | `conditional create` (write) | unit + CLI dry run + sweep |
| GET /api/v1/conditional-orders (CONDITIONAL_ORDER_HISTORY) | `getConditionalOrders(...)` | `conditional list [--all]` | unit |
| GET /api/v1/conditional-orders/{id} | `getConditionalOrder(id)` | `conditional get` | unit |
| POST /api/v1/conditional-orders/{id}/modify | `modifyConditionalOrder(id, body)` · `buildTossConditionalOrderModify` | `conditional modify` (write) | unit + CLI dry run + sweep |
| DELETE /api/v1/conditional-orders/{id} (204) | `cancelConditionalOrder(id)` | `conditional cancel` (write) | unit (204 → undefined) + sweep |
| any of the above | `request(method, path, {query, body, account, auth})` | `raw <METHOD> <path> [--params] [--private] [-a]` (non-GET = write) | unit + CLI |

`TossClient` method names equal the spec's `operationId`s (asserted by a conformance test); every documented rate-limit
group (from each operation's description) matches `rateLimitGroupFor()` and the explicit group each method passes.

## WebSocket (`wss://openapi-ws.tossinvest.com/ws/v1`, AsyncAPI v1.2.3)

| Channel / message | Library | CLI | Verified |
|---|---|---|---|
| connection: bearer handshake (401/403/503), `subscriptions` ack, `error` frame, text `PING` → `{"type":"pong"}` | `TossStream` (`client.createStream()`): full-replace `subscribe()`/`declare()`/`unsubscribeAll()`, 60 s PING, reconnect with backoff + re-declare, token refresh after `auth-revoked` or a 401 handshake, re-declare ~1 s after `rate-limit-exceeded` | every `stream …` command | unit (fake socket + local `ws` server); **live** 401 handshake |
| `realtime-trade` (`trade:kr` / `trade:us`) | `marketSubscriptions('trade', …)` | `stream trades <symbols> [-m kr\|us]` | unit |
| `realtime-orderbook` (`orderbook:kr` / `orderbook:us`) | `marketSubscriptions('orderbook', …)` | `stream orderbook <symbols>` | unit |
| `realtime-order` (`personal:order`, codes = accountSeq string) | `{type:'personal:order', codes:[String(seq)]}` | `stream orders [-a]` | unit (declaration) |
| `realtime-conditional-order` (`personal:conditional-order`) | idem | `stream conditional-orders [-a]` | unit (declaration) |
| any declaration (`{id}` element, 100-topic cap, non-empty string codes) | `buildDeclaration()` | `stream subscribe '<json>'` | unit |

## Not in the official docs

- **`GET /oauth2/jwks` path** — llms.txt lists "Auth: OAuth2 token issuance and JWKS" but neither openapi.json nor
  overview.md names the path. Live probe 2026-12-05: `/oauth2/jwks` → 200 `{"keys":[RSA RS256 …]}` without any
  Authorization, `x-ratelimit-limit: 5` (= AUTH); `/.well-known/jwks.json`, `/.well-known/openid-configuration` →
  403 `edge-blocked`; `/oauth2/jwks.json`, `/oauth2/revoke`, `/oauth2/introspect` → 404 `not-found`. Kept because it is
  the documented JWKS feature and the only endpoint that works without credentials.
- **Auto account** — without `accountSeq` the client uses the first `BROKERAGE` account from `GET /api/v1/accounts`
  (cached per client). Source: design choice. Kept: the docs
  only say accounts is the entry point; the CLI previews show `auto (…)` when nothing is configured.
- **Token refresh margin 60 s and the 12 h fallback lifetime** when `expires_in` is missing — 2oolkit default
  (`TOKEN_REFRESH_MARGIN_MS`). The docs give `expires_in` (example 86400) and no margin.
- **Shared token file + re-read before re-issuing** (`FileTokenStore` at `<config dir>/cache/toss-token.json`, 0600;
  after a token 401 the store is re-read before issuing) — implementation of the FAQ advice to share one token
  (issuing a separate token per process makes them invalidate each other); the mechanism itself is a design choice.
- **5xx / network retries for GET only** (2 retries, backoff). The docs list `500 internal-error / maintenance` but
  prescribe no retry; a non-GET is never retried (could duplicate an order).
- **Client-side throttle** at the documented TPS per group (ORDER_INFO 3/s in 09:00–09:10 KST). overview.md only
  says clients *may* slow down pre-emptively when `X-RateLimit-Remaining` drops; disable with `rateLimit: false`.
- **Local order validation** that the server would also do (exact-one-of qty/amount, tif/market combinations, OCO/OTO
  sides, decimals, ≥ 100,000,000 / > 3,000,000,000 KRW guards) — doc rules enforced before the dry-run preview, so a preview is
  always a body the server accepts in shape.

## Exchange-specific semantics

- **Auth**: OAuth2 client credentials (`POST /oauth2/token`, form body). One valid token per client: issuing a new one
  revokes the previous one at once (`401 token-revoked`), so any process issuing a token logs out the others sharing the
  `client_id`. Calls also need an allow-listed public IP (`403 ip-not-allowed`; token endpoint `403 access_denied`).
  `auth token` (and any first call with a cold cache) therefore issues a token; `auth refresh` is a write command.
- **Account header**: holdings, transactions, orders, conditional orders, buying power, sellable quantity and
  commissions require `X-Tossinvest-Account: <accountSeq>` (an integer from `GET /api/v1/accounts`; only BROKERAGE
  accounts are returned). WebSocket `personal:*` codes are the same accountSeq **as a string**.
- **Symbols**: KR = 6-char KRX code starting with a digit (`005930`, `0101N0`); US = ticker as in the stock master,
  upper case for WebSocket (`AAPL`, `BRK.B`). KR quotes are the KRX+NXT integrated book; US data comes from some
  venues only (not NBBO). Orders route via SOR only (`422 investor-exchange-not-integrated` otherwise).
- **Quantities / prices** are decimal strings (decimal.js for local maths). Quantity = shares, positive integer;
  fractional (≤ 6 dp) only for US MARKET SELL. `orderAmount` (USD) only for US MARKET, no tif. Amount and fractional
  orders only from the regular-session open until 1 h before the close (`422 …-outside-regular-hours`).
- **Price precision**: KR integer KRW on the tick grid (server returns `tickSize`/`nearestPrices` in `data` on a miss);
  US ≥ $1 → 2 dp, < $1 → 4 dp. The server silently truncates extra digits; the builders reject them instead so the
  preview equals what executes. LIMIT requires a price, MARKET forbids it.
- **Time in force**: DAY (default); CLS = US LIMIT only (LOC); OPG = KR only, LIMIT or MARKET (the AsyncAPI order
  schema still says OPG is "not supported" for responses — request docs win).
- **High-value guard**: an order (create/modify, and LIMIT conditional orders per leg) of ≥ 100,000,000 KRW needs
  `confirmHighValueOrder: true` (`--confirm-high-value`); above 3,000,000,000 KRW it is always rejected
  (`422 max-order-amount-exceeded`; the modify schema says "30억원 이상" (3,000,000,000 KRW or more), the error
  table "초과" (above) — the builders reject only above, the server decides the boundary). Checked locally only
  where the notional is known (KR LIMIT); US and MARKET orders are left to the server.
- **Modify / cancel**: modify returns a new `orderId`; KR modify requires `quantity` (positive integer), US modify
  accepts price only (`400 us-modify-quantity-not-supported`). `order modify` requires `--type` so a limit order is
  never turned into a market order by default. `409 opposite-pending-order-exists` blocks an order while an opposite
  open order exists on the same symbol (not for conditional orders).
- **Conditional orders**: SINGLE / OCO (both SELL, first trigger > price > second trigger, LIMIT only) / OTO (BUY then
  SELL, LIMIT only); one OCO/OTO per symbol. KR triggers fire in the KRX regular session only, US in every session.
  Modify replaces the whole order and returns a new `conditionalOrderId` (WATCHING/PAUSED only); cancel (204) leaves
  orders it already placed alive. `expireDate` at most one year ahead.
- **Idempotency**: `clientOrderId` (≤ 36 `[A-Za-z0-9_-]`) is valid for 10 minutes (`409 request-in-progress`,
  `422 idempotency-key-conflict`).
- **Time**: every timestamp is ISO 8601 with `+09:00`; date filters (`from`/`to`/`until`) are KST dates (US market
  calendar `date` is the US local date). Candles are newest first; `before` is inclusive and `nextBefore` equals the
  oldest returned bar (pages overlap by one); `1m` timestamps are bar **end** times, `1d` the local midnight in KST.
- **Pagination**: `nextCursor`/`hasNext` (orders CLOSED, transactions, conditional orders), `nextBefore` (candles),
  `nextUntil` (trend series). `GET /orders?status=OPEN` returns everything and ignores `limit`/`cursor`.
- **Errors**: BFF `{error:{requestId,code,message,data}}`; edge `{error:{referenceId,code,message}}`; token endpoint
  OAuth2 `{error,error_description}` (`invalid_client` = wrong value, `invalid_request` = malformed/missing). All map to
  `TossApiError` (an `ExchangeError` with `status`, `requestId` — falling back to the `X-Request-Id` / `referenceId` /
  `x-amz-cf-id` header — `data`, and `retryAfter`).
- **Rate limits** (per client × group, req/s): AUTH 5, ACCOUNT 1, ASSET 5, TRANSACTION 5, STOCK 5, STOCK_ALL 1,
  STOCK_TRADING_TREND 10, MARKET_INFO 3, MARKET_DATA 15, MARKET_DATA_CHART 20, RANKING 5, MARKET_INDICATOR(_PRICE) 10,
  MARKET_INDICATOR_CHART 5, SECTOR 5, SECTOR_RANKING 5, ORDER 10, ORDER_HISTORY 5, ORDER_INFO 6 (3 at 09:00–09:10 KST),
  CONDITIONAL_ORDER 5, CONDITIONAL_ORDER_HISTORY 10; suspicious IP ranges 1/s. `X-RateLimit-Limit/Remaining/Reset` on
  every response (exposed as `client.lastRateLimit`, also from 429s), `Retry-After` on 429. 429 → wait
  `max(Retry-After, 1 s → 2 s → 4 s backoff + jitter)`, 2 retries (any method; a 429 was not processed); a
  `Retry-After` above `maxRetryWaitMs` (30 s) is thrown with `retryAfter` instead.
- **WebSocket**: 2 connections per account (a third kicks the oldest), 100 topics per connection (`codes` summed),
  5 declarations/s (`rate-limit-exceeded` → re-declare after ~1 s, no Retry-After), server closes after 180 s without
  client frames (text `PING` every 60 s). No snapshot on subscribe. Market data is lossy; personal channels are
  lossless only within one connection (and dropped after 2 s of backpressure) — resync via REST after a reconnect.
- **Environments**: production only (`https://openapi.tossinvest.com`); no testnet/sandbox is documented.

## Excluded

- Behaviour behind credentials is **not verifiable** here: every authenticated REST call, order placement, real token
  issuance and an authenticated WebSocket session. Request shapes follow the spec and its examples; response types
  are generated from the spec and diffed field by field.
- KR tick-size tables are **not in the API** (no endpoint publishes them; ETF/ETN grids differ) — validation is left to
  the server, whose `400 invalid-request` carries the valid tick in `data`.
- Order types the Open API cannot place (pre/after-hours closing-price orders, reserved orders) are **not in the API**;
  such orders do not appear in `GET /orders` either.
- Wallet (deposit/withdraw/transfer/FX conversion), sub-accounts and API-key management are **not in the API** (keys
  and allowed IPs are managed in WTS → 설정 → Open API).
- Options/bonds appear only as transaction rows (`assetClass`); there is no trading endpoint for them (**not in the API**).

## Verification

- Offline: `npx vitest run src/exchanges/toss` → **98 passed** (+4 live-only skipped) across `builders`, `client`,
  `commands`, `stream`, `token` tests. `LIVE=1` also runs the 4 live tests, which passed. `npx tsc --noEmit` prints nothing for this folder.
- Live tests (no keys involved): unauthenticated `GET /api/v1/prices` → 401 `edge-blocked` with `referenceId`;
  `GET /oauth2/jwks` → RS256 keys + AUTH rate-limit headers; unknown path → BFF 404 `not-found` with `requestId`;
  WebSocket handshake with a bogus token → HTTP 401, `connect()` refreshes once then rejects.
- Dry-run sweep: `SWEEP_ONLY=toss LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts` → **8/8 write commands
  reached** the preview (`order create|modify|cancel`, `conditional create|modify|cancel`, `auth refresh`, `raw POST`)
  with **zero network requests**; offline run also passes. Fixture: `__tests__/dry-run.fixture.ts` (argv only).
- Signature/credential probes (throwaway values generated on the spot; nothing can move funds), 2026-12-05:
  1. `issueToken` with a random `client_id`/`client_secret` → `401 invalid_client` "Client authentication failed:
     client_id" — the form body is parsed as sent (a malformed body would be `400 invalid_request`).
  2. Same with an empty `client_secret` → `400 invalid_request` "OAuth 2.0 Parameter: client_secret" — OAuth2 error
     shape mapped to `TossApiError`.
  3. Probe 1 repeated to check the header fallback → `requestId` taken from the `X-Request-Id` header.
  4. WebSocket handshake with a bogus bearer token (`not-a-token`) → HTTP 401 (also the live test above).
