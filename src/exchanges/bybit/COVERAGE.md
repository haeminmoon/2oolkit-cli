# Bybit V5 — coverage

Spec: <https://bybit-exchange.github.io/docs/v5/intro>, audited against the docs' source repo
(`github.com/bybit-exchange/docs`, commit `617841e`, 2026-12-04: every `docs/v5/**/*.mdx` page, `sidebars.js`,
`changelog/v5.mdx`, `enum.mdx`, `error.mdx`) and the official signing examples
(`github.com/bybit-exchange/api-usage-examples`, `V5_demo/api_demo/Encryption_HMAC.*`, `Encryption_RSA.py`).
Production fixes are listed under "Not in the official docs".

Verification legend: **L** live call against the mainnet public API (`LIVE=1` tests and/or CLI smoke run) ·
**U** unit test (request building / signing / mocked fetch) · **D** reached its preview in the dry-run sweep with zero
requests sent · **K** needs API keys — not callable here (the signed request shape is covered by the transport tests).

## Inventory (docs → code)

The docs publish 469 REST operations (unique method + path, `<APIEndpoint>` of every page). 251 are implemented;
the other 218 are excluded below by product line (earn, loans, broker, fiat, …). Before this audit 160 were
implemented.

| Docs area (folder) | Documented | Implemented | Notes |
|---|---|---|---|
| Market (+ announcements, system status) | 28 | 28 | options endpoints added (historical volatility, new delivery price, option base coins, corporate actions) |
| Trade (order) + strategy orders | 13 + 4 | 17 | + WebSocket order entry (6 ops) |
| Bots (under Trade) | 18 | 18 | added |
| Position | 12 | 12 | closed options positions added |
| Account (incl. coin greeks) | 29 | 29 | option asset info, coin greeks added |
| Demo trading | 2 | 2 | |
| Asset (incl. convert, small balances, portfolio margin) | 45 | 38 | fiat-convert (7) excluded |
| User (sub accounts, API keys, TradFi agreement) | 17 | 15 | referral code / invitations (2) excluded |
| Spot margin trade (UTA) | 25 | 25 | |
| RFQ trading | 16 | 16 | added |
| Event trading (market makers) | 10 | 10 | added |
| Web3 / Alpha: trade, prediction, farm | 10 + 17 + 8 | 27 | farm (earn) excluded |
| Pre-upgrade | 6 | 6 | added |
| Rate limit for Pros / institution connection | 4 + 3 | 7 | added |
| Abandoned endpoints | 16 | 1 | `set-tpsl-mode` kept, the rest excluded |
| Spread trading | 12 | 0 | suspended 2026-12-01 |
| Earn / finance (78), crypto loan (10 + 29), institutional loan (9), broker (11), affiliate (3), referral (4), card (8), file (2), TM on-chain (3), leveraged tokens (5), RWA stocks (9), tax (3) | 174 | 0 | excluded |
| **Total** | **469** | **251** | 218 excluded |

WebSocket: every documented public topic (spot / linear / inverse / option / rfq / event channels + `system.status`),
every private topic and all six order-entry ops are reachable (tables below).

## Auth, transport, errors

| Feature | Where | Verified |
|---|---|---|
| HMAC-SHA256 hex over `timestamp + apiKey + recvWindow + (GET queryString \| POST jsonBody)` (docs /v5/guide) | `signing.ts` `signMessage`, `buildRestAuthHeaders` | U (docs sign strings + full-request vectors; expected values from `openssl dgst -sha256 -hmac`) |
| RSA-SHA256 PKCS#1 v1.5 → base64 for self-generated keys (official `Encryption_RSA.py`); PEM auto-detected, literal `\n` and bare base64 accepted | `signing.ts` | U (fixed vectors from `openssl dgst -sha256 -sign … \| base64`, GET query + POST body + docs sign string; verify with the public key) |
| Headers `X-BAPI-API-KEY / -TIMESTAMP / -RECV-WINDOW / -SIGN` + `X-BAPI-SIGN-TYPE: 2` (sent by every official V5 example) | `buildRestAuthHeaders` | U |
| Signed bytes = sent bytes: GET query sorted, empty values dropped, values `encodeURIComponent`-encoded (`No VIP` → `No%20VIP` as the docs require) and signed in that form; POST body = the signed compact JSON; GET never has a body | `buildSignedQuery`, `buildSignedBody`, `requestEnvelope` | U (vectors through the client for HMAC and RSA) |
| `nextPageCursor` sent back verbatim (already percent-encoded) | `buildSignedQuery` | U, L (cursor round trip) |
| Envelope `retCode ≠ 0` → `BybitApiError` (an `ExchangeError`; `retCode`, `retExtInfo`, `result`); non-2xx carrying a retCode body → same; empty-body 401 → `HttpError` | `client.ts` | U |
| Rate-limit headers `X-Bapi-Limit / -Status / -Reset-Timestamp` (docs /v5/rate-limit) → `client.lastRateLimit` | `client.ts` | U |
| Clock sync (`syncServerTime`, `timeOffsetMs`); docs window `server_time − recv_window ≤ timestamp < server_time + 1000` | `client.ts` | U, L |
| Hosts: mainnet / testnet / demo (`api-demo.bybit.com`), regional hosts from the guide, WS host override | `constants.ts`, `ws.ts` | U |
| WS auth `{"op":"auth","args":[apiKey, expires, sign("GET/realtime"+expires)]}` (HMAC + RSA) | `buildWsAuthMessage` | U |
| Error codes branched on (docs /v5/error): 10001-10006, 10010, 10016, 10028, 110001/7/8/10/17/24/25/26/28/43/72/94, 34040, 20006, 10019 | `BYBIT_ERROR` | doc check |
| Sub-APIs `client.rfq`, `client.event`, `client.bot`, `client.alpha` share the same transport | `rfq.ts`, `event.ts`, `bot.ts`, `alpha.ts` | U |

## Market (public)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/market/time | `getServerTime` | `market time` | L |
| GET /v5/market/kline (spot / linear / inverse) | `getKline` | `market kline` | L |
| GET /v5/market/mark-price-kline (linear / inverse / option) | `getMarkPriceKline` | `market kline --price-type mark` | L (linear + option) |
| GET /v5/market/index-price-kline (linear / inverse) | `getIndexPriceKline` | `market kline --price-type index` | L |
| GET /v5/market/premium-index-price-kline (linear) | `getPremiumIndexPriceKline` | `market kline --price-type premium` | L |
| GET /v5/market/instruments-info (all four categories; option `baseCoin`, `All`) | `getInstrumentsInfo`, `getAllInstruments`, `findInstrument`, `getInstrument`, `getInstrumentCached`, `assertSymbolsTradable`, `getFundingIntervalMin` | `market instruments [--all]` | L (linear + option) |
| GET /v5/market/orderbook (option 1-25) | `getOrderbook` | `market orderbook` | L (linear + option) |
| GET /v5/market/full_orderbook | `getFullOrderbook` | `market full-orderbook` | L |
| GET /v5/market/rpi_orderbook | `getRpiOrderbook` | `market rpi-orderbook` | L |
| GET /v5/market/tickers (option `baseCoin`, `expDate`) | `getTickers`, `getTicker` (quote helper) | `market ticker`, `market tickers [--base-coin --exp-date]` | L (all four) |
| GET /v5/market/funding/history | `getFundingRateHistory` | `market funding-history` | L |
| GET /v5/market/recent-trade (option: no symbol, `baseCoin`, `optionType`) | `getRecentTrades` | `market trades [symbol]` | L (spot + option) |
| GET /v5/market/open-interest | `getOpenInterest` | `market open-interest` | L |
| GET /v5/market/historical-volatility | `getHistoricalVolatility` | `market volatility` | U, L |
| GET /v5/market/insurance | `getInsurance` | `market insurance` | L |
| GET /v5/market/risk-limit | `getRiskLimit` | `market risk-limit` | L |
| GET /v5/market/delivery-price (linear / inverse / option `baseCoin`) | `getDeliveryPrice` | `market delivery-price` | L |
| GET /v5/market/new-delivery-price | `getNewDeliveryPrice` | `market new-delivery-price <baseCoin>` | U, L |
| GET /v5/market/account-ratio | `getLongShortRatio` | `market long-short-ratio` | L |
| GET /v5/market/price-limit | `getOrderPriceLimit` | `market price-limit` | L |
| GET /v5/market/adlAlert | `getAdlAlert` | `market adl-alert` | L |
| GET /v5/market/index-price-components | `getIndexPriceComponents` | `market index-components` | L |
| GET /v5/market/fee-group-info | `getFeeGroupInfo` | `market fee-groups` | L |
| GET /v5/market/instrument-summary (linear / option) | `getInstrumentSummary` | `market instrument-summary [-c linear\|option]` | L |
| GET /v5/market/option-base-coins | `getOptionBaseCoins` | `market option-base-coins` | U, L |
| GET /v5/market/corporate-action | `getCorporateActions` | `market corporate-actions` | U, L |
| GET /v5/announcements/index | `getAnnouncements` | `market announcements` | L |
| GET /v5/system/status | `getSystemStatus` | `market system-status` | L |

## Trade

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/order/create (all four categories; option `orderIv`, `mmp`, mandatory `orderLinkId`) | `placeOrder` (+ `validatePlaceOrder`), `placeMarketOrder`, `closePosition` | `order create`, `position close` | U, D, K |
| POST /v5/order/amend (option `orderIv`) | `amendOrder` | `order amend` | U, D, K |
| POST /v5/order/cancel | `cancelOrder` | `order cancel` | U, D, K |
| POST /v5/order/cancel-all (per-category `orderFilter`, `stopOrderType`) | `cancelAllOrders` | `order cancel-all` | U, D, K |
| GET /v5/order/realtime | `getOpenOrders`, `getOrder`, `waitOrderFinal` | `order open`, `order get` | U, K |
| GET /v5/order/history | `getOrderHistory` | `order history` | K |
| GET /v5/execution/list | `getExecutions` | `order executions` | K |
| POST /v5/order/create-batch (REST: option 5, linear/inverse 20, spot 10) | `batchPlaceOrders` | `order batch-create` | U, D, K |
| POST /v5/order/amend-batch | `batchAmendOrders` | `order batch-amend` | U, D, K |
| POST /v5/order/cancel-batch | `batchCancelOrders` | `order batch-cancel` | U, D, K |
| GET /v5/order/spot-borrow-check | `getSpotBorrowQuota` | `order borrow-quota` | K |
| POST /v5/order/disconnected-cancel-all | `setDisconnectCancelAll` | `order dcp <seconds>` | U, D, K |
| POST /v5/order/pre-check (linear / inverse / option; places nothing → read command) | `preCheckOrder` | `order pre-check` | U, K |
| WS /v5/trade `order.create` / `order.amend` / `order.cancel` | `BybitWebSocket.tradeRequest`, `buildWsTradeRequest` | `order ws-create`, `order ws-amend`, `order ws-cancel` | U, D, K |
| WS /v5/trade `order.create-batch` / `order.amend-batch` / `order.cancel-batch` (option 20, linear/inverse 20, spot 10) | same | `order ws-batch-create`, `ws-batch-amend`, `ws-batch-cancel` | U, D, K |
| POST /v5/strategy/create (TWAP / chase / iceberg / POV, every documented field) | `createStrategy` | `strategy create` | U, D, K |
| GET /v5/strategy/list | `getStrategyList` | `strategy list` | K |
| GET /v5/strategy/order-list (`strategyType` filter) | `getStrategyOrderList` | `strategy orders` | K |
| POST /v5/strategy/stop | `stopStrategy` | `strategy stop` | D, K |

## Position

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/position/list (linear / inverse / option `baseCoin`) | `getPositions`, `getAllPositions`, `getPositionBySymbol` | `position list [--all]` | U, K |
| POST /v5/position/set-leverage | `setLeverage` | `position leverage` | U, D, K |
| GET /v5/position/symbol-info | `getFuturesLeverage` | `position leverage-info` | K |
| POST /v5/position/switch-mode | `switchPositionMode` | `position mode <one-way\|hedge>` | D, K |
| POST /v5/position/set-tpsl-mode (listed under abandoned endpoints) | `setTpslMode` | `position tpsl-mode <full\|partial>` | D, K |
| POST /v5/position/trading-stop (option: Full only) | `setTradingStop` | `position trading-stop` | U, D, K |
| POST /v5/position/set-auto-add-margin | `setAutoAddMargin` | `position auto-add-margin <on\|off>` | U, D, K |
| POST /v5/position/add-margin | `addOrReduceMargin` | `position add-margin`, `position reduce-margin` | D, K |
| GET /v5/position/closed-pnl | `getClosedPnl` | `position closed-pnl` | K |
| GET /v5/position/get-closed-positions (option) | `getClosedOptionsPositions` | `position closed-options` | U, K |
| POST /v5/position/move-positions (legs incl. `reduceOnly`, 2026-11-23) | `movePositions` | `position move` | U, D, K |
| GET /v5/position/move-history | `getMovePositionHistory` | `position move-history` | K |
| POST /v5/position/confirm-pending-mmr | `confirmPendingMmr` | `position confirm-mmr` | D, K |

## Account

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/account/wallet-balance | `getWalletBalance`, `getUnifiedAccount` | `account balance` | K |
| GET /v5/account/withdrawal | `getTransferableAmount` | `account transferable` | K |
| POST /v5/account/upgrade-to-uta | `upgradeToUnifiedAccount` | `account upgrade-uta` | D, K |
| GET /v5/account/borrow-history | `getBorrowHistory` | `account borrow-history` | K |
| POST /v5/account/quick-repayment | `repayLiability` | `account quick-repay` | D, K |
| POST /v5/account/borrow | `manualBorrow` | `account borrow` | D, K |
| POST /v5/account/repay | `manualRepay` | `account repay` | D, K |
| POST /v5/account/no-convert-repay | `manualRepayWithoutConversion` | `account repay --no-convert` | D, K |
| GET /v5/account/pay-info | `getPayInfo` | `account pay-info` | K |
| POST /v5/account/set-collateral-switch | `setCollateralCoin` | `account set-collateral <coin> <on\|off>` | U, D, K |
| POST /v5/account/set-collateral-switch-batch | `batchSetCollateralCoin` | `account set-collateral-batch` | U, D, K |
| GET /v5/account/collateral-info | `getCollateralInfo` | `account collateral-info` | K |
| GET /v5/account/fee-rate (option `baseCoin`) | `getFeeRate` | `account fee-rate` | K |
| GET /v5/account/info | `getAccountInfo` | `account info` | U, K |
| GET /v5/account/instruments-info | `getAccountInstrumentsInfo` | `account instruments` | K |
| GET /v5/account/query-dcp-info | `getDcpInfo` | `account dcp-info` | K |
| GET /v5/account/transaction-log (category incl. `event`) | `getTransactionLog` | `account transaction-log` | K |
| GET /v5/account/smp-group | `getSmpGroup` | `account smp-group` | K |
| POST /v5/account/set-margin-mode | `setMarginMode` | `account margin-mode <cross\|isolated\|portfolio>` | D, K |
| POST /v5/account/set-hedging-mode | `setSpotHedging` | `account spot-hedging <on\|off>` | U, D, K |
| POST /v5/account/set-limit-px-action (spot / linear / inverse) | `setLimitPriceAction` | `account price-limit-action <adjust\|reject>` | U, D, K |
| GET /v5/account/user-setting-config | `getUserSettingConfig` | `account settings` | K |
| POST /v5/account/set-delta-mode | `setDeltaNeutralMode` | `account delta-mode <on\|off>` | D, K |
| POST /v5/account/mmp-modify | `setMmp` | `account set-mmp` | D, K |
| POST /v5/account/mmp-reset | `resetMmp` | `account reset-mmp` | D, K |
| GET /v5/account/mmp-state | `getMmpState` | `account mmp-state` | K |
| GET /v5/account/option-asset-info | `getOptionAssetInfo` | `account option-asset-info` | U, K |
| GET /v5/asset/coin-greeks | `getCoinGreeks` | `account coin-greeks` | U, K |
| GET /v5/account/trade-info-for-analysis | `getTradeInfoForAnalysis` | `account trade-analysis` | K |
| POST /v5/account/demo-apply-money (demo env) | `requestDemoFunds` | `account demo-funds` | U, D, K |
| GET /v5/asset/portfolio-margin | `getPortfolioMarginInfo` | `account portfolio-margin` | K |
| POST /v5/user/agreement (TradFi: `categoryV2` 1 metals, 2 oil) | `signAgreement` | `account agreement <metals\|oil>` | U, D, K |

## Asset

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/asset/coin/query-info | `getCoinInfo` | `wallet coin-info` | K |
| GET /v5/asset/delivery-record (linear / inverse / option) | `getDeliveryRecord` | `wallet delivery-records` | K |
| GET /v5/asset/settlement-record | `getSettlementRecord` | `wallet settlement-records` | K |
| GET /v5/asset/exchange/order-record | `getCoinExchangeRecords` | `wallet exchange-records` | K |
| GET /v5/asset/fundinghistory (seconds) | `getFundingAccountHistory` | `wallet funding-history` (ms → s) | K |
| GET /v5/asset/total-members-assets | `getTotalMembersAssets` | `wallet total-assets` | K |
| GET /v5/asset/transfer/query-sub-member-list | `getSubUidList` | `wallet sub-uids` | K |
| GET /v5/asset/transfer/query-account-coins-balance | `getAllCoinsBalance` | `wallet balance` | U, K |
| GET /v5/asset/transfer/query-account-coin-balance | `getSingleCoinBalance` | `wallet coin-balance` | K |
| GET /v5/asset/asset-overview | `getAssetOverview` | `wallet overview` | K |
| GET /v5/asset/withdraw/withdrawable-amount | `getWithdrawableAmount` | `wallet withdrawable` | K |
| GET /v5/asset/transfer/query-transfer-coin-list | `getTransferableCoins` | `wallet transferable-coins` | K |
| POST /v5/asset/transfer/inter-transfer | `createInternalTransfer` | `wallet transfer` | U, D, K |
| GET /v5/asset/transfer/query-inter-transfer-list | `getInternalTransferRecords` | `wallet transfers` | K |
| POST /v5/asset/transfer/universal-transfer | `createUniversalTransfer` | `wallet universal-transfer` | U, D, K |
| GET /v5/asset/transfer/query-universal-transfer-list | `getUniversalTransferRecords` | `wallet universal-transfers` | K |
| GET /v5/asset/deposit/query-record | `getDepositRecords` | `wallet deposits` | K |
| GET /v5/asset/deposit/query-sub-member-record | `getSubDepositRecords` | `wallet sub-deposits` | K |
| GET /v5/asset/deposit/query-internal-record | `getInternalDepositRecords` | `wallet internal-deposits` | K |
| GET /v5/asset/deposit/query-address | `getMasterDepositAddress` | `wallet deposit-address` | K |
| GET /v5/asset/deposit/query-sub-member-address | `getSubDepositAddress` | `wallet sub-deposit-address` | K |
| POST /v5/asset/deposit/deposit-to-account | `setDepositAccount` | `wallet deposit-account <UNIFIED\|FUND\|EARN>` | D, K |
| POST /v5/asset/travel-rule/deposit/submit | `submitDepositOriginatorInfo` | `wallet deposit-originator` | D, K |
| POST /v5/asset/withdraw/create | `withdraw` | `wallet withdraw` | U, D, K |
| POST /v5/asset/withdraw/cancel | `cancelWithdrawal` | `wallet withdraw-cancel` | D, K |
| GET /v5/asset/withdraw/query-record | `getWithdrawalRecords` | `wallet withdrawals` | K |
| GET /v5/asset/withdraw/query-address | `getWithdrawalAddresses` | `wallet addresses` | K |
| GET /v5/asset/withdraw/vasp/list | `getVaspList` | `wallet vasps` | K |
| GET /v5/asset/exchange/query-coin-list | `getConvertCoinList` | `wallet convert-coins` | K |
| POST /v5/asset/exchange/quote-apply | `requestConvertQuote` | `wallet convert-quote` | D, K |
| POST /v5/asset/exchange/convert-execute | `confirmConvertQuote` | `wallet convert-confirm` | D, K |
| GET /v5/asset/exchange/convert-result-query | `getConvertStatus` | `wallet convert-status` | K |
| GET /v5/asset/exchange/query-convert-history | `getConvertHistory` | `wallet convert-history` | K |
| GET /v5/asset/covert/small-balance-list | `getSmallBalanceCoins` | `wallet small-balances` | K |
| POST /v5/asset/covert/get-quote | `requestSmallBalanceQuote` | `wallet small-balance-quote` | D, K |
| POST /v5/asset/covert/small-balance-execute | `confirmSmallBalanceQuote` | `wallet small-balance-confirm` | D, K |
| GET /v5/asset/covert/small-balance-history | `getSmallBalanceHistory` | `wallet small-balance-history` | K |

## User / sub-accounts / API keys

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/user/query-api | `getApiKeyInfo`, `assertApiKeyTradable` (incl. Options:OptionsTrade) | `apikey info`, `apikey check` | U, K |
| POST /v5/user/update-api (readOnly, permissions; no `ips` since the docs removed it) | `modifyMasterApiKey` | `apikey update` | U, D, K |
| POST /v5/user/delete-api | `deleteMasterApiKey` | `apikey delete` | D, K |
| GET /v5/user/query-sub-members | `getSubUidListLimited` | `subaccount list` | K |
| GET /v5/user/submembers | `getSubUidListUnlimited` | `subaccount list-all` | K |
| GET /v5/user/escrow_sub_members | `getFundCustodialSubAccounts` | `subaccount custodial` | K |
| GET /v5/user/get-member-type | `getUidWalletType` | `subaccount wallet-type` | K |
| POST /v5/user/create-sub-member | `createSubUid` | `subaccount create` (password masked in the preview) | D, K |
| POST /v5/user/frozen-sub-member | `freezeSubUid` | `subaccount freeze` / `unfreeze` | D, K |
| POST /v5/user/del-submember | `deleteSubUid` | `subaccount delete` | D, K |
| GET /v5/user/sub-apikeys | `getSubApiKeys` | `subaccount api-keys` | K |
| POST /v5/user/create-sub-api | `createSubApiKey` | `subaccount create-api-key` | D, K |
| POST /v5/user/update-sub-api | `modifySubApiKey` | `subaccount update-api-key` | D, K |
| POST /v5/user/delete-sub-api | `deleteSubApiKey` | `subaccount delete-api-key` | D, K |
| POST /v5/user/create-demo-member | `createDemoAccount` | `subaccount demo-account` | D, K |

## Spot margin trade (UTA)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/spot-margin-trade/switch-mode | `switchSpotMarginMode` | `margin toggle` | D, K |
| POST /v5/spot-margin-trade/set-leverage | `setSpotMarginLeverage` | `margin leverage` | D, K |
| GET /v5/spot-margin-trade/state | `getSpotMarginState` | `margin state` | K |
| GET /v5/spot-margin-trade/data (public) | `getSpotMarginVipData` | `margin vip-data`, `market margin-vip-data` | L |
| GET /v5/spot-margin-trade/collateral (public) | `getSpotMarginTieredCollateralRatio` | `margin collateral`, `market margin-collateral` | L |
| GET /v5/spot-margin-trade/interest-rate-history | `getSpotMarginInterestRateHistory` | `margin interest-history` | U (signed `No%20VIP` vector), K |
| GET coinstate / currency-data / max-borrowable / position-tiers / repayment-available-amount / liability | `getSpotMarginCoinState`, `getSpotMarginCurrencyData`, `getSpotMarginMaxBorrowable`, `getSpotMarginPositionTiers`, `getSpotMarginRepaymentAvailableAmount`, `getSpotMarginLiability` | `margin coin-state`, `currency-data`, `max-borrowable`, `position-tiers`, `repayable`, `liability` | K |
| GET get-auto-repay-mode / POST set-auto-repay-mode | `getSpotMarginAutoRepayMode`, `setSpotMarginAutoRepayMode` | `margin auto-repay-mode`, `margin set-auto-repay-mode` | D, K |
| GET get-trade-auto-repay / POST set-trade-auto-repay | `getSpotMarginTradeAutoRepay`, `setSpotMarginTradeAutoRepay` | `margin trade-auto-repay`, `margin set-trade-auto-repay` | D, K |
| GET flexible-available-inventory / fixed-available-inventory / fixedborrow-order-quote | `getSpotMarginFlexibleInventory`, `getSpotMarginFixedInventory`, `getFixedBorrowOrderQuote` | `margin flexible-inventory`, `fixed-inventory`, `fixed-quote` | K |
| POST fixedborrow / fixedborrow-order-cancel / fixedborrow-renew | `fixedBorrow`, `cancelFixedBorrowOrder`, `renewFixedBorrow` | `margin fixed-borrow`, `fixed-cancel`, `fixed-renew` | D, K |
| GET fixedborrow-order-info / -contract-info / -interest-accrued | `getFixedBorrowOrderInfo`, `getFixedBorrowContractInfo`, `getFixedBorrowInterestAccrued` | `margin fixed-orders`, `fixed-contracts`, `fixed-interest` | K |

## Pre-upgrade (classic account history)

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/pre-upgrade/order/history | `getPreUpgradeOrderHistory` | `pre-upgrade orders` | U, K |
| GET /v5/pre-upgrade/execution/list | `getPreUpgradeExecutions` | `pre-upgrade executions` | U, K |
| GET /v5/pre-upgrade/position/closed-pnl | `getPreUpgradeClosedPnl` | `pre-upgrade closed-pnl <symbol>` | U, K |
| GET /v5/pre-upgrade/account/transaction-log | `getPreUpgradeTransactionLog` | `pre-upgrade transaction-log` | U, K |
| GET /v5/pre-upgrade/asset/delivery-record | `getPreUpgradeDeliveryRecord` | `pre-upgrade delivery-records` | U, K |
| GET /v5/pre-upgrade/asset/settlement-record | `getPreUpgradeSettlementRecord` | `pre-upgrade settlement-records` | U, K |

## API rate limits for Pros, institution connection

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/apilimit/set | `setApiRateLimit` | `rate-limit set` | U, D, K |
| GET /v5/apilimit/query | `getApiRateLimit` | `rate-limit get <uids>` | U, K |
| GET /v5/apilimit/query-all | `getAllApiRateLimits` | `rate-limit all` | U, K |
| GET /v5/apilimit/query-cap | `getApiRateLimitCap` | `rate-limit cap` | U, K |
| GET /v5/ins/connection-limit | `getInsConnectionLimit` | `institution connection-limit` | U, K |
| GET /v5/ins/whitelist/ip | `getInsWhitelistIp` | `institution ips` | U, K |
| GET /v5/ins/ip/changelog | `getInsIpChangelog` | `institution ip-changelog` | U, K |

## RFQ (block trading) — `client.rfq` (`rfq.ts`), CLI group `rfq` (`commands/rfq.ts`)

Docs: /v5/rfq/basic-workflow, /v5/rfq/trade/* (16 pages), /v5/rfq/websocket/{public,private}/*. Every RFQ REST
endpoint is signed (including `config` and `public-trades`).

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/rfq/create-rfq | `rfq.createRfq` (+ `validateCreateRfq`) | `rfq create --counterparties … --leg CAT:SYM:SIDE:QTY … [--legs json] [--hedge SYM:SIDE:QTY[:PRICE]] [--client-id] [--anonymous] [--strategy-type]` | U, D, K |
| GET /v5/rfq/config | `rfq.getRfqConfig` | `rfq config` | U, K |
| POST /v5/rfq/cancel-rfq | `rfq.cancelRfq` | `rfq cancel --rfq-id \| --client-id` | U, D, K |
| POST /v5/rfq/cancel-all-rfq | `rfq.cancelAllRfqs` | `rfq cancel-all` | U, D, K |
| POST /v5/rfq/create-quote | `rfq.createQuote` (+ `validateCreateRfqQuote`) | `rfq quote --rfq-id … --buy CAT:SYM:PRICE … --sell … [--expire-in 10-120] [--client-id] [--anonymous]` | U, D, K |
| POST /v5/rfq/execute-quote | `rfq.executeQuote` | `rfq execute --rfq-id --quote-id --side buy\|sell [--with-hedge]` | U, D, K |
| POST /v5/rfq/cancel-quote | `rfq.cancelQuote` | `rfq cancel-quote --quote-id \| --client-id \| --rfq-id` | U, D, K |
| POST /v5/rfq/cancel-all-quotes | `rfq.cancelAllQuotes` | `rfq cancel-all-quotes` | U, D, K |
| POST /v5/rfq/accept-other-quote | `rfq.acceptOtherQuote` | `rfq accept-other-quote <rfqId>` | U, D, K |
| GET /v5/rfq/rfq-realtime | `rfq.getRfqRealtime` | `rfq realtime [--rfq-id] [--client-id] [--trader-type]` | U, K |
| GET /v5/rfq/rfq-list | `rfq.getRfqList` | `rfq list [--status] [--limit 1-100] [--cursor] …` | U, K |
| GET /v5/rfq/rfq-detail-list | `rfq.getRfqDetailList` | `rfq detail-list [--start/--end] [--status] …` | U, K |
| GET /v5/rfq/quote-realtime | `rfq.getQuoteRealtime` | `rfq quotes-realtime [--rfq-id] [--quote-id] [--client-id] [--trader-type]` | U, K |
| GET /v5/rfq/quote-list | `rfq.getQuoteList` | `rfq quotes [--status] [--limit] [--cursor] …` | U, K |
| GET /v5/rfq/trade-list | `rfq.getTradeList` | `rfq trades [--rfq-id] [--rfq-link-id] [--quote-id] [--quote-link-id] [--status Filled\|Failed] …` | U, K |
| GET /v5/rfq/public-trades | `rfq.getPublicTrades` | `rfq public-trades [--start/--end] [--limit] [--cursor]` | U, L (unsigned call → 10001, proves it is signed), K |

## Event Contract trading — `client.event` (`event.ts`), CLI group `event` (`commands/event.ts`)

Docs: /v5/event/introduction, /v5/event/market/* (public), /v5/event/trade/* (market makers only, signed),
/v5/event/websocket/{public,private}/*.

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| GET /v5/event/instruments-info | `event.getInstrumentsInfo` | `event instruments [symbol] [--status] [--limit 1-100] [--cursor]` | L, U |
| GET /v5/event/orderbook | `event.getOrderbook` | `event orderbook <symbol>` | L, U |
| POST /v5/event/quotes | `event.submitQuote` (+ `validateSubmitEventQuote`) | `event quote -s --client-id --payout-ratio --amount [--cancel-after-ms]` | U, D, K |
| POST /v5/event/cancel | `event.cancelQuote` | `event cancel --order-id \| --client-id` | U, D, K |
| POST /v5/event/cancel-all | `event.cancelAllQuotes` | `event cancel-all -s` | U, D, K |
| GET /v5/event/order-realtime | `event.getOpenOrders` | `event open [-s] [--order-id] [--client-id] [--limit 1-50] [--cursor]` | U, K |
| GET /v5/event/order-list | `event.getOrderHistory` | `event history [-s] [--order-id] [--client-id] [--start/--end] [--limit 1-100]` | U, K |
| GET /v5/event/trades | `event.getExecutions` | `event executions -s [--order-id] [--client-id] [--start/--end]` | U, K |
| GET /v5/event/positions | `event.getPositions` | `event positions [-s] [--base-coin] [--settle-coin] [--limit 1-50]` | U, K |
| GET /v5/event/settlements | `event.getSettlements` | `event settlements -s [--order-id] [--start/--end]` | U, K |

## Trading bots (`client.bot`, CLI `bot …`) — docs /v5/bot/*

Every bot endpoint is a signed POST with snake_case fields; the client takes camelCase params and maps them
key-by-key (nested `symbol_settings[]`, `parameters.pairs[]` included). Dry-run previews show the native body.

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/fgridbot/validate (read) | `bot.validateFuturesGrid` | `bot futures-grid validate` | U, K |
| POST /v5/fgridbot/create | `bot.createFuturesGrid` | `bot futures-grid create` | U, D, K |
| POST /v5/fgridbot/close | `bot.closeFuturesGrid` | `bot futures-grid close <botId>` | U, D, K |
| POST /v5/fgridbot/detail (read) | `bot.getFuturesGridDetail` | `bot futures-grid detail <botId>` | U, K |
| POST /v5/fcombobot/getlimit (read) | `bot.getFuturesComboLimit` | `bot futures-combo limit` | U, K |
| POST /v5/fcombobot/create | `bot.createFuturesCombo` | `bot futures-combo create` | U, D, K |
| POST /v5/fcombobot/close | `bot.closeFuturesCombo` | `bot futures-combo close <botId>` | U, D, K |
| POST /v5/fcombobot/detail (read) | `bot.getFuturesComboDetail` | `bot futures-combo detail <botId>` | U, K |
| POST /v5/fmartingalebot/getlimit (read) | `bot.getFuturesMartingaleLimit` | `bot futures-martingale limit` | U, K |
| POST /v5/fmartingalebot/create | `bot.createFuturesMartingale` | `bot futures-martingale create` | U, D, K |
| POST /v5/fmartingalebot/close | `bot.closeFuturesMartingale` | `bot futures-martingale close <botId>` | U, D, K |
| POST /v5/fmartingalebot/detail (read) | `bot.getFuturesMartingaleDetail` | `bot futures-martingale detail <botId>` | U, K |
| POST /v5/grid/validate-input (read) | `bot.validateSpotGrid` | `bot spot-grid validate` | U, K (unsigned probe rejected, see below) |
| POST /v5/grid/create-grid | `bot.createSpotGrid` | `bot spot-grid create` | U, D, K |
| POST /v5/grid/close-grid | `bot.closeSpotGrid` | `bot spot-grid close <gridId> <base\|quote\|both>` | U, D, K |
| POST /v5/grid/query-grid-detail (read) | `bot.getSpotGridDetail` | `bot spot-grid detail <gridId>` | U, K |
| POST /v5/dca/create-bot | `bot.createDca` | `bot dca create` | U, D, K |
| POST /v5/dca/close-bot | `bot.closeDca` | `bot dca close <botId> <base\|quote>` | U, D, K |
| Bot error codes (bot/err.mdx: 400/401/404/405/421/429/503) | inner `result.status_code` → `ExchangeError(code)` | all | U |

## Web3 / Bybit Alpha (`client.alpha`, CLI `alpha trade …`, `alpha prediction …`) — docs /v5/alpha/{trade,prediction}/*

All signed (every docs example carries X-BAPI-* headers; none is documented as public). Field names are camelCase
natively and sent as given.

| Endpoint | Client method | CLI | Verified |
|---|---|---|---|
| POST /v5/alpha/trade/asset-list (read) | `alpha.getAssetList` | `alpha trade assets` | U, K |
| POST /v5/alpha/trade/asset-detail (read) | `alpha.getAssetDetail` | `alpha trade asset <chainCode> <tokenAddress>` | U, K |
| POST /v5/alpha/trade/biz-token-list (read) | `alpha.getBizTokenList` | `alpha trade tokens [--tag all\|new\|hot]` | U, K |
| POST /v5/alpha/trade/biz-token-details (read) | `alpha.getBizTokenDetails` | `alpha trade token <chainCode> <tokenAddress>` | U, K |
| POST /v5/alpha/trade/biz-token-price-list (read) | `alpha.getBizTokenPriceList` | `alpha trade prices --tokens CHAIN:ADDR,…` | U, K |
| POST /v5/alpha/trade/order-list (read) | `alpha.getTradeOrderList` | `alpha trade orders` | U, K |
| POST /v5/alpha/trade/pay-token-list (read) | `alpha.getTradePayTokenList` | `alpha trade pay-tokens <chainCode> <tokenAddress>` | U, K |
| POST /v5/alpha/trade/quote (read: prices only) | `alpha.getTradeQuote` | `alpha trade quote` | U, K |
| POST /v5/alpha/trade/purchase | `alpha.purchase` | `alpha trade purchase [--quote <json>]` | U, D, K |
| POST /v5/alpha/trade/redeem | `alpha.redeem` | `alpha trade redeem [--quote <json>]` | U, D, K |
| GET /v5/alpha/prediction/engine-status | `alpha.getPredictionEngineStatus` | `alpha prediction engine-status` | U, K |
| GET /v5/alpha/prediction/pay-token-list | `alpha.getPredictionPayTokenList` | `alpha prediction pay-tokens` | U, K |
| POST /v5/alpha/prediction/event-detail (read) | `alpha.getPredictionEventDetail` | `alpha prediction event [eventId] [--slug]` | U, K |
| POST /v5/alpha/prediction/side-market-list (read) | `alpha.getPredictionSideMarketList` | `alpha prediction markets <eventId>` | U, K |
| POST /v5/alpha/prediction/order-book (read) | `alpha.getPredictionOrderBook` | `alpha prediction order-book <tokenIds>` | U, K |
| POST /v5/alpha/prediction/token-price (read) | `alpha.getPredictionTokenPrice` | `alpha prediction price <tokenIds>` | U, K |
| POST /v5/alpha/prediction/price-history (read) | `alpha.getPredictionPriceHistory` | `alpha prediction price-history <tokenId> <interval>` | U, K |
| POST /v5/alpha/prediction/order-estimate (read: places nothing) | `alpha.getPredictionOrderEstimate` | `alpha prediction estimate` | U, K |
| POST /v5/alpha/prediction/buy | `alpha.predictionBuy` | `alpha prediction buy` | U, D, K |
| POST /v5/alpha/prediction/sell | `alpha.predictionSell` | `alpha prediction sell` | U, D, K |
| POST /v5/alpha/prediction/order-list (read) | `alpha.getPredictionOrderList` | `alpha prediction orders` | U, K |
| POST /v5/alpha/prediction/position-list (read) | `alpha.getPredictionPositionList` | `alpha prediction positions` | U, K |
| POST /v5/alpha/prediction/position-history (read) | `alpha.getPredictionPositionHistory` | `alpha prediction position-history` | U, K |
| POST /v5/alpha/prediction/portfolio-summary (read) | `alpha.getPredictionPortfolioSummary` | `alpha prediction portfolio` | U, K |
| POST /v5/alpha/prediction/sports/match-list (read) | `alpha.getPredictionSportsMatchList` | `alpha prediction sports-matches` | U, K |
| POST /v5/alpha/prediction/sports/group-stage-detail (read) | `alpha.getPredictionSportsGroupStageDetail` | `alpha prediction sports-groups` | U, K |
| GET /v5/alpha/prediction/sports/timeline-stages | `alpha.getPredictionSportsTimelineStages` | `alpha prediction sports-stages` | U, K |

## WebSocket (core channels)

| Stream / feature | Library | CLI | Verified |
|---|---|---|---|
| Connect, subscribe acks (`op:subscribe` and option `type:COMMAND_RESP`), ping every 20 s, spot 10-args chunking | `BybitWebSocket` | all `stream …` | L |
| Auto-reconnect with backoff + re-auth + re-subscribe (library default; CLI disables it) | `BybitWebSocket` | — | not exercised (needs a dropped connection) |
| `orderbook.{1,50,200,1000}.{sym}` (spot / linear / inverse), `orderbook.{25,100}.{sym}` (option) + local book (snapshot/delta, u=1 reset) | `orderbookTopic`, `applyOrderbookPush`, `getOrderbookLevels` | `stream orderbook [--depth] [--book]` | L (linear + option), U |
| `orderbook.full.{sym}` (delta-only) + documented REST-seeded sync | `orderbookFullTopic`, `FullOrderbookSync` | `stream orderbook-full [--book]` | L, U |
| `orderbook.rpi.{sym}` | `orderbookRpiTopic` | `stream orderbook-rpi` | L (CLI smoke) |
| `publicTrade.{sym}` (option: `publicTrade.{baseCoin}`) | `publicTradeTopic` | `stream trades` | L |
| `tickers.{sym}` (linear/inverse delta merge; spot/option snapshots) | `tickerTopic`, `mergeTickerPush` | `stream ticker [--merge]` | L (linear + option), U |
| `kline.{interval}.{sym}` | `klineTopic` | `stream kline` | L |
| `allLiquidation.{sym}` | `allLiquidationTopic` | `stream liquidation` | L (subscribe ack) |
| `priceLimit.{sym}` | `priceLimitTopic` | `stream price-limit` | L |
| `adlAlert.{USDT,USDC,inverse}` | `adlAlertTopic` | `stream adl-alert` | L |
| `insurance.{USDT,USDC,inverse}` | `insuranceTopic` | `stream insurance` | L |
| `system.status` (`/v5/public/misc/status`) | channel `status` | `stream status` | L (subscribe ack) |
| Any public topic | `subscribe([...])` | `stream topics` | L |
| Private: order, execution, execution.fast, position, wallet, greeks, dcp.{future,spot,option}, strategy (+ categorised variants) | channel `private`, `privateTopic` | `stream private <topics>` | U (auth frame), K |
| Order entry `/v5/trade`: auth, 6 ops, `reqId` matching, header `X-BAPI-TIMESTAMP` / `-RECV-WINDOW` / `Referer` | channel `trade`, `tradeRequest`, `buildWsTradeRequest` | `order ws-*` (6 commands) | U (frame + dry runs), D, K |

## WebSocket (RFQ / event channels)

| Stream | Library | CLI | Verified |
|---|---|---|---|
| `rfq.open.public.trades` (public, `wss://…/v5/public/rfq`) | channel `rfq`, `RFQ_PUBLIC_TRADES_TOPIC` | `stream rfq-trades` | L (subscribe ack; no block trade during the run) |
| `rfq.open.rfqs`, `rfq.open.quotes`, `rfq.open.trades` (private) | channel `private`, `RFQ_PRIVATE_TOPICS` | `stream rfq-private [topics]` (default all three) | U (topic list), K |
| `orderbook.25.{symbol}` (event, snapshot/delta, payout-ratio levels) + local book | channel `event`, `eventOrderbookTopic`, `applyEventOrderbookPush`, `getEventOrderbookLevels` | `stream event-orderbook <symbol> [--book --levels n]` | L (snapshot → local book), U |
| `publicTrade.{symbol}` (event) | channel `event`, `eventPublicTradeTopic` | `stream event-trades <symbol>` | L (subscribe ack) |
| `order.event`, `execution.event`, `position.event` (also all-in-one `order` / `execution`) | channel `private`, `EVENT_PRIVATE_TOPICS` | `stream event-private [topics]` | U (topic list), K |

## Escape hatch

`raw <GET|POST> <path> [--params json] [--private]` — any V5 path (`/v5` prefix optional). POST always goes
through the dry-run gate. Verified: L (GET), D (POST).

## Not in the official docs

- **`testnet` (legacy flag) is a yes/no switch**: `true`, `1`, `yes`, `on` select testnet when `env` is not set; a
  value that is neither yes nor no is an error, and so is `testnet=true` together with an explicit `env=mainnet` —
  two settings that disagree about real money are not resolved by picking one.
- **recvWindow default 10000 ms** (docs: 5000) to absorb latency / clock drift — production
  practice (`DEFAULT_RECV_WINDOW = 10_000`). Overridable (`recvWindow` option / `BYBIT_RECV_WINDOW`).
- **Unknown symbol on instruments-info → 10001**, not an empty list; `findInstrument` maps it to `null` — production
  observation (measured 2026-09-28).
- **Signed GET with bad auth → empty-body HTTP 401** (POST: 200 + 10003); surfaces as `HttpError` — production
  observation.
- **`setLeverage` / `switchPositionMode` absorb 110043 / 110025** ("not modified") by default (`{ ignoreNotModified:
  false }` / CLI `--strict` surface them); 34040 is deliberately not absorbed (the docs say it also means "missing
  parameter") — production practice.
- **`placeMarketOrder` forces `marketUnit=baseCoin` for spot and clamps slippage Percent to 0.01-10** — production
  practice (the 0.01-10 range itself is documented on /v5/order/create).
- **Long/short ratio period `1d`, not the enum page's `4d`**: `period=4d` returns an empty list, `1d` returns data
  (live probe 2026-12-05; the endpoint page lists `1d`).
- **Historical volatility `quoteCoin` default `USD` returns `[]`**: options are USDT-quoted now; pass
  `--quote-coin USDT` (live probe 2026-12-05).
- **Option WS acks may arrive after the first data push** (live probe 2026-12-05); the CLI does not depend on the order.
- **RFQ `config` / `public-trades` and spot-grid `validate-input` are signed** even though the names / the docs'
  "guest mode" suggest otherwise: unsigned calls return `10001 apiKey is missing` (live probes 2026-12-05, unsigned).
- **Event instruments `durationWindow` is a number** (`0`) where the docs say string (live 2026-12-05); passed through.
- **`event cancel` requires `orderId` or `orderLinkId` client-side** (both are optional in the docs table; a cancel
  with neither cannot identify a quote).
- **Bot inner `result.status_code`** (docs: 0/200 success, bot/err.mdx codes): any other value throws
  `ExchangeError(code)` even inside a retCode 0 envelope.
- **CLI conveniences** (no API behaviour): `order open` / `position list` on linear without a filter default to
  `settleCoin=USDT` (the API requires one); option `order create` without `--client-id` generates a UUID
  `orderLinkId` (shown in the preview; the docs make it mandatory for options); bot `--tpsl-type` inferred from the
  TP/SL flags; combo `--adjust-interval` labels → seconds; `alpha trade purchase|redeem --quote <json>` copies the
  quote's fields.
- **Batch results returned as `{ list, extInfo }` paired by index** (docs: "the returned data list is divided into
  two lists"); no retries on POST (core http never retries), so an order is never sent twice.

## Exchange-specific semantics

- **Categories**: `spot`, `linear` (USDT/USDC perps + futures), `inverse`, `option` (USDT-quoted, symbols like
  `BTC-25DEC26-55000-C-USDT`). Endpoint-specific subsets are enforced from each docs page (e.g. kline
  spot/linear/inverse, mark kline + option, premium kline linear only, price limit / full & RPI orderbook no option,
  trading-stop option Full only, leverage / margin / position mode linear + inverse).
- **Symbols** are uppercase native (`BTCUSDT`, `BTCUSD`, `BTC-…-C-USDT`); sides `Buy`/`Sell` (PascalCase).
- **Quantities**: base coin, except spot market buys which default to quote coin (`marketUnit`). Options: base coin;
  `orderIv` (fraction) may replace `price` and wins when both are given; `orderLinkId` is mandatory.
- **Market orders** are IOC limits on the server; slippage protection `TickSize` (1-10000 ticks) or `Percent`
  (0.01-10). `qty="0"` + `reduceOnly` + `closeOnTrigger` closes up to `maxMktOrderQty`.
- **Precision**: `priceFilter.tickSize`, `lotSizeFilter.qtyStep` (derivatives) / `basePrecision` (spot);
  `roundPriceToTick` / `floorQtyToStep` use decimal.js. Every price/qty is a decimal string end to end.
- **Hedge mode**: `positionIdx` 1 (long) / 2 (short) is required; `hedgePositionIdx(side, reduceOnly)`.
- **Batches**: REST option 5 / linear 20 / inverse 20 / spot 10; WebSocket option 20 / linear 20 / inverse 20 /
  spot 10. Partial success is normal — read `extInfo[i].code`.
- **cancel-all**: linear/inverse need `symbol`, `baseCoin` or `settleCoin`; spot and option may cancel everything;
  `orderFilter` per category (spot Order/tpslOrder/StopOrder/OcoOrder/BidirectionalTpslOrder; linear/inverse
  Order/StopOrder/OpenOrder); `stopOrderType=Stop` only with `orderFilter=StopOrder`.
- **Order history**: omitting `orderStatus` excludes Cancelled / Deactivated / Rejected (changelog 2026-12-03);
  requesting them limits the result to the latest 10,000 orders and 24 h.
- **Timestamps**: ms everywhere except `/v5/asset/fundinghistory` (`createTimeFrom/To` in seconds, ≤7 days, both or
  neither) and strategy lists (`beginTimeE0/endTimeE0` in seconds, ≤1 year). Funding history rejects `startTime`
  without `endTime` (documented).
- **Pagination**: `cursor` + `nextPageCursor` (already percent-encoded; sent back verbatim). Some lists use
  `nextCursor` (sub members), `index` pages (convert history), `cursor` page numbers (small-balance history).
- **Rate limits**: 600 requests / 5 s per IP (403 "access too frequent" → wait 10 min); per-UID endpoint limits in
  `X-Bapi-Limit*` headers; WS order entry shares the account limits.
- **Environments**: mainnet `api.bybit.com`, testnet `api-testnet.bybit.com`, demo `api-demo.bybit.com` (demo WS
  serves private streams only; WS order entry is not available on demo — the CLI refuses it). Keys are per
  environment (wrong host → 10003). Regional hosts (`api.bybit.tr`, `.kz`, `.eu`, `.ae`, `.id`, Georgia, Japan,
  Hong Kong, `api.bytick.com`) via `baseUrl`.
- **WS**: public `/v5/public/{spot|linear|inverse|option|rfq|event}`, private `/v5/private`, order entry
  `/v5/trade`, status `/v5/public/misc/status`; `max_active_time` 30s-600s for private/trade; spot ≤10 args per
  subscribe, ≤21,000 characters of args per public connection; all-in-one and categorised private topics cannot be
  mixed in one request.
- **API key**: master `update-api` can change `readOnly` and `permissions` only (IP binding can no longer be
  changed through the API, changelog: "Remove request fields ips").

### RFQ / Event

- RFQ: UTA 2.0, cross / portfolio margin only, no demo accounts; you cannot pick yourself as quoter or quote your
  own RFQ. Leg categories `spot | linear | option`; all legs share base and settle coin; one symbol per category;
  `maxLegs` / `maxLP` / `maxActiveRfq` come from `rfq config`. `rfqLinkId` / `quoteLinkId`: 1-32 letters/digits.
- RFQ hedge leg: the parameter table says "single object, not an array" but the type column and the request
  example send a one-element array; the CLI sends `[ {...} ]` like the example, the library passes through
  whatever it is given (object or array).
- Quote direction: in `quoteBuyList` the maker trades in the legs' direction (taker opposite); `quoteSellList`
  the reverse. `execute-quote` is asynchronous (`PendingFill`) — confirm with `rfq trades` or `rfq.open.trades`.
  `cancel-quote` priority quoteId > quoteLinkId > rfqId; `cancel-rfq` rfqId wins over rfqLinkId.
- RFQ list pages use `cursor` (request) / `result.cursor` (response); the returned cursor is already
  percent-encoded and is sent back verbatim (signed bytes = sent bytes). The `rfq-detail-list` page says "use the
  returned original data when signing, and URLEncode when sending" — not verifiable without keys.
- RFQ `traderType` defaults: `quote` everywhere except `rfq-detail-list` (`request`).
- Event Contracts: market makers only for every trade endpoint; prices are payout ratios, sizes are order values
  in the settle coin; symbols like `ETHUSDT-28AUG26-2450-2570-OUT` (Range), `BTCUSDT-11DEC26-46000-BELOW`
  (Target). `orderLinkId` is mandatory on `quotes`; `cancelAfterMs` 0 = instrument `quoteMaxValidMs`.
- Event pagination: `instruments-info`, `order-realtime`, `positions` return `nextPageCursor`; `order-list`,
  `trades`, `settlements` return `cursor`. Limits: `order-realtime` / `positions` 1-50 (default 20), the rest
  1-100 (default 50). History endpoints default to the last 7 days, max 2 years.
- Event order book is one-sided: `r` = up to 25 `[payoutRatio, orderValue]` levels, highest ratio first; WS
  snapshot / `u = 1` resets, size `0` deletes.

### Bots / Alpha

- Bots: snake_case native fields; ids are strings in requests (`bot_id`, `grid_id`) while create responses may return
  `bot_id` as an integer — passed through unchanged. `close_mode` is a string (`"2"`/`"3"`/`"4"`).
- Percent conventions differ per endpoint in the docs: futures grid create says `take_profit_per "0.2"` = 20%, the
  validate page's examples say `"10"` = 10%; combo/martingale use fractions (`"0.2"` = 20%). Values are sent as given.
- DCA docs table types `frequency_in_second` as integer, the example sends `"600"`; the client sends an integer.
- `check_code` (validate / getlimit / create) is a validation verdict to inspect (`*_SUCCESS*` = OK), not an error.
- Rate limits (docs): grid/combo/martingale 10 req/s per UID (martingale getlimit 100 req/s per IP), spot grid
  create/close and DCA 3 req/s per UID.
- Alpha: execution calls are acknowledgments (`orderNo`); final state via the order lists. Quotes expire at
  `expireTime`; purchase/redeem are idempotent per `quoteDataId`. Prediction orders are FOK only (orderType 1),
  prices are 0-1 implied probabilities, buys pay USDC, `sell` size is in shares. Token-id lists are capped at 20.
- POST read classification (readCommand, not swept): bot validate/getlimit/detail ×8 (incl. spot grid validate and
  detail), alpha trade asset-list/asset-detail/biz-token-*/order-list/pay-token-list/quote ×8, prediction
  event-detail/side-market-list/order-book/token-price/price-history/order-estimate/order-list/position-list/
  position-history/portfolio-summary/sports match-list/group-stage-detail ×12.

## Excluded

- **Spread trading** (`/v5/spread/*`, 12 REST + WS) — *not in the API*: "Suspension of Spread Trading API"
  (changelog 2026-12-01) and the section is removed from the docs sidebar. Reachable via `raw` if it returns.
- **RWA stocks** (`/v5/rwa/stocks/*`, 9) — *not in the API*: hidden in `sidebars.js` ("not ready for public release
  yet, hide until launch"). Reachable via `raw`.
- **Leveraged tokens** (`/v5/spot-lever-token/*`, 5) — *not in the API*: "API service will be terminated on 4 July,
  2025" (changelog), removed from the sidebar.
- **Abandoned endpoints** (docs "Abandoned Endpoints": lending, `ins-loan`, `contract-transaction-log`,
  `switch-isolated`, `set-risk-limit`, `save-transfer-sub-member`, `query-asset-info`, broker earning, legacy
  crypto-loan borrow — 15) — *not in the API*. `set-tpsl-mode` is kept (`position tpsl-mode`), labelled abandoned.
- **Earn / finance** (`v5/earn`, advanced earn, PWM, Token Splash, … 78), **Web3 farm** (`/v5/alpha/lp/*`, 8) —
  *out of scope (reachable via raw)*.
- **Loans**: crypto loan (legacy 10 + new 29), institutional / OTC loan (`/v5/otc`, 9) — *out of scope (reachable via raw)*.
- **Broker** (11), **affiliate** (3), **referral** (`/v5/referral/*` 4, `/v5/user/invitation/*` 2) — *out of scope
  (reachable via raw)*.
- **Fiat convert** (`/v5/fiat/*`, 7), **P2P** (separate docs section), **Bybit card** (8), **tax** (3),
  **TM on-chain appeals** (3), **file upload** (2) — *out of scope (reachable via raw)*.
- **SBE** binary market data / order entry and institutional connections (MMGW, MMWS, primary WS) — *out of scope*:
  binary protocol on dedicated hosts for institutions; the JSON equivalents are implemented.
- **FIX API** (separate docs section) — *out of scope*: a FIX session protocol, not REST/WS.
- **Finance WS** (`/v5/public/fp` advanced-earn offers) — *out of scope (earn)*.

## Verification

- **Unit (offline)**: 152 tests — `bybit.test.ts` 34, `bybit-audit.test.ts` 41, `rfq.test.ts` 9, `event.test.ts` 10,
  `bot.test.ts` 26, `alpha.test.ts` 32. Signing: HMAC and RSA fixed vectors for the docs GET/POST sign strings, for
  full client requests (signed GET query, signed POST body, encoded `No%20VIP` query value) and the WS auth string;
  expected values computed with OpenSSL, independently of this code. Transport tests (mocked fetch) assert method,
  path, exact query/body and signature for every added endpoint and every RFQ / event / bot / Alpha method.
- **Live (`LIVE=1`, public only)**: 18 tests — `bybit.live.test.ts` 9, `bybit-audit.live.test.ts` 4 (options market
  data, new option endpoints, RPI book, VIP data, option WS), `rfq-event.live.test.ts` 5. All pass (2026-12-05).
- **Dry-run sweep** (`SWEEP_ONLY=bybit LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts`): 94 write
  commands, **94 REACHED, 0 skipped, 0 violations, 0 requests sent** (no write command reads before its preview).
  Fixture `__tests__/dry-run.fixture.ts` merges one part per product line (`__tests__/fixture-parts/*.ts`).
- **Signature-acceptance probes**: none. HMAC keys cannot be generated on the spot (Bybit issues them), and an RSA
  key only works after its public key is registered on an account — a fresh key is rejected as an unknown API key
  before any signature check, which proves nothing. The only network calls besides public market data were *unsigned* requests
  confirming that RFQ `public-trades` (also a live test) and spot-grid `validate-input` (mainnet + testnet, once)
  require a signature (`10001 apiKey is missing`).
- **Not verifiable without keys**: every K row above; RFQ `rfq-detail-list` cursor encoding (the page says "use the
  returned original data when signing, and URLEncode when sending"; this module signs and sends the same bytes like
  every other endpoint, which matches the main V5 rule).
