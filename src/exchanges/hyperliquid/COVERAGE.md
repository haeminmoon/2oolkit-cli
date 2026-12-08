# Hyperliquid coverage

Audited 2026-12-05 against the official docs, read as raw Markdown (`<page>.md`) from
<https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api>: Notation, Asset IDs, Tick and lot size, Nonces and API
wallets, Info endpoint (+ Perpetuals, Spot), Exchange endpoint, Websocket (+ Subscriptions, Post requests, Timeouts and
heartbeats), Error responses, Signing, Rate limits and user limits, Activation gas fee, Optimizing latency, Priority fees, USDC,
HIP-1/2/3/4 deployer pages, HyperCore <> HyperEVM transfers; plus Trading → Order types, TP/SL, Builder codes.
Signing reference: official Python SDK `hyperliquid-dex/hyperliquid-python-sdk@8d8e554` (2026-12-03), `utils/signing.py`,
`exchange.py`. Where the Python SDK is silent, the docs-linked TypeScript SDK `nktkas/hyperliquid@db80d59` was used and the
result confirmed by a testnet probe.

Legend: **vec** fixed signing vector (Python SDK test suite, or computed with the Python SDK) · **probe** testnet
signer-recovery probe (see Verification) · **unit** offline test of request body / flag mapping · **live** public endpoint hit
by `LIVE=1` tests or a CLI smoke run · **sweep** dry-run sweep reached the preview with no state-changing request.

## Info endpoint (`POST /info`, unsigned; any address can be read)

Every body below is unit-tested against the documented parameters (`info.test.ts`); "live" marks a real public call.
All user reads take the *account* address (master, sub-account or vault), never an API wallet's — docs: Info endpoint → User
address. CLI reads accept `--user`; default is the configured `subAccountAddress`, else `walletAddress`, else the key's address.

### Info endpoint page

| type (params) | client method | CLI | verified |
|---|---|---|---|
| allMids (dex?) | `allMids(dex?)` | `market mids [--dex]` | live |
| openOrders (user, dex?) | `openOrders(user?, dex?)` | `order open --basic [--dex]` | unit, live |
| frontendOpenOrders (user, dex?) | `frontendOpenOrders(user?, dex?)` | `order open [--dex]` | live |
| userFills (user, aggregateByTime?) | `userFills({aggregateByTime}, user?)` | `order fills [--aggregate]` | unit, live |
| userFillsByTime (user, startTime, endTime?, aggregateByTime?) | `userFillsByTime(range, user?)` | `order fills --start [--end]` | unit |
| userRateLimit (user) | `userRateLimit(user?)` | `account rate-limit` | live |
| orderStatus (user, oid u64 \| cloid) | `orderStatus(oid, user?)` | `order status <oid\|cloid>` | unit |
| l2Book (coin, nSigFigs 2-5?, mantissa 1\|2\|5 only with nSigFigs 5) | `l2Book(coin, {nSigFigs, mantissa})` | `market orderbook <coin> [--sig-figs --mantissa]` (validated) | unit, live |
| candleSnapshot (req {coin, interval, startTime, endTime}) | `candleSnapshot(req)`, `candleSnapshotPaginated(req, n)` | `market candles <coin> [-i --limit --start --end]` | live |
| maxBuilderFee (user, builder) | `maxBuilderFee(builder, user?)` | `account builder-fee [--builder]` | live |
| historicalOrders (user) | `historicalOrders(user?)` | `order history` | live |
| userTwapSliceFills (user) | `userTwapSliceFills(user?)` | `twap fills` | live |
| subAccounts (user) | `subAccounts(user?)` | `subaccount list` | live |
| vaultDetails (vaultAddress, user?) | `vaultDetails(vault, user?)` | `vault details <address> [--user]` | live |
| userVaultEquities (user) | `userVaultEquities(user?)` | `vault equities` | live |
| userRole (user) | `userRole(user?)` | `account role` | live |
| portfolio (user) | `portfolio(user?)` | `account portfolio` | live |
| referral (user) | `referral(user?)` | `account referral` | live |
| userFees (user) | `userFees(user?)` | `account fees` | live |
| delegations (user) | `delegations(user?)` | `account delegations` | unit, live |
| delegatorSummary (user) | `delegatorSummary(user?)` | `account staking` | unit, live |
| delegatorHistory (user) | `delegatorHistory(user?)` | `account staking-history` | unit, live |
| delegatorRewards (user) | `delegatorRewards(user?)` | `account staking-rewards` | unit, live |
| userDexAbstraction (user) | `userDexAbstraction(user?)` | `account dex-abstraction` | live |
| userAbstraction (user) | `userAbstraction(user?)` | `account abstraction` | live |
| borrowLendUserState (user) | `borrowLendUserState(user?)` | `account borrow-lend` | unit, live |
| borrowLendReserveState (token) | `borrowLendReserveState(token)` | `market lend-reserves <token>` | unit, live |
| allBorrowLendReserveStates | `allBorrowLendReserveStates()` | `market lend-reserves` | unit, live |
| approvedBuilders (user) | `approvedBuilders(user?)` | `account approved-builders` | live |

### Perpetuals page

| type (params) | client method | CLI | verified |
|---|---|---|---|
| perpDexs | `perpDexs()` | `market dexs` | live |
| meta (dex?) | `meta(dex?)` | `market meta [--dex --full]` | live |
| metaAndAssetCtxs (dex?) | `metaAndAssetCtxs(dex?)` | `market meta-ctxs [--dex]`, `market ticker <coin>` | live |
| clearinghouseState (user, dex?) | `clearinghouseState(user?, dex?)` | `account state [--dex]`, `position list [--dex \| --all-dexes]` | live |
| userFunding (user, startTime, endTime?) | `userFunding(range, user?)` | `position funding [--start --end]` | live |
| userNonFundingLedgerUpdates (user, startTime, endTime?) | `userNonFundingLedgerUpdates(range, user?)` | `wallet history [--type --start --end]` | live |
| fundingHistory (coin, startTime, endTime?) | `fundingHistory({coin, startTime, endTime})` | `market funding-history <coin>` | live |
| predictedFundings | `predictedFundings()` | `market predicted-fundings` | live |
| perpsAtOpenInterestCap (dex?) | `perpsAtOpenInterestCap(dex?)` | `market oi-cap [--dex]` | live |
| perpDeployAuctionStatus | `perpDeployAuctionStatus()` | `market perp-deploy-auction` | live |
| activeAssetData (user, coin) | `activeAssetData(coin, user?)` | `position asset-data <coin>` | live |
| perpDexLimits (dex ≠ "") | `perpDexLimits(dex)` | `market dex-limits <dex>` | live |
| perpDexStatus (dex) | `perpDexStatus(dex)` | `market dex-status [dex]` | live |
| allPerpMetas | `allPerpMetas()` | `market all-metas` | live |
| perpAnnotation (coin) | `perpAnnotation(coin)` | `market annotation <coin>` | live |
| perpCategories | `perpCategories()` | `market categories` | live |
| perpConciseAnnotations | `perpConciseAnnotations()` | `market concise-annotations` | live |

### Spot page (incl. outcomes)

| type (params) | client method | CLI | verified |
|---|---|---|---|
| spotMeta | `spotMeta()` | `market spot-meta [--tokens]` | live |
| spotMetaAndAssetCtxs | `spotMetaAndAssetCtxs()` | `market spot-ctxs`, `market ticker <spot>` | live |
| spotClearinghouseState (user) | `spotClearinghouseState(user?)` | `account balances` | live |
| spotDeployState (user) | `spotDeployState(user?)` | `market spot-deploy-state` | unit, live |
| spotPairDeployAuctionStatus | `spotPairDeployAuctionStatus()` | `market spot-deploy-auction` | live |
| tokenDetails (tokenId, 34-char hex) | `tokenDetails(tokenId)` | `market token <id\|name>` | live |
| outcomeMeta | `outcomeMeta()` | `outcome list` | live |
| outcomeTemplates | `outcomeTemplates()` | `outcome templates` | live |
| settledOutcome (outcome) | `settledOutcome(outcome)` | `outcome settled <outcome>` | live |
| outcomeDeployerLimits (venue) | `outcomeDeployerLimits(venue)` | `outcome deployer-limits <venue>` | unit |

### Other documented / SDK info requests

| type | source | client method | CLI | verified |
|---|---|---|---|---|
| gossipPriorityAuctionStatus | docs: Priority fees | `gossipPriorityAuctionStatus()` | `market priority-auction` | live |
| userStarState (user) | docs: HIP-3 deployer actions → User star state | `userStarState(user?)` | `account star-state` | unit, live |
| recentTrades (coin) | named on Rate limits page; body per SDKs | `recentTrades(coin)` | `market trades <coin>` | live |
| twapHistory (user) | named on Rate limits page | `twapHistory(user?)` | `twap history` | live |
| userTwapSliceFillsByTime (user, startTime, endTime?) | named on Rate limits page | `userTwapSliceFillsByTime(range, user?)` | `twap fills --start` | live |
| exchangeStatus | named on Rate limits page | `exchangeStatus()` | `market exchange-status` | live |
| extraAgents (user) | Python SDK `info.py` | `extraAgents(user?)` | `account agents` | live |
| userToMultiSigSigners (user) | Python SDK `info.py` | `userToMultiSigSigners(user?)` | `account multisig-signers` | live |
| leadingVaults (user) | TS SDK | `leadingVaults(user?)` | `vault leading` | live |
| anything else | — | `info(body)` | `raw POST /info --params '{…}'` | live |

Asset resolution (docs: Asset IDs): `resolveAsset(coin)` — perp = `meta` index; HIP-3 `dex:COIN` = 100000 + perpDexs index ×
10000 + meta index; spot `PURR/USDC`, `HYPE/USDC` (base/quote token names, matched in spotMeta) or `@index` = 10000 + spot index;
outcome `#<10·outcome+side>` = 100000000 + encoding (side 0/1 only). Cached per client. unit + live.

## Exchange endpoint (`POST /exchange`, signed)

L1 = phantom agent (`keccak(msgpack(action) ‖ nonce ‖ vault ‖ [expiresAfter])` → EIP-712 `Agent{source a|b, connectionId}` in
`Exchange/1/1337`). User-signed = EIP-712 `HyperliquidTransaction:<Name>` in `HyperliquidSignTransaction/1/<signatureChainId>`.
Every CLI write prints a dry-run preview of the exact action unless `--yes`. "vault" = accepts `vaultAddress` (sub-account/vault).

| action (docs section) | sig | vault | client method | CLI | verified |
|---|---|---|---|---|---|
| order (limit Gtc/Alo/Ioc, trigger tp/sl, cloid, grouping na/normalTpsl/positionTpsl/`{p}`, builder b/f/s) | L1 | ✓ | `order(specs, {grouping, builder})`, `limitOrder`, `marketOrder`, `marketClose` | `order create` (+`--tp/--sl`, `--priority`), `order batch [--priority]`, `position close`, `position tpsl` | vec, probe, unit, sweep |
| cancel (+ `f` only when fast) | L1 | ✓ | `cancel`, `cancelAll` | `order cancel --oid [--fast]`, `order cancel-all [--dex --all-dexes -s]` | unit, probe (with vault + expiresAfter), sweep |
| cancelByCloid (+ `f`) | L1 | ✓ | `cancelByCloid` | `order cancel --client-id [--fast]` | unit, sweep |
| scheduleCancel (time? ≥ now+5s) | L1 | ✓ | `scheduleCancel(time?)` | `order schedule-cancel --in\|--at\|--clear` | vec, sweep |
| modify (oid \| cloid, `a` only when always_place) | L1 | ✓ | `modify` | `order modify [--always-place]` (trigger/IOC need it) | unit, sweep |
| batchModify | L1 | ✓ | `batchModify` | `order batch-modify --modifies <json>` | unit, sweep |
| updateLeverage (asset, isCross, int leverage) | L1 | ✓ | `updateLeverage` | `position leverage --mode cross\|isolated` | unit, sweep |
| updateIsolatedMargin (ntli = ±USD·1e6) | L1 | ✓ | `updateIsolatedMargin` | `position add-margin / remove-margin` | vec (negative ntli), sweep |
| topUpIsolatedOnlyMargin (asset, leverage float string) | L1 | ✓ | `topUpIsolatedOnlyMargin` | `position target-leverage` | unit, sweep |
| sendAsset | user | — | `sendAsset` | `wallet send-asset` | unit (recover), sweep |
| agentSendAsset (nonce inside the action) | L1 | — | `agentSendAsset` | `wallet send-asset --agent` | vec, probe, sweep |
| sendToEvmWithData | user | — | `sendToEvmWithData` | `wallet send-to-evm-with-data` | vec, probe, unit, sweep |
| usdSend | user | — | `usdSend` | `wallet usd-send` | vec, probe, unit, sweep |
| spotSend | user | — | `spotSend` | `wallet spot-send` | unit (recover), sweep |
| withdraw3 | user | — | `withdraw` | `wallet withdraw` | vec, sweep |
| usdClassTransfer (`"<amt> subaccount:<addr>"`) | user | — | `usdClassTransfer` | `wallet transfer --to perp\|spot [--sub-account]` | unit (recover), sweep |
| vaultTransfer (usd = USD·1e6) | L1 | — | `vaultTransfer` | `vault deposit / withdraw` | unit, sweep |
| hip3LiquidatorTransfer (ntl % 1e9 == 0) | L1 | — | `hip3LiquidatorTransfer` | `vault backstop-transfer` | unit, sweep |
| approveAgent (name, ` valid_until <ms>` ≤ 180 d) | user | — | `approveAgent` | `account approve-agent --address\|--generate [--name --valid-until]` | unit (recover), probe (unnamed), sweep |
| approveBuilderFee (maxFeeRate "x%") | user | — | `approveBuilderFee` | `account approve-builder-fee`, auto-setup | probe, unit, sweep |
| twapOrder (m 5-10080) | L1 | ✓ | `twapOrder` | `twap create` | unit, sweep |
| twapCancel | L1 | ✓ | `twapCancel` | `twap cancel` | unit, sweep |
| trailingStop | L1 | ✓ | `trailingStop` | `order trailing-stop` | vec, probe, sweep |
| reserveRequestWeight (destination skipped when unset) | L1 | — | `reserveRequestWeight` | `account reserve-weight` | unit, sweep |
| noop | L1 | ✓ | `noop` | `order invalidate-nonce [--nonce]` | unit, sweep |
| userDexAbstraction (deprecated) | user | — | `setUserDexAbstraction` | `account set-dex-abstraction` | unit (recover), sweep |
| agentEnableDexAbstraction (deprecated) | L1 | ✓ | `agentEnableDexAbstraction` | `account set-dex-abstraction --agent` | unit, sweep |
| userSetAbstraction | user | — | `userSetAbstraction` | `account set-abstraction <mode>` | unit (recover), sweep |
| agentSetAbstraction (i/u/p) | L1 | ✓ | `agentSetAbstraction` | `account set-abstraction <mode> --agent` | unit, sweep |
| userOutcome split / merge / mergeQuestion / negate | L1 | — | `userOutcome` | `outcome split / merge / merge-question / negate` | unit, sweep |
| claimRewards | L1 | — | `claimRewards` | `account claim-rewards` | unit, sweep |
| gossipPriorityBid (docs: Priority fees) | L1 | — | `gossipPriorityBid` | `account priority-bid` | vec, probe, unit, sweep |
| createSubAccount *(Python SDK)* | L1 | — | `createSubAccount` | `subaccount create` | vec, sweep |
| subAccountTransfer *(Python SDK)* | L1 | — | `subAccountTransfer` | `subaccount transfer` | vec, sweep |
| subAccountSpotTransfer *(Python SDK)* | L1 | — | `subAccountSpotTransfer` | `subaccount spot-transfer` | unit, sweep |
| setReferrer *(Python SDK)* | L1 | — | `setReferrer` | `account set-referrer`, auto-setup | unit, sweep |
| any action | either | ✓ | `postAction(action, opts)` (user-signed when its type is registered, else L1) | `raw POST /exchange --params '<action>' --private`, or a pre-signed body without `--private` | sweep |

Registered user-signed types (also signable through `raw --private`): usdSend, spotSend, withdraw3, usdClassTransfer, sendAsset,
approveAgent, approveBuilderFee, userDexAbstraction, userSetAbstraction, sendToEvmWithData, cDeposit, cWithdraw, tokenDelegate,
convertToMultiSigUser. Error envelopes: `{status:"err", response}` → `ExchangeError`; `{status:"ok", response}` → `response`;
CLI write commands exit non-zero when every per-order status is `{error}` (docs: Error responses — batch pre-validation returns
one error for the whole batch); HTTP errors → `ExchangeError(status, body)`.

## WebSocket (`wss://api.hyperliquid.xyz/ws`, testnet `wss://api.hyperliquid-testnet.xyz/ws`)

`HyperliquidWsClient`: subscribe / unsubscribe with channel routing (`userEvents` → channel `user`; `activeAssetCtx` →
`activeAssetCtx` | `activeSpotAssetCtx`), `{"method":"ping"}` every 50 s (server closes after 60 s idle), reconnect with
backoff + resubscribe, raw-DEFLATE+base64 decoding (`fastAssetCtxs`, `pac`, `sac`, `l2` diffs under `c`), post requests
(`post`, `postInfo`, `postAction` with a body from `client.signL1 / signUserSigned`; `{type:"error"}` rejects).

| subscription (params) | CLI | verified |
|---|---|---|
| trades (coin), l2Book (coin, nSigFigs?, mantissa?), l2 (c, s?, m?), bbo (coin), activeAssetCtx (coin), candle (coin, interval) | `stream trades / orderbook / l2 / bbo / asset-ctx / candles <coin>` | live (trades, l2), unit (routing) |
| allMids (dex?), fastAssetCtxs, pac, sac, allDexsAssetCtxs, outcomeMetaUpdates | `stream mids / fast-ctxs / perp-ctxs / spot-ctxs / all-dexs-ctxs / outcomes` | live (fast-ctxs decode), unit (doc decode vector) |
| notification, webData3, twapStates (dex?), clearinghouseState (dex?), openOrders (dex?), orderUpdates, userEvents, userFills (aggregateByTime?), userFundings, userNonFundingLedgerUpdates, activeAssetData (perps only), userTwapSliceFills, userTwapHistory, spotState (isPortfolioMargin?), allDexsClearinghouseState | `stream user <channel> [--user --coin --dex --aggregate --portfolio-margin]` (`--dex` only for twapStates / clearinghouseState / openOrders) | live (userFills, clearinghouseState) |
| any | `stream subscribe '<json>'` | live |
| post (info / action) | library only (`ws.postInfo`, `ws.postAction`) | live (postInfo l2Book) |

## Settings (`2oolkit config set hyperliquid <key>`)

`privateKey` (HYPERLIQUID_WALLET_PRIVATE_KEY, secret), `walletAddress` (HYPERLIQUID_WALLET_ADDRESS; required when the key is an API
wallet), `subAccountAddress` (HYPERLIQUID_SUB_ACCOUNT_ADDRESS; default `vaultAddress` and reader), `env` mainnet|testnet,
`builderAddress` / `builderFee` (0–1000) / `builderMaxFeeRate` (≤ 1%, must cover `builderFee`) — defaults 0x49f9…c828 / 10 / 0.01%, `referralCode`
(MOON333, `none` disables), `autoSetup` (true).

## Not in the official docs

- **Auto-setup (2oolkit default, not an exchange rule)** — before the first `--yes` order of a process the client checks
  `maxBuilderFee` and, if below the attached fee, sends `approveBuilderFee` for `builderMaxFeeRate` (0.01% — the fee itself, nothing above it) with the master key; and
  if `referral.referredBy` is empty, sends `setReferrer` with `MOON333` (`ensureSetup`). Kept per project policy (README
  "Builder codes and fees": builder/referral defaults stay, exposed as settings; `autoSetup false`, `builderAddress none`,
  `referralCode none` turn them off). It runs only after
  `confirmWrite` passed: a dry run makes no `maxBuilderFee`/`referral` read and no signature (`wire.test.ts` counts
  `SigningKey.sign` calls and requests), and `account setup` previews the plan without sending. The dry-run note says it will run.
  Note: the docs (Optimizing latency) say non-trading actions such as these deprioritise the account's actions until committed.
- **Builder default** 0x49f9293df6c85a86dacc2677032a92d86c7bc828, fee 10 (= 1 bp = 0.01%) — 2oolkit default, disclosed in the
  README section "Builder codes and fees"
  (`DEFAULT_BUILDER_ADDRESS` / `DEFAULT_BUILDER_FEE`).
- **Unapproved builder is dropped, not sent** — 2oolkit behaviour: the configured builder is attached only when `maxBuilderFee`
  of the charged account (sub-account/vault when trading for one) ≥ fee, so API-wallet keys (which cannot sign
  approveBuilderFee) still trade. Unit-tested.
- **signatureChainId** 0xa4b1 on mainnet / 0x66eee on testnet — 2oolkit default (`SIGNATURE_CHAIN_IDS`); the Python SDK always
  uses 0x66eee. Docs: "the chain used when signing" (any chain); probe accepted 0x66eee on testnet.
- **Server canonicalises decimals before hashing** — live probe 2026-12-05: an order signed with `"30000"` but sent with
  `"30000.0"` still recovered the signer. Signing must therefore use the canonical (trimmed) form, which the SDK's
  `float_to_wire` and this module's `toWire` produce.
- **Market orders** = IOC at mid ± 5% rounded to 5 significant figures / max decimals — Python SDK `_slippage_price`,
  `market_open`, `market_close`; integer prices with > 5 digits are rounded to an integer (docs allow any integer price).
- **Candle pagination** walking back from `endTime` — design choice (`candleSnapshotPaginated`).
- **Info requests outside the info pages**: `extraAgents`, `userToMultiSigSigners` (Python SDK `info.py`); `leadingVaults`
  (TS SDK); `recentTrades`, `twapHistory`, `userTwapSliceFillsByTime`, `exchangeStatus` (named only on the Rate limits page).
- **Actions only in the Python SDK**: `createSubAccount`, `subAccountTransfer`, `subAccountSpotTransfer`, `setReferrer`
  (vectors from the SDK test suite).
- **EIP-712 field lists only in the TS SDK**: `sendToEvmWithData` (testnet probe: signer matched), `cDeposit`, `cWithdraw`.
- **WebSocket**: channel `activeSpotAssetCtx` for spot `activeAssetCtx` subscriptions (Python SDK `websocket_manager.py`);
  50 s ping interval (docs only give the 60 s idle timeout).
- **`subAccountAddress`** setting as default `vaultAddress` and reader (2oolkit behaviour). The address is sent only
  with the action types that take one; for any other action a dry run says that it acts on the main account.
- **`account approve-builder-fee` with the builder turned off** (`builderAddress none`) approves nothing by default:
  it needs `--builder <address>`. The built-in builder is not a fallback for someone who switched it off.
- **`approve-agent --generate`** creates the agent key locally (Python SDK `approve_agent` does the same).

## Exchange-specific semantics

- **Symbols**: perps by `meta` name (`BTC`, `kPEPE`); HIP-3 perps `dex:COIN` (`xyz:CL`); spot `PURR/USDC`, `BASE/QUOTE` by token
  names, or `@<spot index>` (`@107` = HYPE/USDC on mainnet; ids differ on testnet); outcomes `#<10·outcome+side>`. UI names can be
  remapped (`BTC/USDC` in the app = `UBTC/USDC` on HyperCore).
- **Units**: sizes in base units (`szDecimals` lot), prices ≤ 5 significant figures and ≤ 6 − szDecimals decimals (perps) or
  8 − szDecimals (spot); integer prices always valid. Limit prices/sizes are validated before signing (`--round` rounds instead).
  Outcome prices/sizes are passed through. Minimum order value $10 (10 quote tokens on spot). USD amounts in `ntli`/`usd`/`ntl`
  are integers with 6 decimals.
- **Market orders** do not exist natively: IOC limit at mid ± slippage (default 5%; `--slippage`). Stop/TP market triggers
  carry a limit = trigger ± slippage unless `-p` is given. Bracket TP/SL use grouping `normalTpsl` (children placed only when
  the parent fully fills); `position tpsl` uses `positionTpsl` sized to the current position.
- **Priority** grouping `{p}` (rate p/1e8, ≤ 100%): every order IOC, or every order a non-reduce-only ALO; never outcomes;
  charged from undelegated staking balance (needs ≥ 10 HYPE delegatable).
- **Modify** without `always_place` only accepts a non-trigger ALO or a non-executable GTC (the client rejects trigger/IOC offline).
- **TWAP** 5 minutes to 7 days, suborders every ≥ 30 s, ±20% randomisation, max 3% slippage per suborder.
- **Builder fee** `f` in tenths of a bp, ≤ 0.1% on perps and ≤ 1% on spot; not charged on the buying side of spot trades; ≤ 10
  active approvals per user; approveBuilderFee must be signed by the main wallet.
- **Nonces**: per signer, the 100 highest are kept; a new nonce must exceed the smallest and be unused, within (T − 2 d, T + 1 d).
  The client issues monotonic millisecond nonces per instance; use one API wallet per process / sub-account.
  `expiresAfter` (ms) is available on L1 actions (`--expires-after`); stale actions cost 5× rate limit; user-signed actions do
  not support it.
- **API wallets** only sign: reads must use the account address. User-signed actions (transfers, withdrawals, approvals) need
  the master key; the client refuses them for an API-wallet key. Agents can be pruned; do not reuse agent addresses.
- **Sub-accounts / vaults** have no keys: the master (or its API wallet) signs with `vaultAddress` on vault-capable actions.
  `usdClassTransfer` addresses a sub-account by appending ` subaccount:<addr>` to the amount.
- **Rate limits**: per IP 1200 weight/min (exchange 1 + ⌊batch/40⌋; info 2/20/60 by type, more for large responses); per
  address 1 request per 1 USDC traded + 10 000 buffer (cancels get extra headroom); WebSocket ≤ 10 connections, ≤ 1000
  subscriptions, ≤ 10 unique users, ≤ 2000 messages/min, ≤ 100 in-flight posts. HTTP 429 surfaces as `ExchangeError` (status 429).
- **Environments**: mainnet `api.hyperliquid.xyz`, testnet `api.hyperliquid-testnet.xyz`; L1 `source` "a"/"b",
  `hyperliquidChain` "Mainnet"/"Testnet". New accounts pay 1 quote token activation gas on their first inbound transfer.
- **Deposits**: no deposit API; USDC arrives via CCTP or the legacy Arbitrum bridge (min 5 USDC, `wallet deposit-info`).
  Withdrawals (`withdraw3`) take ~5 min, $1 fee, cannot be cancelled. Core → EVM spot transfers are `sendAsset` to the token's
  system address (0x20…<index>, HYPE 0x2222…2222).

## Excluded

- Staking actions `cDeposit`, `cDeposit2`, `cWithdraw`, `tokenDelegate` — *out of scope (reachable via raw)*; the user-signed ones
  are registered so `raw POST /exchange --private` signs them correctly. Staking reads are implemented.
- Validator / governance: `validatorL1Stream`, `authorizeAqav2Role`, `CSignerAction`, `CValidatorAction` — *out of scope
  (reachable via raw)*.
- Deployer actions: HIP-1/2 `spotDeploy*`, HIP-3 `perpDeploy*` (incl. HIP-3* star operations, oracle, OI caps, deployment fees),
  HIP-4 `outcomeDeploy*` / `activateOutcomeDeployer`, `requestEvmContract` / `finalizeEvmContract` — *out of scope (reachable via
  raw)*. Their info reads (`spotDeployState`, `outcomeDeployerLimits`, `userStarState`, auctions) are implemented.
- Multi-sig: `convertToMultiSigUser` (registered for raw signing), `multiSig` envelopes — *out of scope (reachable via raw)*;
  `userToMultiSigSigners` is implemented.
- `evmUserModify` (big blocks), CoreWriter, HyperEVM JSON-RPC — *out of scope*.
- TS-SDK-only actions absent from the official docs and the Python SDK: `subAccountModify`, `registerReferrer`, `setDisplayName`,
  `createVault`, `vaultModify`, `vaultDistribute`, `borrowLend`, `userPortfolioMargin`, `linkStakingUser`, `spotUser`, and TWAP
  `details` (trigger / max-min price) — *not in the API docs (reachable via raw --private as L1 actions)*.
- Deposit address API, withdrawal cancel, hedge mode, API-key creation beyond agent wallets — *not in the API*.
- Explorer API, node data, S3 archives (`builder_fills`, …) — *out of scope*.

## Verification

- Offline: 148 tests (`info` 68 — every info body against the documented parameters; `wire` 28; `builders` 20; `client` 16;
  `signing` 16). Signing vectors: the Python SDK test-suite vectors (`signing.test.ts`), plus 9 computed with the Python SDK (`wire.test.ts` V1–V9: float-normalised order with builder, ALO+cloid+trigger with vault and
  expiresAfter on testnet, gossipPriorityBid, trailingStop, negative ntli, agentSendAsset, sendToEvmWithData, tokenDelegate,
  cDeposit). "Signed == sent" tests recover the signer from the parsed request JSON (L1, L1 with vault + expiresAfter,
  user-signed) and check the CLI dry-run preview equals the action later sent with `--yes`.
- Live (`LIVE=1`, public only): 8 tests — meta/mids/contexts, asset resolution incl. HIP-3/spot, tick-valid market prices,
  book/trades/candles/funding, address reads, staking/borrow-lend/deployer reads, WebSocket trades + postInfo, fastAssetCtxs
  decode. CLI smoke runs for the new reads and `stream fast-ctxs`, `stream l2`.
- Dry-run sweep (`SWEEP_ONLY=hyperliquid`): 43/43 write commands reached their preview with `LIVE=1`, 0 violations offline and live, 0 skips.
  `position close`, `position tpsl`, `order cancel-all` get canned `clearinghouseState` / `frontendOpenOrders` via a matcher that
  keys on the issuing client method (every read shares `POST /info`); all other reads went to the real API.
- Signature probes, 2026-12-05, testnet `api.hyperliquid-testnet.xyz`, fresh in-memory wallets, no funds (10 requests):

  | # | action (sent through the client) | reply | result |
  |---|---|---|---|
  | 1 | L1 order, builder + cloid, given as "30000.0"/"0.0010" | User or API Wallet `<probe wallet>` does not exist | signer match |
  | 2 | L1 cancel with vaultAddress + expiresAfter | same | signer match |
  | 3 | L1 trailingStop | same | signer match |
  | 4 | L1 agentSendAsset | same | signer match |
  | 5 | L1 gossipPriorityBid | same | signer match |
  | 6 | user-signed usdSend (0x66eee, Testnet) | Must deposit before performing actions. User: `<probe wallet>` | signer match |
  | 7 | user-signed approveBuilderFee | same | signer match |
  | 8 | user-signed approveAgent, unnamed | same | signer match |
  | 9 | user-signed sendToEvmWithData (TS SDK field list) | same | signer match |
  | 10 | control: signed "30000", sent "30000.0" (a second wallet generated on the spot) | User or API Wallet `<second wallet>` does not exist | signer match → server canonicalises decimals |
