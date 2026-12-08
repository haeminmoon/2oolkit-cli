# Arcus coverage

Audited 2026-12-05 against the current official docs, read in full:

- REST: OpenAPI `openapi-2026.12.01`. `/api-reference/openapi.yml` (listed in `llms.txt`) returns 404, so the spec was
  rebuilt by merging the OpenAPI fragment embedded in every `/api-reference/**.md` page: **69 operations**
  (47 GET, 22 POST), 152 schemas.
- WebSocket: AsyncAPI `asyncapi-2026.12.01` (`/api-reference/asyncapi.yaml`) + the websocket / channels /
  orderoperations pages: **22 channels**, **15 `get` RPCs**, **10 `post` RPCs**, `authenticate` (named, no payload spec).
- Prose: authentication (both Ed25519 schemes + EIP-712), rate limits, errors, subaccounts, guides, mainnet / testnet /
  upcoming changelogs (mainnet `production-v0.12.1`, testnet `testnet-v1.19.x`).

Implemented: **69 / 69 REST operations**, 22 / 22 channels, 15 / 15 `get`, 10 / 10 `post` — 101 CLI commands (25 writes).

Verification legend:
- **live** — called against mainnet in `__tests__/live.test.ts` (`LIVE=1`) and/or a CLI smoke test.
- **probe** — signed request with a throwaway key generated on the spot, accepted by **testnet** (see `## Verification`).
- **ref** — request bytes / signature equal captured vectors for the same fixed inputs
  (vectors in `signing.test.ts` / `client.test.ts`).
- **doc** — byte-exact against a documented example (TransferV1 / WithdrawV1 payloads; RFC 8032 Ed25519 vector).
- **unit** — request building / validation tested offline against the spec.

## Public / market data (no auth)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `GET /` | `getServiceInfo` | `market info` | live |
| `GET /health` | `getHealth` | `market health` | live |
| `GET /v1/time` | `getServerTime` (raw-text parse: int64 ns) | `market time` | live, unit |
| `GET /v1/markets` | `getMarkets`, `getMarket`, `resolveMarket` (10-min cache), `primeMarkets` | `market list`, `market get`, `market margin` | live |
| `GET /v1/mids` | `getMids` | `market mids` | live |
| `GET /v1/prices` | `getPrices` | `market prices` | live |
| `GET /v1/bbo/{market}` | `getBbo` | `market bbo` | live |
| `GET /v1/l2OrderBook/{market}` (nLevels, sigFigs, roundStep) | `getOrderbook` | `market orderbook` | live |
| `GET /v1/trades` | `getTrades` | `market trades` | live |
| `GET /v1/trade/{tradeId}?market=` | `getTrade` | `market trade -s` | live |
| `GET /v1/candles` (`to` required → defaults to now; from XOR countback) | `getCandles` | `market candles` | live |
| `GET /v1/fundingRates` | `getFundingRates` | `market funding-rates` | live |
| `GET /v1/feetiers` | `getFeeTiers` | `market fee-tiers` | live |
| `GET /v1/markets/feeSchedules` | `getMarketFeeSchedules` | `market fee-schedules` | live |
| `GET /v1/commissionrates` | `getCommissionRates` | `market commission-rates` | live |
| `GET /v1/corporateActions` (limit, cursor) | `getCorporateActions` | `market corporate-actions` | live |
| `GET /v1/corporateActions/{market_id}` | `getMarketCorporateActions` | `market corporate-actions -s` | live |
| `GET /v1/spotAssets` | `getSpotAssets` | `market spot-assets`, `wallet deposit-info` | live |
| `GET /v1/lendingAttributes` | `getLendingAttributes` | `market lending` | live |
| `GET /v1/leaderboard` (window, sortBy, address, limit) | `getLeaderboard` | `market leaderboard` | live |

## Account-scoped reads (public, `?address=&accountIndex=`, no auth headers)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `GET /v1/account` | `getAccount` | `account info` | live |
| `GET /v1/account/stats` (include, windows — comma lists) | `getAccountStats` | `account stats` | live |
| `GET /v1/positions` | `getPositions` | `position list` | live |
| `GET /v1/spotPositions` | `getSpotPositions` | `account spot-positions` | live |
| `GET /v1/leverages` | `getLeverages` | `position leverages` | live |
| `GET /v1/rateLimit` | `getRateLimit` | `account rate-limit` | live |
| `GET /v1/openOrders` (status comma list) | `getOpenOrders` | `order open` | live |
| `GET /v1/orders` | `getOrderHistory` | `order history` | live |
| `GET /v1/order/{orderId}` | `getOrder` | `order get` (+ autofill for `order modify` / `order cancel`) | live |
| `GET /v1/fills` (market, role, side) | `getFills` | `order fills` | live |
| `GET /v1/fill/{tradeId}` | `getFill` | `order fill` | live |
| `GET /v1/spotFills` | `getSpotFills` | `account spot-fills` | live |
| `GET /v1/funding` | `getFundingPayments` | `account funding` | live |
| `GET /v1/interest` | `getInterestPayments` | `account interest` | live |
| `GET /v1/accountTransferUpdates` | `getAccountTransferUpdates` | `account transfers` | live, probe (read back the probe transfer) |
| `GET /v1/portfolio` | `getPortfolio` | `account portfolio` | live |
| `GET /v1/apiKeys` (from/to in **ms**; accountIndex has no default) | `getApiKeys`, `waitForApiKeyActive` | `apikey list`, `apikey status` | live, probe |

CLI `--start/--end` take any `parseTime` value and are sent as epoch **µs** (`apiKeys` and the affiliate reads take ms).

## Trading — Ed25519 Scheme 1 (typed canonical payload)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `POST /v1/placeOrder` (LIMIT/MARKET, GTT/IOC/FOK/ALO, reduceOnly, clientId, minSize, goodTilTime) — op 1 | `placeOrder`, `placeMarketOrder` | `order create`, `position close` | **probe**, ref, unit |
| `POST /v1/placeOrder` with `tpslType` + `stopPrice` (+ `isPositionTPSL`, `parentOrderId`) — op 4 | `placeOrder` | `order create --tpsl-type --trigger-price [--position-tpsl] [--parent-order-id]` | unit |
| `POST /v1/batchPlaceOrders` (na / partialTpsl / positionTpsl / entryTpsl; per-element signature, X-Signature = first) | `batchPlaceOrders` | `order batch`, `order tpsl`, `order create --tp/--sl` | ref, unit |
| `POST /v1/cancelOrder` (`kind` orderId / clientId) — op 2 | `cancelOrder` | `order cancel` | **probe**, ref |
| `POST /v1/batchCancelOrders` | `batchCancelOrders` | `order batch-cancel` | ref |
| `POST /v1/modifyOrder` (exactly one of id / c; echo g, r, s, t) — op 3 | `modifyOrder` | `order modify` (echo fields read from the order) | **probe**, ref, unit |
| `POST /v1/batchModifyOrders` | `batchModifyOrders` | `order batch-modify` | unit |

## Trading / margin — Ed25519 Scheme 2 (`ts + action + canonicalJson(body)`)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `POST /v1/cancelAllOrders` (account or `marketId`) | `cancelAllOrders` | `order cancel-all` | **probe**, ref |
| `POST /v1/scheduleCancel` (arm/refresh/disarm; per-market `marketId`) | `scheduleCancel` | `order schedule-cancel` | ref, unit |
| `POST /v1/setLeverage` (+ `isolated`) | `setLeverage` (422 body returned) | `position set-leverage` | ref |
| `POST /v1/adjustIsolatedMargin` (USD decimal, ±) | `adjustIsolatedMargin` (422 body returned) | `position margin` | ref |
| `POST /v1/settleLoan` | `settleLoan` (422 body returned) | `wallet settle-loan` | unit |

## Wallet, transfers, API keys

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `POST /v1/withdraw` — wallet EIP-712 `Withdraw` | `withdraw` | `wallet withdraw` | ref |
| `POST /v1/withdraw` — wallet EIP-712 `SpotAssetWithdraw` (`spotAssetId` > 0) | `withdraw({spotAssetId})` | `wallet withdraw --spot-asset` | unit (recovers to signer) |
| `POST /v1/withdraw` — API-key `WithdrawV1` (op 5, `sa` conditional) | `withdraw({auth:'apiKey'})` | `wallet withdraw --auth api-key` | doc (payload), unit |
| `POST /v1/transfer` — wallet EIP-712 `Transfer` | `transfer` | `wallet transfer` | ref |
| `POST /v1/transfer` — API-key `TransferV1` (op 6) | `transfer({auth:'apiKey'})` | `wallet transfer --auth api-key` | **probe**, doc (payload) |
| `POST /v1/createApiKey` (index-less / accountIndex / nonce+accountIndex types; 0–9 or 255) | `createApiKey` | `apikey create` | **probe** (nonce type, 255), ref (no nonce) |
| `POST /v1/revokeApiKey` | `revokeApiKey` | `apikey revoke` (name/scope read from the listing) | **probe** (nonce type, 255), ref (no nonce) |
| Local: random key pair, wallet-derived key (HMAC-SHA256(wallet, label)) | `generateApiKeyPair`, `deriveApiKeyPair`, `apiKeyFromSecret` | `apikey generate`, `apikey derive` | ref, doc (RFC 8032), probe (derived key registered and used) |
| Boot check / auto-provision of a derived key | `resolveTradingKey` (key.ts) | `apikey status` (read-only) | unit |

## Referral / affiliate

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| `GET /v1/affiliate/myReferrer` (404 → null) | `getMyReferrer` | `affiliate referrer` | live, unit |
| `GET /v1/affiliate/codeAvailable` | `checkReferralCodeAvailable` | `affiliate code-available` | live |
| `GET /v1/affiliate/leaderboard` | `getAffiliateLeaderboard` | `affiliate leaderboard` | live |
| `GET /v1/affiliate/info` (signed GET: `ts + action`) | `getAffiliateInfo` | `affiliate info` | unit (same signer as `/code`) |
| `GET /v1/affiliate/code` (signed) | `getAffiliateCode` | `affiliate code` | **probe** |
| `GET /v1/affiliate/referees` (signed; parent, from/to ms, cursor) | `getReferees` | `affiliate referees` | unit |
| `GET /v1/affiliate/commissions` (signed) | `getReferralCommissions` | `affiliate commissions` | unit |
| `GET /v1/affiliate/claims` (signed) | `getReferralClaims` | `affiliate claims` | unit |
| `GET /v1/affiliate/claimStatus` (signed) | `getReferralClaimStatus` | `affiliate claim <id>` | unit |
| `GET /v1/affiliate/inviteCodes` (signed) | `getInviteCodes` | `affiliate invite-codes` | unit |
| `POST /v1/affiliate/createCode` (code, kickbackBps 0–5000) | `createReferralCode` | `affiliate create-code` | unit |
| `POST /v1/affiliate/registerAffiliate` | `registerAffiliate` | `affiliate register` | unit |
| `POST /v1/affiliate/redeemInvite` (grants trading access) | `redeemInvite` | `affiliate redeem-invite` | unit |
| `POST /v1/affiliate/claim` (optional cutoffFillId / amountQuantums) | `claimCommission` | `affiliate claim-commission` | unit |
| `POST /v1/affiliate/modifyCode` | `modifyReferralCode` | `affiliate rename-code` | unit |
| `POST /v1/affiliate/revokeCode` | `revokeReferralCode` | `affiliate revoke-code` | unit |
| `POST /v1/affiliate/kickback` | `updateKickback` | `affiliate set-kickback` | unit |

Referral writes use the same Scheme-2 signer that the probes verified on `cancelAllOrders` and the signed `/code` read.

## WebSocket (`wss://api[.testnet].arcus.xyz/v1/ws`)

| Feature | Library | CLI | Verified |
|---|---|---|---|
| Connection, `?compression=1` (mainnet), strictly increasing RPC ids, close handling | `ArcusWsClient` | `stream … --compression` | live |
| `l2Orderbook` (nLevels, sigFigs, roundStep), `l2OrderbookUpdates` (nLevels, snapshot) | `subscribe` | `stream orderbook`, `stream orderbook-updates` | live (subscribe ack) |
| `trades`, `bbo` / `oraclePrices` (throttleMs; oraclePrices id optional), `candles` (`<market>/<tf>`, snapshot) | `subscribe` | `stream trades / bbo / oracle-prices / candles` | live |
| `markets`, `predictedFunding`, `exchangeAttributeUpdates` (snapshot), `marketAttributes` (snapshot), `marketUpdates`, `lendingRates` | `subscribe` | `stream markets / predicted-funding / exchange-attributes / market-attributes / market-updates / lending-rates` | live (subscribe ack) |
| Account channels `account`, `positions`, `spotPositions`, `orders`, `userFills`, `spotFills`, `funding`, `accountAttributeUpdates`, `accountTransferUpdates`, `settleLoanResults` (accountIndex, market, nRecentClosed, nFills, snapshot) | `subscribe` | `stream account / positions / … / settle-loan-results` | live (subscribe ack, all 10) |
| Any channel with raw options | `subscribe` | `stream subscribe <channel> [id] --options` | unit |
| `get` RPCs: l2orderbook, bbo, mids, account, fills, interest, orders, markets, spotAssets, prices, positions, spotPositions, spotFills, leverages, ratelimit | `get` | `stream get <type>` | live (mids, spotAssets, markets, prices, ratelimit) |
| `post` RPCs: placeOrder (incl. TPSL), cancelOrder, modifyOrder, batchPlace/Cancel/ModifyOrders, cancelAllOrders, scheduleCancel, setLeverage, adjustIsolatedMargin | `ArcusClient.buildWsRequest` + `ArcusWsClient.post` | `--ws` on `order create/batch/cancel/batch-cancel/cancel-all/modify/batch-modify/schedule-cancel`, `position close` | ref (placeOrder, cancelOrder, cancelAllOrders), unit |

## Raw

`raw <METHOD> <path> [--params json] [--private]` reaches any documented REST endpoint. `--private` signs Scheme 2
(`ts + last path segment + canonical body`, adds `?address=`), which covers cancelAllOrders, scheduleCancel, setLeverage,
adjustIsolatedMargin, settleLoan and every `/v1/affiliate/*` read and write. Scheme-1 and wallet-signed endpoints are refused
with a pointer to the dedicated command. Non-GET goes through `confirmWrite`.

## Not in the official docs

Behaviour kept although the docs do not state it (source → why kept):

- **`testnet` is a yes/no switch**: `true`, `1`, `yes`, `on` select testnet, `false`, `0`, `no`, `off` or nothing
  mainnet; any other value is an error rather than mainnet.
- **Candles are newest first with the forming bar at `[0]`** — docs: "Bars are returned oldest-first". Live probe
  2026-12-05 (`market candles BTC-USD --countback 3` → `isFinal` false, true, true with descending `openTime`) and
  production observation. Documented on `getCandles`; the payload is returned unchanged.
- **`POST /v1/transfer` minimum is $1 (1e9 quote quantums)** — live probe 2026-12-04 (testnet answered
  `validation error on field 'amount': must be at least 1000000000 quote quantums`). Checked client-side with the
  documented $20M maximum.
- **Mainnet account reads of an address without trading access answer `403 address not on access whitelist`**
  (the GET schemas list only 200/400/429; testnet answers 200) — live probe 2026-12-05 with `0x1111…1111`. Live tests
  therefore read the leaderboard's top address; the dry-run fixture cans the position / order reads.
- **`modifyOrder` enforces the $5 minimum notional** (documented for placement only) — live probe 2026-12-04
  (`order notional (quantity × price) must be at least $5`). Not checked client-side; noted for callers.
- **Market-order protective price** = best opposite level ± slippage (default 1 %, max 9 %), clamped to a fresh mark ±9 %
  so the documented mark ±10 % rule never 400s; TP/SL MARKET legs use the trigger ± 5 % (max 9 %) —
  2oolkit default (`placeMarketOrder`). The docs only state the ±10 % bound.
- **Wallet-derived trading key** seed = HMAC-SHA256(wallet key bytes, label `arcus-api-key-v1`) — design choice.
  Lets a program keep one secret. The probe registered such a key, and orders signed with it passed gateway auth
  (the engine then rejected them for an unknown order id or a reduce-only conflict: probes 4, 5, 7).
- **Key validity from server time − 1 day of headroom** (179 days; docs cap at 180 days from server time) and
  all-subaccount (255) default scope for `apikey create` — production observation (a local clock running ahead got
  "must be at most 180 days from now").
- **Default API wallet name `2oolkit`** for createApiKey — 2oolkit default; it is needed again to revoke, so
  `apikey revoke` reads it back from `GET /v1/apiKeys`.
- **Default order expiry now + 40 days** (docs: goodTilTime required on every order, ≥ 1 month ahead) — 2oolkit
  default (`defaultGoodTilTimeUs`).
- **`effectiveMarginFraction` = max(1/leverage, IMF, off-hours IMF)** regardless of the session — production
  observation: an index market raised its margin fraction off-hours (4 % → 6 %), also for positions already open.
  The docs describe the off-hours uplift; sizing against the maximum is a deliberate choice.
- **`setLeverage` / `adjustIsolatedMargin` / `settleLoan` return the `422 REJECTED` body** instead of throwing —
  design choice (the 422 body is the documented engine outcome).
- **`?address=` on `POST /v1/modifyOrder` / `batchModifyOrders`** — not in the modify schema (it is on every other
  signed write); the testnet probe accepted it.
- **Order reads report GTT as `GTC`** — documented (`TimeInForceResponse`); `order modify` maps it back when echoing.

## Exchange-specific semantics

- **A signed request names no environment.** Neither the signed strings nor the key derivation carry "testnet" or
  "mainnet" (the signing scheme is the exchange's; the wallet-derived key is HMAC of the wallet key and the label,
  the same on both). A request signed for testnet is therefore valid on mainnet when the same key is registered on
  both. Register different keys: give testnet its own label (`keyLabel`, e.g. `arcus-api-key-testnet`) or a
  generated key.
- **Symbols**: market display names (`BTC-USD`, case-insensitive) or numeric `marketId`; the signed payload needs the
  id, tickSize and stepSize, so the client resolves markets from a 10-minute `GET /v1/markets` cache (`primeMarkets` to
  seed it from a `markets` frame). Spot collateral assets (`SPY-USD-SPOT`, `spotAssetId`) are a separate id namespace.
- **Units**: `quantity` base-asset decimal, `price` USD decimal; signed `p` = price ÷ top-level `tickSize`, `q` =
  quantity ÷ `stepSize`, both exact (`toEngineInt` rejects remainders). `tickTiers` only restrict accepted prices
  (`roundPriceToTick` snaps onto them). `positionTpsl` legs send quantity `"0"`. Withdraw / transfer amounts are integer
  quote quantums (1e9 = $1); spot withdrawals use the asset's base quantums (amount ÷ asset stepSize);
  `adjustIsolatedMargin` takes dollars; `accountTransferUpdates.amount` comes back as a USD decimal string.
- **Market orders**: `orderType MARKET` must be IOC and still carries a protective `price` within 10 % of the mark
  (TP/SL MARKET legs: within 10 % of `stopPrice`). LIMIT prices are also checked against the oracle (`OracleDeviation`).
  Minimum notional $5 (reduce-only exempt). `POST_ONLY` markets reject IOC/FOK/MARKET.
- **TP/SL**: single placeOrder with `tpslType` (op 4); `TAKE_PROFIT` must be reduce-only, `STOP_LOSS` may open a
  position (stop entry). Batch groupings: plain batches reject TPSL rows; partialTpsl/positionTpsl 1–2 legs; entryTpsl one
  entry + 1–2 legs; every batch leg reduce-only. The AsyncAPI also says "Reduce-only non-TPSL orders must be IOC or FOK"
  for WS while the REST schema says reduce-only works with any TIF — not enforced client-side.
- **Timestamps**: `X-Timestamp` / `ct` = Unix **ns** (±30 s of server time; one replay slot per request — the client
  clock is monotonic, +1 ns on collisions). `goodTilTime` = epoch **µs** string, signed as ns (`g` = µs × 1000). List
  windows (`from`/`to`) = µs (≥ 1e14), except `apiKeys` and the affiliate reads (ms). `scheduleCancel.time` = µs, 5 s – 5 min
  ahead. `cancelAllOrders.validUntil`: REST schema says epoch ms, AsyncAPI says unix seconds (passed through as given).
  `/v1/time` and order-body `timestamp` are int64 beyond 2^53 — read from raw text / written as bare integers.
- **Signing**: Scheme 1 for place/cancel/modify (+ batches per element, X-Signature header still required),
  WithdrawV1 (op 5) and TransferV1 (op 6); Scheme 2 for cancelAll / scheduleCancel / setLeverage / adjustIsolatedMargin /
  settleLoan / referral endpoints (WS: action = request type). Only `ad` is lowercased; clientId is case-sensitive.
  Wallet EIP-712 (chainId 4663 / 46630; withdraw/transfer `verifyingContract` = BridgeVault) for createApiKey /
  revokeApiKey and default-mode withdraw / transfer.
- **Accounts**: `(address, accountIndex 0–9)`; API keys are scoped to one index or 255 (all). Account state is public by
  address (REST and WS) — anyone can read it; keys only authorize writes. Mainnet reads of an address without trading
  access answer `403 address not on access whitelist`; access comes from the operator or `affiliate redeem-invite` /
  `affiliate register`.
- **Asynchrony**: order writes answer 202 (ACK) or 200 with best-effort state; the `orders` / `userFills` channels are
  the source of truth. createApiKey is asynchronous (`waitForApiKeyActive`). Transfers / withdrawals answer `PENDING`
  and resolve on `accountTransferUpdates`.
- **Rate limits**: per-IP REST weight bucket 1,500 / min (weights 0–125, list endpoints add per-item weight; order
  writes are free on the IP layer), per-subaccount order (20,000) and cancel (40,000) pools growing with volume;
  `429` bodies carry `reason` (`ip` / `account_empty` / `account_partial`) and `retryAfterMs`, mapped to
  `ExchangeError.code`. WS: 50 connections / IP, 100 subscriptions / socket, 24 h lifetime, close `4408` slow consumer.
  Dead man's switch: 10 auto-fires / UTC day / subaccount, 50 armed switches / wallet.
- **Environments**: `testnet=true` → `api.testnet.arcus.xyz` (same paths and signing; chainId 46630; compression ignored).
  Testnet accounts start empty (`GET /v1/account` 404 until a deposit).

## Excluded

- **Spot Router** (`router.spot.arcus.xyz`, own OpenAPI "v5 Spot Router API", 16 endpoints: gasless swaps across
  arcus/rialto/bebop/0x/LI.FI venues, Permit2 limit orders, gasless spot→perp deposits) — *out of scope*: a separate API
  host and product (a DEX meta-router signing server-built Permit2 payloads), not part of the perps API reference;
  not reachable via `raw` (different host). Candidate for its own module.
- **On-chain BridgeVault deposits / reclaims** (`approve` + `initiateDeposit`, `depositConfig`, `pendingDepositByIndex`,
  `cancelDeposit`; testnet USDG mint + PaxosDepositProxy) — *not in the API*: contract calls on Robinhood Chain that need an
  RPC endpoint (mainnet RPC not documented) and gas. `wallet deposit-info` prints the chain id, BridgeVault and token
  contracts to use; USDG deposits go through the app.
- **Spot RFQ, wrapped tokens, Morpho borrow/earn** — *not in the API* (on-chain products described in concept pages).
- **WebSocket `authenticate`** — *not verifiable*: named in the docs (Scheme 2, action = type) with no payload spec, and
  not required for anything (subscriptions are unauthenticated, posts carry their own signatures).
- **Legacy EIP-191 `personal_sign` for createApiKey / revokeApiKey** — *out of scope*: deprecated, rejected once the
  migration window closes (docs).
- **Earn/staking, copy trading, options, fiat, sub-account creation endpoints** — *not in the API* (subaccounts 0–9
  exist implicitly; transfers between them are covered).

## Verification

- **Unit**: 80 offline tests (`signing.test.ts`, `client.test.ts`, `commands.test.ts`): Scheme 1/2 payloads and signatures,
  EIP-712 typed data, request bodies/URLs/headers, referral writes, amount bounds, CLI flag → payload mapping, CLI dry runs.
- **Live** (`LIVE=1`, public only): 8 tests — every public GET, account-scoped reads for the leaderboard's top address,
  protective market price, WS bbo + `get mids`, and one socket subscribing to all 22 channels with their documented options
  (all acknowledged, no error frame) plus `get` spotAssets / markets / prices / ratelimit.
- **Dry-run sweep**: `SWEEP_ONLY=arcus LIVE=1` — 25 / 25 write commands reached the preview, 0 state-changing requests,
  0 skipped (`__tests__/dry-run.fixture.ts` gives JSON args for the batch commands and cans the position / order reads that
  `order tpsl`, `position close` and `order modify` need). Offline sweep: 0 violations.
- **Signature probes** — testnet, a throwaway wallet generated on the spot (no funds), its wallet-derived
  Ed25519 key; 10 requests on 2026-12-04 (UTC):

  | # | Request | Result | Proves |
  |---|---|---|---|
  | 1 | `POST /v1/createApiKey` (EIP-712 `CreateApiKey(…,nonce,accountIndex)`, 255) | accepted, key ACTIVE in `GET /v1/apiKeys` | EIP-712 createApiKey (signer recovered = wallet) |
  | 2 | `GET /v1/affiliate/code` (Scheme 2 signed GET) | 200 `{code:"",isAffiliate:false}` | Scheme 2 `ts + action` |
  | 3 | `POST /v1/cancelAllOrders` (Scheme 2 with body) | 202 `CANCEL_ALL_ACKNOWLEDGED` | Scheme 2 `ts + action + canonical body` |
  | 4 | `POST /v1/cancelOrder` (op 2, unknown order id) | engine `REJECTED ORDER_NOT_FOUND` | op 2 payload passed gateway auth |
  | 5 | `POST /v1/placeOrder` (op 1, reduce-only MARKET IOC 0.0001 BTC, no position) | engine `REJECTED REDUCE_ONLY_WOULD_INCREASE` | op 1 payload incl. g/p/q/r/s/t |
  | 6 | `POST /v1/modifyOrder` 0.0001 @ 1000 | 400 `InvalidRequest` min notional $5 | inconclusive (validation before auth) |
  | 7 | `POST /v1/modifyOrder` (op 3) 0.001 @ 45000, unknown id | engine `REJECTED ORDER_NOT_FOUND` | op 3 payload |
  | 8 | `POST /v1/transfer` TransferV1 amount 1 | 400 min 1e9 quantums | inconclusive (validation before auth) |
  | 9 | `POST /v1/transfer` TransferV1 (op 6) $1, 0 → 1 | 202 `PENDING`, then `REJECTED_INSUFFICIENT_COLLATERAL` | TransferV1 payload; nothing moved |
  | 10 | `POST /v1/revokeApiKey` (EIP-712 nonce type, 255) | 200 `revokedAt`, key list empty | EIP-712 revokeApiKey; cleanup |

  Not probed: wallet EIP-712 `Withdraw` / `SpotAssetWithdraw` / `Transfer`, WithdrawV1 (needs an operator-granted
  permission), batches (per-element payloads are the probed single payloads), WS posts (same payloads/signers).
