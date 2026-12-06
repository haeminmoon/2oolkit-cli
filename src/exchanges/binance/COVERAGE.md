# Binance — coverage

Audited **2026-12-05** against the current official docs. Sources, in order of authority:
- Spot: `github.com/binance/binance-spot-api-docs` (CHANGELOG "Last Updated 2026-12-03"): `rest-api.md`, `web-socket-api.md`,
  `web-socket-streams.md`, `user-data-stream.md`, `enums.md`, `fix-api.md` (Ed25519 vector), `testnet/`, `demo-mode/`.
- USDⓈ-M / COIN-M / Wallet / Sub-account: developers.binance.com pages (General Info, WebSocket API General Info,
  WebSocket market streams + "Important WebSocket Change Notice", Common Definition, derivatives change log to 2026-12-03).
- Machine-readable inventory: Binance's official connector `github.com/binance/binance-connector-js` v35.0.2 (commit of
  2026-12-04), whose REST / WebSocket API modules are generated from the OpenAPI specs that render the docs. Every
  endpoint, parameter, mandatory flag and enum of the five products below was extracted from it into
  `__tests__/doc-params.json`, which the tests check the code against (see Verification).

Products: Spot (REST, WebSocket API, streams, user data), Margin, USDⓈ-M, COIN-M, European options, Portfolio Margin
(+ Pro), algo (TWAP/VP), convert, Wallet, Sub-account; plus `stream`, `wsapi`, `raw`, signing and the shared
transport. Margin / options / PM / algo / convert were added in this audit from their own OpenAPI schemas (sources
under "Endpoints → Margin, European options, Portfolio Margin (+ Pro), algo, convert").

## Inventory

| Product | Documented | Implemented (client) | CLI | Notes |
|---|---|---|---|---|
| Spot REST `/api/v3` | 48 | 48 | 48 | incl. deprecated `POST /api/v3/order/oco` (`orderlist oco-legacy`) |
| USDⓈ-M REST `/fapi`, `/futures/data` | 95 | 95 | 95 | incl. `GET /fapi/v1/pmAccountInfo` (portfolio-margin section of the USDⓈ-M docs) |
| COIN-M REST `/dapi`, `/futures/data` | 70 | 70 | 70 | |
| Wallet `/sapi` | 50 | 49 | 49 | cloud-mining history excluded (mining) |
| Sub-account `/sapi` | 50 | 50 | 50 | incl. API-key management, managed sub-accounts, sub-account margin |
| Spot WebSocket API | 55 methods | 55 | `wsapi call spot <method>` | `BinanceSpotWsApi` |
| USDⓈ-M WebSocket API | 18 + `session.*` ×3 | 21 | `wsapi call futures <method>` | `BinanceFuturesWsApi` |
| COIN-M WebSocket API | 12 + `session.*` ×3 | 15 | `wsapi call coinm <method>` | `BinanceCoinmWsApi` |
| Market streams | every documented channel (by name) | spot / USDⓈ-M (routed) / COIN-M | `stream spot|futures|coinm` | |
| User data streams | spot WS-API subscription, UM/CM listenKey | all | `stream user`, `stream listen-key` | |
| Margin `/sapi/v1|v2/margin/*` | 70 + listen token | 71 | 71 | `margin` |
| European options `/eapi` | 44 | 44 | 44 | `options` |
| Portfolio Margin `/papi` | 114 | 114 | 114 | `pm` |
| Portfolio Margin Pro `/sapi/v1/portfolio/*` | 25 | 25 | 25 | `pm pro` |
| Algo `/sapi/v1/algo/*` | 12 | 12 | 12 | `algo` |
| Convert `/sapi/v1/convert/*` | 9 | 9 | 9 | `convert` |

Before this audit: 275 REST methods (spot, futures, wallet, sub-account only), no WebSocket API methods (only the spot
user-data subscription), 263 CLI commands. After: 587 REST methods (312 + 275 for the added products), 91 WebSocket
API methods, **586 CLI commands (185 state-changing)**.

## Clients (library)

| Class | Host / prefix | Notes |
|---|---|---|
| `BinanceSpotClient` | `api.binance.com` `/api/v3` | optional `timeUnit: 'MICROSECOND'` (`X-MBX-TIME-UNIT`) |
| `BinanceFuturesClient` | `fapi.binance.com` `/fapi`, `/futures/data` | USDⓈ-M |
| `BinanceCoinmClient` | `dapi.binance.com` `/dapi`, `/futures/data` | COIN-M |
| `BinanceWalletClient` | `api.binance.com` `/sapi` | prod only (refuses testnet/demo before sending) |
| `BinanceSubAccountClient` | `api.binance.com` `/sapi` | prod only |
| `BinanceSpotWsApi` / `BinanceFuturesWsApi` / `BinanceCoinmWsApi` | `ws-api…/ws-api/v3`, `ws-fapi…/ws-fapi/v1`, `ws-dapi…/ws-dapi/v1` | one socket, request/response by id; `call(method, params)` + one typed method per WS method |
| `BinanceMarginClient` | `api.binance.com` `/sapi` | cross + isolated margin, special keys, listen keys / token |
| `BinanceOptionsClient` | `eapi.binance.com` `/eapi` | European options; lossless JSON (ids > 2^53) |
| `BinancePortfolioMarginClient` / `BinancePortfolioMarginProClient` | `papi.binance.com` `/papi` / `api.binance.com` `/sapi/v1/portfolio` | PM is prod-only |
| `BinanceAlgoClient` / `BinanceConvertClient` | `api.binance.com` `/sapi/v1/algo`, `/sapi/v1/convert` | |
| `BinanceClient` | — | facade `.spot .futures .coinm .wallet .subaccount .margin .options .pm .pmPro .algo .convert`, one signer; `creds.futures` overrides the key of the futures clients; `.wsApi(product)` |

Transport (`base.ts`): security NONE / KEY (`X-MBX-APIKEY`: USER_STREAM, MARKET_DATA) / SIGNED (TRADE, USER_DATA:
`timestamp` + optional `recvWindow` + `signature`, all in the query string so the signature covers exactly the bytes
sent) / SIGNED with a form body (`signedBody`, only where the docs forbid a param in the query: `publicKey` of
"Create Sub-account API Key V2"; signature over `query + body`, appended to the body) / MARKET_DATA-optional
(`marketData`: key header when configured). `syncTime()` / `autoSyncTime` / `timeOffsetMs`; `lastRateLimit`
(`x-mbx-used-weight-*`, `x-mbx-order-count-*`, `x-sapi-used-*`); `{code,msg}` error bodies and 2xx `{code<0,msg}` →
`BinanceApiError` (an `ExchangeError` carrying `code`, `data` and the HTTP `status`: 429 rate limit, 418 IP ban, 409
cancel-replace partial success, 5xx unknown execution status).

Signing (`signing.ts`): HMAC-SHA256 (hex), RSA PKCS#1 v1.5 / SHA-256 (base64), Ed25519 (base64), key type taken from
the PKCS#8 PEM (also accepted: bare base64 body, `\n`-escaped PEM, encrypted PEM + passphrase). REST payload =
percent-encoded query in send order (non-ASCII percent-encoded before signing); mixed query + body = `query + body`
without separator; WebSocket API payload = params sorted by name, `k=v` unencoded UTF-8, `&`-joined. Arrays/objects
(`symbols`, `permissions`, `batchOrders`, `orderIdList`, `filter`) are compact JSON; `orderArgs` of move-position is
sent as indexed fields `orderArgs[i].symbol|quantity|positionSide` (the encoding its docs specify).

Environments (`env`): `prod`; `testnet` = Spot Testnet `testnet.binance.vision` (REST, `ws-api.testnet.binance.vision`,
`stream.testnet.binance.vision`) + futures `demo-fapi` / `demo-dapi` / `demo-fstream` / `demo-dstream` + futures
WebSocket API `testnet.binancefuture.com/ws-fapi|ws-dapi/v1`; `demo` = Spot Demo Mode `demo-api.binance.com`,
`demo-ws-api.binance.com`, `demo-stream.binance.com` + the same futures hosts. `/sapi` exists only on prod.

## CLI

`2oolkit binance <group> …` — 586 commands (185 state-changing, all `writeCommand` + `confirmWrite` before any
request). Spot / futures / coinm / wallet / subaccount / stream / wsapi / raw: 302 (81 write; every write takes
`--extra <json>` merged last and prints endpoint + native params); margin 74, options 47, pm 142, algo 12, convert 9
(104 write):

| Group | Commands |
|---|---|
| `spot market` | 19 — ping, time, exchange-info, execution-rules, depth, trades, historical-trades, block-trades, agg-trades, klines, ui-klines, avg-price, ticker-24h, trading-day, price, book-ticker, ticker (rolling), reference-price, reference-price-calc |
| `spot account` | 7 — info, commission, rate-limit, trades, prevented-matches, allocations, filters |
| `spot order` | 10 — create (all 7 types, pegged, `--test`, `--compute-commission`), cancel, cancel-all, cancel-replace, amend (keep priority), sor (`--test`), get, open, all, amendments |
| `spot orderlist` | 10 — oco, oto, otoco, opo, opoco, oco-legacy, cancel, get, all, open (leg flags `--above-*`, `--below-*`, `--working-*`, `--pending-*`, `--pending-above-*`, `--pending-below-*`) |
| `futures market` | 33 — incl. mark-price/funding, OI + history, ratios, taker volume, basis, continuous/index/mark/premium klines, rpi-depth, delivery-price, index-info, asset-index, insurance-balance, adl-risk, trading-schedule; `price --v1` |
| `futures account` | 23 — info/balance (v3, `--v2`), config, symbol-config, rate-limit, brackets, position-mode (+set), multi-assets-mode (+set), income, api-trading-status, commission, fee-burn (+set), download-id/link ×3, pm-account-info, sign-tradfi-contract |
| `futures order` | 21 — create (LIMIT/MARKET, `--test`), batch, modify, modify-batch, cancel, cancel-batch, cancel-all, countdown-cancel-all, get, get-open, open, all, trades, amendments, force-orders, algo-create/-cancel/-cancel-all/-get/-open/-all |
| `futures position` / `futures convert` | 6 / 4 |
| `coinm market` / `account` / `order` / `position` | 26 / 14 / 21 / 6 — same shape, pair-based where the API is (`--pair`, `--contract-type`) |
| `wallet` | 35 — coins, deposit address(es), deposits, credit-apply, withdraw, withdrawals, whitelist, quota, transfer(s), funding, assets, balances, asset-detail, trade-fee, dividends, dust ×5, bnb-burn, delegation-history, delist-schedule, open-symbols, asset-tags, account-info/-status, api-trading-status, api-permissions, snapshot, fast-withdraw, address-verifications |
| `wallet travel-rule` | 12 — requirements, countries, regions, vasps, withdraw, withdrawals (`--v2`), deposits, deposits-v2, deposit-questionnaire(-v2), broker-withdraw, broker-deposit-questionnaire |
| `subaccount` | 27 — list, create, status, enable-futures, enable-options, stats, assets (`--v4`), spot-summary, futures-account/-summary/-positions (`--v1`), deposit-address, deposits, transfer(s), futures-transfer, futures-internal-transfer(s), spot-transfers, to-master, to-sub, my-transfers, margin-account, margin-summary, margin-transfer, move-position(-history) |
| `subaccount api-key` | 7 — list, create (v2, `--v1`), delete, permissions, ip-list, ip-add, ip-delete |
| `subaccount managed` | 11 — list, assets, futures-assets, margin-assets, snapshot, deposit-address, deposit, withdraw, transfers-investor, transfers-trading-team, transfers-sub |
| `stream` | 7 — `spot|futures|coinm <streams...>` (NDJSON, `--count`, `--duration`, spot `--time-unit`), `user <spot|futures|coinm>`, `listen-key create|keepalive|close <futures|coinm>` |
| `wsapi` | 2 — `methods [product]` (offline table), `call <product> <method> [--params json]` (read methods run, write methods are dry runs unless `--yes`) |
| `margin` / `options` / `pm` / `algo` / `convert` | see the notes below and the endpoint tables |
| `raw` | `raw <METHOD> <path> [--params json] [--private|--key] [--product futures|coinm]` — host from the path prefix (`/api` `/sapi` → spot host, `/fapi`, `/dapi`, `/eapi` → options, `/papi` → portfolio margin, `/futures/data` → `--product`); non-GET → dry run unless `--yes` |

### CLI notes (Margin, European options, Portfolio Margin (+ Pro), algo, convert)

- Groups: `margin {account,isolated,loan,market,special-key,order,orderlist,transfer,listen-key,stream}`,
  `options {account,market,block,mm,order,position,listen-key,stream,raw}`, `pm {account,um,cm,margin,listen-key,pro,stream,raw}`,
  `algo {futures,spot}`, `convert` (flat). 275 endpoint commands + 7 stream commands + 2 `raw`.
- `options raw` / `pm raw` reach `/eapi` / `/papi`; the top-level `binance raw` routes `/eapi` and `/papi` too.
- Write commands: every POST/PUT/DELETE is a `write` (dry run unless `--yes`), including listenKey create/keepalive/close
  and convert `quote` (a POST that only prices). `stream user|risk|token|pro` create their key without a preview, like
  the existing `binance stream user`.
- `--isolated` (margin) → native `"TRUE"`; where the docs make `isIsolated` mandatory (next-hourly-interest-rate,
  borrow-repay) the CLI sends `"FALSE"` when the flag is absent. `margin listen-key token --isolated` sends boolean `true`.
- Validation (exported, unit-tested): margin order types (`checkMarginOrder`), OCO stop-limit TIF, OTO/OTOCO leg rules
  incl. "trailing delta ⇒ leg price" (2026-06-15), options LIMIT-only + price/qty, option ids must be digits, batch ≤ 10,
  block legs ≤ 1, countdown 0 or ≥ 5000 ms, PM UM/CM order & algo rules (closePosition only with *_MARKET and without
  qty/reduce-only; `--price-match` not with `--price`), CM conditional rules, TWAP duration 300–86400 s, VP time limit,
  convert exactly one amount, "either X or Y" pairs from the docs (order / algo / strategy ids, `txId` or `--start` for
  loan records, isolated open orders need `--symbol`, PM CM trades `--symbol` xor `--pair`, asset-collection
  `--amount` with `--future-type`, special-key delete by key or name).


## Streams

| Product | URL used | Verified |
|---|---|---|
| spot market | `wss://stream.binance.com:9443/stream?streams=…[&timeUnit=MICROSECOND]` (testnet `stream.testnet.binance.vision`, demo `demo-stream.binance.com`) | live (incl. µs `timeUnit`) |
| USDⓈ-M market | `wss://fstream.binance.com/public/stream?…` for `@bookTicker` / `!bookTicker` / `@depth*` / `@rpiDepth`; `/market/stream?…` for everything else (aggTrade, markPrice, kline, continuousKline, tickers, forceOrder, compositeIndex, `!contractInfo`, assetIndex, `tradingSession`); mixed lists open one socket per route; > 1024 streams split | live (both routes, `tradingSession`) |
| COIN-M market | `wss://dstream.binance.com/stream?…` | live |
| USDⓈ-M user data | `POST /fapi/v1/listenKey` → `wss://fstream.binance.com/private/ws/<key>` or `/private/ws?listenKey=…&events=A/B`; keepalive every 30 min | URL + REST unit-tested; not run (needs a key) |
| COIN-M user data | `POST /dapi/v1/listenKey` → `wss://dstream.binance.com/ws/<key>` | URL + REST unit-tested; not run |
| spot user data | WebSocket API `userDataStream.subscribe.signature` (apiKey, timestamp, recvWindow, filter signed; any key type) or `session.logon` (Ed25519) + `userDataStream.subscribe` | request + signature unit-tested; not run |

### Streams (Margin, European options, Portfolio Margin (+ Pro), algo, convert)

| Stream | Helper | CLI | Verified |
|---|---|---|---|
| Options market streams, `wss://fstream.binance.com/{public,market}/stream?streams=…` (depth, bookTicker, optionTicker, optionTrade → `/public`; index, kline, optionMarkPrice, optionOpenInterest, !optionSymbol → `/market`) | `optionsStreamRoute`, `optionsStreamTargets` | `options stream market <streams…>` | unit routing; live: /public depth + /market mark price & index deliver; a /market stream on /public delivers nothing (probe 2026-12-05) |
| Options user data, `<root>/private/ws/<listenKey>` (listenKey `POST /eapi/v1/listenKey`) | `optionsUserStreamUrl` | `options stream user` | unit URL |
| Margin user data v2, `wss://fstream.binance.com/private/ws/<listenKey>` (`POST /sapi/v2/margin/listen-key`; cross + isolated events since 2026-11-24; `marginLevelChange`, `liabilityChange`) | `marginUserStreamUrl` | `margin stream user` | unit URL |
| Margin risk data stream (legacy v1 key), `wss://margin-stream.binance.com/ws/<listenKey>` | `marginRiskStreamUrl` | `margin stream risk` | unit URL |
| Margin listenToken: `POST /sapi/v1/userListenToken` → `userDataStream.subscribe.listenToken` on `wss://ws-api.binance.com:443/ws-api/v3` | `buildMarginListenTokenSubscribe` | `margin stream token` | unit request shape |
| Portfolio Margin user data, `wss://fstream.binance.com/pm/ws/<listenKey>` (`POST /papi/v1/listenKey`) | `pmUserStreamUrl` | `pm stream user` | unit URL |
| PM Pro, `wss://fstream.binance.com/pm-classic/ws/<listenKey>` (USDⓈ-M listenKey `POST /fapi/v1/listenKey`) | `pmProUserStreamUrl` | `pm stream pro` | unit URL |

Margin and PM market data use the spot / USDⓈ-M / COIN-M market streams (`binance stream spot|futures|coinm`);
the docs' "Margin / Portfolio Margin [Pro] WebSocket Market Streams" sections list no streams of their own.
Streams print NDJSON and stop after `--count` / `--duration`; listenKeys are kept alive every 30 min.

## WebSocket API

Request `{id, method, params}` → `{id, status, result|error, rateLimits}`; `rateLimits` kept in `lastRateLimits`
(`returnRateLimits: false` → `?returnRateLimits=false`). SIGNED methods get `apiKey`, `timestamp`, `recvWindow`
(configured default) and `signature`; after `session.logon` (Ed25519 only — refused locally for other key types)
`apiKey`/`signature` are omitted and `timestamp` kept. KEY methods (futures `userDataStream.*`, spot
`userDataStream.subscribe`) send `apiKey` only. Id-less error frames (revoked session, 401) go to `onError`, pushed
messages (`{subscriptionId, event}`, `serverShutdown`) to `onEvent`; a closed socket rejects pending requests.
Verified: frames unit-tested for every method (fake socket), signatures against the official HMAC example, Ed25519
verified with the public key; public methods called live (spot `time`/`depth`/`ticker.price`, USDⓈ-M
`depth`/`ticker.book`/`ticker.price`, COIN-M/spot `session.status`; spot testnet + futures testnet hosts).

### Spot (`BinanceSpotWsApi`, `wsapi call spot …`)

| WS method | Security | Typed method |
|---|---|---|
| `account.commission` | SIGNED | `accountCommission` |
| `account.rateLimits.orders` | SIGNED | `accountRateLimitsOrders` |
| `account.status` | SIGNED | `accountStatus` |
| `allOrderLists` | SIGNED | `allOrderLists` |
| `allOrders` | SIGNED | `allOrders` |
| `avgPrice` | NONE | `avgPrice` |
| `blockTrades.historical` | NONE | `blockTradesHistorical` |
| `depth` | NONE | `depth` |
| `exchangeInfo` | NONE | `exchangeInfo` |
| `executionRules` | NONE | `executionRules` |
| `klines` | NONE | `klines` |
| `myAllocations` | SIGNED | `myAllocations` |
| `myFilters` | SIGNED | `myFilters` |
| `myPreventedMatches` | SIGNED | `myPreventedMatches` |
| `myTrades` | SIGNED | `myTrades` |
| `openOrderLists.status` | SIGNED | `openOrderListsStatus` |
| `openOrders.cancelAll` | SIGNED · write | `openOrdersCancelAll` |
| `openOrders.status` | SIGNED | `openOrdersStatus` |
| `order.amend.keepPriority` | SIGNED · write | `orderAmendKeepPriority` |
| `order.amendments` | SIGNED | `orderAmendments` |
| `order.cancel` | SIGNED · write | `orderCancel` |
| `order.cancelReplace` | SIGNED · write | `orderCancelReplace` |
| `order.place` | SIGNED · write | `orderPlace` |
| `order.status` | SIGNED | `orderStatus` |
| `order.test` | SIGNED · write | `orderTest` |
| `orderList.cancel` | SIGNED · write | `orderListCancel` |
| `orderList.place` | SIGNED · write | `orderListPlace` |
| `orderList.place.oco` | SIGNED · write | `orderListPlaceOco` |
| `orderList.place.opo` | SIGNED · write | `orderListPlaceOpo` |
| `orderList.place.opoco` | SIGNED · write | `orderListPlaceOpoco` |
| `orderList.place.oto` | SIGNED · write | `orderListPlaceOto` |
| `orderList.place.otoco` | SIGNED · write | `orderListPlaceOtoco` |
| `orderList.status` | SIGNED | `orderListStatus` |
| `ping` | NONE | `ping` |
| `referencePrice` | NONE | `referencePrice` |
| `referencePrice.calculation` | NONE | `referencePriceCalculation` |
| `session.logon` | SIGNED | `sessionLogon` |
| `session.logout` | NONE | `sessionLogout` |
| `session.status` | NONE | `sessionStatus` |
| `session.subscriptions` | NONE | `sessionSubscriptions` |
| `sor.order.place` | SIGNED · write | `sorOrderPlace` |
| `sor.order.test` | SIGNED · write | `sorOrderTest` |
| `ticker` | NONE | `ticker` |
| `ticker.24hr` | NONE | `ticker24hr` |
| `ticker.book` | NONE | `tickerBook` |
| `ticker.price` | NONE | `tickerPrice` |
| `ticker.tradingDay` | NONE | `tickerTradingDay` |
| `time` | NONE | `time` |
| `trades.aggregate` | NONE | `tradesAggregate` |
| `trades.historical` | NONE | `tradesHistorical` |
| `trades.recent` | NONE | `tradesRecent` |
| `uiKlines` | NONE | `uiKlines` |
| `userDataStream.subscribe` | KEY | `userDataStreamSubscribe` |
| `userDataStream.subscribe.signature` | SIGNED | `userDataStreamSubscribeSignature` |
| `userDataStream.unsubscribe` | NONE | `userDataStreamUnsubscribe` |

### USDⓈ-M (`BinanceFuturesWsApi`, `wsapi call futures …`)

| WS method | Security | Typed method |
|---|---|---|
| `account.balance` | SIGNED | `accountBalance` |
| `account.position` | SIGNED | `accountPosition` |
| `account.status` | SIGNED | `accountStatus` |
| `algoOrder.cancel` | SIGNED · write | `algoOrderCancel` |
| `algoOrder.place` | SIGNED · write | `algoOrderPlace` |
| `depth` | NONE | `depth` |
| `order.cancel` | SIGNED · write | `orderCancel` |
| `order.modify` | SIGNED · write | `orderModify` |
| `order.place` | SIGNED · write | `orderPlace` |
| `order.status` | SIGNED | `orderStatus` |
| `session.logon` | SIGNED | `sessionLogon` |
| `session.logout` | NONE | `sessionLogout` |
| `session.status` | NONE | `sessionStatus` |
| `ticker.book` | NONE | `tickerBook` |
| `ticker.price` | NONE | `tickerPrice` |
| `userDataStream.ping` | KEY · write | `userDataStreamPing` |
| `userDataStream.start` | KEY · write | `userDataStreamStart` |
| `userDataStream.stop` | KEY · write | `userDataStreamStop` |
| `v2/account.balance` | SIGNED | `accountBalanceV2` |
| `v2/account.position` | SIGNED | `accountPositionV2` |
| `v2/account.status` | SIGNED | `accountStatusV2` |

### COIN-M (`BinanceCoinmWsApi`, `wsapi call coinm …`)

| WS method | Security | Typed method |
|---|---|---|
| `account.balance` | SIGNED | `accountBalance` |
| `account.position` | SIGNED | `accountPosition` |
| `account.status` | SIGNED | `accountStatus` |
| `algoOrder.cancel` | SIGNED · write | `algoOrderCancel` |
| `algoOrder.place` | SIGNED · write | `algoOrderPlace` |
| `order.cancel` | SIGNED · write | `orderCancel` |
| `order.modify` | SIGNED · write | `orderModify` |
| `order.place` | SIGNED · write | `orderPlace` |
| `order.status` | SIGNED | `orderStatus` |
| `session.logon` | SIGNED | `sessionLogon` |
| `session.logout` | NONE | `sessionLogout` |
| `session.status` | NONE | `sessionStatus` |
| `userDataStream.ping` | KEY · write | `userDataStreamPing` |
| `userDataStream.start` | KEY · write | `userDataStreamStart` |
| `userDataStream.stop` | KEY · write | `userDataStreamStop` |

## Endpoints

Verified: **live** = called on the production public API (2026-12-05: all 79 public REST endpoints of these
products OK); **unit** = exact query/body/signature or CLI → native payload asserted (`clients.test.ts`,
`commands.test.ts`); **spec** = method + path + auth asserted for the client method (`endpoints.test.ts`) and its
param names / mandatory set / CLI flags / enum values checked against the official spec (`docs.test.ts`). Signed
endpoints are never sent.

### BinanceSpotClient

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /api/v3/ping` | NONE | `ping` | `spot market ping` | live, unit, spec |
| `GET /api/v3/time` | NONE | `time` | `spot market time` | live, spec |
| `GET /api/v3/exchangeInfo` | NONE | `exchangeInfo` | `spot market exchange-info` | live, spec |
| `GET /api/v3/executionRules` | NONE | `executionRules` | `spot market execution-rules` | live, spec |
| `GET /api/v3/depth` | NONE | `depth` | `spot market depth` | live, unit, spec |
| `GET /api/v3/trades` | NONE | `trades` | `spot market trades` | live, spec |
| `GET /api/v3/historicalTrades` | NONE | `historicalTrades` | `spot market historical-trades` | live, unit, spec |
| `GET /api/v3/historicalBlockTrades` | MARKET_DATA | `historicalBlockTrades` | `spot market block-trades` | live, spec |
| `GET /api/v3/aggTrades` | NONE | `aggTrades` | `spot market agg-trades` | live, spec |
| `GET /api/v3/klines` | NONE | `klines` | `spot market klines` | live, spec |
| `GET /api/v3/uiKlines` | NONE | `uiKlines` | `spot market ui-klines` | live, spec |
| `GET /api/v3/avgPrice` | NONE | `avgPrice` | `spot market avg-price` | live, spec |
| `GET /api/v3/ticker/24hr` | NONE | `ticker24hr` | `spot market ticker-24h` | live, spec |
| `GET /api/v3/ticker/tradingDay` | NONE | `tickerTradingDay` | `spot market trading-day` | live, spec |
| `GET /api/v3/ticker/price` | NONE | `tickerPrice` | `spot market price` | live, unit, spec |
| `GET /api/v3/ticker/bookTicker` | NONE | `tickerBookTicker` | `spot market book-ticker` | live, spec |
| `GET /api/v3/ticker` | NONE | `ticker` | `spot market ticker` | live, spec |
| `GET /api/v3/referencePrice` | NONE | `referencePrice` | `spot market reference-price` | live, spec |
| `GET /api/v3/referencePrice/calculation` | NONE | `referencePriceCalculation` | `spot market reference-price-calc` | live, spec |
| `POST /api/v3/order` | SIGNED | `newOrder` | `spot order create` | unit, spec |
| `POST /api/v3/order/test` | SIGNED | `testNewOrder` | `spot order create` | unit, spec |
| `DELETE /api/v3/order` | SIGNED | `cancelOrder` | `spot order cancel` | unit, spec |
| `DELETE /api/v3/openOrders` | SIGNED | `cancelAllOpenOrders` | `spot order cancel-all` | unit, spec |
| `POST /api/v3/order/cancelReplace` | SIGNED | `cancelReplace` | `spot order cancel-replace` | unit, spec |
| `PUT /api/v3/order/amend/keepPriority` | SIGNED | `amendKeepPriority` | `spot order amend` | unit, spec |
| `POST /api/v3/order/oco` | SIGNED | `newOcoLegacy` | `spot orderlist oco-legacy` | spec |
| `POST /api/v3/orderList/oco` | SIGNED | `orderListOco` | `spot orderlist oco` | unit, spec |
| `POST /api/v3/orderList/oto` | SIGNED | `orderListOto` | `spot orderlist oto` | unit, spec |
| `POST /api/v3/orderList/otoco` | SIGNED | `orderListOtoco` | `spot orderlist otoco` | unit, spec |
| `POST /api/v3/orderList/opo` | SIGNED | `orderListOpo` | `spot orderlist opo` | unit, spec |
| `POST /api/v3/orderList/opoco` | SIGNED | `orderListOpoco` | `spot orderlist opoco` | unit, spec |
| `DELETE /api/v3/orderList` | SIGNED | `cancelOrderList` | `spot orderlist cancel` | unit, spec |
| `POST /api/v3/sor/order` | SIGNED | `newSorOrder` | `spot order sor` | unit, spec |
| `POST /api/v3/sor/order/test` | SIGNED | `testNewSorOrder` | `spot order sor` | unit, spec |
| `GET /api/v3/account` | SIGNED | `account` | `spot account info` | unit, spec |
| `GET /api/v3/order` | SIGNED | `getOrder` | `spot order get` | unit, spec |
| `GET /api/v3/openOrders` | SIGNED | `openOrders` | `spot order open` | unit, spec |
| `GET /api/v3/allOrders` | SIGNED | `allOrders` | `spot order all` | spec |
| `GET /api/v3/orderList` | SIGNED | `getOrderList` | `spot orderlist get` | unit, spec |
| `GET /api/v3/allOrderList` | SIGNED | `allOrderLists` | `spot orderlist all` | spec |
| `GET /api/v3/openOrderList` | SIGNED | `openOrderLists` | `spot orderlist open` | spec |
| `GET /api/v3/myTrades` | SIGNED | `myTrades` | `spot account trades` | unit, spec |
| `GET /api/v3/rateLimit/order` | SIGNED | `rateLimitOrder` | `spot account rate-limit` | unit, spec |
| `GET /api/v3/myPreventedMatches` | SIGNED | `myPreventedMatches` | `spot account prevented-matches` | unit, spec |
| `GET /api/v3/myAllocations` | SIGNED | `myAllocations` | `spot account allocations` | spec |
| `GET /api/v3/account/commission` | SIGNED | `commission` | `spot account commission` | unit, spec |
| `GET /api/v3/order/amendments` | SIGNED | `orderAmendments` | `spot order amendments` | spec |
| `GET /api/v3/myFilters` | SIGNED | `myFilters` | `spot account filters` | spec |

### BinanceFuturesClient

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /fapi/v1/ping` | NONE | `ping` | `futures market ping` | live, unit, spec |
| `GET /fapi/v1/time` | NONE | `time` | `futures market time` | live, spec |
| `GET /fapi/v1/exchangeInfo` | NONE | `exchangeInfo` | `futures market exchange-info` | live, spec |
| `GET /fapi/v1/depth` | NONE | `depth` | `futures market depth` | live, unit, spec |
| `GET /fapi/v1/rpiDepth` | NONE | `rpiDepth` | `futures market rpi-depth` | live, spec |
| `GET /fapi/v1/trades` | NONE | `trades` | `futures market trades` | live, spec |
| `GET /fapi/v1/historicalTrades` | KEY | `historicalTrades` | `futures market historical-trades` | unit, spec |
| `GET /fapi/v1/aggTrades` | NONE | `aggTrades` | `futures market agg-trades` | live, spec |
| `GET /fapi/v1/klines` | NONE | `klines` | `futures market klines` | live, spec |
| `GET /fapi/v1/continuousKlines` | NONE | `continuousKlines` | `futures market continuous-klines` | live, spec |
| `GET /fapi/v1/indexPriceKlines` | NONE | `indexPriceKlines` | `futures market index-klines` | live, spec |
| `GET /fapi/v1/markPriceKlines` | NONE | `markPriceKlines` | `futures market mark-klines` | live, spec |
| `GET /fapi/v1/premiumIndexKlines` | NONE | `premiumIndexKlines` | `futures market premium-klines` | live, spec |
| `GET /fapi/v1/premiumIndex` | NONE | `markPrice` | `futures market mark-price` | live, unit, spec |
| `GET /fapi/v1/fundingRate` | NONE | `fundingRate` | `futures market funding-rate` | live, spec |
| `GET /fapi/v1/fundingInfo` | NONE | `fundingInfo` | `futures market funding-info` | live, spec |
| `GET /fapi/v1/ticker/24hr` | NONE | `ticker24hr` | `futures market ticker-24h` | live, spec |
| `GET /fapi/v2/ticker/price` | NONE | `tickerPrice` | `futures market price` | live, unit, spec |
| `GET /fapi/v1/ticker/price` | NONE | `tickerPriceV1` | `futures market price` | live, spec |
| `GET /fapi/v1/ticker/bookTicker` | NONE | `bookTicker` | `futures market book-ticker` | live, spec |
| `GET /futures/data/delivery-price` | NONE | `deliveryPrice` | `futures market delivery-price` | live, spec |
| `GET /fapi/v1/openInterest` | NONE | `openInterest` | `futures market open-interest` | live, spec |
| `GET /futures/data/openInterestHist` | NONE | `openInterestHist` | `futures market open-interest-hist` | live, spec |
| `GET /futures/data/topLongShortPositionRatio` | MARKET_DATA | `topLongShortPositionRatio` | `futures market top-ls-positions` | live, spec |
| `GET /futures/data/topLongShortAccountRatio` | MARKET_DATA | `topLongShortAccountRatio` | `futures market top-ls-accounts` | live, unit, spec |
| `GET /futures/data/globalLongShortAccountRatio` | NONE | `globalLongShortAccountRatio` | `futures market long-short-ratio` | live, spec |
| `GET /futures/data/takerlongshortRatio` | NONE | `takerBuySellVolume` | `futures market taker-volume` | live, unit, spec |
| `GET /futures/data/basis` | NONE | `basis` | `futures market basis` | live, unit, spec |
| `GET /fapi/v1/indexInfo` | NONE | `indexInfo` | `futures market index-info` | live, spec |
| `GET /fapi/v1/assetIndex` | NONE | `assetIndex` | `futures market asset-index` | live, spec |
| `GET /fapi/v1/constituents` | NONE | `constituents` | `futures market constituents` | live, spec |
| `GET /fapi/v1/insuranceBalance` | NONE | `insuranceBalance` | `futures market insurance-balance` | live, spec |
| `GET /fapi/v1/symbolAdlRisk` | NONE | `symbolAdlRisk` | `futures market adl-risk` | live, spec |
| `GET /fapi/v1/tradingSchedule` | NONE | `tradingSchedule` | `futures market trading-schedule` | live, spec |
| `GET /fapi/v3/account` | SIGNED | `account` | `futures account info` | unit, spec |
| `GET /fapi/v2/account` | SIGNED | `accountV2` | `futures account info` | spec |
| `GET /fapi/v3/balance` | SIGNED | `balance` | `futures account balance` | unit, spec |
| `GET /fapi/v2/balance` | SIGNED | `balanceV2` | `futures account balance` | spec |
| `GET /fapi/v1/accountConfig` | SIGNED | `accountConfig` | `futures account config` | spec |
| `GET /fapi/v1/symbolConfig` | SIGNED | `symbolConfig` | `futures account symbol-config` | spec |
| `GET /fapi/v1/rateLimit/order` | SIGNED | `rateLimitOrder` | `futures account rate-limit` | unit, spec |
| `GET /fapi/v1/leverageBracket` | SIGNED | `leverageBracket` | `futures account brackets` | unit, spec |
| `GET /fapi/v1/multiAssetsMargin` | SIGNED | `getMultiAssetsMode` | `futures account multi-assets-mode` | unit, spec |
| `POST /fapi/v1/multiAssetsMargin` | SIGNED | `setMultiAssetsMode` | `futures account set-multi-assets-mode` | unit, spec |
| `GET /fapi/v1/positionSide/dual` | SIGNED | `getPositionMode` | `futures account position-mode` | unit, spec |
| `POST /fapi/v1/positionSide/dual` | SIGNED | `setPositionMode` | `futures account set-position-mode` | unit, spec |
| `GET /fapi/v1/income` | SIGNED | `income` | `futures account income` | unit, spec |
| `GET /fapi/v1/apiTradingStatus` | SIGNED | `apiTradingStatus` | `futures account api-trading-status` | spec |
| `GET /fapi/v1/commissionRate` | SIGNED | `commissionRate` | `futures account commission` | unit, spec |
| `GET /fapi/v1/feeBurn` | SIGNED | `getFeeBurn` | `futures account fee-burn` | spec |
| `POST /fapi/v1/feeBurn` | SIGNED | `setFeeBurn` | `futures account set-fee-burn` | spec |
| `GET /fapi/v1/income/asyn` | SIGNED | `incomeDownloadId` | `futures account download-id-income` | spec |
| `GET /fapi/v1/income/asyn/id` | SIGNED | `incomeDownloadLink` | `futures account download-link-income` | unit, spec |
| `GET /fapi/v1/order/asyn` | SIGNED | `orderDownloadId` | `futures account download-id-order` | spec |
| `GET /fapi/v1/order/asyn/id` | SIGNED | `orderDownloadLink` | `futures account download-link-order` | spec |
| `GET /fapi/v1/trade/asyn` | SIGNED | `tradeDownloadId` | `futures account download-id-trade` | spec |
| `GET /fapi/v1/trade/asyn/id` | SIGNED | `tradeDownloadLink` | `futures account download-link-trade` | spec |
| `GET /fapi/v1/pmAccountInfo` | SIGNED | `pmAccountInfo` | `futures account pm-account-info` | unit, spec |
| `POST /fapi/v1/stock/contract` | SIGNED | `signTradfiContract` | `futures account sign-tradfi-contract` | spec |
| `POST /fapi/v1/order` | SIGNED | `newOrder` | `futures order create` | unit, spec |
| `POST /fapi/v1/order/test` | SIGNED | `testOrder` | `futures order create` | spec |
| `POST /fapi/v1/batchOrders` | SIGNED | `batchOrders` | `futures order batch` | unit, spec |
| `PUT /fapi/v1/order` | SIGNED | `modifyOrder` | `futures order modify` | unit, spec |
| `PUT /fapi/v1/batchOrders` | SIGNED | `modifyBatchOrders` | `futures order modify-batch` | spec |
| `GET /fapi/v1/orderAmendment` | SIGNED | `orderAmendment` | `futures order amendments` | spec |
| `DELETE /fapi/v1/order` | SIGNED | `cancelOrder` | `futures order cancel` | unit, spec |
| `DELETE /fapi/v1/batchOrders` | SIGNED | `cancelBatchOrders` | `futures order cancel-batch` | unit, spec |
| `DELETE /fapi/v1/allOpenOrders` | SIGNED | `cancelAllOpenOrders` | `futures order cancel-all` | unit, spec |
| `POST /fapi/v1/countdownCancelAll` | SIGNED | `countdownCancelAll` | `futures order countdown-cancel-all` | unit, spec |
| `GET /fapi/v1/order` | SIGNED | `getOrder` | `futures order get` | unit, spec |
| `GET /fapi/v1/openOrder` | SIGNED | `getOpenOrder` | `futures order get-open` | spec |
| `GET /fapi/v1/openOrders` | SIGNED | `openOrders` | `futures order open` | spec |
| `GET /fapi/v1/allOrders` | SIGNED | `allOrders` | `futures order all` | spec |
| `GET /fapi/v1/userTrades` | SIGNED | `userTrades` | `futures order trades` | spec |
| `GET /fapi/v1/forceOrders` | SIGNED | `forceOrders` | `futures order force-orders` | unit, spec |
| `POST /fapi/v1/algoOrder` | SIGNED | `newAlgoOrder` | `futures order algo-create` | unit, spec |
| `DELETE /fapi/v1/algoOrder` | SIGNED | `cancelAlgoOrder` | `futures order algo-cancel` | unit, spec |
| `DELETE /fapi/v1/algoOpenOrders` | SIGNED | `cancelAllAlgoOpenOrders` | `futures order algo-cancel-all` | unit, spec |
| `GET /fapi/v1/algoOrder` | SIGNED | `getAlgoOrder` | `futures order algo-get` | unit, spec |
| `GET /fapi/v1/openAlgoOrders` | SIGNED | `openAlgoOrders` | `futures order algo-open` | spec |
| `GET /fapi/v1/allAlgoOrders` | SIGNED | `allAlgoOrders` | `futures order algo-all` | spec |
| `GET /fapi/v3/positionRisk` | SIGNED | `positionRisk` | `futures position list` | unit, spec |
| `GET /fapi/v2/positionRisk` | SIGNED | `positionRiskV2` | `futures position list` | spec |
| `POST /fapi/v1/leverage` | SIGNED | `setLeverage` | `futures position leverage` | unit, spec |
| `POST /fapi/v1/marginType` | SIGNED | `setMarginType` | `futures position margin-type` | unit, spec |
| `POST /fapi/v1/positionMargin` | SIGNED | `modifyPositionMargin` | `futures position margin` | unit, spec |
| `GET /fapi/v1/positionMargin/history` | SIGNED | `positionMarginHistory` | `futures position margin-history` | spec |
| `GET /fapi/v1/adlQuantile` | SIGNED | `adlQuantile` | `futures position adl-quantile` | unit, spec |
| `GET /fapi/v1/convert/exchangeInfo` | NONE | `convertExchangeInfo` | `futures convert pairs` | live, spec |
| `POST /fapi/v1/convert/getQuote` | SIGNED | `convertGetQuote` | `futures convert quote` | spec |
| `POST /fapi/v1/convert/acceptQuote` | SIGNED | `convertAcceptQuote` | `futures convert accept` | spec |
| `GET /fapi/v1/convert/orderStatus` | SIGNED | `convertOrderStatus` | `futures convert status` | spec |
| `POST /fapi/v1/listenKey` | KEY | `createListenKey` | `stream listen-key create futures`, `stream user futures` | unit, spec |
| `PUT /fapi/v1/listenKey` | KEY | `keepaliveListenKey` | `stream listen-key keepalive futures`, `stream user futures (every 30 min)` | unit, spec |
| `DELETE /fapi/v1/listenKey` | KEY | `closeListenKey` | `stream listen-key close futures` | unit, spec |

### BinanceCoinmClient

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /dapi/v1/ping` | NONE | `ping` | `coinm market ping` | live, unit, spec |
| `GET /dapi/v1/time` | NONE | `time` | `coinm market time` | live, unit, spec |
| `GET /dapi/v1/exchangeInfo` | NONE | `exchangeInfo` | `coinm market exchange-info` | live, spec |
| `GET /dapi/v1/depth` | NONE | `depth` | `coinm market depth` | live, unit, spec |
| `GET /dapi/v1/trades` | NONE | `trades` | `coinm market trades` | live, spec |
| `GET /dapi/v1/historicalTrades` | KEY | `historicalTrades` | `coinm market historical-trades` | unit, spec |
| `GET /dapi/v1/aggTrades` | NONE | `aggTrades` | `coinm market agg-trades` | live, spec |
| `GET /dapi/v1/klines` | NONE | `klines` | `coinm market klines` | live, spec |
| `GET /dapi/v1/continuousKlines` | NONE | `continuousKlines` | `coinm market continuous-klines` | live, spec |
| `GET /dapi/v1/indexPriceKlines` | NONE | `indexPriceKlines` | `coinm market index-klines` | live, spec |
| `GET /dapi/v1/markPriceKlines` | NONE | `markPriceKlines` | `coinm market mark-klines` | live, spec |
| `GET /dapi/v1/premiumIndexKlines` | NONE | `premiumIndexKlines` | `coinm market premium-klines` | live, spec |
| `GET /dapi/v1/premiumIndex` | NONE | `markPrice` | `coinm market mark-price` | live, unit, spec |
| `GET /dapi/v1/fundingRate` | NONE | `fundingRate` | `coinm market funding-rate` | live, spec |
| `GET /dapi/v1/fundingInfo` | NONE | `fundingInfo` | `coinm market funding-info` | live, spec |
| `GET /dapi/v1/ticker/24hr` | NONE | `ticker24hr` | `coinm market ticker-24h` | live, spec |
| `GET /dapi/v1/ticker/price` | NONE | `tickerPrice` | `coinm market price` | live, unit, spec |
| `GET /dapi/v1/ticker/bookTicker` | NONE | `bookTicker` | `coinm market book-ticker` | live, spec |
| `GET /dapi/v1/openInterest` | NONE | `openInterest` | `coinm market open-interest` | live, spec |
| `GET /futures/data/openInterestHist` | NONE | `openInterestHist` | `coinm market open-interest-hist` | live, spec |
| `GET /futures/data/topLongShortAccountRatio` | NONE | `topLongShortAccountRatio` | `coinm market top-ls-accounts` | live, unit, spec |
| `GET /futures/data/topLongShortPositionRatio` | NONE | `topLongShortPositionRatio` | `coinm market top-ls-positions` | live, spec |
| `GET /futures/data/globalLongShortAccountRatio` | NONE | `globalLongShortAccountRatio` | `coinm market long-short-ratio` | live, spec |
| `GET /futures/data/takerBuySellVol` | NONE | `takerBuySellVolume` | `coinm market taker-volume` | live, unit, spec |
| `GET /futures/data/basis` | NONE | `basis` | `coinm market basis` | live, unit, spec |
| `GET /dapi/v1/constituents` | NONE | `constituents` | `coinm market constituents` | live, spec |
| `GET /dapi/v1/account` | SIGNED | `account` | `coinm account info` | unit, spec |
| `GET /dapi/v1/balance` | SIGNED | `balance` | `coinm account balance` | unit, spec |
| `GET /dapi/v1/positionSide/dual` | SIGNED | `getPositionMode` | `coinm account position-mode` | spec |
| `POST /dapi/v1/positionSide/dual` | SIGNED | `setPositionMode` | `coinm account set-position-mode` | unit, spec |
| `GET /dapi/v1/income` | SIGNED | `income` | `coinm account income` | unit, spec |
| `GET /dapi/v2/leverageBracket` | SIGNED | `leverageBracket` | `coinm account brackets` | unit, spec |
| `GET /dapi/v1/leverageBracket` | SIGNED | `leverageBracketPair` | `coinm account pair-brackets` | spec |
| `GET /dapi/v1/commissionRate` | SIGNED | `commissionRate` | `coinm account commission` | unit, spec |
| `GET /dapi/v1/income/asyn` | SIGNED | `incomeDownloadId` | `coinm account download-id-income` | spec |
| `GET /dapi/v1/income/asyn/id` | SIGNED | `incomeDownloadLink` | `coinm account download-link-income` | unit, spec |
| `GET /dapi/v1/order/asyn` | SIGNED | `orderDownloadId` | `coinm account download-id-order` | spec |
| `GET /dapi/v1/order/asyn/id` | SIGNED | `orderDownloadLink` | `coinm account download-link-order` | spec |
| `GET /dapi/v1/trade/asyn` | SIGNED | `tradeDownloadId` | `coinm account download-id-trade` | spec |
| `GET /dapi/v1/trade/asyn/id` | SIGNED | `tradeDownloadLink` | `coinm account download-link-trade` | spec |
| `POST /dapi/v1/order` | SIGNED | `newOrder` | `coinm order create` | unit, spec |
| `POST /dapi/v1/batchOrders` | SIGNED | `batchOrders` | `coinm order batch` | unit, spec |
| `PUT /dapi/v1/order` | SIGNED | `modifyOrder` | `coinm order modify` | unit, spec |
| `PUT /dapi/v1/batchOrders` | SIGNED | `modifyBatchOrders` | `coinm order modify-batch` | unit, spec |
| `GET /dapi/v1/orderAmendment` | SIGNED | `orderAmendment` | `coinm order amendments` | spec |
| `DELETE /dapi/v1/order` | SIGNED | `cancelOrder` | `coinm order cancel` | spec |
| `DELETE /dapi/v1/batchOrders` | SIGNED | `cancelBatchOrders` | `coinm order cancel-batch` | unit, spec |
| `DELETE /dapi/v1/allOpenOrders` | SIGNED | `cancelAllOpenOrders` | `coinm order cancel-all` | unit, spec |
| `POST /dapi/v1/countdownCancelAll` | SIGNED | `countdownCancelAll` | `coinm order countdown-cancel-all` | unit, spec |
| `GET /dapi/v1/order` | SIGNED | `getOrder` | `coinm order get` | spec |
| `GET /dapi/v1/openOrder` | SIGNED | `getOpenOrder` | `coinm order get-open` | spec |
| `GET /dapi/v1/openOrders` | SIGNED | `openOrders` | `coinm order open` | spec |
| `GET /dapi/v1/allOrders` | SIGNED | `allOrders` | `coinm order all` | spec |
| `GET /dapi/v1/userTrades` | SIGNED | `userTrades` | `coinm order trades` | spec |
| `GET /dapi/v1/forceOrders` | SIGNED | `forceOrders` | `coinm order force-orders` | unit, spec |
| `POST /dapi/v1/algoOrder` | SIGNED | `newAlgoOrder` | `coinm order algo-create` | unit, spec |
| `DELETE /dapi/v1/algoOrder` | SIGNED | `cancelAlgoOrder` | `coinm order algo-cancel` | unit, spec |
| `DELETE /dapi/v1/algoOpenOrders` | SIGNED | `cancelAllAlgoOpenOrders` | `coinm order algo-cancel-all` | unit, spec |
| `GET /dapi/v1/algoOrder` | SIGNED | `getAlgoOrder` | `coinm order algo-get` | unit, spec |
| `GET /dapi/v1/openAlgoOrders` | SIGNED | `openAlgoOrders` | `coinm order algo-open` | spec |
| `GET /dapi/v1/allAlgoOrders` | SIGNED | `allAlgoOrders` | `coinm order algo-all` | spec |
| `GET /dapi/v1/positionRisk` | SIGNED | `positionRisk` | `coinm position list` | unit, spec |
| `POST /dapi/v1/leverage` | SIGNED | `setLeverage` | `coinm position leverage` | spec |
| `POST /dapi/v1/marginType` | SIGNED | `setMarginType` | `coinm position margin-type` | unit, spec |
| `POST /dapi/v1/positionMargin` | SIGNED | `modifyPositionMargin` | `coinm position margin` | unit, spec |
| `GET /dapi/v1/positionMargin/history` | SIGNED | `positionMarginHistory` | `coinm position margin-history` | spec |
| `GET /dapi/v1/adlQuantile` | SIGNED | `adlQuantile` | `coinm position adl-quantile` | unit, spec |
| `POST /dapi/v1/listenKey` | KEY | `createListenKey` | `stream listen-key create coinm`, `stream user coinm` | unit, spec |
| `PUT /dapi/v1/listenKey` | KEY | `keepaliveListenKey` | `stream listen-key keepalive coinm`, `stream user coinm (every 30 min)` | unit, spec |
| `DELETE /dapi/v1/listenKey` | KEY | `closeListenKey` | `stream listen-key close coinm` | unit, spec |

### BinanceWalletClient

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /sapi/v1/system/status` | NONE | `systemStatus` | `wallet status` | live, unit, spec |
| `GET /sapi/v1/spot/delist-schedule` | KEY | `delistSchedule` | `wallet delist-schedule` | unit, spec |
| `GET /sapi/v1/spot/open-symbol-list` | KEY | `openSymbolList` | `wallet open-symbols` | spec |
| `GET /sapi/v1/spot/asset/tags` | KEY | `assetTags` | `wallet asset-tags` | spec |
| `GET /sapi/v1/capital/config/getall` | SIGNED | `allCoins` | `wallet coins` | spec |
| `GET /sapi/v1/capital/deposit/address` | SIGNED | `depositAddress` | `wallet deposit-address` | spec |
| `GET /sapi/v1/capital/deposit/address/list` | SIGNED | `depositAddressList` | `wallet deposit-addresses` | spec |
| `GET /sapi/v1/capital/deposit/hisrec` | SIGNED | `depositHistory` | `wallet deposits` | spec |
| `POST /sapi/v1/capital/deposit/credit-apply` | SIGNED | `depositCreditApply` | `wallet deposit-credit-apply` | spec |
| `POST /sapi/v1/capital/withdraw/apply` | SIGNED | `withdraw` | `wallet withdraw` | unit, spec |
| `GET /sapi/v1/capital/withdraw/history` | SIGNED | `withdrawHistory` | `wallet withdrawals` | spec |
| `GET /sapi/v1/capital/withdraw/address/list` | SIGNED | `withdrawAddressList` | `wallet withdraw-addresses` | spec |
| `GET /sapi/v1/capital/withdraw/quota` | SIGNED | `withdrawQuota` | `wallet withdraw-quota` | unit, spec |
| `POST /sapi/v1/asset/transfer` | SIGNED | `universalTransfer` | `wallet transfer` | unit, spec |
| `GET /sapi/v1/asset/transfer` | SIGNED | `universalTransferHistory` | `wallet transfers` | unit, spec |
| `POST /sapi/v1/asset/get-funding-asset` | SIGNED | `fundingWallet` | `wallet funding` | unit, spec |
| `POST /sapi/v3/asset/getUserAsset` | SIGNED | `userAsset` | `wallet assets` | spec |
| `GET /sapi/v1/asset/wallet/balance` | SIGNED | `walletBalance` | `wallet balances` | spec |
| `GET /sapi/v1/asset/assetDetail` | SIGNED | `assetDetail` | `wallet asset-detail` | spec |
| `GET /sapi/v1/asset/tradeFee` | SIGNED | `tradeFee` | `wallet trade-fee` | spec |
| `GET /sapi/v1/asset/assetDividend` | SIGNED | `assetDividend` | `wallet dividends` | spec |
| `POST /sapi/v1/asset/dust-btc` | SIGNED | `dustAssets` | `wallet dust-assets` | spec |
| `POST /sapi/v1/asset/dust` | SIGNED | `dustTransfer` | `wallet dust-transfer` | spec |
| `GET /sapi/v1/asset/dribblet` | SIGNED | `dustLog` | `wallet dust-log` | spec |
| `POST /sapi/v1/asset/dust-convert/query-convertible-assets` | SIGNED | `dustConvertibleAssets` | `wallet dust-convertible` | spec |
| `POST /sapi/v1/asset/dust-convert/convert` | SIGNED | `dustConvert` | `wallet dust-convert` | spec |
| `POST /sapi/v1/bnbBurn` | SIGNED | `bnbBurn` | `wallet bnb-burn` | spec |
| `GET /sapi/v1/asset/custody/transfer-history` | SIGNED | `delegationHistory` | `wallet delegation-history` | spec |
| `GET /sapi/v1/account/info` | SIGNED | `accountInfo` | `wallet account-info` | spec |
| `GET /sapi/v1/account/status` | SIGNED | `accountStatus` | `wallet account-status` | spec |
| `GET /sapi/v1/account/apiTradingStatus` | SIGNED | `apiTradingStatus` | `wallet api-trading-status` | spec |
| `GET /sapi/v1/account/apiRestrictions` | SIGNED | `apiRestrictions` | `wallet api-permissions` | unit, spec |
| `GET /sapi/v1/accountSnapshot` | SIGNED | `accountSnapshot` | `wallet snapshot` | spec |
| `POST /sapi/v1/account/enableFastWithdrawSwitch` | SIGNED | `enableFastWithdraw` | `wallet fast-withdraw on` | spec |
| `POST /sapi/v1/account/disableFastWithdrawSwitch` | SIGNED | `disableFastWithdraw` | `wallet fast-withdraw off` | spec |
| `GET /sapi/v1/addressVerify/list` | SIGNED | `addressVerificationList` | `wallet address-verifications` | spec |
| `GET /sapi/v1/localentity/questionnaire-requirements` | SIGNED | `travelRuleQuestionnaireRequirements` | `wallet travel-rule requirements` | spec |
| `GET /sapi/v1/localentity/country/list` | SIGNED | `travelRuleCountryList` | `wallet travel-rule countries` | spec |
| `GET /sapi/v1/localentity/region/list` | SIGNED | `travelRuleRegionList` | `wallet travel-rule regions` | spec |
| `GET /sapi/v1/localentity/vasp` | SIGNED | `travelRuleVaspList` | `wallet travel-rule vasps` | spec |
| `POST /sapi/v1/localentity/withdraw/apply` | SIGNED | `travelRuleWithdraw` | `wallet travel-rule withdraw` | unit, spec |
| `GET /sapi/v1/localentity/withdraw/history` | SIGNED | `travelRuleWithdrawHistory` | `wallet travel-rule withdrawals` | spec |
| `GET /sapi/v2/localentity/withdraw/history` | SIGNED | `travelRuleWithdrawHistoryV2` | `wallet travel-rule withdrawals` | spec |
| `GET /sapi/v1/localentity/deposit/history` | SIGNED | `travelRuleDepositHistory` | `wallet travel-rule deposits` | spec |
| `GET /sapi/v2/localentity/deposit/history` | SIGNED | `travelRuleDepositHistoryV2` | `wallet travel-rule deposits-v2` | spec |
| `PUT /sapi/v1/localentity/deposit/provide-info` | SIGNED | `travelRuleSubmitDepositQuestionnaire` | `wallet travel-rule deposit-questionnaire` | spec |
| `PUT /sapi/v2/localentity/deposit/provide-info` | SIGNED | `travelRuleSubmitDepositQuestionnaireV2` | `wallet travel-rule deposit-questionnaire-v2` | unit, spec |
| `POST /sapi/v1/localentity/broker/withdraw/apply` | SIGNED | `travelRuleBrokerWithdraw` | `wallet travel-rule broker-withdraw` | spec |
| `PUT /sapi/v1/localentity/broker/deposit/provide-info` | SIGNED | `travelRuleBrokerSubmitDepositQuestionnaire` | `wallet travel-rule broker-deposit-questionnaire` | spec |

### BinanceSubAccountClient

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /sapi/v1/sub-account/list` | SIGNED | `list` | `subaccount list` | spec |
| `POST /sapi/v1/sub-account/virtualSubAccount` | SIGNED | `createVirtual` | `subaccount create` | spec |
| `GET /sapi/v1/sub-account/status` | SIGNED | `status` | `subaccount status` | spec |
| `POST /sapi/v1/sub-account/futures/enable` | SIGNED | `enableFutures` | `subaccount enable-futures` | unit, spec |
| `GET /sapi/v1/sub-account/transaction-statistics` | SIGNED | `transactionStatistics` | `subaccount stats` | spec |
| `GET /sapi/v3/sub-account/assets` | SIGNED | `assets` | `subaccount assets` | spec |
| `GET /sapi/v4/sub-account/assets` | SIGNED | `assetsV4` | `subaccount assets` | spec |
| `GET /sapi/v1/sub-account/spotSummary` | SIGNED | `spotSummary` | `subaccount spot-summary` | spec |
| `GET /sapi/v2/sub-account/futures/account` | SIGNED | `futuresAccount` | `subaccount futures-account` | unit, spec |
| `GET /sapi/v1/sub-account/futures/account` | SIGNED | `futuresAccountV1` | `subaccount futures-account` | spec |
| `GET /sapi/v2/sub-account/futures/accountSummary` | SIGNED | `futuresAccountSummary` | `subaccount futures-summary` | spec |
| `GET /sapi/v1/sub-account/futures/accountSummary` | SIGNED | `futuresAccountSummaryV1` | `subaccount futures-summary` | spec |
| `GET /sapi/v2/sub-account/futures/positionRisk` | SIGNED | `futuresPositionRisk` | `subaccount futures-positions` | spec |
| `GET /sapi/v1/sub-account/futures/positionRisk` | SIGNED | `futuresPositionRiskV1` | `subaccount futures-positions` | spec |
| `GET /sapi/v1/capital/deposit/subAddress` | SIGNED | `depositAddress` | `subaccount deposit-address` | spec |
| `GET /sapi/v1/capital/deposit/subHisrec` | SIGNED | `depositHistory` | `subaccount deposits` | spec |
| `POST /sapi/v1/sub-account/universalTransfer` | SIGNED | `universalTransfer` | `subaccount transfer` | unit, spec |
| `GET /sapi/v1/sub-account/universalTransfer` | SIGNED | `universalTransferHistory` | `subaccount transfers` | unit, spec |
| `POST /sapi/v1/sub-account/futures/transfer` | SIGNED | `futuresTransfer` | `subaccount futures-transfer` | spec |
| `POST /sapi/v1/sub-account/futures/internalTransfer` | SIGNED | `futuresInternalTransfer` | `subaccount futures-internal-transfer` | spec |
| `GET /sapi/v1/sub-account/futures/internalTransfer` | SIGNED | `futuresInternalTransferHistory` | `subaccount futures-internal-transfers` | spec |
| `GET /sapi/v1/sub-account/sub/transfer/history` | SIGNED | `spotTransferHistory` | `subaccount spot-transfers` | spec |
| `POST /sapi/v1/sub-account/transfer/subToMaster` | SIGNED | `transferToMaster` | `subaccount to-master` | spec |
| `POST /sapi/v1/sub-account/transfer/subToSub` | SIGNED | `transferToSub` | `subaccount to-sub` | spec |
| `GET /sapi/v1/sub-account/transfer/subUserHistory` | SIGNED | `subTransferHistory` | `subaccount my-transfers` | spec |
| `POST /sapi/v1/sub-account/futures/move-position` | SIGNED | `movePosition` | `subaccount move-position` | unit, spec |
| `GET /sapi/v1/sub-account/futures/move-position` | SIGNED | `movePositionHistory` | `subaccount move-position-history` | spec |
| `POST /sapi/v1/sub-account/eoptions/enable` | SIGNED | `enableOptions` | `subaccount enable-options` | unit, spec |
| `GET /sapi/v1/sub-account/margin/account` | SIGNED | `marginAccount` | `subaccount margin-account` | spec |
| `GET /sapi/v1/sub-account/margin/accountSummary` | SIGNED | `marginAccountSummary` | `subaccount margin-summary` | spec |
| `POST /sapi/v1/sub-account/margin/transfer` | SIGNED | `marginTransfer` | `subaccount margin-transfer` | unit, spec |
| `GET /sapi/v1/sub-account/subAccountApi` | SIGNED | `apiKeys` | `subaccount api-key list` | unit, spec |
| `POST /sapi/v1/sub-account/subAccountApi` | SIGNED | `createApiKey` | `subaccount api-key create` | unit, spec |
| `POST /sapi/v2/sub-account/subAccountApi` | SIGNED (body) | `createApiKeyV2` | `subaccount api-key create` | unit, spec |
| `DELETE /sapi/v1/sub-account/subAccountApi` | SIGNED | `deleteApiKey` | `subaccount api-key delete` | unit, spec |
| `POST /sapi/v1/sub-account/subAccountApiPermission` | SIGNED | `modifyApiKeyPermission` | `subaccount api-key permissions` | spec |
| `GET /sapi/v1/sub-account/subAccountApi/ipRestriction` | SIGNED | `apiKeyIpRestriction` | `subaccount api-key ip-list` | spec |
| `POST /sapi/v2/sub-account/subAccountApi/ipRestriction` | SIGNED | `addApiKeyIpRestriction` | `subaccount api-key ip-add` | spec |
| `DELETE /sapi/v1/sub-account/subAccountApi/ipRestriction/ipList` | SIGNED | `deleteApiKeyIpList` | `subaccount api-key ip-delete` | spec |
| `GET /sapi/v1/managed-subaccount/info` | SIGNED | `managedList` | `subaccount managed list` | spec |
| `GET /sapi/v1/managed-subaccount/asset` | SIGNED | `managedAssets` | `subaccount managed assets` | spec |
| `GET /sapi/v1/managed-subaccount/fetch-future-asset` | SIGNED | `managedFuturesAssets` | `subaccount managed futures-assets` | spec |
| `GET /sapi/v1/managed-subaccount/marginAsset` | SIGNED | `managedMarginAssets` | `subaccount managed margin-assets` | spec |
| `GET /sapi/v1/managed-subaccount/accountSnapshot` | SIGNED | `managedSnapshot` | `subaccount managed snapshot` | spec |
| `GET /sapi/v1/managed-subaccount/deposit/address` | SIGNED | `managedDepositAddress` | `subaccount managed deposit-address` | spec |
| `POST /sapi/v1/managed-subaccount/deposit` | SIGNED | `managedDeposit` | `subaccount managed deposit` | spec |
| `POST /sapi/v1/managed-subaccount/withdraw` | SIGNED | `managedWithdraw` | `subaccount managed withdraw` | unit, spec |
| `GET /sapi/v1/managed-subaccount/queryTransLogForInvestor` | SIGNED | `managedTransferLogInvestor` | `subaccount managed transfers-investor` | spec |
| `GET /sapi/v1/managed-subaccount/queryTransLogForTradeParent` | SIGNED | `managedTransferLogTradingTeam` | `subaccount managed transfers-trading-team` | spec |
| `GET /sapi/v1/managed-subaccount/query-trans-log` | SIGNED | `managedTransferLogSubAccount` | `subaccount managed transfers-sub` | spec |

### Margin, European options, Portfolio Margin (+ Pro), algo, convert

Files: `margin.ts`, `options.ts`, `portfolio-margin.ts`, `algo.ts`, `convert.ts`, `lossless-json.ts`;
`commands/margin.ts`, `commands/options.ts`, `commands/pm.ts`, `commands/algo.ts`, `commands/convert.ts`,
`commands/product-shared.ts`. Tests: `__tests__/products*.ts`. Additive edits elsewhere: `base.ts` (opt-in
`losslessInts`), `client.ts` (`margin`, `options`, `pm`, `pmPro`, `algo`, `convert`), `index.ts` (exports),
`commands/index.ts` (registration), `__tests__/dry-run.fixture.ts` (args under the product headers).

Sources:

- Endpoint inventory: the official OpenAPI schemas behind the API reference —
  `developers.binance.com/en/docs/catalog/<product>/api/rest-api/1.0.0/schema.yaml` for
  `core-trading-margin-trading` (70 operations), `core-trading-derivatives-trading-options` (44),
  `advanced-trading-derivatives-trading-portfolio-margin` (114), `advanced-trading-derivatives-trading-portfolio-margin-pro`
  (25), `advanced-trading-algo-trading` (12), `core-trading-convert` (9), fetched 2026-12-05. The same lists appear in
  `developers.binance.com/en/docs/llms.txt` ("API Reference"). 274 operations, plus `POST /sapi/v1/userListenToken`
  from the margin page "Listen Token User Data Stream" = **275**.
- Parameters (names, mandatory flags, enums, types) come from the same schemas; the official SDK
  `binance/binance-connector-js` (commit 157fff5, 2026-12-04: `clients/margin-trading`, `derivatives-trading-options`,
  `derivatives-trading-portfolio-margin[-pro]`, `algo`, `convert`) was diffed against them — identical except the special-key
  `apiKey` parameter (SDK drops it; implemented per the docs) and three margin MARKET_DATA endpoints the SDK sends
  unsigned although the schema lists `timestamp` (signed per the docs, ¹ below).
- Streams / hosts / rules: product pages `products/margin-trading/{trade-data-stream,risk-data-stream,listen-token-data-stream,general-info,change-log}`,
  `products/derivatives-trading-options/{user-data-streams,websocket-market-streams/Connect,general-info}`,
  `products/derivatives-trading-portfolio-margin[-pro]/{user-data-streams,general-info}`, the derivatives change log
  (2026-04-14 UM algo migration, 2026-11-28 CM algo migration) and `products/{algo,convert}/general-info`.
- Before: none of these products existed in the module (the old "Excluded" list named algo and convert). After: 275/275.

Verified: **U** unit — `products.test.ts` calls every method and checks method + host + path + auth against
`products-inventory.ts` (the schema list incl. auth), and `products-commands.test.ts` checks that every CLI command's
flags map to exactly the documented parameters, mandatory ones required, GET → read / other → write with the
documented preview endpoint. **L** live public call (`products-live.test.ts`, `LIVE=1`). **K** live: path exists and
answers `-2014 API-key format invalid` without a key (no authenticated request sent). **S** dry-run sweep reached the
preview. Nothing authenticated was sent. ¹ documented MARKET_DATA but the schema lists `timestamp` → signed.
² security type not stated on the page; signed (see semantics).

#### Margin (`margin.ts` → `BinanceMarginClient`, CLI `binance margin`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `POST /sapi/v1/margin/max-leverage` Adjust cross margin max leverage | USER_DATA · signed | `adjustMaxLeverage` | `margin account max-leverage` | U S |
| `DELETE /sapi/v1/margin/isolated/account` Disable Isolated Margin Account | TRADE · signed | `disableIsolatedAccount` | `margin isolated disable` | U S |
| `POST /sapi/v1/margin/isolated/account` Enable Isolated Margin Account | TRADE · signed | `enableIsolatedAccount` | `margin isolated enable` | U S |
| `GET /sapi/v1/bnbBurn` Get BNB Burn Status | USER_DATA · signed | `bnbBurnStatus` | `margin account bnb-burn` | U |
| `GET /sapi/v1/margin/tradeCoeff` Get Summary of Margin account | USER_DATA · signed | `accountSummary` | `margin account summary` | U |
| `GET /sapi/v1/margin/capital-flow` Query Cross Isolated Margin Capital Flow | USER_DATA · signed | `capitalFlow` | `margin account capital-flow-v1` | U |
| `GET /sapi/v2/margin/capital-flow` Query Cross Isolated Margin Capital Flow V2 | USER_DATA · signed | `capitalFlowV2` | `margin account capital-flow` | U |
| `GET /sapi/v1/margin/account` Query Cross Margin Account Details | USER_DATA · signed | `account` | `margin account info` | U |
| `GET /sapi/v1/margin/crossMarginData` Query Cross Margin Fee Data | USER_DATA · signed | `crossMarginData` | `margin account fee-data` | U |
| `GET /sapi/v1/margin/isolated/accountLimit` Query Enabled Isolated Margin Account Limit | USER_DATA · signed | `isolatedAccountLimit` | `margin isolated limit` | U |
| `GET /sapi/v1/margin/isolated/account` Query Isolated Margin Account Info | USER_DATA · signed | `isolatedAccount` | `margin isolated account` | U |
| `GET /sapi/v1/margin/isolatedMarginData` Query Isolated Margin Fee Data | USER_DATA · signed | `isolatedMarginData` | `margin isolated fee-data` | U |
| `GET /sapi/v1/margin/next-hourly-interest-rate` Get future hourly interest rate | USER_DATA · signed | `nextHourlyInterestRate` | `margin loan next-interest-rate` | U |
| `GET /sapi/v1/margin/interestHistory` Get Interest History | USER_DATA · signed | `interestHistory` | `margin loan interest-history` | U |
| `POST /sapi/v1/margin/borrow-repay` Margin account borrow/repay | USER_DATA · signed | `borrowRepay` | `margin loan borrow-repay` | U S |
| `GET /sapi/v1/margin/borrow-repay` Query borrow/repay records in Margin account | USER_DATA · signed | `borrowRepayRecords` | `margin loan records` | U |
| `GET /sapi/v1/margin/interestRateHistory` Query Margin Interest Rate History | USER_DATA · signed | `interestRateHistory` | `margin loan interest-rate-history` | U |
| `GET /sapi/v1/margin/maxBorrowable` Query Max Borrow | USER_DATA · signed | `maxBorrowable` | `margin loan max-borrowable` | U |
| `GET /sapi/v1/margin/crossMarginCollateralRatio` Cross margin collateral ratio | MARKET_DATA · key | `crossMarginCollateralRatio` | `margin market collateral-ratio` | U K |
| `GET /sapi/v1/margin/allPairs` Get All Cross Margin Pairs | MARKET_DATA · key | `allPairs` | `margin market pairs` | U K |
| `GET /sapi/v1/margin/isolated/allPairs` Get All Isolated Margin Symbol | MARKET_DATA · signed ¹ | `isolatedAllPairs` | `margin market isolated-pairs` | U |
| `GET /sapi/v1/margin/allAssets` Get All Margin Assets | MARKET_DATA · key | `allAssets` | `margin market assets` | U K |
| `GET /sapi/v1/margin/delist-schedule` Get Delist Schedule | MARKET_DATA · signed ¹ | `delistSchedule` | `margin market delist-schedule` | U |
| `GET /sapi/v1/margin/limit-price-pairs` Get Limit Price Pairs | MARKET_DATA · key | `limitPricePairs` | `margin market limit-price-pairs` | U K |
| `GET /sapi/v1/margin/list-schedule` Get list Schedule | MARKET_DATA · signed ¹ | `listSchedule` | `margin market list-schedule` | U |
| `GET /sapi/v1/margin/risk-based-liquidation-ratio` Get Margin Asset Risk-Based Liquidation Ratio | MARKET_DATA · key | `riskBasedLiquidationRatio` | `margin market risk-liquidation-ratio` | U K |
| `GET /sapi/v1/margin/restricted-asset` Get Margin Restricted Assets | MARKET_DATA · key | `restrictedAssets` | `margin market restricted-assets` | U K |
| `GET /sapi/v1/margin/isolatedMarginTier` Query Isolated Margin Tier Data | USER_DATA · signed | `isolatedMarginTier` | `margin market isolated-tiers` | U |
| `GET /sapi/v1/margin/leverageBracket` Query Liability Coin Leverage Bracket in Cross Margin Pro Mode | MARKET_DATA · key | `leverageBracket` | `margin market leverage-bracket` | U K |
| `GET /sapi/v1/margin/available-inventory` Query Margin Available Inventory | USER_DATA · signed | `availableInventory` | `margin market available-inventory` | U |
| `GET /sapi/v1/margin/priceIndex` Query Margin PriceIndex | MARKET_DATA · key | `priceIndex` | `margin market price-index` | U K |
| `POST /sapi/v1/margin/apiKey` Create Special Key(Low-Latency Trading) | TRADE · signed | `createSpecialKey` | `margin special-key create` | U S |
| `DELETE /sapi/v1/margin/apiKey` Delete Special Key(Low-Latency Trading) | TRADE · signed | `deleteSpecialKey` | `margin special-key delete` | U S |
| `PUT /sapi/v1/margin/apiKey/ip` Edit ip for Special Key(Low-Latency Trading) | TRADE · signed | `editSpecialKeyIp` | `margin special-key edit-ip` | U S |
| `POST /sapi/v1/margin/exit-special-key-mode` Exit Special Key Mode | TRADE · signed | `exitSpecialKeyMode` | `margin special-key exit-mode` | U S |
| `GET /sapi/v1/margin/forceLiquidationRec` Get Force Liquidation Record | USER_DATA · signed | `forceLiquidationRecords` | `margin account force-liquidations` | U |
| `GET /sapi/v1/margin/exchange-small-liability` Get Small Liability Exchange Coin List | USER_DATA · signed | `smallLiabilityExchangeCoins` | `margin loan small-liability-coins` | U |
| `GET /sapi/v1/margin/exchange-small-liability-history` Get Small Liability Exchange History | USER_DATA · signed | `smallLiabilityExchangeHistory` | `margin loan small-liability-history` | U |
| `POST /sapi/v1/margin/liquidation-loan/repay` Liquidation Loan Repay | MARGIN · signed | `liquidationLoanRepay` | `margin loan liquidation-repay` | U S |
| `DELETE /sapi/v1/margin/openOrders` Margin Account Cancel all Open Orders on a Symbol | TRADE · signed | `cancelOpenOrders` | `margin order cancel-all` | U S |
| `DELETE /sapi/v1/margin/orderList` Margin Account Cancel OCO | TRADE · signed | `cancelOrderList` | `margin orderlist cancel` | U S |
| `DELETE /sapi/v1/margin/order` Margin Account Cancel Order | TRADE · signed | `cancelOrder` | `margin order cancel` | U S |
| `POST /sapi/v1/margin/order/oco` Margin Account New OCO | TRADE · signed | `newOco` | `margin orderlist oco` | U S |
| `POST /sapi/v1/margin/order` Margin Account New Order | TRADE · signed | `newOrder` | `margin order create` | U S |
| `POST /sapi/v1/margin/order/oto` Margin Account New OTO | TRADE · signed | `newOto` | `margin orderlist oto` | U S |
| `POST /sapi/v1/margin/order/otoco` Margin Account New OTOCO | TRADE · signed | `newOtoco` | `margin orderlist otoco` | U S |
| `POST /sapi/v1/margin/manual-liquidation` Margin Manual Liquidation | TRADE · signed | `manualLiquidation` | `margin account manual-liquidation` | U S |
| `GET /sapi/v1/margin/rateLimit/order` Query Current Margin Order Count Usage | TRADE · signed | `orderRateLimit` | `margin order rate-limit` | U |
| `GET /sapi/v1/margin/liquidation-loan` Query Liquidation Loan | USER_DATA · signed | `liquidationLoan` | `margin loan liquidation-loan` | U |
| `GET /sapi/v1/margin/liquidation-loan/repay-history` Query Liquidation Loan Repay History | USER_DATA · signed | `liquidationLoanRepayHistory` | `margin loan liquidation-repay-history` | U |
| `GET /sapi/v1/margin/allOrderList` Query Margin Account's all OCO | USER_DATA · signed | `allOrderLists` | `margin orderlist all` | U |
| `GET /sapi/v1/margin/allOrders` Query Margin Account's All Orders | USER_DATA · signed | `allOrders` | `margin order all` | U |
| `GET /sapi/v1/margin/orderList` Query Margin Account's OCO | USER_DATA · signed | `getOrderList` | `margin orderlist get` | U |
| `GET /sapi/v1/margin/openOrderList` Query Margin Account's Open OCO | USER_DATA · signed | `openOrderLists` | `margin orderlist open` | U |
| `GET /sapi/v1/margin/openOrders` Query Margin Account's Open Orders | USER_DATA · signed | `openOrders` | `margin order open` | U |
| `GET /sapi/v1/margin/oto/openOrderList` Query Margin Account's Open OTO/OTOCO Order Lists | USER_DATA · signed | `openOtoOrderLists` | `margin orderlist open-oto` | U |
| `GET /sapi/v1/margin/order` Query Margin Account's Order | USER_DATA · signed | `getOrder` | `margin order get` | U |
| `GET /sapi/v1/margin/myTrades` Query Margin Account's Trade List | USER_DATA · signed | `myTrades` | `margin order trades` | U |
| `GET /sapi/v1/margin/myPreventedMatches` Query Prevented Matches | USER_DATA · signed | `myPreventedMatches` | `margin order prevented-matches` | U |
| `GET /sapi/v1/margin/apiKey` Query Special key(Low Latency Trading) | TRADE · signed | `specialKey` | `margin special-key get` | U |
| `GET /sapi/v1/margin/api-key-list` Query Special key List(Low Latency Trading) | TRADE · signed | `specialKeyList` | `margin special-key list` | U |
| `POST /sapi/v1/margin/exchange-small-liability` Small Liability Exchange | MARGIN · signed | `smallLiabilityExchange` | `margin loan small-liability-exchange` | U S |
| `GET /sapi/v1/margin/transfer` Get Cross Margin Transfer History | USER_DATA · signed | `transferHistory` | `margin transfer history` | U |
| `GET /sapi/v1/margin/maxTransferable` Query Max Transfer-Out Amount | USER_DATA · signed | `maxTransferable` | `margin transfer max-transferable` | U |
| `DELETE /sapi/v1/margin/listen-key` Close User Data Stream | USER_STREAM · key | `closeListenKeyV1` | `margin listen-key close-v1` | U S |
| `DELETE /sapi/v2/margin/listen-key` Close User Data Stream V2 | USER_STREAM · key | `closeListenKey` | `margin listen-key close` | U S |
| `PUT /sapi/v1/margin/listen-key` Keepalive User Data Stream | USER_STREAM · key | `keepaliveListenKeyV1` | `margin listen-key keepalive-v1` | U S |
| `PUT /sapi/v2/margin/listen-key` Keepalive User Data Stream V2 | USER_STREAM · key | `keepaliveListenKey` | `margin listen-key keepalive` | U S |
| `POST /sapi/v1/margin/listen-key` Start User Data Stream | USER_STREAM · key | `createListenKeyV1` | `margin listen-key create-v1` | U S |
| `POST /sapi/v2/margin/listen-key` Start User Data Stream V2 | USER_STREAM · key | `createListenKey` | `margin listen-key create` | U S |
| `POST /sapi/v1/userListenToken` Create listenToken (Listen Token User Data Stream page) | not stated · signed ² | `createListenToken` | `margin listen-key token` | U S |

#### European options (`options.ts` → `BinanceOptionsClient`, CLI `binance options`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /eapi/v1/bill` Account Funding Flow | USER_DATA · signed | `bill` | `options account bill` | U |
| `GET /eapi/v1/marginAccount` Option Margin Account Information | USER_DATA · signed | `marginAccount` | `options account info` | U |
| `GET /eapi/v1/time` Check Server Time | NONE | `time` | `options market time` | U L |
| `GET /eapi/v1/exchangeInfo` Exchange Information | NONE | `exchangeInfo` | `options market exchange-info` | U L |
| `GET /eapi/v1/exerciseHistory` Historical Exercise Records | NONE | `exerciseHistory` | `options market exercise-history` | U L |
| `GET /eapi/v1/index` Index Price | NONE | `indexPrice` | `options market index` | U L |
| `GET /eapi/v1/klines` Kline/Candlestick Data | NONE | `klines` | `options market klines` | U L |
| `GET /eapi/v1/openInterest` Open Interest | NONE | `openInterest` | `options market open-interest` | U L |
| `GET /eapi/v1/mark` Option Mark Price | NONE | `markPrice` | `options market mark` | U L |
| `GET /eapi/v1/depth` Order Book | NONE | `depth` | `options market depth` | U L |
| `GET /eapi/v1/blockTrades` Recent Block Trades List | NONE | `blockTrades` | `options market block-trades` | U L |
| `GET /eapi/v1/trades` Recent Trades List | NONE | `trades` | `options market trades` | U L |
| `GET /eapi/v1/ping` Test Connectivity | NONE | `ping` | `options market ping` | U L |
| `GET /eapi/v1/ticker` 24hr Ticker Price Change Statistics | NONE | `ticker` | `options market ticker` | U L |
| `POST /eapi/v1/block/order/execute` Accept Block Trade Order | TRADE · signed | `acceptBlockOrder` | `options block accept` | U S |
| `GET /eapi/v1/block/user-trades` Account Block Trade List | USER_DATA · signed | `blockUserTrades` | `options block trades` | U |
| `DELETE /eapi/v1/block/order/create` Cancel Block Trade Order | TRADE · signed | `cancelBlockOrder` | `options block cancel` | U S |
| `PUT /eapi/v1/block/order/create` Extend Block Trade Order | TRADE · signed | `extendBlockOrder` | `options block extend` | U S |
| `POST /eapi/v1/block/order/create` New Block Trade Order | TRADE · signed | `newBlockOrder` | `options block create` | U S |
| `GET /eapi/v1/block/order/execute` Query Block Trade Details | USER_DATA · signed | `blockOrderDetails` | `options block details` | U |
| `GET /eapi/v1/block/order/orders` Query Block Trade Order | TRADE · signed | `blockOrders` | `options block orders` | U |
| `POST /eapi/v1/countdownCancelAllHeartBeat` Auto-Cancel All Open Orders (Kill-Switch) Heartbeat | TRADE · signed | `countdownHeartbeat` | `options mm heartbeat` | U S |
| `GET /eapi/v1/countdownCancelAll` Get Auto-Cancel All Open Orders (Kill-Switch) Config | TRADE · signed | `countdownConfig` | `options mm countdown` | U |
| `GET /eapi/v1/mmp` Get Market Maker Protection Config | TRADE · signed | `mmpConfig` | `options mm mmp` | U |
| `POST /eapi/v1/mmpReset` Reset Market Maker Protection Config | TRADE · signed | `resetMmp` | `options mm mmp-reset` | U S |
| `POST /eapi/v1/countdownCancelAll` Set Auto-Cancel All Open Orders (Kill-Switch) Config | TRADE · signed | `setCountdown` | `options mm countdown-set` | U S |
| `POST /eapi/v1/mmpSet` Set Market Maker Protection Config | TRADE · signed | `setMmp` | `options mm mmp-set` | U S |
| `GET /eapi/v1/userTrades` Account Trade List | USER_DATA · signed | `userTrades` | `options order trades` | U |
| `DELETE /eapi/v1/allOpenOrdersByUnderlying` Cancel All Option Orders By Underlying | TRADE · signed | `cancelAllByUnderlying` | `options order cancel-underlying` | U S |
| `DELETE /eapi/v1/allOpenOrders` Cancel all Option orders on specific symbol | TRADE · signed | `cancelAllOpenOrders` | `options order cancel-all` | U S |
| `DELETE /eapi/v1/batchOrders` Cancel Multiple Option Orders | TRADE · signed | `cancelBatchOrders` | `options order batch-cancel` | U S |
| `DELETE /eapi/v1/order` Cancel Option Order | TRADE · signed | `cancelOrder` | `options order cancel` | U S |
| `POST /eapi/v1/order` New Order | TRADE · signed | `newOrder` | `options order create` | U S |
| `GET /eapi/v1/position` Option Position Information | USER_DATA · signed | `positions` | `options position list` | U |
| `POST /eapi/v1/batchOrders` Place Multiple Orders | TRADE · signed | `newBatchOrders` | `options order batch-create` | U S |
| `GET /eapi/v1/openOrders` Query Current Open Option Orders | USER_DATA · signed | `openOrders` | `options order open` | U |
| `GET /eapi/v1/historyOrders` Query Option Order History | TRADE · signed | `historyOrders` | `options order history` | U |
| `GET /eapi/v1/order` Query Single Order | TRADE · signed | `getOrder` | `options order get` | U |
| `POST /eapi/v1/stock/contract` TradFi Options Contract | USER_DATA · signed | `signTradfiContract` | `options account tradfi-contract` | U S |
| `GET /eapi/v1/commission` User Commission | USER_DATA · signed | `commission` | `options account commission` | U |
| `GET /eapi/v1/exerciseRecord` User Exercise Record | USER_DATA · signed | `exerciseRecord` | `options account exercise-record` | U |
| `DELETE /eapi/v1/listenKey` Close User Data Stream | USER_STREAM · key | `closeListenKey` | `options listen-key close` | U S |
| `PUT /eapi/v1/listenKey` Keepalive User Data Stream | USER_STREAM · key | `keepaliveListenKey` | `options listen-key keepalive` | U S |
| `POST /eapi/v1/listenKey` Start User Data Stream | USER_STREAM · key | `createListenKey` | `options listen-key create` | U S |

#### Portfolio Margin (`portfolio-margin.ts` → `BinancePortfolioMarginClient`, CLI `binance pm`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /papi/v1/balance` Account Balance | USER_DATA · signed | `balance` | `pm account balance` | U |
| `GET /papi/v1/account` Account Information | USER_DATA · signed | `account` | `pm account info` | U |
| `POST /papi/v1/bnb-transfer` BNB transfer | TRADE · signed | `bnbTransfer` | `pm account bnb-transfer` | U S |
| `POST /papi/v1/repay-futures-switch` Change Auto-repay-futures Status | TRADE · signed | `setAutoRepayFutures` | `pm account auto-repay-set` | U S |
| `POST /papi/v1/cm/leverage` Change CM Initial Leverage | TRADE · signed | `changeCmLeverage` | `pm cm leverage` | U S |
| `POST /papi/v1/cm/positionSide/dual` Change CM Position Mode | TRADE · signed | `changeCmPositionMode` | `pm cm position-mode-set` | U S |
| `POST /papi/v1/um/leverage` Change UM Initial Leverage | TRADE · signed | `changeUmLeverage` | `pm um leverage` | U S |
| `POST /papi/v1/um/positionSide/dual` Change UM Position Mode | TRADE · signed | `changeUmPositionMode` | `pm um position-mode-set` | U S |
| `GET /papi/v1/cm/leverageBracket` CM Notional and Leverage Brackets | USER_DATA · signed | `cmLeverageBracket` | `pm cm leverage-bracket` | U |
| `POST /papi/v1/auto-collection` Fund Auto-collection | TRADE · signed | `autoCollection` | `pm account auto-collection` | U S |
| `POST /papi/v1/asset-collection` Fund Collection by Asset | TRADE · signed | `assetCollection` | `pm account asset-collection` | U S |
| `GET /papi/v1/repay-futures-switch` Get Auto-repay-futures Status | USER_DATA · signed | `autoRepayFutures` | `pm account auto-repay` | U |
| `GET /papi/v1/cm/account` Get CM Account Detail | USER_DATA · signed | `cmAccount` | `pm cm account` | U |
| `GET /papi/v1/cm/positionSide/dual` Get CM Current Position Mode | USER_DATA · signed | `cmPositionMode` | `pm cm position-mode` | U |
| `GET /papi/v1/cm/order/asyn/id` Get CM Futures Order Download Link by Id | USER_DATA · signed | `cmOrderDownloadLink` | `pm cm download-orders-link` | U |
| `GET /papi/v1/cm/trade/asyn/id` Get CM Futures Trade Download Link by Id | USER_DATA · signed | `cmTradeDownloadLink` | `pm cm download-trades-link` | U |
| `GET /papi/v1/cm/income/asyn/id` Get CM Futures Transaction Download Link by Id | USER_DATA · signed | `cmIncomeDownloadLink` | `pm cm download-income-link` | U |
| `GET /papi/v1/cm/income` Get CM Income History | USER_DATA · signed | `cmIncome` | `pm cm income` | U |
| `GET /papi/v1/cm/order/asyn` Get Download Id For CM Futures Order History | USER_DATA · signed | `cmOrderDownloadId` | `pm cm download-orders` | U |
| `GET /papi/v1/cm/trade/asyn` Get Download Id For CM Futures Trade History | USER_DATA · signed | `cmTradeDownloadId` | `pm cm download-trades` | U |
| `GET /papi/v1/cm/income/asyn` Get Download Id For CM Futures Transaction History | USER_DATA · signed | `cmIncomeDownloadId` | `pm cm download-income` | U |
| `GET /papi/v1/um/order/asyn` Get Download Id For UM Futures Order History | USER_DATA · signed | `umOrderDownloadId` | `pm um download-orders` | U |
| `GET /papi/v1/um/trade/asyn` Get Download Id For UM Futures Trade History | USER_DATA · signed | `umTradeDownloadId` | `pm um download-trades` | U |
| `GET /papi/v1/um/income/asyn` Get Download Id For UM Futures Transaction History | USER_DATA · signed | `umIncomeDownloadId` | `pm um download-income` | U |
| `GET /papi/v1/margin/marginInterestHistory` Get Margin Borrow/Loan Interest History | USER_DATA · signed | `marginInterestHistory` | `pm margin interest-history` | U |
| `GET /papi/v1/um/account` Get UM Account Detail | USER_DATA · signed | `umAccount` | `pm um account` | U |
| `GET /papi/v2/um/account` Get UM Account Detail V2 | USER_DATA · signed | `umAccountV2` | `pm um account-v2` | U |
| `GET /papi/v1/um/positionSide/dual` Get UM Current Position Mode | USER_DATA · signed | `umPositionMode` | `pm um position-mode` | U |
| `GET /papi/v1/um/order/asyn/id` Get UM Futures Order Download Link by Id | USER_DATA · signed | `umOrderDownloadLink` | `pm um download-orders-link` | U |
| `GET /papi/v1/um/trade/asyn/id` Get UM Futures Trade Download Link by Id | USER_DATA · signed | `umTradeDownloadLink` | `pm um download-trades-link` | U |
| `GET /papi/v1/um/income/asyn/id` Get UM Futures Transaction Download Link by Id | USER_DATA · signed | `umIncomeDownloadLink` | `pm um download-income-link` | U |
| `GET /papi/v1/um/income` Get UM Income History | USER_DATA · signed | `umIncome` | `pm um income` | U |
| `GET /papi/v1/cm/commissionRate` Get User Commission Rate for CM | USER_DATA · signed | `cmCommissionRate` | `pm cm commission-rate` | U |
| `GET /papi/v1/um/commissionRate` Get User Commission Rate for UM | USER_DATA · signed | `umCommissionRate` | `pm um commission-rate` | U |
| `GET /papi/v1/margin/maxBorrowable` Margin Max Borrow | USER_DATA · signed | `marginMaxBorrowable` | `pm margin max-borrowable` | U |
| `GET /papi/v1/um/apiTradingStatus` Portfolio Margin UM Trading Quantitative Rules Indicators | USER_DATA · signed | `umApiTradingStatus` | `pm um trading-status` | U |
| `GET /papi/v1/cm/positionRisk` Query CM Position Information | USER_DATA · signed | `cmPositionRisk` | `pm cm positions` | U |
| `GET /papi/v1/margin/marginLoan` Query Margin Loan Record | USER_DATA · signed | `marginLoanRecords` | `pm margin loans` | U |
| `GET /papi/v1/margin/maxWithdraw` Query Margin Max Withdraw | USER_DATA · signed | `marginMaxWithdraw` | `pm margin max-withdraw` | U |
| `GET /papi/v1/margin/repayLoan` Query Margin repay Record | USER_DATA · signed | `marginRepayRecords` | `pm margin repays` | U |
| `GET /papi/v1/portfolio/interest-history` Query Portfolio Margin Negative Balance Interest History | USER_DATA · signed | `negativeBalanceInterestHistory` | `pm account negative-interest` | U |
| `GET /papi/v1/um/positionRisk` Query UM Position Information | USER_DATA · signed | `umPositionRisk` | `pm um positions` | U |
| `GET /papi/v1/portfolio/negative-balance-exchange-record` Query User Negative Balance Auto Exchange Record | USER_DATA · signed | `negativeBalanceExchangeRecord` | `pm account negative-exchange-record` | U |
| `GET /papi/v1/rateLimit/order` Query User Rate Limit | USER_DATA · signed | `orderRateLimit` | `pm account rate-limit` | U |
| `POST /papi/v1/repay-futures-negative-balance` Repay futures Negative Balance | USER_DATA · signed | `repayFuturesNegativeBalance` | `pm account repay-negative-balance` | U S |
| `GET /papi/v1/um/accountConfig` UM Futures Account Configuration | USER_DATA · signed | `umAccountConfig` | `pm um account-config` | U |
| `GET /papi/v1/um/symbolConfig` UM Futures Symbol Configuration | USER_DATA · signed | `umSymbolConfig` | `pm um symbol-config` | U |
| `GET /papi/v1/um/leverageBracket` UM Notional and Leverage Brackets | USER_DATA · signed | `umLeverageBracket` | `pm um leverage-bracket` | U |
| `GET /papi/v1/ping` Test Connectivity | NONE | `ping` | `pm account ping` | U L |
| `DELETE /papi/v1/cm/algo/allOpenOrders` Cancel All CM Algo Open Orders | TRADE · signed | `cancelAllCmAlgoOrders` | `pm cm algo-cancel-all` | U S |
| `DELETE /papi/v1/cm/conditional/allOpenOrders` Cancel All CM Open Conditional Orders | TRADE · signed | `cancelAllCmConditionalOrders` | `pm cm conditional-cancel-all` | U S |
| `DELETE /papi/v1/cm/allOpenOrders` Cancel All CM Open Orders | TRADE · signed | `cancelAllCmOrders` | `pm cm cancel-all` | U S |
| `DELETE /papi/v1/um/algo/allOpenOrders` Cancel All UM Algo Open Orders | TRADE · signed | `cancelAllUmAlgoOrders` | `pm um algo-cancel-all` | U S |
| `DELETE /papi/v1/um/allOpenOrders` Cancel All UM Open Orders | TRADE · signed | `cancelAllUmOrders` | `pm um cancel-all` | U S |
| `DELETE /papi/v1/cm/algo/order` Cancel CM Algo Order | TRADE · signed | `cancelCmAlgoOrder` | `pm cm algo-cancel` | U S |
| `DELETE /papi/v1/cm/conditional/order` Cancel CM Conditional Order | TRADE · signed | `cancelCmConditionalOrder` | `pm cm conditional-cancel` | U S |
| `DELETE /papi/v1/cm/order` Cancel CM Order | TRADE · signed | `cancelCmOrder` | `pm cm cancel` | U S |
| `DELETE /papi/v1/margin/allOpenOrders` Cancel Margin Account All Open Orders on a Symbol | TRADE · signed | `cancelAllMarginOrders` | `pm margin cancel-all` | U S |
| `DELETE /papi/v1/margin/orderList` Cancel Margin Account OCO Orders | TRADE · signed | `cancelMarginOrderList` | `pm margin oco-cancel` | U S |
| `DELETE /papi/v1/margin/order` Cancel Margin Account Order | TRADE · signed | `cancelMarginOrder` | `pm margin cancel` | U S |
| `DELETE /papi/v1/um/algo/order` Cancel UM Algo Order | TRADE · signed | `cancelUmAlgoOrder` | `pm um algo-cancel` | U S |
| `DELETE /papi/v1/um/order` Cancel UM Order | TRADE · signed | `cancelUmOrder` | `pm um cancel` | U S |
| `GET /papi/v1/cm/userTrades` CM Account Trade List | USER_DATA · signed | `cmUserTrades` | `pm cm trades` | U |
| `GET /papi/v1/cm/adlQuantile` CM Position ADL Quantile Estimation | USER_DATA · signed | `cmAdlQuantile` | `pm cm adl-quantile` | U |
| `POST /papi/v1/um/stock/contract` Futures TradFi Perps Contract | USER_DATA · signed | `signUmTradfiContract` | `pm um tradfi-contract` | U S |
| `GET /papi/v1/um/feeBurn` Get UM Futures BNB Burn Status | USER_DATA · signed | `umFeeBurn` | `pm um fee-burn` | U |
| `POST /papi/v1/marginLoan` Margin Account Borrow | MARGIN · signed | `marginBorrow` | `pm margin borrow` | U S |
| `POST /papi/v1/margin/order/oco` Margin Account New OCO | TRADE · signed | `newMarginOco` | `pm margin oco` | U S |
| `POST /papi/v1/repayLoan` Margin Account Repay | MARGIN · signed | `marginRepay` | `pm margin repay` | U S |
| `POST /papi/v1/margin/repay-debt` Margin Account Repay Debt | TRADE · signed | `marginRepayDebt` | `pm margin repay-debt` | U S |
| `GET /papi/v1/margin/myTrades` Margin Account Trade List | USER_DATA · signed | `marginTrades` | `pm margin trades` | U |
| `PUT /papi/v1/cm/order` Modify CM Order | TRADE · signed | `modifyCmOrder` | `pm cm modify` | U S |
| `PUT /papi/v1/um/order` Modify UM Order | TRADE · signed | `modifyUmOrder` | `pm um modify` | U S |
| `POST /papi/v1/cm/algo/order` New CM Algo Order | TRADE · signed | `newCmAlgoOrder` | `pm cm algo-create` | U S |
| `POST /papi/v1/cm/conditional/order` New CM Conditional Order | TRADE · signed | `newCmConditionalOrder` | `pm cm conditional-create` | U S |
| `POST /papi/v1/cm/order` New CM Order | TRADE · signed | `newCmOrder` | `pm cm create` | U S |
| `POST /papi/v1/margin/order` New Margin Order | TRADE · signed | `newMarginOrder` | `pm margin create` | U S |
| `POST /papi/v1/um/algo/order` New UM Algo Order | TRADE · signed | `newUmAlgoOrder` | `pm um algo-create` | U S |
| `POST /papi/v1/um/order` New UM Order | TRADE · signed | `newUmOrder` | `pm um create` | U S |
| `GET /papi/v1/cm/conditional/allOrders` Query All CM Conditional Orders | USER_DATA · signed | `cmConditionalAllOrders` | `pm cm conditional-all` | U |
| `GET /papi/v1/cm/allOrders` Query All CM Orders | USER_DATA · signed | `cmAllOrders` | `pm cm all` | U |
| `GET /papi/v1/cm/algo/openAlgoOrders` Query All Current CM Open Algo Orders | USER_DATA · signed | `cmOpenAlgoOrders` | `pm cm algo-open` | U |
| `GET /papi/v1/cm/conditional/openOrders` Query All Current CM Open Conditional Orders | USER_DATA · signed | `cmOpenConditionalOrders` | `pm cm conditional-open` | U |
| `GET /papi/v1/cm/openOrders` Query All Current CM Open Orders | USER_DATA · signed | `cmOpenOrders` | `pm cm open` | U |
| `GET /papi/v1/um/algo/openAlgoOrders` Query All Current UM Open Algo Orders | USER_DATA · signed | `umOpenAlgoOrders` | `pm um algo-open` | U |
| `GET /papi/v1/um/openOrders` Query All Current UM Open Orders | USER_DATA · signed | `umOpenOrders` | `pm um open` | U |
| `GET /papi/v1/margin/allOrders` Query All Margin Account Orders | USER_DATA · signed | `marginAllOrders` | `pm margin all` | U |
| `GET /papi/v1/um/allOrders` Query All UM Orders | USER_DATA · signed | `umAllOrders` | `pm um all` | U |
| `GET /papi/v1/cm/algo/allAlgoOrders` Query CM Algo Order History | USER_DATA · signed | `cmAlgoOrderHistory` | `pm cm algo-history` | U |
| `GET /papi/v1/cm/conditional/orderHistory` Query CM Conditional Order History | USER_DATA · signed | `cmConditionalOrderHistory` | `pm cm conditional-history` | U |
| `GET /papi/v1/cm/orderAmendment` Query CM Modify Order History | TRADE · signed | `cmOrderAmendments` | `pm cm amendments` | U |
| `GET /papi/v1/cm/order` Query CM Order | USER_DATA · signed | `getCmOrder` | `pm cm get` | U |
| `GET /papi/v1/cm/algo/algoOrder` Query Current CM Open Algo Order | USER_DATA · signed | `getCmAlgoOrder` | `pm cm algo-get` | U |
| `GET /papi/v1/cm/conditional/openOrder` Query Current CM Open Conditional Order | USER_DATA · signed | `getCmOpenConditionalOrder` | `pm cm conditional-get` | U |
| `GET /papi/v1/cm/openOrder` Query Current CM Open Order | USER_DATA · signed | `getCmOpenOrder` | `pm cm open-get` | U |
| `GET /papi/v1/margin/openOrders` Query Current Margin Open Order | USER_DATA · signed | `marginOpenOrders` | `pm margin open` | U |
| `GET /papi/v1/um/algo/algoOrder` Query Current UM Open Algo Order | USER_DATA · signed | `getUmAlgoOrder` | `pm um algo-get` | U |
| `GET /papi/v1/um/openOrder` Query Current UM Open Order | USER_DATA · signed | `getUmOpenOrder` | `pm um open-get` | U |
| `GET /papi/v1/margin/order` Query Margin Account Order | USER_DATA · signed | `getMarginOrder` | `pm margin get` | U |
| `GET /papi/v1/margin/allOrderList` Query Margin Account's all OCO | USER_DATA · signed | `marginAllOrderLists` | `pm margin oco-all` | U |
| `GET /papi/v1/margin/orderList` Query Margin Account's OCO | USER_DATA · signed | `getMarginOrderList` | `pm margin oco-get` | U |
| `GET /papi/v1/margin/openOrderList` Query Margin Account's Open OCO | USER_DATA · signed | `marginOpenOrderLists` | `pm margin oco-open` | U |
| `GET /papi/v1/um/algo/allAlgoOrders` Query UM Algo Order History | USER_DATA · signed | `umAlgoOrderHistory` | `pm um algo-history` | U |
| `GET /papi/v1/um/orderAmendment` Query UM Modify Order History | TRADE · signed | `umOrderAmendments` | `pm um amendments` | U |
| `GET /papi/v1/um/order` Query UM Order | USER_DATA · signed | `getUmOrder` | `pm um get` | U |
| `GET /papi/v1/cm/forceOrders` Query User's CM Force Orders | USER_DATA · signed | `cmForceOrders` | `pm cm force-orders` | U |
| `GET /papi/v1/margin/forceOrders` Query User's Margin Force Orders | USER_DATA · signed | `marginForceOrders` | `pm margin force-orders` | U |
| `GET /papi/v1/um/forceOrders` Query User's UM Force Orders | USER_DATA · signed | `umForceOrders` | `pm um force-orders` | U |
| `POST /papi/v1/um/feeBurn` Toggle BNB Burn On UM Futures Trade | TRADE · signed | `setUmFeeBurn` | `pm um fee-burn-set` | U S |
| `GET /papi/v1/um/userTrades` UM Account Trade List | USER_DATA · signed | `umUserTrades` | `pm um trades` | U |
| `GET /papi/v1/um/adlQuantile` UM Position ADL Quantile Estimation | USER_DATA · signed | `umAdlQuantile` | `pm um adl-quantile` | U |
| `DELETE /papi/v1/listenKey` Close User Data Stream | USER_STREAM · key | `closeListenKey` | `pm listen-key close` | U S |
| `PUT /papi/v1/listenKey` Keepalive User Data Stream | USER_STREAM · key | `keepaliveListenKey` | `pm listen-key keepalive` | U S |
| `POST /papi/v1/listenKey` Start User Data Stream | USER_STREAM · key | `createListenKey` | `pm listen-key create` | U S |

#### Portfolio Margin Pro (`portfolio-margin.ts` → `BinancePortfolioMarginProClient`, CLI `binance pm pro`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `POST /sapi/v1/portfolio/bnb-transfer` BNB transfer | USER_DATA · signed | `bnbTransfer` | `pm pro bnb-transfer` | U S |
| `POST /sapi/v1/portfolio/repay-futures-switch` Change Auto-repay-futures Status | TRADE · signed | `setAutoRepayFutures` | `pm pro auto-repay-set` | U S |
| `DELETE /sapi/v1/portfolio/margin-call-level` Delete Margin Call Level | USER_DATA · signed | `deleteMarginCallLevel` | `pm pro margin-call-delete` | U S |
| `POST /sapi/v1/portfolio/auto-collection` Fund Auto-collection | USER_DATA · signed | `autoCollection` | `pm pro auto-collection` | U S |
| `POST /sapi/v1/portfolio/asset-collection` Fund Collection by Asset | USER_DATA · signed | `assetCollection` | `pm pro asset-collection` | U S |
| `GET /sapi/v1/portfolio/repay-futures-switch` Get Auto-repay-futures Status | USER_DATA · signed | `autoRepayFutures` | `pm pro auto-repay` | U |
| `GET /sapi/v1/portfolio/delta-mode` Get Delta Mode Status | USER_DATA · signed | `deltaMode` | `pm pro delta-mode` | U |
| `GET /sapi/v1/portfolio/margin-call-level` Get Margin Call Level | USER_DATA · signed | `marginCallLevel` | `pm pro margin-call` | U |
| `GET /sapi/v1/portfolio/balance` Get Portfolio Margin Pro Account Balance | USER_DATA · signed | `balance` | `pm pro balance` | U |
| `GET /sapi/v1/portfolio/account` Get Portfolio Margin Pro Account Info | USER_DATA · signed | `account` | `pm pro account` | U |
| `GET /sapi/v2/portfolio/account` Get Portfolio Margin Pro SPAN Account Info | USER_DATA · signed | `spanAccount` | `pm pro span-account` | U |
| `GET /sapi/v1/portfolio/earn-asset-balance` Get Transferable Earn Asset Balance for Portfolio Margin | USER_DATA · signed | `earnAssetBalance` | `pm pro earn-asset-balance` | U |
| `POST /sapi/v1/portfolio/repay` Portfolio Margin Pro Bankruptcy Loan Repay | TRADE · signed | `repayBankruptcyLoan` | `pm pro bankruptcy-repay` | U S |
| `GET /sapi/v1/portfolio/pmLoan` Query Portfolio Margin Pro Bankruptcy Loan Amount | USER_DATA · signed | `bankruptcyLoan` | `pm pro bankruptcy-loan` | U |
| `GET /sapi/v1/portfolio/pmloan-history` Query Portfolio Margin Pro Bankruptcy Loan Repay History | USER_DATA · signed | `bankruptcyLoanRepayHistory` | `pm pro bankruptcy-history` | U |
| `GET /sapi/v1/portfolio/interest-history` Query Portfolio Margin Pro Negative Balance Interest History | USER_DATA · signed | `negativeBalanceInterestHistory` | `pm pro negative-interest` | U |
| `POST /sapi/v1/portfolio/repay-futures-negative-balance` Repay futures Negative Balance | USER_DATA · signed | `repayFuturesNegativeBalance` | `pm pro repay-negative-balance` | U S |
| `POST /sapi/v1/portfolio/margin-call-level` Set Margin Call Level | USER_DATA · signed | `setMarginCallLevel` | `pm pro margin-call-set` | U S |
| `POST /sapi/v1/portfolio/delta-mode` Switch Delta Mode | TRADE · signed | `switchDeltaMode` | `pm pro delta-mode-set` | U S |
| `POST /sapi/v1/portfolio/earn-asset-transfer` Transfer LDUSDT/RWUSD for Portfolio Margin | TRADE · signed | `earnAssetTransfer` | `pm pro earn-asset-transfer` | U S |
| `GET /sapi/v1/portfolio/margin-asset-leverage` Get Portfolio Margin Asset Leverage | USER_DATA · signed | `assetLeverage` | `pm pro asset-leverage` | U |
| `GET /sapi/v2/portfolio/retail/collateralRate` Get Portfolio Margin Tiered Collateral Rates | MARKET_DATA · key | `retailTieredCollateralRate` | `pm pro tiered-collateral-rates` | U K |
| `GET /sapi/v1/portfolio/collateralRate` Portfolio Margin Collateral Rate | MARKET_DATA · key | `collateralRate` | `pm pro collateral-rate` | U K |
| `GET /sapi/v2/portfolio/collateralRate` Portfolio Margin Pro Tiered Collateral Rate | USER_DATA · signed | `tieredCollateralRate` | `pm pro pro-tiered-collateral-rate` | U |
| `GET /sapi/v1/portfolio/asset-index-price` Query Portfolio Margin Asset Index Price | MARKET_DATA · key | `assetIndexPrice` | `pm pro asset-index-price` | U K |

#### Algo trading (`algo.ts` → `BinanceAlgoClient`, CLI `binance algo`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `DELETE /sapi/v1/algo/futures/order` Cancel Futures Algo Order | TRADE · signed | `cancelFuturesAlgoOrder` | `algo futures cancel` | U S |
| `GET /sapi/v1/algo/futures/openOrders` Query Current Futures Algo Open Orders | USER_DATA · signed | `futuresOpenOrders` | `algo futures open` | U |
| `GET /sapi/v1/algo/futures/historicalOrders` Query Historical Futures Algo Orders | USER_DATA · signed | `futuresHistoricalOrders` | `algo futures history` | U |
| `GET /sapi/v1/algo/futures/subOrders` Query Futures Sub Orders | USER_DATA · signed | `futuresSubOrders` | `algo futures sub-orders` | U |
| `POST /sapi/v1/algo/futures/newOrderTwap` Time-Weighted Futures Average Price (Twap) New Order | TRADE · signed | `newFuturesTwap` | `algo futures twap` | U S |
| `POST /sapi/v1/algo/futures/newOrderVp` Volume Participation (VP) New Order | TRADE · signed | `newFuturesVp` | `algo futures vp` | U S |
| `DELETE /sapi/v1/algo/spot/order` Cancel Spot Algo Order | TRADE · signed | `cancelSpotAlgoOrder` | `algo spot cancel` | U S |
| `GET /sapi/v1/algo/spot/openOrders` Query Current Spot Algo Open Orders | USER_DATA · signed | `spotOpenOrders` | `algo spot open` | U |
| `GET /sapi/v1/algo/spot/historicalOrders` Query Historical Spot Algo Orders | USER_DATA · signed | `spotHistoricalOrders` | `algo spot history` | U |
| `GET /sapi/v1/algo/spot/subOrders` Query Spot Sub Orders | USER_DATA · signed | `spotSubOrders` | `algo spot sub-orders` | U |
| `POST /sapi/v1/algo/spot/newOrderTwap` Time-Weighted Spot Average Price(Twap) New Order | TRADE · signed | `newSpotTwap` | `algo spot twap` | U S |
| `POST /sapi/v1/algo/spot/newOrderVp` Volume Participation (VP) New Order | TRADE · signed | `newSpotVp` | `algo spot vp` | U S |

#### Convert (`convert.ts` → `BinanceConvertClient`, CLI `binance convert`)

| Endpoint | Security | Method | CLI | Verified |
|---|---|---|---|---|
| `GET /sapi/v1/convert/exchangeInfo` List All Convert Pairs | NONE | `exchangeInfo` | `convert pairs` | U L |
| `GET /sapi/v1/convert/assetInfo` Query order quantity precision per asset | USER_DATA · signed | `assetInfo` | `convert asset-info` | U |
| `POST /sapi/v1/convert/acceptQuote` Accept Quote | TRADE · signed | `acceptQuote` | `convert accept` | U S |
| `POST /sapi/v1/convert/limit/cancelOrder` Cancel limit order | TRADE · signed | `cancelLimitOrder` | `convert limit-cancel` | U S |
| `GET /sapi/v1/convert/tradeFlow` Get Convert Trade History | USER_DATA · signed | `tradeFlow` | `convert history` | U |
| `GET /sapi/v1/convert/orderStatus` Order status | USER_DATA · signed | `orderStatus` | `convert status` | U |
| `POST /sapi/v1/convert/limit/placeOrder` Place limit order | TRADE · signed | `placeLimitOrder` | `convert limit-place` | U S |
| `GET /sapi/v1/convert/limit/queryOpenOrders` Query limit open orders | USER_DATA · signed | `limitOpenOrders` | `convert limit-open` | U |
| `POST /sapi/v1/convert/getQuote` Send Quote Request | TRADE · signed | `getQuote` | `convert quote` | U S |

## Not in the official docs

- **A withdrawal needs `--network`** (`wallet withdraw`, `travel-rule withdraw`, `travel-rule broker-withdraw`): the
  API takes `network` as optional and then uses "the default network of the coin". The CLI refuses a withdrawal
  without it, and the preview names the network — coins sent over a network the address is not on are lost. The
  client methods keep the documented optional parameter; `raw` reaches the endpoint as documented.
- **Integers beyond 2^53 are kept exact everywhere**, not only for options: every REST response, user-data and
  WebSocket API frame is parsed with `lossless-json.ts` (such an integer comes back as a string, smaller ones stay
  numbers), and an id given as a flag is passed digit for digit (`exactInteger`). Not sent exactly: an id above 2^53 in
  a WebSocket API request (it is sent as a JSON string there).
- MARKET_DATA endpoints that answer anonymously — spot `GET /api/v3/historicalBlockTrades`, USDⓈ-M
  `/futures/data/topLongShort{Position,Account}Ratio`: the docs mark them MARKET_DATA (API key). The client sends the
  key when one is configured and an anonymous request otherwise (live probe 2026-12-05: all answer without a key).
- COIN-M `GET /dapi/v1/premiumIndex?pair=BTCUSD` ignores `pair` and returns every symbol (live probe 2026-12-05: 30
  rows). The documented param is still sent; the payload is not filtered client-side.
- env `demo` uses the futures WebSocket API host `testnet.binancefuture.com` — the docs list it as the testnet host
  and name no demo variant (live probe 2026-12-05: public methods answer there).
- `futuresApiKey` / `futuresSecretKey` / `futuresPrivateKey(Path)` settings and `BinanceClient` `creds.futures`: a
  2oolkit design choice, not a Binance feature (see semantics → environments).
- `stream user futures|coinm` creates the listenKey (POST) without `--yes`: it opens a read-only stream; managing the
  key explicitly is `stream listen-key …` (write commands).

### Margin, European options, Portfolio Margin (+ Pro), algo, convert

- `GET /papi/v1/time` → `{serverTime}` (live probe 2026-12-05); used only by `BinancePortfolioMarginClient.syncTime()`
  because Portfolio Margin documents no server-time endpoint.
- Options **testnet** REST host `https://testnet.binancefuture.com`: listed as a server in the official options schema
  and in `@binance/common`; the options general-info page says `https://demo-fapi.binance.com`, which answers 403 for
  `/eapi/*` (live probe 2026-12-05) while testnet.binancefuture.com answers. Testnet stream root
  `wss://fstream.binancefuture.com` (SDK); neither it nor the documented `demo-fstream.binance.com` pushed option data
  in a 7 s probe (2026-12-05) — prod streams verified.
- Portfolio Margin is treated as production-only: the schema lists testnet.binancefuture.com as a server, but
  `/papi/*` there answers 301 (probe 2026-12-05). The PM client refuses other envs (unless `baseUrl` is given) instead
  of silently calling prod.

## Exchange-specific semantics

- Symbols: native, upper-case for REST (`BTCUSDT`, COIN-M `BTCUSD_PERP`; pairs `BTCUSD`); the CLI upper-cases.
  Stream names lower-case the symbol part only (`BTCUSDT@kline_1M` → `btcusdt@kline_1M`).
- Quantities: spot base quantity (`--quote-qty` for MARKET quote amount, `quoteNotionalLimit` BUY cap); USDⓈ-M base
  quantity; COIN-M **contracts**. Decimals are strings end to end.
- USDⓈ-M `order create` takes LIMIT/MARKET only: since 2025-12-09 stop/TP/trailing types are rejected (-4120) and go
  through `order algo-create` (`/fapi/v1/algoOrder`, `triggerPrice`, `activatePrice`, `callbackRate` ≤ 20 since
  2026-10-23). COIN-M still documents stop types on `POST /dapi/v1/order` and added `/dapi/v1/algoOrder` 2026-11-27.
- After the CM-UM integration (2026-06-30) position mode, STP setting and rate-limit pools are shared between UM and
  CM; `PUT /dapi/v1/order` needs both price and quantity. `income` lost `page` (2026-10-16); `/income/asyn` 100/month
  shared UM+CM.
- Self-trade prevention: spot NONE / EXPIRE_TAKER / EXPIRE_MAKER / EXPIRE_BOTH / DECREMENT / TRANSFER (symbol
  dependent); futures EXPIRE_TAKER / EXPIRE_BOTH / EXPIRE_MAKER (default EXPIRE_MAKER).
- Timestamps: ms; `recvWindow` default 5000, max 60000 (spot accepts 3 decimals); `syncTime` offsets by server time.
  Spot REST `timeUnit` header / stream `timeUnit=MICROSECOND` switch payload times to µs.
- Rate limits: IP weight (`x-mbx-used-weight-1m`), order counts (`x-mbx-order-count-10s|1m|1d`), SAPI IP/UID weight
  (`x-sapi-used-ip-weight-1m`, `x-sapi-used-uid-weight-1m`); 429 → back off, 418 → IP ban. Streams: 5 (spot) / 10
  (futures) incoming msgs/s, 1024 streams per connection, 24 h connection lifetime, server pings (spot 20 s, futures
  3 min) answered by `ws` automatically.
- Environments / keys: Spot Testnet keys come from testnet.binance.vision; the futures "testnet" base URLs in the
  current docs are the Demo Trading hosts (`demo-fapi`, `demo-dapi`), whose keys come from demo.binance.com — the
  same Demo Trading key also serves Spot Demo Mode (`demo-api`). So `env demo` needs one key for everything, while
  `env testnet` needs two: set the spot key as `apiKey`/`secretKey` and the futures one as `futuresApiKey`/
  `futuresSecretKey` (or `futuresPrivateKey(Path)`). USDⓈ-M/COIN-M commands, their `stream user`/`listen-key`,
  `raw /fapi|/dapi` and `wsapi call futures|coinm` use the futures key when `futuresApiKey` is set.
- WebSocket API vs REST: same params and security; the WS signature is over the sorted, unencoded params (REST: send
  order, percent-encoded). `session.logon` only with Ed25519 keys.

### Margin, European options, Portfolio Margin (+ Pro), algo, convert

- **Option order ids exceed 2^53** (docs examples `4611875134427365377`): `BinanceOptionsClient` parses responses
  with `parseJsonLossless` (integers beyond ±2^53 become strings; decimals/safe ints untouched), id params accept
  string/bigint, batch-cancel `orderIds` is sent as raw `[id,id]` digits, and the CLI keeps `--order-id`, `--from-id`,
  `--record-id` as digit strings. Other products keep plain JSON parsing.
- **Margin**: migrated accounts get -3116 for STOP_LOSS/TAKE_PROFIT (standalone or legs) and -3086 for the v1
  listenKey and listenToken (use v2). Order weight is 6 (UID) or 1500 (UID) with MARGIN_BUY / AUTO_BORROW_REPAY
  (previewed as a note). OTO/OTOCO AUTO_BORROW_REPAY is downgraded to MARGIN_BUY. `GET /sapi/v1/margin/capital-flow`
  will be deprecated (CLI `capital-flow` = v2; `capital-flow-v1` kept). `workingIcebergQty` of OTO is mandatory in the
  docs and therefore required by the CLI. Spot ↔ margin transfers: `binance wallet transfer --type MAIN_MARGIN|…`.
- Three margin MARKET_DATA endpoints (`isolated/allPairs`, `delist-schedule`, `list-schedule`) list a mandatory
  `timestamp` in the schema → sent signed; the other MARKET_DATA endpoints send only the API key (they reject
  anonymous calls with -2014, verified live).
- `POST /sapi/v1/userListenToken`: the page gives no security type and lists only symbol/isIsolated/validity; the
  client signs it (an unsigned call to a signed endpoint would fail; Binance key-only endpoints are expected to
  ignore an extra timestamp/signature). Unverified without credentials.
- Special keys: `GET|DELETE /sapi/v1/margin/apiKey` and `PUT …/apiKey/ip` take the *special* key as the `apiKey`
  query/body parameter (`--special-key`), separate from the `X-MBX-APIKEY` header. All params are sent in the query
  string (the docs allow query or form body for every SIGNED endpoint; `publicKey` is percent-encoded as the docs ask).
- **Portfolio Margin**: UM conditional orders were replaced by `/papi/v1/um/algo/*` (2026-04-28). CM algo orders
  (`/papi/v1/cm/algo/*`) are enabled from 2026-12-16 and `/papi/v1/cm/conditional/*` is deprecated from then; both are
  exposed. `page` is no longer accepted by UM/CM income (2026-10-21) and is not offered. PM Pro shares the spot host.
- **Algo**: futures algos are USDⓈ-M only; TWAP `duration` 300–86400 s and `quantity*60/duration > minQty`;
  `"success": true` does not mean executed — query the order. Notional minimums per the docs (futures TWAP 1,000 USDT,
  futures VP 10,000 USDT, spot VP 1,000 USDT) are left to the server.
- **Convert**: `quote` (`getQuote`) returns a `quoteId` only with enough funds; nothing converts until
  `convert accept --quote-id`. Distinct from the USDⓈ-M futures convert.
- Options/PM doc HMAC examples are not reproducible (the published `7c12045972f6…` does not match the shown payload
  and secret: `openssl` gives `7b98bedaee09…`), so signing for these hosts relies on the shared signer's spot vectors
  plus the transport tests (signature computed over exactly the sent query).

## Excluded

- Cloud-mining payment/refund history (`GET /sapi/v1/asset/ledger-transfer/cloud-mining/queryByPage`) — *out of scope
  (mining; reachable via raw)*.
- FIX API (order entry, drop copy, market data over TCP+TLS) and SBE binary encodings (REST/WS API `SBE` responses,
  SBE market data streams) — *out of scope (separate protocol / binary encoding; not reachable via raw)*.
- Live `SUBSCRIBE` / `UNSUBSCRIBE` / `LIST_SUBSCRIPTIONS` / `SET_PROPERTY` frames on market streams — the CLI opens
  combined-stream URLs; the library socket (`BinanceStream.send`) can send them.
- `data-api.binance.vision` / `data-stream.binance.vision` (market-data-only mirrors) — reachable with
  `baseUrl` / stream URLs; not a separate API.
- Retired: spot `POST|PUT|DELETE /api/v3/userDataStream` (2026-02-20), all `/api/v1/*` spot endpoints (2026-03-25),
  un-routed USDⓈ-M stream URLs (2026-04-23), COIN-M `GET /dapi/v1/pmAccountInfo` (2026-06-30) — *not in the API*.
- Legacy margin Trade Data Stream listenKeys (`POST|PUT|DELETE /sapi/v1/userDataStream[/isolated]`) — *not in the API*
  (removed; docs page marked deprecated): use `margin stream user` (v2) or `margin stream token`.
- Portfolio Account (`/sapi/v1|v2/portfolio-account/*`, trading-team / investor fund reporting) — *out of scope
  (reachable via raw)*.
- Trading products in the docs index that are **not implemented yet** (follow-up): Stock Option Trading
  (`/sapi/v1/equity/option/*`), Stocks / HK Stocks Trading (`/sapi/v1/equity/*`), Spot Block Matching
  (`/sapi/v1/block-match/*`), Alpha, Prediction Trading, OMS Toolkit, FPSL, Discount Buy — *reachable via raw*.
- Non-trading product lines (earn/staking/savings, loans, copy trading, NFT, pay, gift card, mining, fiat/C2C/P2P,
  broker/rebate programs, Alpha, w3w prediction) — *out of scope (reachable via raw)*; the travel-rule broker
  endpoints are implemented because they are part of the Wallet withdraw/deposit API.
- *Not verifiable*: every signed / KEY endpoint's response shape and authenticated error codes, server acceptance of
  RSA/Ed25519 signatures and of the body-signed `publicKey`, the percent-encoded `orderArgs%5Bi%5D.*` field names of
  move-position, user data streams, `session.logon`.

## Verification

- Spot / USDⓈ-M / COIN-M / Wallet / Sub-account / WebSocket API — unit (offline): 97 tests — `signing.test.ts` 15, `clients.test.ts`
  22, `commands.test.ts` 29, `endpoints.test.ts` 7, `docs.test.ts` 11, `wsapi.test.ts` 13.
  - Signing vectors: HMAC official (spot REST ASCII + non-ASCII, USDⓈ-M REST, USDⓈ-M mixed query + body "Example 3",
    spot WS API ×2); **Ed25519 official** (FIX API docs example key → published Logon signature
    `4MHXelVV…gCA==`; the REST/WS Ed25519 examples publish no key and the REST one shows a 256-byte RSA signature, a
    docs error); RSA (docs publish no private key): throwaway key, ASCII and non-ASCII payloads re-signed with
    `openssl dgst -sha256 -sign` (OpenSSL 3.6.2) on 2026-12-05; RFC 8032 vectors; WS API RSA/Ed25519 signatures
    verified with the public key.
  - `docs.test.ts` (against `doc-params.json` from the official connector): every documented REST endpoint ↔ exactly
    one client method (and no undocumented ones); 300+ CLI commands map only to documented params and require the
    mandatory ones; 100+ enum-valued flags accept only documented values; every typed client method (310) and typed WS
    method (82) uses exactly the documented param names and mandatory set; WS method tables equal the docs.
- Live (`LIVE=1`, public only): 9 tests — REST spot/USDⓈ-M/COIN-M/wallet, error envelope, market streams (both UM
  routes, µs `timeUnit`, `tradingSession`), WebSocket API public methods on prod and on the spot/futures testnet hosts;
  plus a one-off call of all 79 public REST endpoints (all OK, 2026-12-05).
- Dry-run sweep (`SWEEP_ONLY=binance LIVE=1`): all 81 write commands of these groups reach their preview with zero
  requests and no WebSocket frames (fixture args for batch / modify-batch / cancel-batch ×2 products, move-position,
  broker-deposit-questionnaire, `wsapi call`).
- Signature-acceptance probes: none. Binance only reports `-2014/-2015` (unknown key) for an unregistered key before
  checking the signature, so a fresh key proves nothing, and testnet keys need an account.

### Margin, European options, Portfolio Margin (+ Pro), algo, convert

- Unit (offline): `products.test.ts` 27 tests (275 operations: method/host/path/auth = schema; request bytes and
  signature of a margin order and an options batch; 19-digit ids kept exact in requests and responses; PM/sapi env
  refusal; PM `syncTime`; special-key param; aggregate client; error mapping; stream URLs/routing; lossless JSON);
  `products-commands.test.ts` 19 tests (275 commands ↔ documented params/mandatory/read-write; 14 dry-run payload
  mappings across all five groups; validation helpers).
- Live public (`LIVE=1`, `products-live.test.ts`, 6 tests): 12 options market endpoints, options streams on both
  routes, convert exchange info, PM ping + time, margin / PM Pro MARKET_DATA paths (-2014 without a key, unknown path
  404). Run 2026-12-05: all pass.
- Dry-run sweep (`SWEEP_ONLY=binance LIVE=1`): all 104 write commands of the added groups reach their preview with
  no request at all before it (8 via fixture args: margin oto / otoco / special-key delete, options block create /
  batch-create / raw, pm cm conditional-create / raw). Whole binance sweep: see "Whole module" below.
- Signature-acceptance probes: none (HMAC/RSA/Ed25519 with throwaway keys prove nothing on Binance; no testnet for
  /sapi or /papi).

### Whole module

- `npx vitest run src/exchanges/binance`: 143 offline tests (97 above + 46 added-products), 15 live tests skipped
  offline; `LIVE=1`: 9 + 6 live tests pass (2026-12-05).
- `SWEEP_ONLY=binance LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts`: 185 write commands, all reach their
  preview, 0 state-changing requests, 0 WebSocket frames.
