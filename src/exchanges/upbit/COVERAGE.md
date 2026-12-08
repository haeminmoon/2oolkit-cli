# Upbit coverage

Sources (all read 2026-12-05): https://docs.upbit.com/kr/llms.txt and every `reference/*.md` page it lists (each page's
embedded OpenAPI definition was parsed for method, path, parameters, enums and defaults), the KR changelog
(`/kr/changelog/*`), the market-policy guides (`/kr/docs/krw-market-info`, `btc-market-info`, `usdt-market-info`, `smp`),
https://global-docs.upbit.com/llms.txt (SG / ID / TH), and the official TypeScript SDK
(github.com/upbit-official/upbit-sdk-typescript v1.2.0, `src/lib/jwtAuth.ts`, `tests/request-signing.test.ts`) that the
docs link from the 2026-11-26 changelog.

Base URL `https://api.upbit.com/v1`; `region` setting selects `sg-api.upbit.com` · `api.upbit.co.id` · `th-api.upbit.com`.

Inventory: **63 documented REST operations** (incl. 12 lending, 1 deprecated) + **9 WebSocket data types** +
`LIST_SUBSCRIPTIONS`. Implemented: 63/63 REST, 9/9 WebSocket types (67 CLI commands, 19 of them write commands).

Verification legend: **live** = called against the real public API (`LIVE=1` tests and/or CLI smoke run) ·
**unit** = method, path, query/body bytes and JWT `query_hash` asserted offline with a stubbed `fetch` ·
**dry** = CLI flag → payload asserted via dry run (unit test and/or dry-run sweep) · **no-keys** = signed endpoint,
request building unit-tested, never sent (no credentials are used during development).

## Auth / transport
| Feature | Where | Verified |
|---|---|---|
| `Authorization: Bearer <JWT>`, payload `{access_key, nonce, query_hash?, query_hash_alg:'SHA512'}`, HS256 default / HS384 / HS512 (`jwtAlg`), secret as raw UTF-8 | `signing.ts` `createUpbitToken` | unit: fixed vectors (cross-checked with `jsonwebtoken@9`, and an HS512 array-query token computed independently in Python); header/payload encoding equals the docs example token |
| GET/DELETE `query_hash` = SHA512 of the unencoded query in sent order, arrays as `key[]=v` repeated, comma lists (`pairs`, `quote_currencies`) as-is | `upbitHashSource` | unit: global-docs examples `market=SGD-BTC&limit=10` and `market=SGD-BTC&states[]=wait&states[]=watch`; equals `decodeURIComponent(sent query)` (official SDK rule) incl. `한 글+&%` |
| POST `query_hash` = body pairs `k=v&…` in body order; array/object values as compact JSON (`collaterals=[{"currency":"KRW","amount":"1500000"},…]`) | `upbitBodyHashSource` | unit: global-docs Create Order example; KR new-lending serialisation example |
| Wire query: values percent-encoded, `[]` of array keys literal (rest-api-guide "인코딩") | `encodeUpbitQuery` | unit |
| POST bodies JSON, `Content-Type: application/json; charset=utf-8` (form bodies unsupported since 2022-03-01) | `UpbitClient.send` | unit |
| `{error:{name,message}}` → `ExchangeError(code = error.name, status = HTTP status)`; Quotation names are numbers, Exchange names strings; also when it arrives with 2xx | `toUpbitError`, `checkEnvelope` | unit, live (bad market, bad `to`) |
| Non-JSON error bodies (e.g. `429 Too many API requests.`) stay `HttpError` with headers | `toUpbitError` | unit |
| `Remaining-Req: group=…; min=…; sec=…` → `client.lastRateLimit` (`min` deprecated, ignored) | `parseRemainingReq` | unit, live |
| Path normalisation: single `/`, no trailing `/` (enforced since 2026-11-16) | `normalizePath`, `trimSlash` | unit |
| Every response parsed losslessly: integers > 2^53 (trade `sequential_id`, used as `cursor`) become exact strings | `json.ts` `parseJsonLossless` | unit, live (cursor pagination) |
| 202 Accepted (lending) returned as a normal result | `send` | unit |

## Quotation (public)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /market/all (`is_details`) | `getMarkets(isDetails)` | `market list [--no-details]` | live |
| GET /candles/seconds | `getCandles('seconds')` | `market candles -i 1s` | live |
| GET /candles/minutes/{unit} (1,3,5,10,15,30,60,240) | `getCandles('minutes',{minutes})` | `market candles -i 1m…240m` | unit, live |
| GET /candles/days (+`converting_price_unit`) | `getCandles('days')` | `market candles -i 1d [--converting-price-unit KRW]` | unit, live |
| GET /candles/weeks · months · years | `getCandles(unit)` | `-i 1w · 1M · 1y` | live |
| GET /trades/ticks (`to`, `count`≤500, `cursor`, `days_ago` 1-7) | `getTrades` | `market trades` | unit, live |
| GET /ticker | `getTicker` | `market ticker <markets>` | live |
| GET /ticker/all | `getTickerAll` | `market tickers --quote` | unit, live |
| GET /orderbook (`level`, `count`) | `getOrderbook(markets, level, count)` | `market orderbook [--level] [--count]` | unit, live |
| GET /orderbook/instruments | `getOrderbookInstruments` | `market instruments` | unit, live |
| GET /orderbook/supported_levels (deprecated) | `getOrderbookSupportedLevels` | `market levels` | unit, live |

## Exchange — pockets (sub-accounts)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /pockets | `listPockets` | `subaccount list` | unit, no-keys |
| GET /pockets/api_keys (`uuids[]`, `include_expired`) | `listPocketApiKeys` | `subaccount api-keys` | unit, no-keys |
| GET /pockets/assets | `getSubPocketBalance` | `subaccount balance <uuid>` | unit, no-keys |
| POST /pockets/universal_transfers | `universalTransfer` | `subaccount transfer --to [--from] -c --amount [--client-id]` | unit, dry |
| GET /pockets/universal_transfers | `listUniversalTransfers` | `subaccount transfers` | unit, no-keys |
| POST /pockets/transfers | `subPocketTransfer` | `subaccount sub-transfer [--to] -c --amount [--client-id]` | unit, dry |
| GET /pockets/transfers | `listSubPocketTransfers` | `subaccount sub-transfers [--direction]` | unit, no-keys |

## Exchange — assets & orders
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /accounts | `getAccounts` | `account balances` | unit, no-keys |
| GET /orders/chance | `getOrderChance` | `account order-chance <market>` | unit, no-keys |
| POST /orders | `createOrder` | `order create -s --side -t limit\|market\|best [-q] [-p] [--amount] [--tif] [--smp] [--client-id]` | unit, dry |
| POST /orders/test | `testOrder` | `order test` (same flags; validation only, read command) | unit, no-keys |
| GET /order | `getOrder` | `order get --uuid \| --client-id` | unit, no-keys |
| GET /orders/uuids (≤100) | `getOrdersByIds` | `order get-many --uuids \| --client-ids [-s] [--order-by]` | unit, no-keys |
| GET /orders/open (`state` or `states[]`) | `getOpenOrders` | `order open` | unit, no-keys |
| GET /orders/closed (≤7-day window, `limit`≤1000) | `getClosedOrders` | `order closed --start/--end` (sent as epoch ms) | unit, no-keys |
| DELETE /order | `cancelOrder` | `order cancel --uuid \| --client-id` | unit, dry |
| DELETE /orders/uuids (≤20) | `cancelOrdersByIds` | `order cancel-many --uuids \| --client-ids` | unit, dry |
| DELETE /orders/open (≤300, 1 call / 2 s) | `batchCancelOrders` | `order cancel-all [--quote \| --pairs] [--excluded-pairs] [--side] [--count] [--order-by]` | unit, dry |
| POST /orders/cancel_and_new | `cancelAndNewOrder` | `order replace --uuid \| --client-id -t … [--remain-only] [--new-client-id]` | unit, dry |

## Exchange — lending (코인빌리기; KR main-pocket key with `lending` permission)
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /lendings/chance | `getLendingChance` | `lending chance` | unit, no-keys |
| POST /lendings/test | `testLending` | `lending test -c --amount --collaterals CUR:AMT,… [--client-id]` (validation only, read command) | unit, no-keys |
| POST /lendings | `createLending` | `lending borrow` (same flags) | unit, dry |
| GET /lendings/request (`request_uuid` xor `identifier`) | `getLendingRequest` | `lending request --request-uuid \| --client-id` | unit, no-keys |
| GET /lending | `getLending` | `lending get <uuid>` | unit, no-keys |
| POST /lendings/borrow_more | `borrowMore` | `lending borrow-more <uuid> --amount` | unit, dry |
| POST /lendings/adjust_collateral (`type: add`) | `adjustCollateral` | `lending add-collateral <uuid> --collaterals` | unit, dry |
| POST /lendings/repay (`repayment_amount` or `repayment_mode: full`) | `repayLending` | `lending repay <uuid> --amount \| --full` | unit, dry |
| POST /lendings/repay_with_collateral | `repayLendingWithCollateral` | `lending repay-with-collateral <uuid>` | unit, dry |
| GET /lendings/ongoing | `listOngoingLendings` | `lending ongoing [-c] [--limit] [--cursor]` | unit, no-keys |
| GET /lendings/closed (≤30-day window) | `listClosedLendings` | `lending closed [--start/--end]` | unit, no-keys |
| GET /lendings/transactions | `listLendingTransactions` | `lending transactions <lending-uuid> [--include-entries]` | unit, no-keys |

## Exchange — withdrawals, deposits, travel rule, service
| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /withdraws/chance (`net_type` required except KRW) | `getWithdrawChance(currency, netType?)` | `wallet withdraw-chance -c [--net-type]` | unit, no-keys |
| GET /withdraws/coin_addresses | `listWithdrawalAddresses` | `wallet withdraw-addresses` | unit, no-keys |
| POST /withdraws/coin (`transaction_type` default\|internal) | `withdrawCoin` | `wallet withdraw [--secondary-address] [--internal]` | unit, dry |
| POST /withdraws/krw (`two_factor_type`) | `withdrawKrw` | `wallet withdraw-krw --two-factor` | unit, dry |
| GET /withdraw | `getWithdrawal` | `wallet withdrawal` | unit, no-keys |
| GET /withdraws (`uuids[]` xor `txids[]`, ≤100) | `listWithdrawals` | `wallet withdrawals` | unit, no-keys |
| DELETE /withdraws/coin | `cancelWithdrawal` | `wallet cancel-withdrawal <uuid>` | unit, dry |
| GET /deposits/chance/coin | `getDepositChance` | `wallet deposit-chance` | unit, no-keys |
| POST /deposits/generate_coin_address (async) | `createDepositAddress` | `wallet create-deposit-address` | unit, dry |
| GET /deposits/coin_address | `getDepositAddress` | `wallet deposit-address` | unit, no-keys |
| GET /deposits/coin_addresses | `listDepositAddresses` | `wallet deposit-addresses` | unit, no-keys |
| POST /deposits/krw | `depositKrw` | `wallet deposit-krw --two-factor` | unit, dry |
| GET /deposit | `getDeposit` | `wallet deposit` | unit, no-keys |
| GET /deposits | `listDeposits` | `wallet deposits` | unit, no-keys |
| GET /travel_rule/vasps | `listTravelRuleVasps` | `wallet travel-rule-vasps` | unit, no-keys |
| POST /travel_rule/deposit/uuid | `verifyTravelRuleByUuid` | `wallet travel-rule-verify --vasp --deposit-uuid` | unit, dry |
| POST /travel_rule/deposit/txid | `verifyTravelRuleByTxid` | `wallet travel-rule-verify --vasp --txid -c --net-type` | unit, dry |
| GET /status/wallet | `getWalletStatus` | `wallet status` | unit, no-keys |
| GET /api_keys | `listApiKeys` | `account api-keys` | unit, no-keys |

## WebSocket (`stream`, NDJSON, `--count`/`--duration`, `--format DEFAULT|SIMPLE|JSON_LIST|SIMPLE_LIST`)
| Type | Endpoint | Client | CLI | Verified |
|---|---|---|---|---|
| ticker | /websocket/v1 | `client.stream('public', …)` | `stream ticker [--snapshot-only\|--realtime-only]` | live |
| trade | /websocket/v1 | | `stream trade` | live (CLI smoke) |
| orderbook (`code.N`, N ∈ 1,5,15,30; `level`) | /websocket/v1 | | `stream orderbook [--depth] [--level]` | unit (depth validation), live |
| candle.{1s,1m,3m,5m,10m,15m,30m,60m,240m} | /websocket/v1 | | `stream candle -i` | live |
| myOrder (codes optional) | /websocket/v1/private (JWT, no query_hash) | `client.stream('private', …)` | `stream my-order [markets]` | no-keys |
| myAsset | /websocket/v1/private | | `stream my-asset` | no-keys |
| announcement (`categories`, `include_body`) | /websocket/v1/private | | `stream announcement` | no-keys |
| indicator · indicator_signal (`timeframe`, `indicators`; KRW pairs) | /websocket/v1/info (JWT) | `client.stream('info', …)` | `stream indicator` · `stream indicator-signal` | no-keys |
| LIST_SUBSCRIPTIONS | any | `buildUpbitListSubscriptions` + `UpbitStream.send` | — (library only) | unit |

Keep-alive: PING frame every 30 s (server idle timeout 120 s); `{"status":"UP"}` frames dropped; server `{error}` frames
→ `UpbitWsError(code = error.name)`; handshake failures (e.g. `429 too_many_connections`) → error with the body.

## Helpers and `raw`
- `upbitTickSize` / `roundUpbitPrice` / `UPBIT_MIN_ORDER_TOTAL` (KRW / BTC / USDT tables, decimal.js) — unit.
- `raw <METHOD> <path> [--params json] [--private]` — any endpoint; `/v1` prefix optional; non-GET → dry run unless
  `--yes` (Upbit has no state-changing GET); nested `--params` bodies hash correctly — unit, dry.

## Not in the official docs
- **Tick-size helpers** (`ticks.ts`): not an API operation. The tables are transcribed from the docs pages
  `krw-market-info`, `btc-market-info`, `usdt-market-info` (updatedAt 2026-05-04); rounding direction (`down`/`up`/
  `nearest`) is a client convenience. The authoritative per-pair value is `tick_size` of `GET /orderbook/instruments`
  (live: KRW-BTC → `1000`). Kept for callers that need an offline estimate.
- **`parseJsonLossless`**: the docs show `sequential_id` as a JSON number above 2^53 and ask for it back as the
  `cursor` string; exact-string conversion is a design choice (a double cannot hold every such integer:
  `JSON.parse('17963781707020001')` → `17963781707020000`).
- **Client-side validation** stricter than or not stated by the server docs: exactly one of `--uuid/--client-id`
  (docs: uuid wins when both are sent), list caps (uuids/identifiers 100 or 20, pairs 20), `--client-id` ≤ 64 chars
  (orders) / `[A-Za-z0-9_.-]{1,64}` (pocket transfers, lending). All derived from doc text; enforced locally only so a
  bad request fails before signing.
- **`--start/--end` sent as epoch ms** (docs accept ISO 8601 or ms) to avoid `+` encoding mistakes.
- **PING every 30 s**: the docs say the server drops idle connections after 120 s and suggest periodic PING frames;
  the interval is a design choice.

## Exchange-specific semantics
- **Symbols**: Upbit market codes `QUOTE-BASE` (`KRW-BTC`, `BTC-ETH`, `USDT-XRP`; SG `SGD-BTC`, ID `IDR-…`, TH `THB-…`),
  passed via `-s, --symbol`. WebSocket codes must be upper case; orderbook depth is a suffix `KRW-BTC.15`.
- **Order types** (new-order docs): `limit` needs `volume` + `price`; market **buy** is `ord_type=price` with `price` =
  quote amount to spend (CLI `--amount`), no volume; market **sell** is `ord_type=market` with `volume`, no price;
  `best` (best-price limit) buy takes `price` = quote total, sell takes `volume`, and **requires `time_in_force` ioc|fok**.
  `ioc`/`fok` apply to `limit` and `best`; `post_only` only to `limit` and only with `smp_type` none/omitted
  (`invalid_post_only`). There is no API to place reserved (`watch`) orders; they can only be listed and cancelled.
- **SMP**: omitted `smp_type` = `cancel_maker` on KR since 2026-11-09 (`add-smp-type-default`), `none` on SG/ID/TH
  (global new-order spec). `prevented_volume` / `prevented_locked` report what SMP cancelled.
- **cancel_and_new**: same pair and side only; the new order is placed only after the cancel completes
  (if the old order fills first, no new order); `new_volume=remain_only` reuses the remaining volume; the old
  identifier can't be reused.
- **Batch cancel**: only `wait` orders; `pairs` and `quote_currencies` are mutually exclusive, `excluded_pairs` wins over
  both; query-only (no body); 1 call / 2 s.
- **identifier**: unique per account forever (even after the order is gone); lending identifiers are unique per pocket and
  burnt once a `request_uuid` is issued — on a lost response query `lending request --client-id` before retrying.
- **Lending is asynchronous**: POSTs return 202 + `request_uuid`; final state (`processing → done|failed`) comes from
  `GET /lendings/request`. `current_ltv` is only present while `active`; no LTV push notifications. DAXA education is
  required for test/borrow/borrow-more (`not_agreed_daxa_education`, 403). After adding collateral, borrow-more is refused.
- **Quantities/prices** are decimal strings end to end (CLI `parseDecimal`, no float math). Minimum order total:
  5,000 KRW · 0.00005 BTC · 0.5 USDT.
- **Time params**: candles `to` ISO 8601 (exclusive end, newest first, ≤200); trades `to` is `HHmmss` UTC within the day
  chosen by `days_ago` (1-7); closed orders / pocket transfers windows ≤7 days, closed lendings ≤30 days.
- **Rate limits** (per second): Quotation per IP — market/candle/trade/ticker/orderbook 10 each. Exchange per pocket —
  `default` 30, `order` 12 (create, cancel_and_new), `order-test` 8, `order-cancel-all` 1 per 2 s, `lending` 10,
  `lending-test` 10. Requests carrying an `Origin` header: 1 per 10 s. WebSocket: 5 handshakes/s, 5 messages/s and
  100/min per connection; from 2026-12-07 at most 5 concurrent connections per pocket on each of `/private` and `/info`.
  Travel-rule verification: 1 per deposit per 10 min. `Remaining-Req.sec` = what is left this second.
- **Errors**: branch on `error.name` (changelog 2026-11-16); `out_of_scope` may come as 401 or 403. 418 = temporary ban after
  repeated 429s.
- **Withdrawals** need an allow-listed address (registered on the web) and the key's "출금 안심차단" toggle disabled
  (keys issued from 2026-07-09); `net_type` comes from `withdraw-addresses`.
- **Regions**: SG / ID / TH expose quotation, assets, orders, digital-asset withdrawals/deposits, travel rule, wallet
  status and the WebSocket types ticker/trade/orderbook/candle/myOrder/myAsset/announcement. Pockets, KRW deposit/
  withdraw, lending, `GET /api_keys` and the indicator streams are KR only. Indonesia moved to `api.upbit.co.id` on
  2026-11-25.
- **JWT**: HS256 by default (what the official TypeScript SDK sends); the docs recommend HS512 (`jwtAlg: 'HS512'`). Nonce
  is a fresh UUID per request (`nonce_used` otherwise). No timestamp in the token.
- **Docs inconsistencies resolved** (OpenAPI/table wins over prose): indicator streams use `/websocket/v1/info` (one
  sentence of the WebSocket guide says `/private`); sub-pocket balance is `/pockets/assets` and main-pocket transfer is
  `/pockets/universal_transfers` (a diagram on `list-pockets` says `/pockets/asset` / `/pockets/transfers`); announcement
  category is `trade` (a guide example uses `trading`); the auth page's Node.js GET example omits `[]` from array keys
  (contradicts the rule text, the Python example and the global examples, which the client follows); the global
  overview still lists `id-api.upbit.com` for the ID private WebSocket (the migration notice says `api.upbit.co.id`).

## Excluded
- Order types beyond `limit|price|market|best` (reserved/stop orders, TWAP) — *not in the API* (web/app only).
- Staking, NFT, coin "모으기" — *not in the API*.
- Withdrawal-address registration and API-key creation — *not in the API* (web only).
- `LIST_SUBSCRIPTIONS` as a CLI command — library only (`buildUpbitListSubscriptions` + `UpbitStream.send`); a CLI process
  subscribes once, so listing its own subscriptions adds nothing.
- Region-specific availability on SG/ID/TH (see semantics) — *not verifiable* without regional accounts; the same client
  is used and the server answers for unsupported paths.
- All signed endpoints — *not verifiable* end-to-end here: Upbit signs with an HMAC secret, so throwaway keys only produce
  `invalid_access_key` and prove nothing about the signature (no probes sent).

## Verification
- Unit tests (offline): 71 — signing 15 (documented hash-source examples, Python-computed JWT vectors, SDK decode rule),
  client 25 (every REST endpoint's method/path/query/body/hash, errors, lossless parsing, regions), CLI 25 (flag → payload
  dry runs, validation before any request), `upbit.test.ts` 6 (auth claims, order builder, intervals).
- Live public tests (`LIVE=1`): 10 — markets, second/minute/day/week/month/year candles, trades with exact cursor,
  tickers, orderbook with count, instruments, deprecated supported_levels, Quotation error mapping, WebSocket ticker /
  orderbook `.5` / `candle.1s` snapshots. CLI smoke 2026-12-05: `market ticker|trades|candles -i 1w`,
  `stream orderbook --depth 1`, `stream candle -i 1s`, `raw GET /orderbook/instruments`.
- Dry-run sweep `SWEEP_ONLY=upbit LIVE=1`: 19/19 write commands reached the preview with zero requests (fixture args for
  `order replace`, `lending borrow`, `lending add-collateral`); nothing skipped.
- Signature probes: none (HMAC secret; see Excluded). Nothing authenticated was sent.
