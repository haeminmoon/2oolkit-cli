# QFEX coverage

Audited 2026-12-05 against the current official sources, diffed mechanically (every path, operation, parameter and
schema field; every WebSocket message type):

- REST OpenAPI `https://api.qfex.com/openapi.yaml` / `openapi.json` (contract **2026-10-30**, revision `9d228d1f`) and the
  dated contract `https://api.qfex.com/contracts/2026-10-29/openapi.json` (identical operations; only `/calendar` metadata differs)
- Funding OpenAPI `https://docs.qfex.com/api-reference/funding-openapi.yaml` + the prose of
  `https://docs.qfex.com/api-reference/programmatic-funding` (rotate address and the USD endpoints exist only there)
- Trade AsyncAPI `https://docs.qfex.com/websocket/trade.yaml`, MDS AsyncAPI `https://docs.qfex.com/websocket/mds.yaml`
  (`/docs/websocket/trade.yaml` is a legacy copy with `balance_update`/`v4_*` envelopes — ignored, the docs say so)
- Every page in `https://docs.qfex.com/llms.txt` under API Reference / WebSocket (authenticate, each trade + MDS channel,
  enums, errors, rate limits, versioning, API keys, builder codes, builder wallet registration, wallet auth, private
  orders, executions) and the changelog up to 4 December 2026.

Legend — **live**: called against production public endpoints (`LIVE=1` test or CLI smoke run) · **unit**: request
building / response handling unit-tested (mocked fetch or a local fake WebSocket gateway) · **dry**: write command
reaches its dry-run preview in the sweep · **keys**: needs credentials, never sent to the real exchange.

## Auth / transport

| Feature (doc) | Implementation | Verified |
|---|---|---|
| HMAC-SHA256 hex of `${nonce}:${unix_ts}` (method/path/query/body not signed), headers `x-qfex-public-key`, `x-qfex-hmac-signature`, `x-qfex-nonce` (hex ≤ 100), `x-qfex-timestamp` (s, ±5 min) | `signing.ts` `qfexSignature`, `signQfexAuth`, `qfexRestHeaders` | unit — fixed vectors recomputed with Python `hmac` (no numeric example is published) |
| `x-qfex-requested-account-id` (optional subaccount UUID) | `accountId` credential, UUID-validated; omitted for funding, withdrawable balance, subaccount list/create/transfer and builder endpoints (primary-account operations) | unit |
| Trade WS `wss://trade.qfex.com?api_key=` + `auth` `{hmac:{public_key,nonce,unix_ts,signature}, account_id?, builder_code?}` within 1 min | `qfexWsAuthMessage`, `QfexTradeSession.connect` | unit (fake gateway verifies the HMAC) |
| `builder_code` on the auth message (preferred over the `x-qfex-builder-code` handshake header) | `builderCode` setting or client option; sent only when the account names one | unit |
| `api_version` query (REST only; not banker / WS) | `QfexClientOptions.apiVersion` / `apiVersion` setting | unit |
| prod `qfex.com` / UAT `qfex.io` (REST, banker, trade, mds) | `env` setting → `QFEX_ENDPOINTS` | unit |
| problem+json `{title,status,detail,errors}` | `toQfexError` → `ExchangeError(code = status, status = HTTP)`; 401/403 stay `HttpError` (plain-text bodies) | unit |
| WS error frames `{"err":{error_code,message,incoming_message}}` and `{"type":"Err",…}` (rate-limit page) | `classifyTradeFrame` → `QfexWsApiError` (`isRateLimited`) | unit |

## REST market data (public) — `market` group

| Endpoint (params) | Client method | CLI | Verified |
|---|---|---|---|
| GET /refdata (`ticker`) | `getRefdata`, `getMarket` | `market list`, `market info <symbol>` | live |
| GET /md/contracts (`symbol`) | `getContracts` | `market tickers`, `market ticker <symbol>` | live |
| GET /md/orderbook/{ticker_id} | `getOrderbook` (+`cleanOrderbook`, `getBbo`) | `market orderbook`, `market bbo` | live |
| GET /candles/{symbol} (`resolution`, `fromISO`, `toISO`) | `getCandles` | `market candles` | live |
| GET /funding/{symbol} (`intervalMinutes`, `fromISO`, `toISO`) | `getFundingHistory` | `market funding-history` | live |
| GET /open-interest/{symbol} (same) | `getOpenInterestHistory` | `market open-interest` | live |
| GET /taker-volume/{symbol} (same) | `getTakerVolumeHistory` | `market taker-volume` | live |
| GET /underlier/{symbol} (`interval`, `fromISO`, `toISO`) | `getUnderlierHistory` | `market underlier` | live |
| GET /symbol-long-short/{symbol} (same) | `getLongShortHistory` | `market long-short` | live |
| GET /funding-schedules (`ticker`) | `getFundingSchedules` | `market funding-schedule` | live |
| GET /leverage (`ticker`) | `getLeverageLimits` | `market leverage` | live |
| GET /settlement-prices (`symbol`, `start`, `end`, `limit` 1–1000) | `getSettlementPrices` | `market settlement-prices` | live |
| GET /settlement-calendar (`symbol`, `time`) | `getSettlementCalendar` | `market settlement-calendar <symbol>` | live |
| GET /market-holidays (`from`, `to` ≤ 366 d, `market` enum us_equities/us_futures/kr_equities/se_equities/jp_equities/cn_equities) | `getMarketHolidays` (enum checked) | `market holidays` (`--market` validated) | live · unit |
| GET /calendar (`from`, `to` ≤ 93 d) | `getCalendar` | `market calendar` | live |
| GET /public/leaderboard (`duration`, `sort`, `query`) | `getLeaderboard` | `market leaderboard` | live |
| GET /defillama/metrics (`interval`, `fromISO`, `toISO`) | `getExchangeMetrics` | `market exchange-stats` | live |
| GET /builder/web3/message (`address`, `builder_code`, `domain`) | `getBuilderWalletMessage` (patterns from the spec) | `builder wallet-message` | live · unit |

## REST account (private) — `account`, `order`, `twap`, `position`, `subaccount`, `builder` groups

| Endpoint (params) | Client method | CLI | Verified |
|---|---|---|---|
| GET /user/positions | `getPositions` | `position list`, `account balance` | unit · keys |
| GET /user/subaccounts/balance | `getAccountBalances` | `subaccount balances` (+ `main` lookup in transfers) | unit (sweep canned) · keys |
| GET /user/subaccounts/equity | `getAccountEquities` | `subaccount equities` | keys |
| GET /user/fees | `getFees` | `account fees` | unit · keys |
| GET /user/account-equity (`duration`) | `getEquityHistory` | `account equity-history` | keys |
| GET /user/historic-pnl (`duration`, `unit`, `symbol`) | `getPnlHistory` | `account pnl-history` | keys |
| GET /pnl (`symbol`, `start`, `end`, `limit_hours` 1–2160) | `getHourlyPnl` | `account pnl-hourly`, `position pnl` | keys |
| GET /user/volume (`range`, `symbol`) | `getVolume` | `account volume` | keys |
| GET /executions (`execution_type`, `symbol`, `start_time`, `end_time`, `limit` 1–100, `sort_dir`) | `getExecutions` | `account executions`, `account funding` | unit · keys |
| GET /user/flat-funding | `getFlatFunding` | `account flat-funding` | keys |
| GET /user/trade (`exchange_order_id`, `start`, `end`, `start_time`, `end_time`, `symbol`, `ordertype`, `orderdirection`, `limit`, `offset`) | `getUserTrades` | `order fills` | unit · keys |
| GET /user/historic-orders (`symbol`, `order_id`, `client_order_id`, `order_side`, `order_type`, `order_status`, `start`, `end`, `limit`, `offset`) | `getHistoricOrders` | `order history` | unit · keys |
| GET /user/historic-twaps (`symbol`, `limit`) | `getHistoricTwaps` | `twap history` | keys |
| GET /trades-csv, /historic-orders-csv, /historic-twaps-csv (`symbol`) | `exportTradesCsv`, `exportHistoricOrdersCsv`, `exportHistoricTwapsCsv` (raw text) | `account export trades\|orders\|twaps` | unit · keys |
| GET /user/referrals/notional-volume | `getReferralVolume` | `account referral-volume` | keys |
| GET /user/referral-rewards (`duration`) | `getReferralRewards` | `account referral-rewards` | keys |
| GET /affiliate-challenges/owned | `getOwnedAffiliateChallenges` | `account affiliate-challenges` | unit · keys |
| GET /affiliate-challenges/{challenge_id}/owner-leaderboard | `getAffiliateChallengeLeaderboard` | `account affiliate-leaderboard <id>` | unit · keys |
| GET /user/builder-code | `getBuilderCode` | `account builder-code` | keys |
| POST /user/builder-code (`qfex_fee_share_bps` 5000–10000, `builder_fee_share_bps` 0–5000, sum ≤ 10000) | `createBuilderCode` | `account builder-code-create` | unit · dry |
| GET /builder/fills (`start`, `end`, `user_id`, `limit` 1–500, `cursor`) | `getBuilderFills` | `builder fills` | unit · keys |
| GET /builder/user-volume (same) | `getBuilderUserVolume` | `builder user-volume` | unit · keys |
| POST /builder/web3/api-key (`message` 64–20480 chars, `signature` `^0x[0-9a-fA-F]{130}$`) | `createBuilderWalletApiKey` | `builder wallet-key-create` (`--message @file`) | unit · dry |
| POST /user/leverage (`symbol`, `leverage`) | `setLeverage` | `position set-leverage` | unit · dry |
| POST /user/margin-mode (`symbol`, `margin_mode` cross\|isolated) | `setMarginMode` | `position margin-mode` | unit · dry |
| GET /user/subaccounts | `listSubaccounts` | `subaccount list` | keys |
| POST /user/subaccounts (`name` ≤ 64) | `createSubaccount` | `subaccount create` | unit · dry |
| POST /user/transfer (query `src_account_id`, `dst_account_id`; body `amount`) | `transfer` | `wallet transfer`, `subaccount transfer` (`main` = primary) | unit · dry |
| GET /user/withdrawable-balance | `getWithdrawableBalance` | `wallet withdrawable` | unit · keys |

## Funding service (banker.qfex.com) — `wallet` group

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /address (`network` ARBITRUM_ONE\|TRON) | `getDepositAddress` | `wallet deposit-address` | unit · keys |
| POST /address/rotate (prose only; `network` query) | `rotateDepositAddress` | `wallet rotate-address` | unit · dry |
| GET /withdrawal-addresses | `getWithdrawalAddresses` | `wallet withdrawal-addresses` | unit · keys |
| POST /withdraw (`amount` ≥ 1, `address`, `network`) | `withdraw` | `wallet withdraw` | unit · dry |
| GET /fiat-address (`currency=usd`, `payment_rail` ach_push\|wire\|fednow) | `getFiatDepositReference` | `wallet fiat-deposit-reference` | unit · keys |
| POST /bank-account?currency=usd (first/last name, routing/account number, bank name, `type` checking\|savings, street lines, alpha-3 `country`, `state` for US, city, postal code) | `createBankAccount` | `wallet bank-account-add` (account/routing number masked in the preview) | unit · dry |
| DELETE /bank-account/{id} | `deleteBankAccount` | `wallet bank-account-remove` | unit · dry |
| POST /fiat-withdraw (`amount` ≥ 10, `currency`, `payment_rail` ach_push\|wire, `account_id`) | `fiatWithdraw` | `wallet fiat-withdraw` | unit · dry |

## Trade WebSocket (wss://trade.qfex.com) — `QfexTradeSession`

| Message (params) | Method | CLI | Verified |
|---|---|---|---|
| auth | `connect` | every trade command | unit |
| subscribe / unsubscribe (`order_responses`, `stop_orders`, `positions`, `balances`, `fills`) | `subscribe`, `unsubscribe`, `channels` option | `stream account` | unit |
| add_order LIMIT/MARKET/ALO (`symbol`, `side`, `order_type`, `order_time_in_force`, `quantity`, `price` (0 for MARKET), `reduce_only`, `take_profit`, `stop_loss`, `client_order_id`, `dark`) | `placeOrder`, `placeOrderAndWait`, `sendAddOrder[AndWait]` | `order create` | unit · dry |
| add_order TAKE_PROFIT / STOP_LOSS (stop orders; TIF required but unread) | `placeStopOrder` | `stop create` | unit · dry |
| cancel_order (`order_id` holding any id, `cancel_order_id_type` order_id\|client_order_id\|twap_id\|client_twap_id, `symbol`) | `cancelOrder` | `order cancel`, `twap cancel` | unit · dry |
| modify_order (`order_id`, `symbol`, `side`, `order_type`, `reduce_only`, `quantity`, `price`, `take_profit`, `stop_loss`, `previous_request_id`, `previous_order_margin`, `previous_account_order_margin`) | `modifyOrder` | `order modify` | unit · dry |
| cancel_all_orders (`symbol` optional) | `cancelAllOrders` | `order cancel-all` | unit · dry |
| close_position (`symbol`, `client_order_id`) | `closePosition` | `position close` | unit · dry |
| add_twap (`symbol`, `side`, `total_quantity`, `num_orders` ≥ 2, `order_interval_secs` ≥ 30, `reduce_only`, `client_twap_id`, `start_time`, `worst_price`) | `addTwap` | `twap create` | unit · dry |
| cancel_stop_order (`stop_order_id`) / modify_stop_order (`stop_order_id`, `symbol`, `side`, `order_type`, `quantity`, `price`) | `cancelStopOrder`, `modifyStopOrder` | `stop cancel`, `stop modify` | unit · dry |
| get_order (`order_id`, `symbol`) / get_user_orders (`limit`, `offset`, `symbol`) / get_user_trades (`limit`, `offset`, `order_id`, `start_ts`, `end_ts`) | `getOrder`, `getUserOrders`, `getUserTrades` | `order get`, `order open`, `twap list`, `order fills --ws` | unit |
| get_user_leverage / get_available_leverage_levels (`limit`, `offset`) / set_user_leverage (`symbol`, `leverage`) | `getLeverage`, `getAvailableLeverageLevels`, `setLeverage` | `position leverage`, `position leverage-levels`, `position set-leverage --ws` | unit |
| cancel_on_disconnect (`cancel_on_disconnect`) | `setCancelOnDisconnect`, `cancelOnDisconnect` option | library; `raw-ws cancel_on_disconnect` (confirmed) | unit |
| any message | `requestRaw` | `raw-ws <type>` (read-only types run without --yes) | unit · dry |

Received: `authenticated` (+ docs' `{"type":"auth","result":"success"}`), `subscribed`, `unsubscribed`, `order_response`,
`get_order_response`, `fill_response`, `all_orders_response`, `twap_response`, `user_trades_response`,
`user_leverage_response`, `available_leverage_levels_response`, `stop_order_response`, `position_response`,
`balance_response`, `ack` / `ack_response`, `err` — all classified by `classifyTradeFrame` (unit). Events: `order`, `fill`,
`position`, `balance`, `twap`, `stopOrder`, `errorFrame`, `message`, `ready`, `disconnect`, `reconnecting`, `authRejected`.

## Market-data WebSocket (wss://mds.qfex.com) — `QfexMarketStream`, `stream` group

| Channel (params) | CLI | Verified |
|---|---|---|
| bbo | `stream bbo` | live |
| level2 (`sig_figs` 0\|1\|2) | `stream orderbook`, `stream raw level2 --sig-figs` | live |
| trade | `stream trades` | live (CLI) |
| candle (`intervals`) | `stream candles` | live |
| mark_price / funding / open_interest / minmax_price / underlier | `stream mark-price`, `funding`, `open-interest`, `price-band`, `underlier` | live (CLI) |
| market_stats (symbols optional when alone) | `stream market-stats` | unit (builder) · live (CLI) |
| any combination | `stream raw <channels>` | live (CLI) |

The "Reference Data" MDS page documents a message shape but no subscribable channel; REST `/refdata` is used.

## Not in the official docs

Behaviour kept although the docs do not back it (source → why):

- `/user/positions` answering 500 `position balance not found` for a never-funded account → empty positions, zero
  balance (production observation). The 4 Dec 2026 changelog promises 200 with an empty array; the fallback stays
  for a deployment (or UAT) that still answers 500 and is harmless.
- REST order book pads every tick with quantity `"0"` → `cleanOrderbook` drops them before `market orderbook`/`bbo`
  (production observation; `--raw` shows the payload).
- `client_order_id` / `client_twap_id` limited to 1–36 characters (production observation; the docs only say
  "configured min/max length"). The client always sends a UUID v4 so replies can be correlated.
- `cancel_all_orders` may not be acked (production observation) → on timeout re-read open orders, empty book =
  success (design choice).
- Terminal order status can arrive before its fills → 1.5 s fill grace window, fills deduplicated by `trade_id`
  (production observation).
- A crossing ALO is ACKed and then CANCELLED ≈1 ms later (production observation) — the CLI's `--settle` window reports it.
- GET retried on 408/429/502/503/504 with a fresh nonce; POST never retried (design choice).
- Candle `fromISO`/`toISO` sent without fractional seconds (design choice).
- `/defillama/metrics?interval=` is a Go duration in **nanoseconds**: `interval=60` → 400 "interval must be a whole
  number of minutes", `3600000000000` → 60-minute buckets (live probe 2026-12-05).
- `/underlier` and `/symbol-long-short` take intervals like `1m`, `5m`, `1h`, `1d` (live probe 2026-12-04, re-verified
  by the `LIVE=1` test 2026-12-05).
- Stop-order replies are matched by symbol + side + stop type when they carry an empty `client_order_id` (the docs'
  stop-order example replies show `"client_order_id": ""`).
- No builder code is sent unless the account names one (`builderCode` setting; library option `builderCode`). The
  words `none`, `off`, `false`, `0` and `-` (any case) count as no code, whoever passed them: `namedCode` in
  `core/codes.ts` is applied in `qfexWsAuthMessage`, the one place a session's sign-in gets the field. An account may
  still hold such a word from when a code was attached by default (up to 0.1.16) and it switched that off.
- Account-id typos rejected up front (must be a UUID) instead of silently trading the primary account (design choice).

## Exchange-specific semantics

- **Symbols** `BASE-USD` (`AAPL-USD`, `US500-USD`, `BRK.B-USD`); one net position per symbol (signed size); use
  subaccounts to hedge.
- **Order entry is WebSocket-only** (add/cancel/modify/stops/TWAP/close/open-order queries). REST covers market data,
  account history, leverage, margin mode, subaccounts, transfers and builder data; funding is on `banker.qfex.com`.
- **Numbers**: prices/quantities are JSON numbers on the wire but decimal strings in this module (written verbatim,
  no float round trip). Quantity must be a multiple of `lot_size`, price of `tick_size`; refdata `min_price`/`max_price`
  is a live band. Stop orders respect lot size but not min/max quantity.
- **MARKET** orders: `price` must be exactly `0`; TIF IOC or FOK. ALO: GTC only. `reduce_only`/`dark` must be JSON booleans.
  Attached `take_profit`/`stop_loss` (add and modify): `0` = none; negative values are rejected locally.
- **Speed bump**: new and modified LIMIT and MARKET orders wait 500 ms before matching; ALO, cancel and cancel-all skip it
  (changelog 2 Dec 2026).
- **Modify** requires `side`, `order_type`, `reduce_only` (current value — soft liquidation can flip it to true),
  `quantity`, `price`; a successful client modify returns a **new** `order_id`. `order modify` fills missing fields
  from `get_order` only after `--yes` — its dry run never opens the authenticated socket and shows
  `<from live order>` placeholders instead.
- **Cancel-on-disconnect** is per connection and cancels **every** open order of the account (all symbols, not just
  this connection's) when the socket drops. `QfexTradeSession` defaults to **off**; CLI sessions never arm it (the socket
  closes when the command exits, which would cancel everything). Library callers opt in with
  `{ cancelOnDisconnect: true }` and it is re-armed after reconnects.
- **Responses carry no request id**: each request registers a matcher (client id / order id / echoed
  `incoming_message`); same-kind queries are serialized and late replies to timed-out queries are discarded.
- **Timestamps**: REST date-times are RFC 3339 (`/executions` rejects epoch input with 422; its response `created_at`
  is epoch seconds); WS `get_user_trades` takes integer unix seconds; `add_twap.start_time` unix seconds (fraction ok).
- **Auth**: nonce unique within 15 min, timestamp within 5 min; trade WS must authenticate within 1 minute; server sends
  WebSocket pings (a 45 s stale-socket watchdog forces reconnects when enabled).
- **Rate limits** (trade WS): 12,000 weight units / 60 s per user across all connections, EMA-smoothed, separate cancel
  bucket; weights add/cancel/modify 1, get_order 2, get_user_orders 5, cancel_all 2, get_user_trades 0.5, others 0.1.
  Surfaced as `QfexWsApiError` (`isRateLimited`); no client-side throttling.
- **Funding** (deposits/withdrawals) applies to the primary account only; move funds to subaccounts with transfers.
  `POST /withdraw` and `/fiat-withdraw` are not idempotent — never retried; reconcile after a timeout.
- **Environments**: `prod` (qfex.com) and `uat` (qfex.io, separate exchange, prod keys rejected). `api_version` pins a
  REST contract (`2026-10-29`); omitted = latest (`2026-10-30`).
- **Subaccounts** cannot be deleted. `GET /user/subaccounts` lists secondary accounts only (primary id = user id).
- **Builder code**: one active code per account; traders pay `(qfex + builder) / 10000` of the base fee.

## Excluded

- Invitation codes `POST /redeem-invitation-code`, `POST /user/invitation-codes/job` — referral-program onboarding,
  *out of scope (reachable via raw)*: `raw POST /redeem-invitation-code --private --params '{"invitation_code":"…"}' --yes`.
- JWT / OAuth / wallet (SIWE) sessions (`verify.qfex.com/auth/v1/token?grant_type=web3`, trade WS `?jwt=`) and
  programmatic API-key generation (`verify.qfex.com/rest/v1/rpc/generate_api_key_v3`) — need a publishable Auth client
  key from QFEX support and an MFA-elevated user session; *not verifiable* with API keys. API keys only.
- `x-qfex-builder-code` handshake header and the `x-qfex-client` message header — optional alternatives; the auth
  `builder_code` parameter is used (docs: it wins when both are sent).
- Quantitative managed accounts, agentic-trading guides — *not in the API*.
- Batch order entry, options, spot, earn/staking, loans, copy trading, isolated-collateral add/remove, stop-order
  queries (no `get_stop_orders`; use `stream account -c stop_orders`) — *not in the API*.

## Verification

- Unit (offline, `npx vitest run src/exchanges/qfex`): **104 tests** in 5 files — signing fixed vectors (recomputed with
  Python `hmac`), REST request building/headers/errors/retries for every client method incl. the builder, affiliate,
  USD-funding and CSV paths, order/stop/modify/TWAP builders, a local fake trade gateway (auth HMAC check, correlation,
  rejections, timeouts, reconnect, stop-order replies without client id, modify `previous_*` fields), CLI flag →
  payload mapping and dry runs (no network).
- Live (`LIVE=1`, public endpoints only): **6 tests** — refdata/contracts, order book/BBO/candles, historic series,
  leverage tiers, funding schedule, DefiLlama metrics, taker volume, long/short, settlement prices/calendar, holidays,
  calendar, leaderboard, builder wallet message, MDS bbo + candles. CLI smoke runs: `builder wallet-message`,
  `market holidays --market`, `stream raw level2 --sig-figs 1`.
- Dry-run sweep (`SWEEP_ONLY=qfex [LIVE=1] npx vitest run src/__tests__/dry-run-sweep.test.ts`): **24/24 write commands
  reached**, 0 violations, 0 skips, offline and live. Only reads before a preview: public `GET /refdata` (order/stop
  validation) and the canned `GET /user/subaccounts/balance` for `transfer --from main`. `order modify` does not open
  the trade WebSocket before its preview.
- Signature-acceptance probes: none. QFEX signs with HMAC over `nonce:timestamp`; a request with a freshly generated
  key only proves the key is unknown, so no probe was sent. No authenticated request was sent during development.
