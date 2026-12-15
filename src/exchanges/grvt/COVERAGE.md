# GRVT coverage

**Sources (read 2026-12-05).** Official docs: `https://developers.grvt.io` — `llms.txt` index and its full-text
files `llms-full-core.txt` (guides: environments, accounts, authentication, signing, WebSocket, errors, rate limits,
strategies, stable funding perps, builders, deposits and withdrawals, referrals), `llms-full-trading.txt`,
`llms-full-account.txt`, `llms-full-market-data.txt`, `llms-full-signing.txt` (the HTML pages and
`/downloads/*` are behind Cloudflare; the `.txt` files are served). Machine-readable contract: `contract.json`
(the docs' source; same file as `gravity-technologies/grvt-sdk-typescript` `contract/contract.json` @ 2cca3b3,
2026-12-04: 64 RPCs, 18 streams, 2 edge routes, signed types, `order_checks`) and the server-generated
`signing.json` (copied verbatim to `__tests__/fixtures/signing-vectors.json`). Cross-checked against the older
`gravity-technologies/api-spec` (`src/codegen/apispec.json`, `artifacts/apidocs/*.md` @ aa32385, 2026-11-18).

**Inventory.** 64 gateway RPCs (15 market data + 49 trading) · edge: API-key login, wallet login, builder
authorization (2 modes), 2 deposit-address routes, 4 bridge-withdrawal routes, 5 referral routes · `GET /time` ·
18 WebSocket streams (8 public, 10 private) + WS methods `subscribe`/`unsubscribe` (+ `unsubscribe_all`/`list`,
"unused in production") + every RPC over WS. Implemented: everything except the 5 referral routes (reachable via
`raw`). Signed types: Order, OrderWithBuilderFee, Transfer/V2/V3, Withdrawal/V2, SetSubAccountPositionMarginConfig,
AddIsolatedPositionMargin, SetDeriskToMaintenanceMarginRatio, VaultInvestV3, VaultRedeemV3, VaultBurnLpToken,
WalletLogin (contract) + AuthorizeBuilder, AddAccountSignerWithBuilder (Builders guide). `AddSessionKey` is listed in
the contract with "No API call signs this type yet".

Verification legend: **vector** = byte-for-byte against the official server-generated `signing.json` case (typed
data, domain separator, struct hash, digest, r/s/v, signed request; every case has `server.signature_accepted: true`) ·
**probe** = signature accepted by testnet with a key generated on the spot (see Verification) · **manual** = digest
recomputed by hand from the documented type string + signature recovery · **live** = called against production public
endpoints (`LIVE=1` tests / CLI smoke) · **mock** = request/response asserted offline with a stubbed `fetch` ·
**dry** = CLI flag → preview payload asserted (unit test and/or dry-run sweep) · **no-keys** = needs a session; never sent.

## Transport / auth

| Item | Implementation | Verified |
|---|---|---|
| `POST {edge}/auth/api_key/login {api_key}` → `gravity` cookie + `X-Grvt-Account-Id` + body `funding_account_address`, `sub_account_id?` | `GrvtClient.login/ensureSession`, `session.ts` | mock |
| `POST {edge}/auth/wallet/login {address, signature}` (WalletLogin, expiration ≤ 5 min ahead of **server** time) | `loginMethod: 'wallet'` / setting `login=wallet`, `GrvtSigner.signWalletLogin` | vector, mock, probe |
| Login body `sub_account_id` (key created for a trading account) → default sub account | `GrvtClient.subAccountId`, `account session` (`keySubAccountId`) | mock |
| Re-login at 80% of the cookie lifetime (1 h when no Expires); one retry on 401 | `ensureSession`, `send()` | mock |
| Session cache between CLI runs (0600 file under `~/.2oolkit/cache/`), injectable store | `FileSessionStore`, `GrvtSessionStore` | mock |
| Gateway errors `{code,message,status}` → `ExchangeError(code, status)`; edge `{code:"err_…",message}`, `{status,message}`, `{status:"failure",error}`, plain text | `toExchangeError` | mock, live (1003, 1004, edge 401) |
| `X-RateLimit-Limit` / `X-RateLimit-Remaining` | `client.lastRateLimit` | mock, live |
| Environments prod (chain 325) / testnet (326); hosts `market-data.`, `trades.`, `edge.` | `GRVT_ENVIRONMENTS`, setting `env` | live, mock |
| EIP-712 domain `{name:"GRVT Exchange", version:"0", chainId}`, no verifyingContract | `grvtDomain` | vector, probe |
| Full (not lite) JSON; `raw` accepts `/lite/v{n}/…` paths | all calls | live |
| `GET /time` (both gateways) | `getServerTime`, `market time`, `raw GET /time` | live |

## Market data (market-data gateway, public, `POST /full/v1/<route>`)

| RPC (route) | Client | CLI | Verified |
|---|---|---|---|
| get_instrument (`instrument`) | `getInstrument`, `getInstrumentMeta` (cached hash/decimals/limits) | `market instrument <symbol>` | live |
| get_all_instruments (`all_instruments`; kinds default PERPETUAL) | `getAllInstruments` | `market all-instruments [--kind]` | live |
| get_filtered_instruments (`instruments`) | `getInstruments` | `market instruments [--kind --base --quote --limit]` | live |
| get_currency (`currency`) | `getCurrencies`, `getCurrencyMeta` | `market currencies` | live |
| get_sfp_trading_schedule (`sfp_trading_schedule`) | `getSfpTradingSchedule` | `market sfp-schedule` | live |
| get_supported_assets (`supported_assets`) | `getSupportedAssets` | `market assets` | live |
| get_margin_rules (`margin_rules`) | `getMarginRules` | `market margin-rules <symbol>` | live |
| get_all_collateral_asset_info | `getAllCollateralAssetInfo` | `market collateral-assets` | live |
| mini_ticker (`mini`) | `getMiniTicker` | `market mini <symbol>` | live |
| ticker (`ticker`) | `getTicker` | `market ticker <symbol>` | live |
| orderbook_levels (`book`; depth 10/50/100/500 required) | `getOrderbook` | `market orderbook <symbol> --depth` | live |
| trade (`trade`; limit sent, default 500) | `getTrades` | `market trades <symbol> [--limit]` | live |
| trade_history (`trade_history`) | `getTradeHistory` | `market trade-history <symbol>` | live |
| candlestick (`kline`; type required) | `getCandles` | `market candles <symbol> -i --type` | live |
| funding_rate (`funding`) | `getFundingRate` | `market funding <symbol> --agg` | live |

## Orders, algo orders, RFQ (trading gateway, session)

| RPC | Client | CLI | Verified |
|---|---|---|---|
| create_order (limit, market, post-only, reduce-only, GTT/IOC/FOK/AON/RPI, TP/SL trigger, slippage bps, RFQ acceptance `metadata.rfq_id`, builder fee) | `createOrder`, `createOrderRaw`, `buildOrder`, `signOrder` | `order create` | vector (Order, OrderWithBuilderFee, market, multi-leg, max/over precision), mock, dry |
| pre-send order checks (`contract.json` `order_checks`: min size, tick, min notional, size step) | `checkOrderLimits`, `assertOrderLimits`, client `checkOrders` (default on) | every order command before the preview (`--no-check` skips) | vector (15 official order_checks), live, mock, dry |
| cancel_order (order_id / client_order_id, TTL ≤ 5000 ms) | `cancelOrder` | `order cancel [--ttl]` | mock, dry |
| cancel_all_orders (kind/base/quote) | `cancelAllOrders` | `order cancel-all` | dry |
| get_order (`order`) | `getOrder` | `order get` | no-keys |
| open_orders | `getOpenOrders` | `order open` | mock |
| order_history | `getOrderHistory` | `order history` | no-keys |
| cancel_on_disconnect (0-300999 ms) | `cancelOnDisconnect` | `order cancel-on-disconnect` / `order dead-man` | mock, dry |
| bulk_orders v2 — create (ordinary / standalone TP / SL / OCO / OTO / OTOCO) | `bulkOrders`, `prepareBulkOrders`, `validateBulkCreate`, `buildBracketOrders`, `buildTpslOrders` | `order batch`, `order bracket`, `order tpsl` | vector (per-order signing), mock, dry |
| bulk_orders v2 — cancel (≤ 100 ids; order ids **or** client ids) | `bulkOrders({orderIds|clientOrderIds})` | `order cancel-batch` | dry |
| bulk_orders v2 — cancel-replace | `replaceOrder` | `order replace` | mock, dry |
| fill_history | `getFillHistory` | `order fills` | no-keys |
| create_algo_order (CHASE; unsigned) | `createAlgoOrder` | `algo chase` | dry |
| cancel_algo_order / get_algo_order | `cancelAlgoOrder` / `getAlgoOrder` | `algo cancel` / `algo get` | dry / no-keys |
| open_algo_orders (`type` list, `trigger_filter`) | `getOpenAlgoOrders` | `algo open` | mock |
| algo_order_history (`type` list) / algo_sub_order_history | `getAlgoOrderHistory` / `getAlgoSubOrderHistory` | `algo history` / `algo sub-orders` | mock / no-keys |
| create_rfq / cancel_rfq | `createRfq` / `cancelRfq` | `rfq create` / `rfq cancel` | dry |

## Positions, account, builders (trading gateway, session)

| RPC | Client | CLI | Verified |
|---|---|---|---|
| positions | `getPositions` | `position list` | mock |
| position_history (`status`, `margin_type` lists) | `getPositionHistory` | `position history` | mock |
| set_position_config (SetSubAccountPositionMarginConfig) | `setPositionConfig` | `position leverage`, `position margin-mode` | vector, mock, dry |
| add_position_margin (AddIsolatedPositionMargin; negative removes) | `addPositionMargin` | `position add-margin`, `position remove-margin` | vector (add + remove), dry |
| get_position_margin_limits | `getPositionMarginLimits` | `position margin-limits` | no-keys |
| get_all_initial_leverage | `getAllInitialLeverage` | `position leverages` | no-keys |
| set_initial_leverage (deprecated) | `setInitialLeverage` | `position set-initial-leverage` | dry |
| funding_payment_history | `getFundingPaymentHistory` | `position funding-payments` | no-keys |
| sub_account_summary (`account_summary`) | `getSubAccountSummary` | `account summary`, `subaccount summary` | no-keys |
| spot_account_summary | `getSpotAccountSummary` | `account spot`, `subaccount spot` | no-keys |
| aggregated_account_summary | `getAggregatedAccountSummary` | `account aggregated`, `subaccount aggregated` | no-keys |
| funding_account_summary (`result` + fee `tier`) | `getFundingAccountSummary` | `account funding`, `account fees` | no-keys |
| get_sub_accounts | `getSubAccounts` | `subaccount list` | no-keys |
| get_collateral_preference | `getCollateralPreference` | `account collateral` | no-keys |
| interest_payment_history (`currency` list) | `getInterestPaymentHistory` | `account interest-payments` | mock |
| set_derisk_mm_ratio (SetDeriskToMaintenanceMarginRatio) | `setDeriskMmRatio` | `account derisk-ratio` | vector, dry |
| get_authorized_builders | `getAuthorizedBuilders` | `account builders` | no-keys |
| builder_fill_history | `getBuilderFillHistory` | `account builder-fills` | no-keys |
| edge `POST /auth/builder/authorize` — authorize only (AuthorizeBuilder, `{}`) | `authorizeBuilder`, `prepareAuthorizeBuilder` | `account authorize-builder` | manual, mock, dry; probe inconclusive |
| edge `POST /auth/builder/authorize` — with API key (AddAccountSignerWithBuilder, `{api_key}`) | `authorizeBuilder({apiKeySigner, apiKeyPermissions, apiKeyLabel})` | `account authorize-builder --api-key-signer --permissions --label` | manual, mock, dry |
| — session info / local logout | `getSessionInfo`, `logout` | `account session`, `account logout` | mock |

## Wallet: transfers, withdrawals, deposits, bridge (trading gateway + edge, session)

| Operation | Client | CLI | Verified |
|---|---|---|---|
| transfer (Transfer / TransferV2 / TransferV3 by wallet types and currency id) | `transfer`, `prepareTransfer`, `transferRaw` | `wallet transfer`, `subaccount transfer` | vector (all three), mock, dry |
| transfer_history (`currency` list, `transfer_types`) | `getTransferHistory` | `wallet transfers` | mock |
| deposit_history (`currency` list) | `getDepositHistory` | `wallet deposits` | mock |
| withdrawal (Withdrawal / WithdrawalV2) | `withdraw`, `prepareWithdrawal`, `withdrawRaw` | `wallet withdraw` | vector (both), dry |
| withdrawal_history (`currency` list) | `getWithdrawalHistory` | `wallet withdrawals` | mock |
| get_withdrawal_fee (`withdrawal_fee`, token_currency id) | `getWithdrawalFee` | `wallet withdrawal-fee` | no-keys |
| edge `GET /api/v1/deposit/addresses` | `getDepositAddresses` | `wallet deposit-addresses` | mock |
| edge `POST /api/v1/deposit/generate-address {chain}` | `generateDepositAddress` | `wallet deposit-address-create <chain>` | mock, dry |
| edge `GET /api/v1/bridge/withdrawal-info` | `getBridgeWithdrawalInfo` | `wallet bridge-info` | mock |
| edge `POST /api/v1/bridge/withdrawal-quote` (nothing moves) | `getBridgeWithdrawalQuote` | `wallet bridge-quote` | dry (sweep, canned) |
| edge `POST /api/v1/bridge/withdraw {quote_id, signature}` (Transfer main → partner `funding_address`, `pay_amount`; `chain_id` as a number) | `prepareBridgeTransfer`, `bridgeWithdraw`, `bridgeWithdrawBody` | `wallet bridge-withdraw [--max-fee]` | mock (signature recovered), dry |
| edge `GET /api/v1/bridge/withdrawal-status?quote_id=` | `getBridgeWithdrawalStatus` | `wallet bridge-status <quoteId>` | mock |

## Strategies / vaults (trading gateway, session)

| RPC | Client | CLI | Verified |
|---|---|---|---|
| vault_investor_summary | `getVaultInvestorSummary` | `vault summary [--vault-id]` | no-keys |
| vault_conversion_rate | `getVaultConversionRate` | `vault conversion-rate` (also fills `--rate` for converting invest/redeem) | no-keys |
| vault_invest v2 (VaultInvestV3, accountID = session main account) | `vaultInvest`, `prepareVaultInvest`, `buildVaultInvestRequest` | `vault invest` | vector, mock, dry |
| vault_redeem v2 (VaultRedeemV3) | `vaultRedeem`, `prepareVaultRedeem`, `buildVaultRedeemRequest` | `vault redeem` | vector, mock, dry |
| vault_redeem_cancel | `vaultRedeemCancel` | `vault redeem-cancel` | mock, dry |
| vault_manager_investment_history (`vault_manager_investor_history`) | `getVaultManagerInvestorHistory` | `vault investor-history` | no-keys |
| vault_redemption_queue (`vault_view_redemption_queue`) | `getVaultRedemptionQueue` | `vault redemption-queue` | no-keys |
| vault_burn_tokens (VaultBurnLpToken; currency not signed) | `vaultBurnTokens`, `buildVaultBurnRequest` | `vault burn` | vector, mock, dry |

## WebSocket (`wss://{market-data,trades}.grvt.io/ws/full`, JSON-RPC 2.0)

| Stream / method | CLI / client | Verified |
|---|---|---|
| `subscribe` / `unsubscribe` with `use_global_sequence_number: true` (docs recommendation); result incl. `latest_sequence_number` | `GrvtWsClient.subscribe/unsubscribe`, `subscribeParams`; `--no-global-seq` | live (v1.book.d snapshot seq 0 → chained update) |
| v1.mini.s / v1.mini.d | `stream mini [--delta --rate]` | live |
| v1.ticker.s / v1.ticker.d | `stream ticker [--delta --rate]` | live (CLI) |
| v1.book.s / v1.book.d (delta: no depth) | `stream orderbook [--delta --rate --depth]` | live |
| v1.trade / v1.candle | `stream trades`, `stream candles -i --type` | live (CLI) |
| v1.order, v1.state, v1.fill, v1.position, v1.quote, v1.algo.order (`<sub>[-<instrument>]`) | `stream orders / order-state / fills / positions / quotes / algo` | no-keys |
| v1.cancel (`<sub>`) | `stream cancels` | no-keys |
| v1.deposit, v1.withdrawal (`<main>`), v1.transfer (`<main>[-<sub>]`) | `stream deposits / withdrawals / transfers` | no-keys |
| any stream | `stream subscribe <stream> <selectors...> [--private]` | live (public) |
| any RPC over WS (`method: "v1/<route>"`, e.g. `v1/create_order`) | `GrvtWsClient.call()` (library) | no-keys |

## Raw

`raw <POST|GET> <path> [--params] [--private] [--gateway md|td|edge]`: bare route, `/full|lite/v{n}/<route>`,
edge `/auth/…` and `/api/v1/…` (GET reads, e.g. referrals), `GET /time`. Read/write classification
(`isReadRoute`): market data, trading routes with `access: read` in `contract.json`, edge GETs and the two edge POSTs
that only query (`bridge/withdrawal-quote`, `referral/daily_data`) are reads; everything else goes through
`confirmWrite`. Verified: unit (classification), live (`raw GET /time`, `raw POST mini`), sweep.

## Not in the official docs

- **`raw` takes plain routes only** (letters, digits, `_`, `-`, `/`, an optional plain query): a path with a fragment,
  a backslash, `;`, an escape or dot segments is refused, and `isReadRoute` never calls such a path a read. A gateway
  route is one name after the version (`/full/v1/<route>`). What is classified as a read is exactly what is sent.
- **`metadata.broker`** is left out unless the account names a tag: the `broker` setting (env `GRVT_BROKER`) or
  `--broker` on one order. `none`, `off`, `false`, `0` and `-` (any case) count as no tag, whoever passed them:
  `namedCode` in `core/codes.ts` is applied where an order and a chase order get the field. An account may still hold
  such a word from when a tag was attached by default (up to 0.1.16) and it switched that off. The `builder` setting
  reads the same words as no builder, and a chase order refuses a builder that is no address, as an order does. The docs and `contract.json` define `BrokerTag`
  as an enum: `UNSPECIFIED`(0), `COIN_ROUTES`(1), `ALERTATRON`(2), `ORIGAMI`(3). Live probe 2026-12-05 on public
  endpoints: the gateway decodes unknown enum names to the zero value (`funding` `agg_type:"BOGUS"` → default
  aggregation; `instruments` `kind:["NOT_A_KIND"]` → `[]`; `kline` `type:"NOT_A_TYPE"` → 1003 because 0 is invalid
  there). Whether the order routes decode an undocumented `metadata.broker` the same way is not verifiable without
  keys.
- **Order signature lifetime 28 days** (2oolkit default). The docs
  allow up to 30 days (TP/SL up to 180) and say the SDKs use 24 h; GTT orders are cancelled when their signature
  expires, so resting orders need the longer lifetime. Other signatures use 24 h (SDK default). An order that
  cannot rest — market, IOC, FOK — is signed for 10 minutes (`IMMEDIATE_ORDER_TTL_MS`): it needs its signature only
  while it is being sent, and a copy of the request should not stay valid for weeks.
- **`INSTRUMENT_HASH_FALLBACK`** table used only when `instrument_hash` comes back empty (production observation:
  `instrument_hash` can come back missing or null). The contract says to use the API hash
  and compute locally only when the instrument list is unavailable; the live test asserts the table still matches.
- **Login sends `Cookie: rm=true;`** (remember-me; design choice). Undocumented but harmless: it is not
  the `gravity` cookie the docs warn about ("a login that carries it replaces that session").
- **Leverage via `set_position_config` keeping the other value**: when only `--leverage` (or only `--mode`) is given,
  the CLI reads `get_all_initial_leverage` after `--yes` to keep the current margin type (or leverage). Production
  observation: `set_initial_leverage` is deprecated (code 2106); the docs mark it deprecated too.
- **`trade` always sends `limit`** (default 500): live probe 2026-12-05 — without `limit` the gateway returns
  `{"result":[]}`, although the field description says "Defaults to 500".
- **Wallet-login error body** is JSON `{"status":401,"message":"wallet address not registered"}` (probe 2026-12-05),
  not the plain text `contract.json` describes; both are handled.

## Exchange-specific semantics

- **Bridge withdrawal: what the signed transfer pays and to whom comes from the exchange's answers** (the quote's
  `pay_amount`, withdrawal-info's `funding_address`). The CLI refuses a quote that asks for more than the requested
  amount plus its fee, or whose fee exceeds the amount; `--max-fee` bounds the fee, `--funding-address` pins the
  bridge partner account, and the dry run shows the transfer that would be signed.
- **Accounts.** Main (funding) account = `0x` address (`main_account_id`, login `funding_account_address`); trading
  accounts are numeric sub accounts (`sub_account_id`, uint64 as a string). Sub `"0"` in transfers = the funding account.
  `X-Grvt-Account-Id` is the main account's off-chain id (without `ACC:`).
- **Two keys.** API key → session; signing key (the API key's wallet) → EIP-712 signatures. Setting `login=wallet`
  logs in with a WalletLogin signature instead (wallet must be registered; the SDKs don't support it).
- **Symbols** `BASE_QUOTE_Perp` (perpetual), `BASE_QUOTE_SpotSwap` (spot swap), `BASE_QUOTE_SFP` (stable funding
  perp, kind `STABLE_PERP`); `get_all_instruments` returns perpetuals only unless `kinds` is given.
- **Units.** Sizes in the base asset (≤ `base_decimals`); prices and trigger prices ≤ 9 decimals; transfer/withdrawal
  amounts ≤ the currency's `balance_decimals`; position margin ≤ `quote_decimals`; vault shares ≤ 6 decimals; exchange
  rates ≤ 9; builder fee / fee caps are percentages with ≤ 4 decimals (`"0.001"` = 0.001%). Over-precise values are
  refused before signing (the server would silently truncate — `order_over_precision` vector).
- **Pre-send checks** (docs: "Orders checked before sending"): size ≥ `min_size` and a multiple of it (skipped for
  reduce-only), price a multiple of `tick_size` (skipped for market), price × size ≥ `min_notional` (skipped for market,
  reduce-only, close-position). Messages and nearest values match the official vectors; nothing is rounded.
- **Market orders** carry no `limit_price` (2020). Stable funding perps: a market order must carry its slippage bound in
  `limit_price` (7711 / `STABLE_PERP_REQUIRES_PRICE_BOUND`); limit orders only GTT/IOC (7709); post-only is for
  qualified makers (7724); TP/SL trigger by INDEX or MID (2111); the sub account must be in multi-asset mode (2147).
- **Create reply** has `order_id` zero; follow orders by `metadata.client_order_id` (`get_order`, `v1.order`). Client
  order ids: non-zero uint64, unique among open orders; generated in the API range [2^63, 2^64) with the SDK layout.
- **bulk_orders**: ≤ 100 per list, one instrument, distinct client ids; create = ordinary orders *or* one TP/SL shape
  (TP, SL, OCO same size+side, OTO/OTOCO same size and TP/SL opposite to the parent); cancels by order ids **or** client
  ids, not both; naming one order of a group cancels the group.
- **TP/SL** `close_position: true` is a *position-linked* TP/SL: error 2117 "must be created from web or mobile
  clients", 2114 must be reduce-only — hence `--close-position` is opt-in.
- **cancel_order TTL**: rounded down to 100 ms, > 5000 → 2301 (bulk cancel: unchecked). **cancel_on_disconnect**:
  milliseconds as a string, rounded down to seconds, < 1000 stops, ≥ 301000 → 6000; one timer per sub account.
- **Timestamps** are unix **nanoseconds** as strings (CLI `--start/--end` take ms/ISO and convert). Signature
  expirations ≤ 30 days (TP/SL 180), on the exchange clock; `chain_id` `"0"` = the environment's chain.
- **Rates** in tickers/funding are **percent** (`"0.01"` = 0.01%); SFP funding is `*_apr_pct` per year, charged daily.
- **Pagination**: newest first, `limit` default 500 / max 1000, follow `next` (CLI prints it on stderr; `--json` keeps
  `{result, next}`).
- **Array filters** (`kind`, `base`, `quote`, history `currency`, position-history `status`/`margin_type`, algo `type`,
  `transfer_types`) must be JSON lists: a scalar is rejected with 1003 (live probe 2026-12-05).
- **Streams**: snapshot `.s`, delta `.d` (first frame full, then changes; a size of 0 removes a book level), event
  streams; sequence numbers are uint64 strings — compare as BigInt. SFP ticker stream rate ≥ 5000 ms; testnet rejects
  a depth on `v1.book.d`.
- **Rate limits** follow the main account's fee `tier`; market data is per IP; read them from `X-RateLimit-*`
  (`client.lastRateLimit`); 1006 = HTTP 429.
- **Edge** errors use string codes (`err_withdrawal_quote_expired`, …) → `ExchangeError.code`. Bridge withdrawals: USDT
  only, destination must be in the withdrawal address book, a quote executes once (resending the same signature is safe).

## Excluded

- **Referral reads** (edge `GET /api/v1/referral/epochs|points|data|indirect_data`, `POST /api/v1/referral/daily_data`)
  — *out of scope (reachable via raw)*: affiliate program; `raw GET /api/v1/referral/epochs` (session attached).
- **WS `unsubscribe_all` / `list`** — *out of scope (reachable via `GrvtWsClient.call`)*: contract notes "not
  thread-safe, unused in production".
- **Lite encoding / legacy `/ws` protocol** — *out of scope (reachable via raw `/lite/v1/…`)*: same API, short field names.
- **L1 deposits** (sending tokens on Ethereum/other chains to the deposit address) — *not in the API*: wallet
  transactions; deposits are tracked via `wallet deposits`, `transfer_history` (`NON_NATIVE_BRIDGE_DEPOSIT`), `stream deposits`.
- **Account administration** (sub-account creation, API-key/signer management except the builder API key, address
  books, multisig thresholds, strategy creation/settings, algo-trading opt-in) — *not in the API*: GRVT web app only.
- **`AddSessionKey`** signed type — *not in the API*: contract says no call signs it yet.
- **Authenticated behaviour** of every session/signed endpoint beyond the probes below — *not verifiable* without a
  funded account (no real credentials are used).

## Verification

- **Unit (offline)**: 103 tests — `signing.test.ts` 44 (all 19 official signing cases incl. vault + wallet login and the
  bulk two-element case, over-precision rejection, 15 official `order_checks` cases, manual AuthorizeBuilder /
  AddAccountSignerWithBuilder digests), `builders.test.ts` 29, `client.test.ts` 16, `client-extra.test.ts` 14
  (contract field types incl. list filters, trade limit, rate limits, edge errors, wallet login, key sub account,
  pre-send checks, bulk shapes, vault signing, deposit/bridge/builder edge calls, CLI previews).
- **Live (`LIVE=1`, public only)**: 13 tests — instrument metadata/hash table, currencies, ticker/mini/book/trades,
  pagination, spot + SFP instruments, SFP schedule, supported assets, collateral info, margin rules, server time,
  rate-limit headers, list-vs-scalar filter (1003), pre-send checks on live limits, WS `v1.mini.s`, WS `v1.book.d`
  with global sequence numbers. CLI smoke: `market trades/ticker/time`, `raw GET /time`, `raw POST mini`,
  `stream orderbook --delta --count 2`, `order create` pre-send rejection (2064).
- **Dry-run sweep** (`SWEEP_ONLY=grvt LIVE=1`): 30/30 write commands reached their preview, 0 violations, 0 skips; offline run
  passes. The fixture supplies realistic order args, a canned edge `withdrawal-info` and `withdrawal-quote` (listed in
  `readPost`: "Get a quote. Nothing moves yet."). Only public market-data reads and the faked login happen before
  previews (plus those two canned edge reads for `wallet bridge-withdraw`).
- **Signature probes** (testnet `edge.testnet.grvt.io/auth/wallet/login`, keys generated on the spot, never funded or
  registered; 4 requests on 2026-12-05):
  1. WalletLogin signed with ethers from a fresh key → `401 {"message":"wallet address not registered"}`.
  2. Same key, nonce changed after signing (invalid signature) → `401 {"message":"invalid signature"}` — the edge
     verifies the signature before the registration lookup, so (1) proves acceptance.
  3. `GrvtClient({apiSecret}, {loginMethod:'wallet', env:'testnet'}).login()` (module signer + server-time expiration)
     from another fresh key → `401 wallet address not registered` ⇒ the module's EIP-712 domain/encoding is accepted.
  4. `authorizeBuilder` (AuthorizeBuilder) with a fresh key as main account → `400 invalid main account ID` (checked
     before the signature; inconclusive — no further builder probes).
  Gateway signed RPCs need a session first (error 1000), so no other probe can reach signature verification.
