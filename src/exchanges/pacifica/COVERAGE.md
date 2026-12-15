# Pacifica coverage

Spec: <https://docs.pacifica.fi/api-documentation/api> — every page under the API section of `llms.txt` (159 pages,
index re-fetched unchanged 2026-12-05, changelog up to 2026-11-05), the
[Builder Program](https://docs.pacifica.fi/programs/builder-program) page, the official Python SDK
(`pacifica-fi/python-sdk`) and the official MCP server (`@pacifica-fi/mcp-server` 0.2.1). Endpoints that only the
SDK or the MCP server document are marked **SDK** / **MCP**.

**Inventory.** The docs describe 111 REST operations: 99 endpoint pages, plus 8 on the Builder Program page, 3 API
config key endpoints and `POST /agent/bind`. On top of that come 17 WebSocket channels, 6 WebSocket trading
operations, 7 SDK-only agent-wallet endpoints, 8 MCP-only GETs and 2 on-chain instructions (deposit, testnet faucet).
96 of the 111 are implemented; the other 15 are excluded (see below). All
WebSocket channels and operations, SDK and MCP extras are implemented. The CLI has 129 commands, 57 of them write
commands.

Verified column:

- **L**: called live against mainnet (public GET or public WS) by `LIVE=1` tests or a CLI smoke run. Account-scoped
  GETs are unauthenticated, so they ran against a public vault address.
- **U**: unit test of the exact path, operation type and payload. One signer covers every signed operation. It is
  checked against the docs' message examples, a captured signature vector and node:crypto Ed25519.
- **D**: dry-run sweep / CLI dry run. The payload is printed and nothing is sent.
- **P**: testnet signature probe with a freshly generated key (see `## Verification`).
- **K**: needs a funded account. Not sent.

Files: `requests.ts` (pure builders), `client.ts` (REST), `ws.ts` (WebSocket), `solana.ts` (on-chain deposit),
`signing.ts`, `commands/*` (CLI).

## Market data (public)

| Endpoint | Client | CLI | Verified |
|---|---|---|---|
| GET /info | `getMarketInfo` | `market info [symbol]` | L |
| GET /info/prices | `getPrices` | `market prices [symbol]` | L |
| GET /kline | `getCandles`, `getCandlesPaginated` | `market candles <symbol>` | L |
| GET /kline/mark | `getMarkPriceCandles` | `market mark-candles <symbol>` | L |
| GET /book (`agg_level` 1,2,5,10,100,1000) | `getOrderbook` | `market book <symbol> --agg-level` | L |
| GET /trades | `getRecentTrades` | `market trades [symbol]` | L |
| GET /funding_rate/history | `getFundingRateHistory` | `market funding <symbol>` | L |
| GET /info/fees | `getFeeLevels` | `market fees` | L |
| GET /loan_pool | `getLoanPool` | `market loan-pool` | L |
| GET /spot_assets | `getSpotAssets` | `market spot-assets` | L |
| GET /spot_assets/bridge/info · /bridge/parameters/{symbol} | `getBridgeInfo`, `getBridgeParameters` | `market bridge [symbol]` | L |
| GET /kline/sparklines (**MCP**) | `getSparklines` | `market sparklines` | L |
| GET /funding_rate/aggregated (**MCP**) | `getAggregatedFundingRates` | `market funding-aggregated` | L |

## Account

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| GET /account (`full`) | `getAccountInfo` | `account info [--full]` | L |
| GET /account/settings | `getAccountSettings` | `account settings` | L |
| POST /account/settings (`update_account_settings`, `privacy_mode`) | `updateAccountSettings` | `account privacy <mode>` | U D |
| POST /account/settings/spot (`update_account_spot_settings`) | `updateSpotSettings` | `account spot-collateral <symbol> <bool>` | U D |
| POST /account/settings/auto_lend_disabled (`set_auto_lend_disabled`, `disabled` true/false/null) | `setAutoLendDisabled` | `account auto-lend enabled\|disabled\|default` | U D |
| GET /trades/history (`account` optional with `builder_code`) | `getTradeHistory` | `account trades [--builder-code]` | L |
| GET /funding/history | `getFundingHistory` | `account funding` | L |
| GET /portfolio | `getPortfolio` | `account equity --range` | L |
| GET /account/balance/history | `getBalanceHistory` | `account balance-history` | L |
| GET /account/loan | `getAccountLoan` | `account loan` | L |
| GET /account/payout/history (**MCP**) | `getPayoutHistory` | `account payouts` | L |
| GET /account/activity/daily (**MCP**, can answer 403 on mainnet) | `getDailyActivity` | `account activity` | K |
| GET /account/builder_codes/approvals | `getBuilderCodeApprovals` | `account builder-approvals` | L |
| POST /account/builder_codes/approve (`approve_builder_code`) | `approveBuilderCode` | `account builder-approve` | U D |
| POST /account/builder_codes/revoke (`revoke_builder_code`) | `revokeBuilderCode` | `account builder-revoke` | U D |
| POST /referral/user/code/claim (`claim_referral_code`) | `claimReferralCode` | `account referral-claim <code>` | U D |
| (local) | `account`, `agentWallet` getters | `account whoami` | U |

## Builder program (code owner)

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| GET /builder/overview?account= | `getBuilderOverview` | `builder overview` | L |
| GET /builder/trades?builder_code= (`limit`/`cursor` work, live probe) | `getBuilderTrades` | `builder trades [--code]` | L |
| GET /leaderboard/builder_code?builder_code= | `getBuilderCodeLeaderboard` | `builder leaderboard [--code]` | L |
| POST /builder/update_fee_rate (`update_builder_code_fee_rate`) | `updateBuilderFeeRate` | `builder fee-rate --code --rate` | U D |

## Orders

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| POST /orders/create (`create_order`): TIF GTC/IOC/ALO/TOB, `order_expiry`, TP/SL, `builder_code` + `fee_rate` | `createLimitOrder` | `order create -t limit` | U D |
| POST /orders/create_market (`create_market_order`) | `createMarketOrder` | `order create -t market` | U D P |
| POST /orders/stop/create (`create_stop_order`) | `createStopOrder` | `order stop` | U D |
| POST /positions/tpsl (`set_position_tpsl`) | `setPositionTpsl` | `position tpsl` (side taken from the position) | U D |
| POST /orders/cancel (`cancel_order`) | `cancelOrder` | `order cancel` | U D |
| POST /orders/cancel_all (`cancel_all_orders`; also cancels TWAP orders) | `cancelAllOrders` | `order cancel-all` | U D |
| POST /orders/stop/cancel (`cancel_stop_order`) | `cancelStopOrder` | `order cancel-stop` | U D |
| POST /orders/edit (`edit_order`): `order_expiry` null removes the expiry | `editOrder` | `order edit` | U D |
| POST /orders/batch (each action signed: Create, CreateMarket, Cancel, Edit, SetPositionTpsl, CancelStopOrder; max 10) | `batchOrders`, `signBatch` | `order batch --actions` | U D P |
| GET /orders | `getOpenOrders` | `order open` | L |
| GET /orders/history | `getOrderHistory` | `order history` | L |
| GET /orders/history_by_id | `getOrderHistoryById` | `order get <id>` | L |
| GET /orders/history/records | `getOrderHistoryRecords` | `order records` | L |
| (composite) reduce-only market close | `createMarketOrder` | `position close` | U D |

## TWAP, order strategies, Print

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| POST /orders/twap/create (`create_twap_order`; slippage ≤ 2 decimals, duration ≥ 30 s) | `createTwapOrder` | `twap create` | U D |
| POST /orders/twap/cancel (`cancel_twap_order`) | `cancelTwapOrder` | `twap cancel` | U D |
| GET /orders/twap · /orders/twap/history · /history_by_id | `getOpenTwapOrders`, `getTwapOrderHistory`, `getTwapOrderHistoryById` | `twap open/history/get` | L |
| GET /twaps · /twaps/history | `getTwapRecords`, `getTwapRecordHistory` | `twap records/record-history` | L |
| POST /order_strategies/create (`create_order_strategy`): oco, conditional, trailing_stop, auto_chase, swarm, trigger_swarm, twap | `createOrderStrategy` | `strategy create -t --params` | U (docs vector) D |
| POST /order_strategies/edit (`edit_order_strategy`) | `editOrderStrategy` | `strategy edit` | U D |
| POST /order_strategies/cancel (`cancel_order_strategy`) | `cancelOrderStrategy` | `strategy cancel` | U D |
| GET /order_strategies · /history · /{id} · /{id}/timeline | `getOpenOrderStrategies`, `getOrderStrategyHistory`, `getOrderStrategy`, `getOrderStrategyTimeline` | `strategy open/history/get/timeline` | L |
| POST /game/deposit (`deposit_to_game`): `game`, `deposit_amount`, `direction` 0/1, `strike_price`, `leverage`, `total_segments`, `idempotency_key`, builder fields | `createPrintOrder` | `print create` | U (docs example) D |

## Positions

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| GET /positions | `getPositions` | `position list` | L |
| GET /position_liquidation_prices (**MCP**, query key `address`) | `getPositionLiquidationPrices` | `position liquidation-prices` | L |
| POST /account/leverage (`update_leverage`) | `updateLeverage` | `position leverage` | U D P |
| POST /account/margin (`update_margin_mode`, `is_isolated`) | `updateMarginMode` | `position margin-mode --mode isolated\|cross` | U D |
| POST /positions/add_isolated_margin (`add_isolated_margin`) | `addIsolatedMargin` | `position add-margin` | U D |

Margin can only be added. The API has no endpoint to remove margin.

## Wallet

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| On-chain `deposit` instruction, program PCFA5iYg… (mainnet) / peRPsYCc… (testnet) | `depositUsdc`, `depositInstructions` | `wallet deposit --amount [--priority-fee]` | U: byte-identical to @solana/web3.js, account list = SDK `deposit.py`. D. Never broadcast. |
| On-chain `mint_test_usdc` (testnet faucet, **MCP**) | `mintTestUsdc` | `wallet faucet` | U (web3.js vector) D |
| POST /account/withdraw (`withdraw`, `idempotency_key`, unsigned `two_factor`) | `withdraw` | `wallet withdraw [--totp]` | U D |
| POST /account/spot_asset/withdraw (`withdraw_spot_asset`) | `withdrawSpotAsset` | `wallet withdraw --symbol` | U D |
| GET /account/deposit/history · /withdraw/history · /withdraw/pending (**MCP**) | `getDepositHistory`, `getWithdrawalHistory`, `getPendingWithdrawals` | `wallet deposits/withdrawals/pending` | L |
| GET /account/spot_asset/deposit/history · /withdraw/history · /withdraw/pending, /account/spot_balance/history | `getSpotDepositHistory`, `getSpotWithdrawalHistory`, `getPendingSpotWithdrawals`, `getSpotBalanceHistory` | `wallet spot-deposits/spot-withdrawals/pending/spot-history` | L |

## Subaccounts, agent wallets, API config keys

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| POST /account/subaccount/create (`subaccount_initiate` by the sub key + `subaccount_confirm` by the main key, one timestamp) | `createSubaccount`, `buildCreateSubaccountBody` | `subaccount create --generate / --sub-private-key` | U (both signatures) D P |
| POST /account/subaccount/list (`list_subaccounts`, op type from the SDK) | `listSubaccounts` | `subaccount list` | U P |
| POST /account/subaccount/transfer (`transfer_funds`) | `transferFunds` | `subaccount transfer`, `wallet transfer` | U D |
| POST /account/subaccount/spot_asset/transfer (`transfer_spot_asset`) | `transferSpotAsset` | `subaccount spot-transfer`, `wallet spot-transfer` | U D |
| POST /agent/bind (`bind_agent_wallet`, account key) | `bindAgentWallet` | `agent bind --generate / --agent-wallet` | U D |
| POST /agent/list · /revoke · /revoke_all (**SDK**) | `listAgentWallets`, `revokeAgentWallet`, `revokeAllAgentWallets` | `agent list/revoke/revoke-all` | U D |
| POST /agent/ip_whitelist/list · add · remove · toggle (**SDK**) | `listAgentIpWhitelist`, `addAgentWhitelistedIp`, `removeAgentWhitelistedIp`, `setAgentIpWhitelistEnabled` | `agent ip-list/ip-add/ip-remove/ip-whitelist` | U D |
| POST /account/api_keys/create · revoke · list | `createApiKey`, `revokeApiKey`, `listApiKeys` | `apikey create/revoke/list` | U D |
| Agent signing (`agent_wallet` in the body, agent key signs, `account` stays the owner) | `PacificaCredentials.agentPrivateKey` | `agentPrivateKey` setting | U P |
| `PF-API-KEY` header (REST + WS) | `apiKey` credential | `apiKey` setting | U |

## Vaults (`/lake/*`)

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| GET /lake/list | `listVaults` | `vault list [--mine]` | L |
| POST /lake/deposit (`deposit_to_lake`) · /withdraw (`withdraw_from_lake`) | `depositToVault`, `withdrawFromVault` | `vault deposit/withdraw` | U D |
| POST /lake/create (`create_lake`) | `createVault` | `vault create` | U D |
| POST /lake/claim_manager (`claim_lake_manager`) · /claim_referral_code (`claim_lake_referral`) | `claimVaultManager`, `claimVaultReferralCode` | `vault claim-manager/claim-referral` | U D |
| POST /lake/update_deposit_cap (`update_lake_deposit_cap`, null removes) | `updateVaultDepositCap` | `vault deposit-cap` | U D |
| POST /lake/add_/remove_whitelist · blacklist · max_leverage | `add/removeVaultWhitelist`, `add/removeVaultBlacklist`, `add/removeVaultMaxLeverage` | `vault whitelist/blacklist/max-leverage <add\|remove>` | U D |

## Two-factor (TOTP)

| Endpoint (op type) | Client | CLI | Verified |
|---|---|---|---|
| POST /account/2fa/status (`two_factor_status`, agent may sign) | `getTwoFactorStatus` | `twofa status` | U (docs vector) |
| POST /account/2fa/totp/begin · finish (`code` unsigned) | `beginTotpEnrollment`, `finishTotpEnrollment` | `twofa totp-begin/totp-finish` | U (docs vectors) D |
| POST /account/2fa/disable · factors/remove · factors/rename · recovery-keys/regenerate (`proof` unsigned) | `disableTwoFactor`, `removeTwoFactorFactor`, `renameTwoFactorFactor`, `regenerateRecoveryKeys` | `twofa disable/remove-factor/rename-factor/regenerate-recovery-keys` | U (docs vectors) D P (rename) |

## WebSocket

| Channel / operation | Client | CLI | Verified |
|---|---|---|---|
| prices, book (agg 1-1000), bbo, trades, candle, mark_price_candle | `PacificaWsClient.subscribe(pacificaChannels.*)` | `stream prices/book/bbo/trades/candle/mark-candle` | L |
| account_info (`full`), account_positions, account_order_updates, account_trades, account_margin, account_leverage, account_order_strategy_updates, account_twap_orders, account_twap_order_updates, account_transfers | `pacificaChannels.account*` | `stream account-*` | L (account_positions), others U |
| account_liquidations (needs the account's PF-API-KEY) | `pacificaChannels.accountLiquidations` | `stream account-liquidations` | K |
| ping/pong heartbeat (30 s), reconnect + resubscribe, `?compress=deflate` (one raw-DEFLATE window per connection) | `PacificaWsClient`, `DeflateFrameDecoder` | `--compress` | L U |
| Trading: create_order, create_market_order, edit_order, cancel_order, cancel_all_orders, batch_orders (`{id: uuid4, params: {type: body}}`) | `PacificaWsClient.execute`, `createLimitOrder`, `createMarketOrder`, `editOrder`, `cancelOrder`, `cancelAllOrders`, `batchOrders` | `--ws` on `order create/edit/cancel/cancel-all/batch` | U (local WS server) P (create_order) |
| Any subscription | `subscribe(params)` | `stream subscribe --params` | L |

## Raw

`raw <GET|POST> <path> [--params] [--private] [--type] [--unsigned] [--main-key]` reaches any endpoint below
`/api/v1`. GET is sent. Every POST is a dry run unless `--yes`. A signed POST (`--private`) takes its operation
type from `OPERATION_TYPES`, which lists every documented type including the excluded ones, or from `--type`.
Verified: U D, plus live GETs.

## Not in the official docs

| Behaviour | Source | Why kept |
|---|---|---|
| The setting `solanaRpcUrl` is kept and shown like a key (`secret: true`), and `subaccount create --sub-private-key -` reads the key from standard input. | The address of an RPC provider usually carries its API key; a key on a command line is in the shell history and the process list. | A provider key or a wallet key should not be readable in `config list`, a preview or `ps`. |
| No builder code is attached unless the account names one: the `builderCode` setting, `--builder-code` on one order, or the library's `builderCode` option. With one, it goes on every eligible creation (limit, market, stop, position TP/SL, TWAP, Print, and Create/CreateMarket/SetPositionTpsl batch actions), over REST and WS. Spot symbols are skipped, and `--no-builder-code` leaves it off one order. `none`, `off`, `false`, `0` and `-` (any case) are no code on any order payload, whoever passed them: the setting, `--builder-code`, the client option, a per-call `builderCode` (`namedCode` in `core/codes.ts`, applied where the payload gets the field; a batch action written as native `data`, like `raw`, is sent as written). As `--code` of `account builder-approve` / `builder-revoke` such a word is an error, not the account's own code. Reads by code (`builder trades`, `builder leaderboard`, `account trades --builder-code`) and the owner's `builder fee-rate` take the code as typed. | Design choice. The words are kept for accounts that wrote one to switch a code off while one was attached by default (up to 0.1.16): such a value must never go out as a code | What an order carries is the account's decision; 2oolkit has no code of its own here |
| An account that approved the builder code `2oolkit` while it was attached by default (up to 0.1.16) still holds that approval. This CLI and the library no longer put the code on an order; `account builder-approvals` lists the approval and `account builder-revoke --code 2oolkit` takes it away. | An approval is the account's own record at the exchange; removing the default does not touch it | A person can see and remove what an earlier version asked them to approve |
| An account that uses a code runs `account builder-approve` once, with the highest rate it accepts: `--max-fee-rate`, or the `builderMaxFeeRate` setting for the account's own code (the stored ceiling is never applied to another code, and the preview says when the rate came from it). No rate is built in: without one the command stops before its preview and prints the command to run. A fee rate, as an option or a setting, is a plain decimal from 0 up to, not including, 1 (`isFeeRate`); anything else is refused, and the approval preview states the ceiling in percent as well. A rate setting is checked at the moment it is used (the order that would carry it, the approval it would be the ceiling of), so one that cannot be read never stands in the way of another command, a cancel least of all. Until the approval the exchange rejects every order that carries the code (`Account … has not approved builder code <code>`, HTTP 400, testnet probe P3, 2026-12-05). The CLI turns that rejection of an order into an ActionableError with the `builder-approve` hint (a rejected approval or revocation is reported as the exchange said it). When a rejection doesn't name the builder code, the CLI makes one public `GET /account/builder_codes/approvals` and reports a missing approval or a fee rate above `max_fee_rate`. The library exposes `isPacificaBuilderCodeError`. | Testnet probe P3, 2026-12-05 (the rejection text of a missing approval). Approval row shape (`max_fee_rate` as a decimal string) checked live. | A missing approval would otherwise read as an unexplained 400; an approval is never made on a guessed rate |
| A code is sent without a rate unless `builderFeeRate` / `--fee-rate` sets one, so it keeps its own default. Rates are fractions: the docs give `"0.0002"` = 0.02%. | Unit from the Builder Program page (read 2026-12-06) | A per-order rate may be above or below the code's default, up to the approved `max_fee_rate` |
| Default market slippage 0.5 % | 2oolkit default | Required field; used when `--slippage` is not given. |
| Candle `limit` clamped to 4000. `getCandlesPaginated` walks windows of 3999 bars. The CLI aligns the default start to a candle boundary. | Design choice. Live probe: a range of ≥ `limit` intervals → HTTP 400, and only candles opening at or after `start_time` are returned | Avoids raw 400s |
| `GET /builder/trades` accepts `limit` and `cursor` and returns `next_cursor`/`has_more` | live probe 2026-12-05 | Docs list only `builder_code` |
| Signed text is raw UTF-8 (`JSON.stringify`). The Python SDK's `json.dumps` escapes non-ASCII to `\uXXXX`, and testnet rejected that form while it accepted raw UTF-8. | testnet probes P5/P6, 2026-12-05 | Labels and nicknames with non-ASCII characters sign correctly |
| `error_id: "unspecified"` is ignored. `ExchangeError.code` then falls back to the numeric `code`. | live/testnet responses 2026-12-05 | `unspecified` tells a caller nothing |
| SDK/MCP-only endpoints (agent list/revoke/IP whitelist, deposit/withdraw/payout history, sparklines, aggregated funding, liquidation prices, daily activity, on-chain deposit/faucet) | Python SDK `rest/api_agent_keys_detailed.py`, `rest/deposit.py`; MCP `dist/tools/*.js` | Official sources, just not on the REST pages |

## Exchange-specific semantics

- **Symbols** are case sensitive. Perps are bare (`BTC`, `kPEPE`, `kBONK`) and spot is `BASE-USDC` (`SOL-USDC`).
  Spot rejects builder codes (error 108), reduce-only (106) and TP/SL (107).
- **Units**: `amount` is in base units and must be a multiple of `lot_size`. `price` must be a multiple of
  `tick_size`. A wrongly rounded value gets HTTP 400. All prices and amounts are decimal strings. `min_order_size`
  and `max_order_size` in `/info` are USD values.
- **Market orders** need `slippage_percent` (percent, "0.5" = 0.5 %). GTC/IOC orders and market orders pass a
  ~200 ms taker speed bump. ALO, TOB, edits and cancels skip it. An edit is a cancel-replace that becomes ALO with a
  new `order_id`.
- **Candles**: a trade candle (`GET /kline`) exists only for an interval with a trade, so consecutive bars may be
  several intervals apart: of the 5,000 minutes before 2026-12-15 09:46 UTC, 4,372 one-minute ETH candles and 4,220
  BTC ones came back (live probe 2026-12-15). Mark-price candles (`GET /kline/mark`) had every minute of the window
  probed. A caller that needs evenly spaced bars fills the gaps itself or reads mark-price candles.
- **Order expiry** (`order_expiry`, epoch ms) must be 5 min to 30 days ahead. It applies to GTC/ALO/TOB only.
  `edit_order` keeps the expiry when the field is omitted and removes it with `null`.
- **TP/SL default trigger**: the REST docs say `last_trade_price`, the WS docs say `mark_price`. The field is sent
  only when given (`--tp-trigger` / `--sl-trigger` / `--trigger-type`).
- **Signing**: Ed25519 over compact JSON of `{type, timestamp, expiry_window, data}` with keys sorted at every
  level. The signature is base58. The body is flat: `{account, agent_wallet?, signature, timestamp, expiry_window,
  ...data}`. `expiry_window` defaults to 30 000 ms. Batch actions are signed one by one. A 2FA `two_factor`/`proof`
  and the TOTP `code` are sent but not signed. UUIDs are signed in lowercase.
- **Who signs**: an agent wallet can sign trading, transfers, withdrawals and settings. The account key must sign
  agent binding, all 2FA management except status, and agent revoke and IP-whitelist changes. Those three send the
  target agent in the body field `agent_wallet`, which collides with an agent signer's field. The client switches
  to the account key for them (`MAIN_KEY_OPERATIONS`), and `signPayload` refuses an agent signer for such data.
  Subaccount creation needs both keys. On-chain deposits need the wallet key.
- **Accounts must exist**: an address must have made a first deposit before signed calls work. Until then signed
  calls fail with `403 Invalid account…`. Builder-code checks run before that (probe P3).
- **Errors**: `{success:false, error, code, error_id?}`. Signature failures return 400 with `error_id`
  `signature_*`. Business errors return 422 with a numeric `code` (1 = account not found, 50 = invalid builder
  code, …). WS trading errors carry `code` 400/401/402/403/420/429/500 plus `err`.
- **Rate limits**: credits per 60 s rolling window. An unidentified IP gets 100 credits; an API config key
  (`PF-API-KEY`) 300 and up by fee tier. A cancel costs 0.5 and a heavy GET 3-12. The REST headers `ratelimit` and
  `ratelimit-policy` carry values ×10 and are parsed into `client.lastRateLimit`. Exhausted credits return 429. The
  live test suite hits that limit when run back to back. WS limits per IP: 255 connections and 255 new
  connections/min. Per connection: 500 subscriptions and 200 subscribe messages/min. The server closes a
  connection after 60 s of silence (client pings every 30 s) or after 24 h (the client reconnects).
- **Pagination**: most history endpoints are cursor based (`next_cursor`/`has_more` kept next to `data`).
  Strategies use `limit`/`offset`. Snapshots (`/positions`, `/orders`, `/trades`) carry `last_order_id` (Last ID).
- **Environments**: mainnet `api.pacifica.fi` / `ws.pacifica.fi`. Testnet `test-api.pacifica.fi` /
  `test-ws.pacifica.fi` runs on Solana devnet with the test collateral USDP (`wallet faucet`). Select with the
  `env` setting.
- **Withdrawals** cost $1 for USDC. With 2FA on, a withdrawal needs `idempotency_key` plus a TOTP proof, and
  recovery keys are refused. The CLI generates the key when `--totp` is given.

## Excluded

| Item | Tag | Why |
|---|---|---|
| Notifications: Expo devices, Web Push config/subscriptions, preferences, test, history, mark seen (12 endpoints) | *out of scope (reachable via raw)* | Mobile/browser app plumbing, not trading. Operation types are in `OPERATION_TYPES`, so `raw POST … --private` signs them. |
| WebAuthn 2FA: register begin/finish, authenticate begin (3 endpoints) | *not verifiable* (reachable via raw) | The docs say passkeys and security keys work only from the Pacifica app's origin, so a program outside the app cannot make the proof. TOTP is implemented. |
| Hardware-wallet (Ledger) off-chain signatures | *out of scope* | Needs the solana CLI and a device. `PacificaSigner` accepts custom Ed25519 signers. |
| Spot-asset (SOL) on-chain bridge deposits | *not in the API* | No documented instruction layout. Spot withdrawals and transfers are implemented. |
| MCP server docs section | *not in the API* | Describes a separate program. Its extra endpoints are implemented (marked **MCP**). |

## Verification

- **Unit tests** (offline, `npx vitest run src/exchanges/pacifica`): 96 tests in 6 files (the live tests are a seventh). They cover signing vectors (docs
  examples, captured signature vector, node:crypto Ed25519, UTF-8 messages) and every builder mapped to its documented
  path and operation type. They also cover exact bodies for orders, batch, Print, agent and IP ops on the account
  key, subaccount cross-signing, 2FA unsigned fields, CLI flag → payload mapping, builder-code handling (none by default) and errors
  (unit and end to end), WS trading against a local server and DEFLATE frames.
- **Live tests** (`LIVE=1`, public only): 6 tests covering market data, candles with pagination, funding cursor,
  account-scoped reads of a public vault, trades by builder code, builder overview/trades/leaderboard, the error
  envelope and compressed WS bbo. All 102 pass with `LIVE=1` once the 60 s credit window has room.
- **Dry-run sweep** (`SWEEP_ONLY=pacifica LIVE=1`): 57/57 write commands reach their preview, with zero
  state-changing requests and zero skips. The fixture sets `PACIFICA_ENV=testnet` (for `wallet faucet`), returns a
  canned `/positions` row (`position close`/`tpsl`) and passes argv for batch, TP/SL, Print, the subaccount key and
  auto-lend.
- **Signature probes** (testnet, keys generated in the probe script, accounts never funded, 10 requests,
  2026-12-05):

| # | Request | Result | Shows |
|---|---|---|---|
| P1 | `update_leverage` signed correctly by a fresh key | 403 `Invalid account. Account must have registered…` | Signature accepted, then the account check fails |
| P2 | Same request carrying another key's signature | 400 `signature_verification_failed` | Control: the server checks the signature before the account, so P1 proves the signing |
| P3 | `create_market_order` + a `builder_code` the account never approved | 400 `Account … has not approved builder code <code>` | Signature accepted with builder fields. Shows the exact text of a missing approval (handled by the CLI hint). |
| P4 | `update_leverage` signed by an unbound agent wallet | 400 `<agent> is unauthorized to sign on behalf of <account>` | Agent signature accepted. The server then checks the binding. |
| P5 | `rename_two_factor_factor` label `Café ✓`, raw UTF-8 message | 403 `Invalid account…` | Non-ASCII signature accepted |
| P6 | Same, message `\u`-escaped (Python `ensure_ascii`) | 400 `signature_verification_failed` | The canonical payload is raw UTF-8 |
| P7 | `subaccount/create` cross-signed (fresh main + sub) | 422 code 1 `Account not found: <main>` | No signature rejection. Whether the account check runs first is unproven. |
| P8 | `orders/batch` with one signed Create | 403 `Invalid account…` | Batch envelope and per-action signature accepted |
| P9 | WS `create_order` | `code 420, err account_not_found` (not 401 `INVALID_SIGNATURE`) | WS trading signature accepted |
| P10 | `list_subaccounts` (signed read) | 200 `{"subaccounts":[]}` | Signed read accepted |
