# Lighter — coverage

Audited 2026-12-05 against the current official docs: docs.lighter.xyz (`llms.txt` index → every developer guide and every
API reference page as Markdown, each page's embedded OpenAPI fragment; 108 documented REST operations incl. the Explorer
API), the WebSocket reference, the binary-options and ECDSA-key guides (`developers/integration-guides/ecdsa-api-keys`,
reachable from the API-keys guide but not yet in `llms.txt`), and the official SDKs: elliottech/lighter-go `2d0bde5`
("ECDSA api keys", v1.0.14) and elliottech/lighter-python `5cf8b48`, whose bundled signer library
(`lighter/signers/lighter-signer-darwin-arm64.dylib`, built from lighter-go) is the authority for every tx encoding.
Re-read 2026-12-09 for the ECDSA-key changes: the ECDSA-key guide (ECDSA on Lighter Core mainnet, Schnorr to be retired
there, Robinhood Chain Schnorr only, `apikeys` listing an ECDSA key by an address), lighter-go v1.0.16 `b1223ce` and
lighter-python v1.3.2 (tx encodings and signatures unchanged since v1.0.14; key check by address).

Environments (`env`): `mainnet` (chain 304, https://mainnet.zklighter.elliot.ai) · `testnet` (300, api.testnet.lighter.xyz) ·
`rh` (Lighter on Robinhood Chain, 466324) · `rh-testnet` (300). Explorer: explorer.elliot.ai/api and the per-env explorerapi hosts.

Verification legend: **sdk** = byte-for-byte against the official signer library (fixed vectors, `sdk-vectors.test.ts`) ·
**probe** = accepted by Lighter testnet on 2026-12-05 with keys generated on the spot (see Verification) ·
**chain** = re-hashes a real mainnet tx · **live** = public endpoint called by `LIVE=1` tests / CLI smoke ·
**unit** = request building / flag mapping tested offline with mocked `fetch` · **docs** = built from the docs, needs credentials.

## Transactions (signing.ts → client.ts → CLI)

Every tx type the official signer exports (24) is implemented. Hash = Poseidon2(chainId, txType, nonce, expiredAt, account,
apiKeyIndex, …type fields), aggregated with the L2TxAttributes hash when attributes are set; tx_info = Go struct JSON in field
order (fixed byte arrays as number arrays, `Sig` base64). Signature: Schnorr (40-byte key, 80-byte sig) or **secp256k1 ECDSA**
(32-byte key, 64-byte low-s r‖s over `personal_sign` of the 40-byte hash) — picked by private-key length like lighter-go.

| Tx (type) | Signer | Client / CLI | Verified |
|---|---|---|---|
| ChangePubKey (8) + L1 sig | `signChangePubKey` | `registerApiKey` (Schnorr key) · `apikey register` | sdk · **probe** (executed) · L1 message sdk |
| ChangeECDSAPubKey (54) + L1 sig | `signChangeECDSAPubKey` | `registerApiKey` (32-byte key) · `apikey register` | sdk · **probe** (executed, `key_type: 1`) |
| CreateSubAccount (9) | `signCreateSubAccount` | `createSubAccount` · `subaccount create` | sdk |
| CreatePublicPool (10) | `signCreatePublicPool` | `createPublicPool` · `pool create` | sdk |
| UpdatePublicPool (11) | `signUpdatePublicPool` | `updatePublicPool` · `pool update` | sdk · chain |
| Transfer (12) (+ L1 sig to other owners) | `signTransfer` | `transfer`, `fastWithdraw`, `buyVolumeQuota` · `wallet transfer`, `wallet fast-withdraw`, `account buy-quota` | sdk (incl. memo, 64-bit amount, L1 message) · chain |
| Withdraw (13) | `signWithdraw` | `withdraw` · `wallet withdraw` | sdk |
| CreateOrder (14), all 7 order types, attrs 1–4/6/7 | `signCreateOrder` | `createOrder`, `placeOrder`, `closePosition` · `order create`, `position close`, `order batch` | sdk (9 shapes) · chain |
| CancelOrder (15) | `signCancelOrder` | `cancelOrder` · `order cancel`, `order batch` | sdk (index 2^60−1) |
| CancelAllOrders (16): now / one market (attr 5) / scheduled / abort | `signCancelAllOrders` | `cancelAllOrders`, `scheduleCancelAll` · `order cancel-all`, `order schedule-cancel` | sdk (5 shapes) |
| ModifyOrder (17) (+ order version attr 8, integrator attrs) | `signModifyOrder` | `modifyOrder` · `order modify`, `order batch` | sdk (3 shapes) |
| MintShares (18) / BurnShares (19) | `signMintShares` / `signBurnShares` | `mintShares` / `burnShares` · `pool mint` / `pool burn` | sdk · chain |
| UpdateLeverage (20) | `signUpdateLeverage` | `updateLeverage` · `position leverage`, `position margin-mode` | sdk · **probe** (Schnorr and ECDSA, executed) · chain |
| CreateGroupedOrders (28) OTO / OCO / OTOCO | `signCreateGroupedOrders` | `createGroupedOrders` · `order tpsl`, `order oco`, `order grouped` | sdk (3 groupings) |
| UpdateMargin (29) | `signUpdateMargin` | `updateMargin` · `position margin` | sdk (64-bit split) |
| StakeAssets (35) / UnstakeAssets (36) | `signStakeAssets` / `signUnstakeAssets` | `stakeAssets` / `unstakeAssets` · `pool stake` / `pool unstake` | sdk |
| UpdateAccountConfig (41) | `signUpdateAccountConfig` | `updateAccountConfig` · `account trading-mode` | sdk |
| UpdateAccountAssetConfig (42) | `signUpdateAccountAssetConfig` | `updateAccountAssetConfig` · `account asset-margin` | sdk |
| ApproveIntegrator (45) (+ L1 sig when needed) | `signApproveIntegrator` | `approveIntegrator` · `account approve-integrator` | sdk (L1 message) |
| BO L2CreateMarket (49) | `signBinaryOptionsCreateMarket` | `createBinaryOptionsMarket` · `bo create-market` | sdk (discrete; continuous + frozen + skip-nonce) |
| BO L2SettleMarket (50) | `signBinaryOptionsSettleMarket` | `settleBinaryOptionsMarket` · `bo settle-market` | sdk (price; refund) |
| BO L2UpdateMarket (52) | `signBinaryOptionsUpdateMarket` | `updateBinaryOptionsMarket` · `bo update-market` | sdk |
| Auth token `{deadline}:{account}:{key}:{sig}` (Schnorr: Poseidon2 of the bytes; ECDSA: personal_sign, 64-byte hex) | `createAuthToken`, `verifyLighterAuthToken` | `getAuthToken`, `createAuthToken` · `apikey auth-token` | sdk (official tokens verify; ECDSA token identical) · **probe** (both key types) |
| setApiKeyRestrictions message (L1 personal_sign) | `buildApiKeyRestrictionsMessage` | `setApiKeyRestrictions` · `apikey restrict` | docs example · **probe** (accepted, read back) |
| Fast-withdraw memo (address ‖ 12 zero bytes) | `fastWithdrawMemo` | `fastWithdraw` | unit (docs) |

Transport: `sendTx` / `sendTxBatch` (form data; tx_info never re-parsed) — unit. WebSocket `jsonapi/sendtx` / `jsonapi/sendtxbatch`
(`LighterWsClient`, tx_info spliced verbatim, ≤ 50 per batch) — unit against a local WS server.

## REST endpoints (client.ts → CLI)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET `/` · `/info` · `/api/v1/systemConfig` · `/api/v1/layer1BasicInfo` · `/api/v1/announcement` · `/api/v1/withdrawalDelay` | `getStatus`, `getInfo`, `getSystemConfig`, `getLayer1BasicInfo`, `getAnnouncements`, `getWithdrawalDelay` | `system status/info/config/l1/announcements/withdrawal-delay` | live |
| GET `/api/v1/orderBooks` · `orderBookDetails` | `getOrderBooks`, `getOrderBookDetails`, `getMarkets`, `resolveMarket` | `market list`, `market details` | live |
| GET `/api/v1/orderBookOrders` (n_sig_figs 2–6, mantissa 1/2/5) | `getOrderBookOrders`, `getBestPrices` | `market book` | live |
| GET `/api/v1/recentTrades` · `candles` · `markPriceCandles` · `marketPriceCharts` · `fundings` · `funding-rates` | `getRecentTrades`, `getCandles`, `getMarkPriceCandles`, `getMarketPriceCharts`, `getFundings`, `getFundingRates` | `market trades/candles/mark-candles/price-charts/fundings/funding-rates` | live |
| GET `/api/v1/exchangeStats` · `exchangeMetrics` · `executeStats` · `assetDetails` · `tokenlist` · `priceOracleInfo` · `syntheticSpotInfo` | `getExchangeStats`, `getExchangeMetrics`, `getExecuteStats`, `getAssetDetails`/`resolveAsset`, `getTokenList`, `getPriceOracleInfo`, `getSyntheticSpotInfo` | `market stats/metrics/execute-stats/assets/tokens/oracle/synthetic` | live |
| GET `/api/v1/account` · `accountsByL1Address` · `accountMetadata` (auth optional) · `pnl` | `getAccount`, `getAccountByIndex`, `getAccountsByL1Address`, `getAccountMetadata`, `getPnl` | `account info/list/metadata/pnl`, `position list`, `wallet balances`, `subaccount list` | live |
| GET `/api/v1/pnlLeaderboard` | `getPnlLeaderboard` | `account leaderboard` | live + unit |
| GET `/api/v1/partnerStats` · `/api/v2/partnerStats` (batched, ≤ 100) | `getPartnerStats`, `getPartnerStatsBatch` | `account partner-stats [--accounts]` | live + unit |
| GET `/api/v1/accountLimits` · `l1Metadata` · `liquidations` · `positionFunding` (auth) | `getAccountLimits`, `getL1Metadata`, `getLiquidations`, `getPositionFunding` (+ `market_id`) | `account limits/l1-metadata`, `position liquidations/funding` | probe (accountLimits) · unit · docs |
| POST `/api/v1/changeAccountTier` · `setAccountMetadata` · `notification/ack`; GET `notification/history` (auth) | `changeAccountTier`, `setAccountMetadata`, `ackNotification`, `getNotifications` | `account tier/set-metadata/ack-notification/notifications` | unit · docs |
| POST `/api/v1/buyVolumeQuota` (signed transfer to 765210 / 51687; claim by tx_hash) | `buyVolumeQuota`, `claimVolumeQuota` | `account buy-quota`, `account claim-quota` | docs |
| GET `/api/v1/accountActiveOrders` · `accountInactiveOrders` · `accountOrders` · `accountOrderFills` (auth) | `getActiveOrders`, `getInactiveOrders`, `getAccountOrders`, `getAccountOrderFills` | `order open/history/get/order-fills` | unit · docs |
| GET `/api/v1/trades` (public; + `sort_dir`, `skip_ask_order_id`, `skip_bid_order_id`) · `aggregatedTrades` | `getTrades`, `getAggregatedTrades` | `order fills`, `order aggregated` | live + unit |
| GET `/api/v1/export` · `export/historicalTrades` (auth) | `getExport`, `getHistoricalTradesExport` | `account export`, `account historical-trades` | docs |
| GET `/api/v1/tx` · `txFromL1TxHash` | `getTx`, `getTxByHash`, `waitTx`, `getTxFromL1TxHash` | `tx get/wait/from-l1`, `--wait` | live + probe |
| POST `/api/v1/sendTx` (price_protection) · `sendTxBatch` | `sendTx`, `sendTxBatch`, `sendBatch` | every tx command, `tx send`, `order batch` | unit · probe |
| GET `/api/v1/deposit/history` · `withdraw/history` · `transfer/history` (auth) · `transferFeeInfo` | `getDepositHistory`, `getWithdrawHistory`, `getTransferHistory`, `getTransferFeeInfo` | `wallet deposits/withdrawals/transfers/transfer-fee` | unit · docs |
| GET `/api/v1/fastbridge/info` · `fastwithdraw/info` (auth) · `deposit/networks` · `deposit/latest`; POST `fastwithdraw` · `createIntentAddress` | `getFastBridgeInfo`, `getFastWithdrawInfo`, `getDepositNetworks`, `getDepositLatest`, `fastWithdraw`, `createIntentAddress` | `wallet fast-bridge-info/fast-withdraw-info/deposit-networks/deposit-latest/fast-withdraw/intent-address` | live (public) · unit |
| GET `/api/v1/apikeys` (auth optional → restrictions) · `nextNonce` | `getApiKeys` (+ `auth: false`), `getNextNonce`, `verifyApiKey` (`lighterApiKeyMatches`: an ECDSA key by its address or its key) | `apikey list/next-nonce/verify` | live + probe · address: docs + lighter-go v1.0.16 vector |
| GET `/api/v1/tokens`; POST `tokens/create` · `tokens/revoke` | `getTokens`, `createToken`, `revokeToken` | `apikey tokens/token-create/token-revoke` | docs |
| GET `/api/v1/getMakerOnlyApiKeys`; POST `setMakerOnlyApiKeys` (JSON array string) | `getMakerOnlyApiKeys`, `setMakerOnlyApiKeys` | `apikey maker-only/set-maker-only` | docs |
| POST `/api/v1/setApiKeyRestrictions` (L1 signature, form data) | `buildApiKeyRestrictions`, `setApiKeyRestrictions` | `apikey restrict` | unit · probe |
| GET `/api/v1/publicPoolsMetadata` (filter incl. `stake`) | `getPublicPoolsMetadata` | `pool list`, `pool info` | live |
| POST `/api/v1/rfq/create` · `rfq/update` · `rfq/respond`; GET `rfq/get` · `rfq/list` (auth) | `rfqCreate`, `rfqUpdate`, `rfqRespond`, `rfqGet`, `rfqList` | `rfq create/update/respond/get/list` | docs |
| GET `/api/v1/events` | `getEvents` | `bo events` | live + unit |
| GET `/api/v1/operatorMarkets` | `getOperatorMarkets` | `bo operator-markets` | live + unit |
| GET `/api/v1/feeTiers` | `getFeeTiers` | `bo fee-tiers` | live + unit |
| GET `/api/v1/portfolio/boPnl` (auth) | `getBoPnl` | `bo pnl` | unit |
| GET `/api/v1/upDownCandles` (Unix **seconds**, ≤ 24 h) | `getUpDownCandles` | `bo candles` | live + unit |
| POST `/api/v1/event/create` · `event/update` · `event/registerOrderBook` (API-key token) | `createEvent`, `updateEvent`, `registerEventOrderBook` | `bo event-create/event-update/event-register` | unit |
| Explorer: `/blocks`, `/blocks/{id}`, `/batches`, `/batches/{id}`, `/logs/{hash}`, `/accounts/{p}/logs\|assets\|positions`, `/markets`, `/markets/{symbol}/logs`, `/search`, `/stats/tx`, `/total` | `getExplorerBlocks` … `getExplorerTotal`, `explorerGet` | `explorer blocks/block/batches/batch/log/account-logs/account-assets/account-positions/markets/market-logs/search/tx-stats/total` | live + unit |
| Anything else | `rawRequest` | `raw <METHOD> <path> [--params] [--private] [--explorer]` (non-GET is a dry run without `--yes`) | unit |

## WebSocket (ws.ts → `stream`)

`LighterWsClient`: waits for `connected`, WS ping frames every 30 s, reconnect with backoff, resubscribe; connection auth via
`Authorization` header (default) or `{"type":"auth"}`; `?readonly=true`; `authenticated` / `shutdown` delivered as control frames
(CLI: stderr, not counted); **graceful shutdown** keeps the old socket streaming until each channel's new `subscribed/…`
snapshot arrives, then closes it (no duplicates); partial `market_ids` unsubscribe keeps the rest; caps (1000 subscriptions,
500 `market_ids`, 50-tx batches) enforced locally. `LighterOrderBookState`: snapshot + deltas, `begin_nonce` continuity.

| Channel | CLI | Verified |
|---|---|---|
| `order_book/{m}` | `stream book` (raw or `--depth`) | live + unit (gap → resubscribe) |
| `ticker/{m}` · `trade/{m}` · `candle/{m}/{res}` · `mark_price_candle/{m}/{res}` | `stream ticker/trades/candles/mark-candles` | live |
| `market_stats/{m}` · `/all` · bare + `market_ids` (≤ 500) + `partial` | `stream market-stats` | live + unit |
| `spot_market_stats/…` (same forms) | `stream spot-stats` | live |
| `bo_market_stats/{m}` · `/all` | `stream bo-stats` | live |
| `up_down_candle/{symbol}/{duration}/{1s\|30s}` | `stream up-down-candles` | live |
| `height` | `stream height` | live |
| `account_all/{a}`, `user_stats/{a}`, `account_all_trades/{a}`, `account_all_positions/{a}` | `stream account/account-stats/account-trades/account-positions` | live |
| `pool_data/{p}`, `pool_info/{p}` (auth optional) | `stream pool-data/pool-info` | live (pool_info) |
| `account_all_orders/{a}`, `account_tx/{a}`, `account_all_assets/{a}`, `notification/{a}`, `account_spot_avg_entry_prices/{a}`, `account_orders/{m}/{a}` (answers on `account_orders:{m}`), `account_market/{m}/{a}`, `rfq` (auth in subscribe) | `stream orders/account-tx/assets/notifications/spot-avg-entry/account-orders/account-market/rfq` | unit |
| any channel (`live_points/{a}` on RH, …) | `stream sub <channels...> [--auth] [--params]` | live |
| `jsonapi/sendtx` / `jsonapi/sendtxbatch` | library (`LighterWsClient.sendTx/sendTxBatch`) | unit (reply by `id`; id-less error rejects the single in-flight request) |

## Not in the official docs

- `apikey register --private-key -` reads the key from standard input; given inline it still works, with a warning
  that the value is now in the shell history and was visible in the process list.
- WS: answering a server `{"type":"ping"}` with `{"type":"pong"}` — only client→server ping is documented; production observation,
  kept because a missed server ping costs nothing to answer.
- Binary-options market resolution: `orderBookDetails` does not return BO markets (live 2026-12-05), so `resolveMarket` falls back
  to `orderBooks` and uses `supported_size_decimals` / `supported_price_decimals` as the signing scale. Live probe 2026-12-05:
  these equal `size_decimals` / `price_decimals` on all 266 perp/spot markets; the BO trading guide's baseAmount example
  (`1000000` = `100.0000` shares) matches `supported_size_decimals = 4`.
- The server stores ChangePubKey / ChangeECDSAPubKey `tx_info.PubKey` as **base64** (testnet probe 2026-12-05) while the current
  SDK sends a number array; both are accepted and `hashLighterTxInfo` reads both. Since the address change (docs, 2026-12-08) a
  ChangeECDSAPubKey (54/55) in tx responses and WebSocket updates has `PubKey: ""` (the address is in `event_info.x`), so its
  hash cannot be recomputed: `hashLighterTxInfo` says so instead of hashing nothing.
- `apikeys` lists an ECDSA key by `keccak256("LIGHTER_L2_ECDSA_V1" ‖ x ‖ y)[12:]`, EIP-55 with 0x (docs, lighter-go v1.0.16);
  public listings looked at on 2026-12-09 still showed the compressed key on testnet (`key_type: 1`, 66 hex chars) and only
  Schnorr keys on the mainnet accounts sampled — `lighterApiKeyMatches` takes either form.
- Nonce manager (local increment, one resync on 21104, `LighterUnknownOutcomeError` instead of blind re-signing), 64-bit
  integer handling (`parseLighterTxInfo`, string/bigint inputs, `order_id` strings), `getTxByHash` → null only for 21500,
  clientOrderIndex layout (seconds since 2025 · key index · slot), hedged Schnorr nonce + crypto self-test, candle range sizing:
  design choices, consistent with the docs' "Retrying safely" guidance.
- CLI scaling is strict by default (`--round` selects floor/round); TP/SL default slippage 3 %, market 1 %, default
  order expiry 28 days (SDK `DEFAULT_28_DAY_ORDER_EXPIRY`).
- Partner attribution defaults: none; `integratorAccountIndex/TakerFee/MakerFee` settings apply to orders,
  modifies and batch create/modify ops.

## Exchange-specific semantics

- **Fast withdrawal** is a transfer signed to Lighter's pool account, which pays the address out. The pool account
  and the transfer fee are read from the exchange when it is sent: `--pool <index>` aborts unless the pool is the
  expected one (`wallet fast-withdraw-info`), `--max-fee` bounds the fee (`expectedPool` / `maxFeeUsdc` in the
  client). `account buy-quota` pays a fixed account per environment (`LIGHTER_VOLUME_QUOTA_ACCOUNT`), named in its
  preview.
- **Markets** are addressed by `market_id` (perps `ETH`, spot `ETH/USDC`, binary options `BTC-UPDOWN-15M-<ts>`; symbols are not
  unique — only active matches resolve, otherwise pass the id). Market ids no longer imply the market type.
- **Signed integers**: size = base × 10^size_decimals, price = price × 10^price_decimals (uint32), USDC = ×10^6, fees in
  FEE_TICK (1e6 = 100 %), margin fraction in 1/10000 (`10000/leverage`), pool shares 1 share = 0.001 USDC at creation.
- **Market orders** are IOC orders with a signed *worst* price (the CLI derives it from the best opposite quote ± slippage);
  `price_protection` (server fat-finger check) defaults on; `--no-price-protection` turns it off.
- **Order expiry**: resting / trigger orders 5 min–30 days ahead (ms); IOC/market `0`. Tx `ExpiredAt` defaults to now + 10 min − 1 s.
- **Nonces** are per API key; a batch uses consecutive nonces (validation all-or-nothing, execution not atomic); `--skip-nonce`
  sets attribute 4. `code 200` from sendTx means *accepted*; `--wait` polls `tx` and reports app errors (`event_info.ae`).
- **Keys**: indexes 4–254 (0–3 Lighter apps; 157 also reserved on RH). Lighter Core (mainnet, testnet): ECDSA and Schnorr; the
  apps and SDKs make ECDSA keys, Schnorr keys are to be retired after a transition (date to be announced). Robinhood Chain
  (`rh`, `rh-testnet`): Schnorr only, ChangeECDSAPubKey rejected — `apikey generate` makes ECDSA keys, Schnorr ones there;
  `apikey register` picks tx 8/54 by key length and refuses an ECDSA key on Robinhood Chain. Transfers to other owners, fast withdrawals, integrator approvals with fees and key registration need the L1 wallet.
- **Auth tokens**: ≤ 8 h (`Authorization` header); read-only `ro:` tokens (5 min–10 years) for reads; event writes and
  `tokens/create` need an API-key-signed token.
- **Timestamps**: ms almost everywhere; **seconds** for auth-token deadlines, `between_timestamps`, API-key restriction
  `valid_until`/`timestamp`, `tokens/create` expiry and `upDownCandles`.
- **Rate limits** (mainnet): Standard 60 req/min; Plus/Premium 24,000 weight/min; sendTx/sendTxBatch in a separate L1 bucket for
  Plus/Premium; WS per IP 50 connections, 1000 subscriptions/connection, 200 client messages/min (ping frames free).
- **Binary options**: trade with the normal order txs on a BO `market_id`; prices are ticks below `settlement_cap`; positions fully
  funded, no leverage; operators (approved deployers) own slots 1000–2000.

## Excluded

- Referral program — `referral/create|get|kickback/update|update|use|userReferrals|stats|points` — *out of scope (reachable via raw)*.
- LIT fee-credit leases — `leaseOptions`, `leases`, POST `litLease` — *out of scope (loans/leases; reachable via raw)*.
- Points — `livePoints/total`, `leaderboard` (RH only), WS `live_points/{a}` — *out of scope (reachable via raw / `stream sub`)*.
- Guilds (API section mirrors the main API), Strategies server, Lighter EVM JSON-RPC — *out of scope*.
- L1 (Ethereum) contract calls: deposits, `withdrawPendingBalance`, priority txs, on-chain `changePubKey`/`changeECDSAPubKey`
  — *not in the API* (need an Ethereum RPC and gas).
- Universal Deposit Address bridge (`bridge.lighter.xyz`, builder `x-api-key`) — *out of scope*.
- TradingView `/api/v1/tv/history|streaming` (rate-limit table only), `GET /api/v1/currentHeight` and `GET /api/v1/faucet`
  (testnet, mentioned in BO guides) — *not in the API reference (reachable via raw)*.
- Attribute 9 `RevokePubKeyWithoutL1Signature` and API-key revocation (`02‖0…0` / zero key) without an L1 signature — the
  signer accepts the zero key, but the no-L1-signature revoke path is SDK-internal and undocumented — *not verifiable*.
- BO `L2UpdateMarket` on perp/spot slots (lighter-go allows it for Lighter's own operators) — only BO slots are signed here.

## Verification

- Unit/offline: 312 tests in `src/exchanges/lighter/__tests__` (`npx vitest run src/exchanges/lighter`), incl. **192 official-signer
  vectors** (`sdk-vectors.test.ts`: all 24 tx types, Schnorr + ECDSA keys, chain 304 master account and chain 300 sub-account,
  auth tokens). ECDSA tx_info and auth tokens match the official library byte for byte (RFC 6979); Schnorr ones match except the
  randomized signature, and the official signature verifies under the locally derived key. Fixture: `__tests__/fixtures/sdk-vectors.json`,
  generated with ctypes calls into lighter-python `5cf8b48` `lighter/signers/lighter-signer-darwin-arm64.dylib`
  (`CreateClient` + `Sign*` with fixed nonces; throwaway keys).
- Live (`LIVE=1 npx vitest run src/exchanges/lighter`): 8 tests — status/config, ETH book/candles/fundings, live re-hash of a
  mainnet order tx, binary options (events, operator markets, fee tiers, Up/Down candles, BO market resolution), pnl leaderboard
  + partnerStats v2, all 13 Explorer endpoints, WS ticker/book and `bo_market_stats` + `up_down_candle`.
- Dry-run sweep (`SWEEP_ONLY=lighter LIVE=1`): 48/48 write commands reach their preview, 0 state-changing requests;
  offline: 0 violations. Fixture `__tests__/dry-run.fixture.ts` (batch JSON, restrict on the configured key index, maker-only
  `4,5`, BO operator args, canned public account with an ETH position for `position close`; no skips).
- Signature probes, Lighter testnet 2026-12-05: a wallet generated on the spot, funded with test USDC by the documented
  testnet faucet (a throwaway account), Schnorr key at index 4 and ECDSA key at index 5 generated on the spot; no orders,
  transfers or withdrawals. 11 signed requests (10 probes and an authenticated `apikeys` read-back):
  1. ChangePubKey (Schnorr, PubKey as number array, L1 sig) → accepted, executed; server tx hash = the locally computed hash.
  2. ChangeECDSAPubKey (54) → accepted, executed; `apikeys` shows `key_type: 1`; server hash = the local one.
  3. `accountLimits` with a Schnorr auth token → 200. 4. same with an ECDSA auth token → 200.
  5./6. UpdateLeverage on market 0 (Schnorr / ECDSA) → `21602 invalid market index` (market 0 does not exist on testnet).
  7. setApiKeyRestrictions with market 0 → `20001 unknown market id 0` (inconclusive: does not show whether the signature is checked before the market list).
  8./9. UpdateLeverage on market 4095 (ETH testnet) with the Schnorr key and with the ECDSA key → accepted and executed, no app error.
  10. setApiKeyRestrictions (L1-signed, markets `[4095]`) → `{"code":200}`. 11. `apikeys` with auth → restrictions read back.
