# Backpack — coverage

Source of truth: the OpenAPI document embedded in https://docs.backpack.exchange (Redoc page, re-read 2026-12-05;
changelog through 2026-12-02): 59 paths / **65 operations**, the Authentication section (signing string, batch
signing, 38 instructions), the Streams section (WebSocket) and the Stock Trading / RFQ Lifecycle / Infrastructure
sections.

Implemented: 64 of 65 operations (the 65th needs a browser session, see Excluded), every documented WebSocket
stream plus the `PING` client method, 86 CLI commands (15 write commands, all behind `confirmWrite`).

Verification legend:
- **route**: `__tests__/routes.test.ts` — HTTP method, path, exact query/body and an Ed25519 signature that verifies
  against `instruction=<doc instruction>&…&timestamp&window` (offline, mocked fetch). A script also compared every
  instruction in the table below with the spec's per-route `**Instruction:**` text: all 65 operations match.
- **vector**: fixed signing vector (doc example, RFC 8032, or independent-signer cross-check) in `signing.test.ts` /
  `client.test.ts`.
- **probe**: signature-acceptance probe against the live API with a key generated on the spot (see Verification).
- **live**: public endpoint called in `live.test.ts` (`LIVE=1`) and/or a `src/dev.ts` smoke run.
- **dry**: CLI flag → payload checked in `commands.test.ts` and the dry-run sweep reaches the preview.

## Signing

| rule (docs → Authentication) | implementation | verified |
|---|---|---|
| `instruction=<i>` + `&k=v` sorted by key + `&timestamp=<ms>&window=<ms>`; window 5000 when `X-Window` absent | `signing.ts` `buildSigningString` | vector (doc cancel example, doc `balanceQuery` example) |
| booleans `true/false`; absent/null and object/array fields left out (e.g. `recipientInformation`); integers as digits, floats rejected (decimals are strings) | `bodyPairs`, `formatScalar` | vector; route (booleans/ints in body and query); probe P6 (query booleans) |
| multi-valued query param: each value, in query order | `queryPairs` (stable sort) | route; probe P5 |
| **query values are signed exactly as sent in the URL** (the server does not percent-decode before verifying) | `queryPairs` encodes, `queryString` builds the URL from the same pairs | probes P3/P4/P9/P10; unit tests "signed bytes = sent bytes" |
| batch: one `instruction=orderExecute&…` block per order in batch order, timestamp/window once | `buildBatchSigningString` | vector (doc batch example, incl. its signature); nested/array fields dropped per order (unit) |
| Ed25519 over UTF-8, base64 signature; headers `X-API-Key` (base64 public key), `X-Signature`, `X-Timestamp` (ms, ±10 min of server time), `X-Window` (≤ 600000) | tweetnacl `sign.detached`, `signedHeaders` | RFC 8032 test 1; independent-signer cross-check (Node crypto); probe P1 vs P2 |
| secret = base64 32-byte seed (64-byte seed‖pub also accepted) | `secretKeyFromBase64` | unit |
| WebSocket: sign `instruction=subscribe&timestamp&window`; `signature: [key, sig, ts, window]`; unsubscribe `[key]` | `ws.ts` `buildWsRequest` | vector + unit |

## REST endpoints

| endpoint | instruction | client method | CLI | verified |
|---|---|---|---|---|
| GET /api/v1/status | – | `getStatus` | `market status` | route, live |
| GET /api/v1/ping | – | `ping` | `market ping` | route, live |
| GET /api/v1/time | – | `getTime` | `market time` | route, live |
| GET /api/v1/wallets | – | `getWallets` | `market wallets` | route, live |
| GET /api/v1/assets | – | `getAssets` | `market assets [--country]` | route, live |
| GET /api/v1/collateral | – | `getCollateralParameters` | `market collateral` | route, live |
| GET /api/v1/markets | – | `getMarkets` | `market list [--type a,b]` | route, live (repeated `marketType`) |
| GET /api/v1/market | – | `getMarket` | `market info <symbol>` | route, live |
| GET /api/v1/ticker | – | `getTicker` | `market ticker <symbol> [-i] [--source]` | route, live |
| GET /api/v1/tickers | – | `getTickers` | `market tickers [-i] [--source]` | route, live |
| GET /api/v1/depth | – | `getDepth` | `market depth <symbol> [--limit]` | route, live |
| GET /api/v1/klines | – | `getKlines`, `getKlinesRange` | `market klines <symbol> -i … [--start --end --count --paginate --price-type --source --no-fill]` | route, live (2000-bar cap + pagination) |
| GET /api/v1/markPrices | – | `getMarkPrices` | `market mark-prices [symbol] [--market-type]` | route, live |
| GET /api/v1/openInterest | – | `getOpenInterest` | `market open-interest [symbol]` | route, live |
| GET /api/v1/fundingRates | – | `getFundingIntervalRates` | `market funding-rates <symbol>` | route, live |
| GET /api/v1/trades | – | `getRecentTrades` | `market trades <symbol>` | route, live |
| GET /api/v1/trades/history | – | `getHistoricalTrades` | `market trade-history <symbol>` | route, live |
| GET /api/v1/borrowLend/markets | – | `getBorrowLendMarkets` | `borrow markets` | route, live |
| GET /api/v1/borrowLend/markets/history | – | `getBorrowLendMarketsHistory` | `borrow markets-history -i` | route, live |
| GET /api/v1/borrowLend/apy | – | `getApyRates` | `borrow apy [--tier-id]` | route, live |
| GET /api/v1/stockSessions | – | `getStockSessions` | `stock sessions` | route, live |
| GET /api/v1/stockHolidays | – | `getStockHolidays` | `stock holidays` | route, live |
| GET /api/v1/securities | – | `getSecurities` | `stock securities` | route, live |
| GET /api/v1/stockIndicativeQuote | – | `getStockIndicativeQuote` | `stock quote <symbol> --side -q` | route, live |
| GET /api/v1/stocks/corporateActions | – | `getStockCorporateActions` | `stock corporate-actions [symbol]` | route, live |
| GET /api/v1/account | accountQuery | `getAccount` | `account info` | route |
| PATCH /api/v1/account | accountUpdate | `updateAccount` | `account update`, `position leverage <x>` | route, dry |
| POST /api/v1/account/convertDust | convertDust | `convertDust` | `account convert-dust [--asset]` | route, dry |
| GET /api/v1/account/limits/borrow | maxBorrowQuantity | `getMaxBorrowQuantity` | `account max-borrow <asset>` | route |
| GET /api/v1/account/limits/order | maxOrderQuantity | `getMaxOrderQuantity` | `account max-order` | route, probe P6 |
| GET /api/v1/account/limits/withdrawal | maxWithdrawalQuantity | `getMaxWithdrawalQuantity` | `account max-withdrawal <asset>` | route |
| GET /api/v1/capital | balanceQuery | `getBalances` | `account balances` | route, vector, probe P1 |
| GET /api/v1/capital/collateral | collateralQuery | `getCollateral` | `account collateral` | route |
| GET /wapi/v1/history/dust | dustHistoryQueryAll | `getDustHistory` | `account dust-history` | route |
| GET /wapi/v1/history/settlement | settlementHistoryQueryAll | `getSettlementHistory` | `account settlements` | route |
| POST /api/v1/order | orderExecute | `executeOrder` | `order create`, `position close` | route, dry |
| POST /api/v1/orders | orderExecute (batch) | `executeOrders` | `order batch --orders/--file` | vector (doc batch signature), dry |
| GET /api/v1/order | orderQuery | `getOrder` | `order get` | route |
| DELETE /api/v1/order | orderCancel | `cancelOrder` | `order cancel` | route, vector (doc example) |
| GET /api/v1/orders | orderQueryAll | `getOpenOrders` | `order open` | route |
| DELETE /api/v1/orders | orderCancelAll | `cancelOpenOrders` | `order cancel-all [-s] [--type]` | route, dry |
| GET /wapi/v1/history/orders | orderHistoryQueryAll | `getOrderHistory` | `order history` | route |
| GET /wapi/v1/history/fills | fillHistoryQueryAll | `getFills` | `order fills` | route, probe P5 |
| GET /api/v1/position | positionQuery | `getPositions` | `position list` (and the read inside `position close`) | route |
| GET /wapi/v1/history/position | positionHistoryQueryAll | `getPositionHistory` | `position history` | route |
| GET /wapi/v1/history/funding | fundingHistoryQueryAll | `getFundingPayments` | `position funding` | route |
| GET /api/v1/borrowLend/positions | borrowLendPositionQuery | `getBorrowLendPositions` | `borrow positions` | route |
| POST /api/v1/borrowLend | borrowLendExecute | `executeBorrowLend` | `borrow execute --side borrow\|lend` | route, dry |
| GET /wapi/v1/history/borrowLend | borrowHistoryQueryAll | `getBorrowLendHistory` | `borrow history [--sources a,b]` | route, probes P3/P4/P9/P10 |
| GET /wapi/v1/history/interest | interestHistoryQueryAll | `getInterestHistory` | `borrow interest` | route |
| GET /wapi/v1/history/borrowLend/positions | borrowPositionHistoryQueryAll | `getBorrowLendPositionHistory` | `borrow position-history` | route |
| GET /wapi/v1/capital/deposits | depositQueryAll | `getDeposits` | `wallet deposits` | route |
| GET /wapi/v1/capital/deposit/address | depositAddressQuery | `getDepositAddress` | `wallet deposit-address <chain>` | route |
| GET /wapi/v1/capital/withdrawals | withdrawalQueryAll | `getWithdrawals` | `wallet withdrawals` | route |
| POST /wapi/v1/capital/withdrawals | withdraw | `requestWithdrawal` | `wallet withdraw` | route, unit (`recipientInformation` unsigned), dry |
| POST /api/v1/rfq | rfqSubmit | `submitRfq` | `rfq submit` (incl. stock limit orders) | route, dry |
| POST /api/v1/rfq/quote | quoteSubmit | `submitQuote` | `rfq quote` | route, dry |
| POST /api/v1/rfq/accept | quoteAccept | `acceptQuote` | `rfq accept` | route, dry |
| POST /api/v1/rfq/cancel | rfqCancel | `cancelRfq` | `rfq cancel` | route, dry |
| GET /api/v1/rfqs | rfqQuery | `getOpenRfqs` | `rfq open` | route |
| GET /wapi/v1/history/rfq | rfqHistoryQueryAll | `getRfqHistory` | `rfq history` | route |
| GET /wapi/v1/history/quote | quoteHistoryQueryAll | `getQuoteHistory` | `rfq quote-history` | route |
| GET /wapi/v1/history/rfq/fill | rfqFillHistoryQueryAll | `getRfqFillHistory` | `rfq fills` | route |
| GET /wapi/v1/history/quote/fill | quoteFillHistoryQueryAll | `getQuoteFillHistory` | `rfq quote-fills` | route |
| GET /api/v1/borrowLend/position/liquidationPrice | none documented | – | – | live: 401 without auth (see Excluded) |
| any route | from the table, or `--instruction` | `request(method, path, params, {signed, instruction})` | `raw <METHOD> <path> [--params] [--private] [--instruction]` (non-GET: `confirmWrite`) | unit, dry |

Headers: `X-Broker-Id` (uint16, setting `brokerId`) on `POST /api/v1/order` and `POST /api/v1/orders`;
`X-Broker-Key` (setting `brokerKey`) on `POST /api/v1/order` only, as documented. Both unset by default. Unit-tested.

Local helper (no endpoint): `account api-key` checks that `apiKey` is the public key of `secretKey`.

## WebSocket (`stream` group, `BackpackWebSocket` class)

| stream / method | CLI | verified |
|---|---|---|
| `bookTicker.<s>` | `stream book-ticker` | live |
| `depth.<s>`, `depth.{200,600,1000}ms.<s>` | `stream depth [--speed]` | live |
| `kline.<i>.<s>` | `stream kline -i` | live |
| `trade.<s>` | `stream trades` | live |
| `markPrice.<s>`, `ticker.<s>`, `liquidation.<s>` | `stream mark-price / ticker / liquidation` | live (liquidation: subscription accepted, no event in the window) |
| `externalTicker.<s>`, `openInterest.<s>` | `stream external-ticker / open-interest` | stream-name builders unit-tested; same transport as the live rows |
| `stockPrice.<ticker>`, `stockIndicativeQuote.<ticker>` | `stream stock-price / stock-quote` | live |
| `account.orderUpdate[.<s>]`, `account.positionUpdate[.<s>]`, `account.balanceUpdate`, `account.fundingPayment[.<s>]`, `account.rfqUpdate[.<s>]`, `account.rfq[.<s>]` | `stream orders / positions / balances / funding / rfq-updates / rfq` | signature vector + unit; needs a registered key |
| any stream list (≤ 1000 per request) | `stream subscribe <streams...>` | live (incl. error 4014 for a bad symbol) |
| `PING` client method | `BackpackWebSocket.ping()` (`buildWsPing`) | unit + live (accepted silently) |
| `?includeVerifyingKey=true` | `--verifying-key` / `includeVerifyingKey` | unit (URL) |
| ack `{id, error:null}` / error `{id, error:{code,message}}` (codes 4002–4017, 5000), server Ping → Pong, Close → reconnect + resubscribe | events `ack` / `error`; `reconnect: true` | errors live; reconnect not exercised |

permessage-deflate is offered by default (server support since 2026-08-03).

## Not in the official docs

| behaviour | source | why kept |
|---|---|---|
| Signed query values must be sent byte-for-byte as signed; the server verifies over the raw (percent-encoded) URL bytes | live probes P3/P4/P9/P10, 2026-12-05 | The docs only say "sign the exact string you send" for decimals. Commas stay literal in URL and signature (the docs' own `sources` style); other reserved characters are percent-encoded in both. |
| A bad signature is `400 INVALID_CLIENT_REQUEST "Invalid signature[, could not verify signature]"`, not `INVALID_SIGNATURE` | live probes P2/P3, 2026-12-05 | `act()` turns it (and any 401) into an actionable hint pointing at `account api-key`. |
| GET /api/v1/klines rejects windows wider than 2000 bars (`400 INVALID_CLIENT_REQUEST`, "Time range … too long") | live check (`live.test.ts`: 2100 bars → 400) | `market klines` refuses wider ranges unless `--paginate`; `getKlinesRange` walks ≤ 2000-bar windows. |
| `PING` is accepted silently (no ack even with an `id`); without `params` it is error 4002 | live check 2026-12-05 (`live.test.ts`) | `buildWsPing` always sends `params: []`. |
| A 64-byte secret (seed‖public key) is accepted as well as the documented 32-byte seed | design choice (tweetnacl-style 64-byte secret keys) | Some tools export the 64-byte form; the first 32 bytes are the seed. |
| `GET /api/v1/borrowLend/position/liquidationPrice` answers 401 `UNAUTHORIZED` without auth and has no instruction | live probe (`live.test.ts`) | Basis for excluding it. |

## Exchange-specific semantics

- **Symbols**: spot `SOL_USDC`; perps `SOL_USDC_PERP`; RFQ markets `<BASE>_USDC_RFQ`; tokenized stocks `MU.US_USDC`
  (spot book, `rwaMarketType: STOCK`) and `AAPL.US_USDC_RFQ` (RFQ, only listed with `marketType=RFQ`); stock streams
  take bare tickers (`AAPL`, `BRK.B`, `0700.HK`). Market types `SPOT PERP IPERP DATED PREDICTION RFQ`; `market list`
  defaults to SPOT+PERP.
- **Sides** are `Bid`/`Ask` (the CLI also accepts buy/sell/long/short). Order types are only `Limit`/`Market`;
  post-only, IOC/FOK, trigger, TP/SL and spot-margin behaviour are fields on the same payload.
- **Quantities** are base-asset decimal strings; `quoteQuantity` is for market orders only. Tick/step/min sizes come
  from `market info` (`filters.price.tickSize`, `filters.quantity.stepSize`); nothing is rounded client-side.
- **Leverage/margin**: cross margin with one account-wide `leverageLimit` (`position leverage`). Spot margin uses
  the `autoBorrow*`/`autoLend*` order flags or `borrow execute`; positions net (Lend repays a borrow first, Borrow
  redeems a lend first).
- **Order ids** are strings (format changed 2025-06-09, no longer timestamp-derived); `clientId` is a uint32.
  `order get/cancel` take exactly one of `--order-id`/`--client-id` (both → signature failure per the docs).
- **Timestamps**: REST in ms (`X-Timestamp` within 10 min of server time; `X-Window` default 5000, max 600000);
  klines `startTime/endTime` in **seconds** and `start/end` as `YYYY-MM-DD HH:MM:SS` UTC strings; WebSocket event
  and engine times in **microseconds**. The API checks the window once on receipt; the engine may execute later.
  A timeout is not a failure: look the order/RFQ up by `clientId` before retrying.
- **Taker speed bump**: 100 ms on every non-post-only order on order-book markets (once per batch); cancels exempt.
- **Batch** (`order batch`): 1..50 orders; a validation failure rejects the batch, otherwise each order succeeds or
  fails independently (`operation: Ok|Err` per order). It counts as one request.
- **Errors**: non-2xx `{code, message}` → `BackpackApiError` (HTTP status kept). `DELETE /order(s)` may answer
  `202` (accepted, not yet executed). `GET /api/v1/position?symbol=` answers 404 when there is no position
  (`position close` reports "no open position").
- **Rate limits**: 1000 request weight/min per account shared by all keys and subaccounts (`POST /api/v1/rfq` = 4,
  a batch = 1); 2000 req/min per IP; order/fill/trade history 60 req per 2 min per IP; `429 TOO_MANY_REQUESTS`.
  Repeated rejected taker orders can trigger short 429s.
- **Subaccounts**: no sub-account API; each subaccount has its own key. `stream --verifying-key` tags private
  messages with the subscribing key. Funds move between own subaccounts with `wallet withdraw` (no 2FA needed).
- **Stocks**: in session they trade via RFQ (`rfq submit`, broker quotes with deferred settlement); a stock limit
  order is `rfq submit --mode immediate -p <limit> --order-expiry <≤24h>`; outside hours via the spot book.
- **Environment**: production only — Backpack has no testnet.

## Excluded

| item | tag | notes |
|---|---|---|
| `GET /api/v1/borrowLend/position/liquidationPrice` (estimated liquidation price of a potential borrow) | *not verifiable* | No signing instruction is documented and it answers 401 without a session (live). Reachable via `raw GET … --params '{"borrow":"<base64 JSON>"}' --instruction <name>` if one becomes known. |
| `/wapi/v1/portfolio/position`, `/wapi/v1/history/position/:positionId/events`, interest-history export, managed-subaccount routes | *not in the API* (changelog mentions only, no spec entry or instruction) | Reachable via `raw … --instruction <name>`. |
| `quoteSettle` (deferred settlement of RFQs) | *not in the API* | Exchange broker only; "not available over the public API". |
| `POST /api/v1/rfq/refresh`, `/wapi/v1/history/pnl`, `/api/v1/openInterests`, `/api/v1/market-sessions`, `/api/v1/market-holidays` | *not in the API* | Removed or deprecated (changelog); the replacements are implemented. |
| Sub-account management, internal transfer, order amend/replace, per-market leverage / isolated margin | *not in the API* | Use per-subaccount keys, `wallet withdraw` to an own subaccount, cancel + re-place, `position leverage`. |
| `If-None-Match` (ETag) on assets/markets/securities | *out of scope (reachable via raw)* | Caching only. |
| Earn/staking (only the read-only APY is exposed by `borrow apy`), fiat/on-ramp, broker programs | *out of scope (reachable via raw)* | No such endpoints in the API reference beyond the APY read. |
| Dedicated prediction-market commands | *out of scope (reachable via raw)* | `marketType=PREDICTION` works through the generic market/order commands. |

## Verification

- Unit (offline): `npx vitest run src/exchanges/backpack` → 121 tests in 4 files (`signing`, `client`, `routes` —
  one test per implemented operation — and `commands`); typecheck clean for this folder.
- Live public (`LIVE=1`): 8 tests (status/ping/time, markets, market data, klines cap + pagination, assets/stocks/
  borrow-lend, liquidation-price 401, WebSocket PING, WebSocket stream + error 4014) — all pass (129/129 with LIVE=1).
  CLI smoke runs through `src/dev.ts`: `market ticker/depth/klines`, `stock quote`, `stream trades --count 2`.
- Dry-run sweep: `SWEEP_ONLY=backpack LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts` → 15/15 write
  commands reached their preview, 0 violations, 0 skips (offline run passes too). `order batch` uses fixture args (two post-only
  orders); `position close` gets a canned `GET /api/v1/position` reply — its preview needs the position's side and
  size, so that read stays before `confirmWrite`. The fixture exports with `module.exports` because the sweep loads
  it with `require()`.
- Signature probes (2026-12-05), each with an Ed25519 key generated on the spot and never registered — no account,
  no funds; 10 requests:

| # | request | signed string | result | proves |
|---|---|---|---|---|
| P1 | GET /api/v1/capital | correct | 200 `{}` | correct signature accepted (unknown key → empty balances) |
| P2 | GET /api/v1/capital | over another timestamp | 400 "Invalid signature" | the endpoint verifies before key lookup: P1 is a real acceptance |
| P3 | GET /wapi/v1/history/borrowLend?sources=Manual%2CAutoLend&limit=5 | raw comma (`,` signed, `%2C` sent) | 400 "Invalid signature, could not verify signature" | a signed string that differs from the URL bytes sent is rejected |
| P4 | same URL | URLSearchParams-style `sources=Manual%2CAutoLend` | 401 Unauthorized | the server signs the URL bytes as sent; 401 = signature passed, key unknown |
| P5 | GET /wapi/v1/history/fills, `marketType=SPOT&marketType=PERP` | via client | 401 | multi-valued params signed in query order |
| P6 | GET /api/v1/account/limits/order with `reduceOnly=false&autoBorrow=true` | via client | 400 "Account not found" | boolean query values accepted |
| P7 | POST /api/v1/orders, 2 post-only bids at 1 USDC | via client (batch) | 401 | inconclusive — see P8 |
| P8 | same batch | wrong signature | 401 | this route answers 401 before verifying, so P7 proves nothing; the batch string is covered by the doc vector |
| P9 | GET …/borrowLend?sources=Manual,AutoLend&limit=5 | raw comma, sent raw | 401 | literal commas work when sent literally |
| P10 | GET …/borrowLend?limit=5&positionId=a%20b%26c%2Bd&sources=Manual,AutoLend | via client | 401 | signed bytes = sent bytes, reserved characters included |
