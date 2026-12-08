# Bithumb coverage

Sources (all read 2026-12-05):
- https://apidocs.bithumb.com — Open API v2.1.5 (JWT): the `llms.txt` index and all 80 pages it lists (15 guide pages
  incl. auth, error codes, rate limits, FAQ; the API reference overview; 42 REST reference pages with their embedded
  OpenAPI blocks and code samples; 12 WebSocket pages) plus all 29 changelog entries (`/changelog?page=1..3`).
- https://apidocs.bithumb.com/v2.1.0 — previous JWT order endpoints (`POST /v1/orders`, `DELETE /v1/order`).
- https://apidocs.bithumb.com/v1.2.0 — legacy API 1.0 (HMAC): its 19 pages (17 operations) plus
  `docs/인증-헤더-만들기`. Used only for what the JWT API lacks.

Host `https://api.bithumb.com` (paths carry their version), WebSocket `wss://ws-api.bithumb.com`.

Legend: **live** = real public API (`LIVE=1` tests and/or CLI smoke run) · **unit** = method/path/query/body/signature
asserted offline with stubbed `fetch` · **dry** = CLI flags → payload asserted via dry run (and the dry-run sweep) ·
**cli** = CLI flags → request asserted with stubbed `fetch` · **no-keys** = signed, never sent (no credentials).

## Inventory

Docs: 42 REST operations (11 public + 31 private) in v2.1.5, 2 more in v2.1.0, 5 WebSocket streams, 17 legacy
operations. Implemented: all 42 + 2 JWT REST operations, all 5 streams, 8 legacy operations (what the JWT API lacks)
plus a generic signed legacy call. 52 CLI commands (15 write commands).

### Auth / transport
| Feature | Where | Verified |
|---|---|---|
| JWT HS256 `{access_key, nonce (uuid), timestamp (ms), query_hash?, query_hash_alg: SHA512}`; no params → no hash | `signing.ts` `createBithumbToken` | unit: tokens equal `jsonwebtoken@9.0.2` output (`noTimestamp`), recomputed 2026-12-05 |
| query_hash over the *unencoded* `k=v` string in request order, for GET/DELETE queries and POST JSON bodies alike | `bithumbHashSource` | unit: docs samples (order body, `GET /v1/orders`, history ISO times) |
| Arrays `key[]=v`; batch objects `key[i][field]=v` | `bithumbHashSource` | unit: docs batch sample hash recomputed independently |
| Wire query: values percent-encoded, `[]` literal; POST JSON with `Content-Type: application/json; charset=utf-8`; DELETE uses the query | `encodeBithumbQuery`, `send` | unit |
| Errors: non-2xx `{error:{name,message?}}` → `ExchangeError(code=name, status)`; 2xx `{error}` too; legacy `status≠0000` | `toBithumbError`, `checkEnvelope`, `unwrapLegacy` | unit, live |
| `x-ratelimit-remaining/-burst-capacity/-replenish-rate/-requested-tokens` → `client.lastRateLimit` | `parseBithumbRateLimit` | unit, live |
| Trade `sequential_id` > 2^53 kept exact (string) — REST and WebSocket | `json.ts` via `requestRaw(responseType:'text')` | unit, live (cursor pagination, WS) |
| Legacy HMAC: form `endpoint=…&…`, `Api-Sign = base64(hex(HMAC-SHA512("endpoint;body;nonce")))`, `api-client-type: 2`, `Api-Nonce` ms | `bithumbLegacy*` | unit: docs sign-string example; signature equals `crypto-js` output |

### Public (v2.1.5)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /v1/market/all `isDetails` | `getMarkets(isDetails?)` | `market list [--no-details]` | live |
| GET /v1/candles/minutes/{1,3,5,10,15,30,60,240} `market,to,count` | `getCandles('minutes')` | `market candles -i 1m…240m` | live |
| GET /v1/candles/days (+`convertingPriceUnit`) | `getCandles('days')` | `market candles -i 1d [--converting-price-unit KRW]` | live |
| GET /v1/candles/weeks · months | `getCandles('weeks'\|'months')` | `-i 1w` · `-i 1M` | live |
| GET /v1/trades/ticks `market,to,count,cursor,daysAgo` | `getTrades` | `market trades` | live |
| GET /v1/ticker `markets` (≤ 200) | `getTicker` | `market ticker` (checks ≤ 200) | live |
| GET /v1/orderbook `markets` | `getOrderbook` | `market orderbook` | live |
| GET /v1/market/virtual_asset_warning | `getWarnings` | `market warnings` | live |
| GET /v1/notices `count` (1-20) | `getNotices` | `market notices` | live |
| GET /v2/fee/inout/{currency\|ALL} | `getFees` | `wallet fees [currency]` | live |

### Private — assets, orders, TWAP (v2.1.5; v2.1.0 where noted)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /v1/accounts | `getAccounts` | `account balances` | unit |
| GET /v1/orders/chance `market` | `getOrderChance` | `account order-chance` | unit |
| POST /v2/orders `market,side,order_type,price,volume,client_order_id,time_in_force` | `createOrder` | `order create -s KRW-BTC` (limit/market/best, `--tif`, `--client-id`) | unit, dry |
| POST /v2/orders/batch `batch_orders[≤30]` | `createOrders` | `order create-batch --orders <json>` (per-entry rules, duplicate client ids rejected) | unit, dry |
| GET /v1/order `uuid` \| `client_order_id` | `getOrder` | `order get --uuid/--client-id` | unit |
| GET /v1/orders `market,state,states[],uuids[],client_order_ids[],page,limit,order_by` | `listOrders` | `order list` (state/states exclusive, ≤ 100 ids, watch not mixed) | unit, cli |
| POST /v2/orders/search `order_ids[]\|client_order_ids[] (≤100),market,order_by` | `searchOrders` | `order get-many --ids/--client-ids [-s]` | unit, cli |
| GET /v2/orders/pending `market,state,limit,order_by,next_key` | `getPendingOrders` | `order open [--cursor]` | unit, cli |
| GET /v2/orders/history `market,state\|states[],start_time,end_time,limit(≤1000),order_by,next_key` | `getOrderHistory` | `order closed --start/--end` (epoch ms; ≤ 7 days checked) | unit, cli |
| DELETE /v2/order `order_id\|client_order_id` | `cancelOrder` | `order cancel --id/--client-id` | unit, dry |
| POST /v2/orders/cancel `order_ids[]\|client_order_ids[] (≤30)` | `cancelOrders` | `order cancel-many --ids/--client-ids` | unit, dry |
| POST /v1/orders (v2.1.0, `ord_type`) | `createOrderV1` | — library only | unit |
| DELETE /v1/order `uuid` (v2.1.0) | `cancelOrderV1` | — library only | unit |
| POST /v1/twap `market,side,volume,price,duration(300-43200),frequency(15\|20\|30\|60\|120)` | `createTwapOrder` | `twap create` | unit, dry |
| GET /v1/twap `market,uuids[],state,next_key,limit,order_by` | `listTwapOrders` | `twap list` | unit, cli |
| DELETE /v1/twap `algo_order_id` | `cancelTwapOrder` | `twap cancel <id>` | unit, dry |

### Private — withdrawals, deposits, service (v2.1.5)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /v1/withdraws `currency,state,uuids[],txids[],page,limit,order_by` | `listWithdrawals` | `wallet withdrawals` | unit |
| GET /v1/withdraws/krw | `listKrwWithdrawals` | `wallet krw-withdrawals` | unit, cli |
| GET /v1/withdraw `currency,uuid,txid` | `getWithdrawal` | `wallet withdrawal` | unit, cli |
| GET /v1/withdraws/chance `currency,net_type` | `getWithdrawChance` | `wallet withdraw-chance` | unit |
| POST /v1/withdraws/coin (travel-rule receiver fields) | `withdrawCoin` | `wallet withdraw` (docs required-field table enforced) | unit, dry |
| DELETE /v1/withdraws/coin `withdrawal_id` | `cancelWithdrawal` | `wallet cancel-withdrawal <id>` | unit, dry |
| POST /v1/withdraws/krw `amount,two_factor_type` | `withdrawKrw` | `wallet withdraw-krw` | unit, dry |
| GET /v1/withdraws/coin_addresses | `listWithdrawalAddresses` | `wallet withdraw-addresses` | unit |
| GET /v1/deposits `currency,state (20 documented values),uuids[],txids[],…` | `listDeposits` | `wallet deposits` | unit, cli |
| GET /v1/deposits/krw | `listKrwDeposits` | `wallet krw-deposits` | unit |
| GET /v1/deposit `currency,uuid,txid` | `getDeposit` | `wallet deposit` | unit |
| POST /v1/deposits/generate_coin_address `currency,net_type` | `createDepositAddress` | `wallet create-deposit-address` | unit, dry |
| GET /v1/deposits/coin_addresses | `listDepositAddresses` | `wallet deposit-addresses` | unit |
| GET /v1/deposits/coin_address `currency,net_type` | `getDepositAddress` | `wallet deposit-address` | unit |
| POST /v1/deposits/krw `amount,two_factor_type` | `depositKrw` | `wallet deposit-krw` | unit, dry |
| GET /v1/status/wallet | `getWalletStatus` | `wallet status` | unit |
| GET /v1/api_keys | `listApiKeys` | `account api-keys` | unit |

### Legacy API 1.0 (HMAC) — only what the JWT API lacks
| Endpoint | Why | Client | CLI | Verified |
|---|---|---|---|---|
| POST /trade/stop_limit | stop-limit ("자동 주문", `watch` state) cannot be created via JWT | `placeStopLimitOrder` | `order stop-limit` | unit, dry |
| POST /trade/cancel | documented cancel for legacy/stop-limit order ids | `legacyCancelOrder` | `order legacy-cancel` | unit, dry |
| POST /trade/market_buy · market_sell | market buy by coin *quantity* (JWT buys by total amount only) | `legacyMarketBuy` · `legacyMarketSell` | `order legacy-market` | unit, dry |
| POST /info/user_transactions | fills with per-fill fees + deposits/withdrawals in one feed | `getUserTransactions` | `account transactions <market>` | unit, cli |
| POST /info/account | member id, sign-up time, trade fee | `getLegacyAccount` | `account legacy-info <market>` | unit |
| POST /info/ticker | the member's own 24 h trade stats, 1/7-day volume | `getLegacyMemberTicker` | `account legacy-ticker <market>` | unit, cli |
| GET /public/candlestick/{BASE}_{QUOTE}/{interval} | 6h / 12h candles (JWT has 1m…240m, day, week, month) | `getLegacyCandlestick` | `market legacy-candles -i 6h` | unit, cli, live |
| any other legacy endpoint | | `legacyRequest(endpoint, params)` | `raw POST <endpoint> --legacy` (`/info/*` reads, others dry run) | unit, cli |

### WebSocket (`stream`, NDJSON, `--count` / `--duration`, `--format DEFAULT|SIMPLE`)
| Stream | Endpoint | CLI | Verified |
|---|---|---|---|
| ticker · trade (`isOnlySnapshot` / `isOnlyRealtime`) | wss://ws-api.bithumb.com/websocket/v1 | `stream ticker` · `stream trade` | live |
| orderbook (`level`, `CODE.N` unit count) | /websocket/v1 | `stream orderbook [--level]` | live |
| myOrder (v2 spec, `codes` optional) | /websocket/v2/private (JWT `Authorization` header) | `stream my-order [markets]` | unit (subscription), no-keys |
| myAsset | /websocket/v2/private | `stream my-asset` | no-keys |

PING frame every 30 s (server idle timeout ≈ 120 s); `{"status":"UP"}` dropped; `{error:{name,message}}` frames →
`BithumbWsError` (WRONG_FORMAT, NO_TICKET, NO_TYPE, NO_CODES, INVALID_PARAM, TOO_MANY_CODES); handshake failures (429)
surfaced; `permessage-deflate` requested. Codes are upper-cased by the CLI (docs: "대문자로 요청", request in upper case).

### Helpers
`bithumbTickSize` / `roundBithumbPrice` / `bithumbOffsetPrice` (`ticks.ts`) — decimal-exact KRW tick table. unit.

## Not in the official docs
| Behaviour | Source | Why kept |
|---|---|---|
| `GET /v1/notices` is sent to `feed-api.bithumb.com`, not `api.bithumb.com` | live probe 2026-12-06: `api.bithumb.com/v1/notices` answers 302 to `https://feed-api.bithumb.com/v1/notices`, which serves the documented body | The client never follows a redirect (a redirect could carry a signed request elsewhere), so the request goes straight to the host that serves it. A caller's own `baseUrl` is used as given. |
| HTTP 200 with `{"error":{"name":404,"message":"Code not found"}}` (unknown market on /v1/ticker) | live probe 2026-12-05 | `checkEnvelope` turns it into ExchangeError instead of returning an error object as data |
| 401 bodies without `message`: `{"error":{"name":"invalid_jwt"}}` (JWT), `{"error":{"name":"invalid api key"}}` (legacy, no Api-* headers) | live probe 2026-12-05 (unsigned requests, no credentials) | message falls back to `HTTP <status>`; status kept for the auth hint |
| `x-ratelimit-*` headers: public burst/replenish 150, private and legacy 140 | live probe 2026-12-05 | exposed as `lastRateLimit` for callers that pace themselves |
| Orderbook stream `codes: ["KRW-BTC.3"]` returns 3 units | docs example only (unexplained); live probe 2026-12-05 | passed through verbatim |
| Orderbook `level` 10 / 1000 accepted on KRW-BTC, 100000 → `WRONG_FORMAT` | live probe 2026-12-05 | documented in `--level` help; the server error is surfaced |
| WebSocket trade `sequential_id` is 19 digits and differs from REST (changelog: unified 2026-12-17) | live probe 2026-12-05 | both parsed losslessly |
| Legacy candlestick accepts `1mm` (OpenAPI block) and `1MM` (prose) | live probe 2026-12-05 | CLI offers `1mm` |
| KRW tick table (≥1,000,000 → 1000 … <1 → 0.0001) | production observation | the docs publish no tick table; used only by the helper functions, never applied implicitly |
| Legacy form body encoded with `URLSearchParams` (space → `+`) | design choice | docs' Java sample uses an encodeURIComponent variant; identical for the alphanumeric/decimal values the commands send, and the signed bytes always equal the sent body |
| Undocumented but live: `POST /info/balance`, `POST /trade/btc_withdrawal`, `GET /public/withdraw/minimum/{c}`, `GET /public/assetsstatus/{c}` | production observation; live probe 2026-12-05 | not wrapped (JWT equivalents exist); reachable via `raw` |

## Exchange-specific semantics
- **Markets** `QUOTE-BASE` (`KRW-BTC`, `BTC-ETH`); 487 KRW + 13 BTC markets (2026-12-05). Legacy calls split it into
  `order_currency=BTC`, `payment_currency=KRW` (`splitBithumbMarket`).
- **Order types** (`order_type`, formerly `ord_type`): `limit` (price + volume), `price` = market **buy** by total quote
  amount (`price`), `market` = market **sell** by `volume`, `best` = best-price limit (KRW only, `time_in_force` ioc|fok
  required; buy takes total amount in `price`, sell takes `volume`). `time_in_force` ioc|fok|post_only on limit (KRW
  only); IOC/FOK never rest (`done`/`cancel`), post_only at a taker price → `cancel` (`cancel_type: tif_cancel`).
  CLI: `--qty` + `--price` (limit), `--amount` (market/best buy), `--qty` (market/best sell).
- **IDs**: `order_id` = the old `uuid` (GET /v1/order still names it `uuid`). `client_order_id` 1–36 chars
  `[A-Za-z0-9_-]`, unique per member; on GET/DELETE with both ids the server id wins.
- **STP**: self-trades cancel the incoming (taker) order (`stp_type: cancel_taker`, `cancel_type: stp_cancel`).
- **Batch** create/cancel: HTTP 200 even when items fail — success items carry `order_id`, failures `name`/`message`
  (create) or `success[]`/`fail[]` (cancel). A repeated `client_order_id` inside one batch fails every repeat. Batch
  endpoints are limited to 20 requests/s per IP.
- **Pagination**: v1 lists are page-based (`page`, `limit` ≤ 100); `/v2/orders/pending`, `/v2/orders/history` and
  `/v1/twap` use `next_key` / `has_next` (`--cursor`). History: ≤ 7-day window (defaults: now-7d … now), `end_time`
  is exclusive below the second; `watch` orders cancelled before triggering never appear.
- **Times**: `start_time`/`end_time` epoch ms (recommended) or ISO-8601 with zone; candle `to` is KST
  `yyyy-MM-dd HH:mm:ss`; trades `to` is KST `HHmmss`, `daysAgo` 1–7. Trade `sequential_id` is the trades cursor.
- **TWAP**: KRW markets; buy = total KRW in `price`, sell = `volume`; market child orders every `frequency` s for
  `duration` s; max 1,000,000,000 KRW per TWAP (2026-02-20 notice); child orders cannot be cancelled individually.
- **Withdrawals**: required receiver fields by type (internal · CODE ID Connect · CODE personal · CODE corporate ·
  WHITELIST) are enforced by the CLI; first withdrawal to an exchange may fail with 422
  `travel_rule_consent_required` + `consent_url` (consent only on web/app). KRW deposit/withdraw need `kakao` 2FA.
- **Rate limits** (per IP and category): public 150/s per category (candles, orderbook, ticker, trades, other);
  private 140/s per category (order, cancel, other); batch create/cancel 20/s. Exceeding blocks the IP (public 1 min,
  private info 5 min, trade 10 min; failed calls count).
- **WebSocket**: 10 connection attempts/s per IP (429, possible 10-min block); public subscribe messages 5/s and
  100/min; from 2026-12-29 at most 250 codes per public session (summed over ticker/trade/orderbook, `TOO_MANY_CODES`).
  Private v1 (`/websocket/v1/private`) is deprecated, end date postponed.
- **Legacy**: `api-client-type: 2` (`;` separator), `Api-Nonce` in ms (server rejects > 20 s skew), allowed-IP
  registration mandatory since 2026-07-31; legacy fill history returns `order_balance`/`payment_balance` as `0` since
  2026-08-20. API keys expire one year after issue.
- Prices/quantities are decimal strings end to end (`parseDecimal`, `decimal.js` in `ticks.ts`).

## Excluded
- Private WebSocket v1 `/websocket/v1/private` (deprecated, replaced by v2) — *out of scope*; still reachable from the
  library with `openBithumbStream({ url, headers, request })`.
- Legacy endpoints superseded by the JWT API: `/info/orders`, `/info/order_detail`, `/info/wallet_address`,
  `/trade/place`, `/public/ticker/{c}_{q}` (+ `ALL_{q}`), `/public/orderbook/{c}_{q}` (+ `ALL_{q}`),
  `/public/transaction_history` — *out of scope (reachable via raw)*: `raw POST /info/orders --legacy`, `raw GET /public/ticker/ALL_KRW`.
- Undocumented legacy endpoints (`/info/balance`, `/trade/btc_withdrawal`, `/public/withdraw/minimum`,
  `/public/assetsstatus`) and the legacy WebSocket `pubwss.bithumb.com` — *not in the API (current docs)*; raw reaches the REST ones.
- API-key creation/deletion, sub-accounts, margin, futures, lending/staking/savings deposits — *not in the API*.
- AI trade kit (Bithumb's own CLI/MCP/Skills) and the CCXT guide — *not in the API* (tooling, no endpoints).
- Signed endpoints and private streams — *not verifiable* without credentials; verified offline only (unit/dry).

## Verification
- Offline: 54 tests (`signing` 11, `client` 20, `cli` 23) — fixed signing vectors (JWT tokens equal `jsonwebtoken@9.0.2`,
  legacy Api-Sign equals `crypto-js`, docs hash samples recomputed with Node `crypto`), every endpoint's
  method/path/query/body/hash, error/status mapping, rate-limit parsing, flag → payload for every write command and the
  main read commands, validation stopping before any request.
- Live (`LIVE=1`, public only): 11 tests — markets, ticker, orderbook (multi-market), candles minutes/days/weeks/months,
  trades (cursor, daysAgo), warnings, notices, fees, rate-limit headers, legacy 6h/12h candlestick and its 5500 error,
  WebSocket ticker snapshot, orderbook `CODE.N`, trade `sequential_id`.
- Dry-run sweep (`SWEEP_ONLY=bithumb LIVE=1`): 15/15 write commands (incl. `raw`) reach the preview, 0 requests and
  0 WebSocket messages sent, nothing skipped. Fixture: argv for `order create-batch`.
- CLI smoke (2026-12-05): `market legacy-candles`, `market candles -i 1w`, `market trades`, `market list`,
  `stream trade|orderbook` (incl. `KRW-BTC.3`, `--level 10|1000|100000`).
- Signature-acceptance probes: none. Both APIs are HMAC (JWT HS256 / HMAC-SHA512), so a generated key proves nothing.
  The unauthenticated requests listed under "Not in the official docs" carried no credentials.
