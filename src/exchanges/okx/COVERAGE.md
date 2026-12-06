# OKX (V5) coverage

Spec: <https://www.okx.com/docs-v5/en/> — the whole single-page reference was downloaded on **2026-12-05** and every
operation's `HTTP Request` line, request-parameter table and WebSocket `URL Path` was extracted from it. The resulting
inventory (409 REST endpoints, 294 in scope) is checked in as `__tests__/docs-inventory.ts`; a test asserts that every
in-scope endpoint has a client method with the documented HTTP method and that the client calls nothing undocumented.

Legend — **L** called against the live public API on 2026-12-05 (`LIVE=1` tests, a smoke run over every public GET,
CLI checks) · **U** unit test: method, path, query/body and auth headers asserted with a mocked `fetch`
(`okx-endpoints.test.ts`; signed endpoints also re-verify `OK-ACCESS-SIGN` over the exact bytes sent) ·
**D** dry-run preview reached in the sweep (no request sent). No authenticated request was ever sent.

## Transport, auth, errors

| Feature | Where | Verified |
|---|---|---|
| `sign = Base64(HMAC-SHA256(secret, timestamp + METHOD + requestPath + body))`, ISO-8601 ms UTC timestamp, headers `OK-ACCESS-KEY/SIGN/TIMESTAMP/PASSPHRASE` | `signing.ts` | U (docs secret + prehash; expected values from `openssl dgst -sha256 -hmac`) |
| GET params are part of `requestPath` (signed query == sent query, insertion order, `''`/undefined dropped, `encodeURIComponent`); POST body string signed verbatim (objects **and arrays**) | `client.buildRequest`, `okxQueryString`, `okxBodyString` | U (110 signed-endpoint cases re-sign the captured bytes) |
| Demo trading: same REST host + `x-simulated-trading: 1`; WS `wspap.okx.com` | setting `env` (`OKX_ENV`, `OKX_DEMO=true`) | U |
| Regional hosts (us / eea) | settings `baseUrl`, `wsBaseUrl` | U |
| `expTime` request expiry (place/amend REST header, WS frame field) | `OkxExpTimeOption`, `--exp-time` | U |
| Envelope `code≠"0"` → `OkxApiError` (extends `ExchangeError`); order-type rows lift `sCode`/`subCode` (`51008_1001`) | `errors.ts` | U |
| HTTP 4xx/5xx with an OKX body (401 auth, 400, 429, 5xx) → `OkxApiError` with `httpStatus` | `client.send` | U |
| Batch partial success (`code "2"`) returns every row | `client.send` | U |
| 50102/50112 → `syncServerTime()` + one retry | `client.request` | U |
| WS login `sign(ts_sec + 'GET' + '/users/self/verify')`, ping after 20 s silence (< 30 s idle cut) | `okxWsLoginArgs`, `OkxWebSocket` | U (fixed vector), L (public) |

## REST endpoints (every in-scope operation of the docs)

### Trading Account / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /account/instruments | `getAccountInstruments` | `account instruments` | U |
| GET /account/balance | `getBalance` | `account balance` | U |
| GET /account/positions | `getPositions` | `position list` | U |
| GET /account/positions-history | `getPositionsHistory` | `position history` | U |
| GET /account/account-position-risk | `getAccountPositionRisk` | `account risk` | U |
| GET /account/bills | `getBills` | `account bills` | U |
| GET /account/bills-archive | `getBillsArchive` | `account bills --archive` | U |
| POST /account/bills-history-archive | `applyBillsHistoryArchive` | `account bills-history-apply` ✎ | U D |
| GET /account/bills-history-archive | `getBillsHistoryArchive` | `account bills-history` | U |
| GET /account/subtypes | `getBillTypes` | `account bill-types` | U |
| GET /account/config | `getAccountConfig`, `assertApiKeyTradable`, `ensurePositionMode` | `account config` | U |
| POST /account/set-position-mode | `setPositionMode` | `position mode` ✎ | U D |
| POST /account/set-leverage | `setLeverage`, `ensureLeverage` | `position set-leverage` ✎ | U D |
| GET /account/max-size | `getMaxSize` | `account max-size` | U |
| GET /account/max-avail-size | `getMaxAvailSize` | `account max-avail` | U |
| POST /account/position/margin-balance | `adjustPositionMargin` | `position margin` ✎ | U D |
| GET /account/leverage-info | `getLeverage` | `position leverage` | U |
| GET /account/adjust-leverage-info | `getAdjustLeverageInfo` | `position leverage-estimate` | U |
| GET /account/max-loan | `getMaxLoan` | `account max-loan` | U |
| GET /account/trade-fee | `getTradeFee` | `account fees` | U |
| GET /account/interest-accrued | `getInterestAccrued` | `account interest-accrued` | U |
| GET /account/interest-rate | `getInterestRate` | `account interest-rate` | U |
| POST /account/set-fee-type | `setFeeType` | `account set-fee-type` ✎ | U D |
| POST /account/set-greeks | `setGreeks` | `account set-greeks` ✎ | U D |
| POST /account/set-isolated-mode | `setIsolatedMode` | `account set-isolated-mode` ✎ | U D |
| GET /account/max-withdrawal | `getMaxWithdrawal` | `account max-withdrawal` | U |
| GET /account/risk-state | `getRiskState` | `account risk-state` | U |
| GET /account/interest-limits | `getInterestLimits` | `account interest-limits` | U |
| POST /account/spot-manual-borrow-repay | `spotManualBorrowRepay` | `account borrow-repay` ✎ | U D |
| POST /account/set-auto-repay | `setAutoRepay` | `account set-auto-repay` ✎ | U D |
| GET /account/spot-borrow-repay-history | `getSpotBorrowRepayHistory` | `account borrow-repay-history` | U |
| POST /account/position-builder | `positionBuilder` | `account position-builder` | U |
| POST /account/position-builder-graph | `positionBuilderGraph` | `account position-builder-graph` | U |
| POST /account/set-riskOffset-amt | `setRiskOffsetAmount` | `account set-risk-offset-amt` ✎ | U D |
| GET /account/greeks | `getGreeks` | `account greeks` | U |
| GET /account/position-tiers | `getPmPositionLimitation` | `position pm-limits` | U |
| POST /account/activate-option | `activateOption` | `account activate-option` ✎ | U D |
| POST /account/activate-feature | `activateFeature` | `account activate-feature` ✎ | U D |
| POST /account/set-auto-loan | `setAutoLoan` | `account set-auto-loan` ✎ | U D |
| POST /account/account-level-switch-preset | `presetAccountLevelSwitch` | `account mode-preset` ✎ | U D |
| GET /account/set-account-switch-precheck | `precheckAccountLevelSwitch` | `account mode-precheck` | U |
| POST /account/set-account-level | `setAccountLevel` | `account set-mode` ✎ | U D |
| POST /account/set-collateral-assets | `setCollateralAssets` | `account set-collateral` ✎ | U D |
| GET /account/collateral-assets | `getCollateralAssets` | `account collateral-assets` | U |
| POST /account/mmp-reset | `resetMmp` | `account mmp-reset` ✎ | U D |
| POST /account/mmp-config | `setMmpConfig` | `account mmp-config` ✎ | U D |
| GET /account/mmp-config | `getMmpConfig` | `account mmp` | U |
| POST /account/move-positions | `movePositions` | `account move-positions` ✎ | U D |
| GET /account/move-positions-history | `getMovePositionsHistory` | `account move-positions-history` | U |
| POST /account/set-auto-earn | `setAutoEarn` | `account set-auto-earn` ✎ | U D |
| GET /account/auto-earn-info | `getAutoEarnInfo` | `account auto-earn` | U |
| POST /account/set-settle-currency | `setSettleCurrency` | `account set-settle-currency` ✎ | U D |
| POST /account/set-trading-config | `setTradingConfig` | `account set-strategy-type` ✎ | U D |
| GET /account/precheck-set-delta-neutral | `precheckSetDeltaNeutral` | `account delta-neutral-precheck` | U |
| GET /account/liquidity-booster-budget | `getLiquidityBoosterBudget` | `account liquidity-booster` | U |
| POST /account/demo-adjust-balance | `demoAdjustBalance` | `account demo-adjust-balance` ✎ | U D |

### Order Book Trading / Trade

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /trade/order | `placeOrder`, `placeMarketOrder` | `order place` ✎ | U D |
| POST /trade/batch-orders | `placeBatchOrders` | `order batch-place` ✎ | U D |
| POST /trade/cancel-order | `cancelOrder` | `order cancel` ✎ | U D |
| POST /trade/cancel-batch-orders | `cancelBatchOrders` | `order cancel` ✎, `order batch-cancel` ✎, `order cancel-all` ✎ | U D |
| POST /trade/amend-order | `amendOrder` | `order amend` ✎ | U D |
| POST /trade/amend-batch-orders | `amendBatchOrders` | `order batch-amend` ✎ | U D |
| POST /trade/close-position | `closePosition` | `position close` ✎ | U D |
| GET /trade/order | `getOrder`, `findOrder`, `waitOrderFinal` | `order get` | U |
| GET /trade/orders-pending | `getOrdersPending` | `order open` | U |
| GET /trade/orders-history | `getOrdersHistory` | `order history` | U |
| GET /trade/orders-history-archive | `getOrdersHistoryArchive` | `order history --archive` | U |
| GET /trade/fills | `getFills` | `order fills` | U |
| GET /trade/fills-history | `getFillsHistory` | `order fills --history` | U |
| GET /trade/easy-convert-currency-list | `getEasyConvertCurrencyList` | `convert dust-list` | U |
| POST /trade/easy-convert | `easyConvert` | `convert dust` ✎ | U D |
| GET /trade/easy-convert-history | `getEasyConvertHistory` | `convert dust-history` | U |
| GET /trade/one-click-repay-currency-list | `getOneClickRepayCurrencyList` | `convert repay-list` | U |
| POST /trade/one-click-repay | `oneClickRepay` | `convert repay` ✎ | U D |
| GET /trade/one-click-repay-history | `getOneClickRepayHistory` | `convert repay-history` | U |
| GET /trade/one-click-repay-currency-list-v2 | `getOneClickRepayCurrencyListV2` | `convert repay-list --v2` | U |
| POST /trade/one-click-repay-v2 | `oneClickRepayV2` | `convert repay-v2` ✎ | U D |
| GET /trade/one-click-repay-history-v2 | `getOneClickRepayHistoryV2` | `convert repay-history --v2` | U |
| POST /trade/mass-cancel | `massCancel` | `order mass-cancel` ✎ | U D |
| POST /trade/cancel-all-after | `cancelAllAfter` | `order cancel-all-after` ✎ | U D |
| GET /trade/account-rate-limit | `getAccountRateLimit` | `order rate-limit` | U |
| POST /trade/order-precheck | `orderPrecheck` | `order precheck` | U |

### Order Book Trading / Algo Trading

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /trade/order-algo | `placeAlgoOrder` | `algo place` ✎ | U D |
| POST /trade/cancel-algos | `cancelAlgoOrders` | `algo cancel` ✎ | U D |
| POST /trade/amend-algos | `amendAlgoOrder` | `algo amend` ✎ | U D |
| GET /trade/order-algo | `getAlgoOrder` | `algo get` | U |
| GET /trade/orders-algo-pending | `getAlgoOrdersPending` | `algo open` | U |
| GET /trade/orders-algo-history | `getAlgoOrdersHistory` | `algo history` | U |

### Order Book Trading / Grid Trading

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /tradingBot/grid/order-algo | `placeGridOrder` | `grid place` ✎ | U D |
| POST /tradingBot/grid/amend-algo-basic-param | `amendGridBasicParam` | `grid amend-range` ✎ | U D |
| POST /tradingBot/grid/amend-order-algo | `amendGridOrder` | `grid amend` ✎ | U D |
| POST /tradingBot/grid/stop-order-algo | `stopGridOrders` | `grid stop` ✎ | U D |
| POST /tradingBot/grid/close-position | `closeGridPosition` | `grid close-position` ✎ | U D |
| POST /tradingBot/grid/cancel-close-order | `cancelGridCloseOrder` | `grid cancel-close` ✎ | U D |
| POST /tradingBot/grid/order-instant-trigger | `triggerGridOrder` | `grid trigger` ✎ | U D |
| GET /tradingBot/grid/orders-algo-pending | `getGridOrdersPending` | `grid open` | U |
| GET /tradingBot/grid/orders-algo-history | `getGridOrdersHistory` | `grid history` | U |
| GET /tradingBot/grid/orders-algo-details | `getGridOrderDetails` | `grid get` | U |
| GET /tradingBot/grid/sub-orders | `getGridSubOrders` | `grid sub-orders` | U |
| GET /tradingBot/grid/positions | `getGridPositions` | `grid positions` | U |
| POST /tradingBot/grid/withdraw-income | `withdrawGridIncome` | `grid withdraw-income` ✎ | U D |
| POST /tradingBot/grid/compute-margin-balance | `computeGridMarginBalance` | `grid margin-estimate` | U |
| POST /tradingBot/grid/margin-balance | `adjustGridMarginBalance` | `grid margin` ✎ | U D |
| POST /tradingBot/grid/adjust-investment | `addGridInvestment` | `grid add-investment` ✎ | U D |
| GET /tradingBot/grid/ai-param | `getGridAiParam` | `grid ai-param` | L U |
| POST /tradingBot/grid/min-investment | `computeGridMinInvestment` | `grid min-investment` | L U |
| GET /tradingBot/public/rsi-back-testing | `getRsiBackTesting` | `grid rsi-backtest` | L U |
| GET /tradingBot/grid/grid-quantity | `getGridMaxQuantity` | `grid max-quantity` | L U |
| POST /tradingBot/grid/copy-order-algo | `copyGridOrder` | `grid copy` ✎ | U D |

### Order Book Trading / DCA Trading

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /tradingBot/dca/create | `placeDcaOrder` | `dca place` ✎ | U D |
| POST /tradingBot/dca/amend-order-algo | `amendDcaOrder` | `dca amend` ✎ | D |
| POST /tradingBot/dca/stop | `stopDcaOrder` | `dca stop` ✎ | U D |
| GET /tradingBot/dca/ongoing-list | `getDcaOrdersPending` | `dca open` | U |
| GET /tradingBot/dca/history-list | `getDcaOrdersHistory` | `dca history` | U |
| GET /tradingBot/dca/orders | `getDcaSubOrders` | `dca sub-orders` | U |
| POST /tradingBot/dca/orders/manual-buy | `addDcaInvestment` | `dca manual-buy` ✎ | U D |
| POST /tradingBot/dca/settings/reinvestment | `setDcaReinvestment` | `dca set-reinvest` ✎ | U D |
| POST /tradingBot/dca/settings/take-profit | `setDcaTakeProfit` | `dca set-take-profit` ✎ | U D |
| GET /tradingBot/dca/position-details | `getDcaPositionDetails` | `dca position` | U |
| GET /tradingBot/dca/cycle-list | `getDcaCycles` | `dca cycles` | U |
| POST /tradingBot/dca/margin/add | `addDcaMargin` | `dca margin` ✎ | U D |
| POST /tradingBot/dca/margin/reduce | `reduceDcaMargin` | `dca margin` ✎ | U D |

### Order Book Trading / Signal bot trading

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /tradingBot/signal/create-signal | `createSignal` | `signal create-channel` ✎ | U D |
| GET /tradingBot/signal/signals | `getSignals` | `signal channels` | U |
| POST /tradingBot/signal/order-algo | `placeSignalBot` | `signal place` ✎ | U D |
| POST /tradingBot/signal/stop-order-algo | `stopSignalBots` | `signal stop` ✎ | U D |
| POST /tradingBot/signal/margin-balance | `adjustSignalMarginBalance` | `signal margin` ✎ | U D |
| POST /tradingBot/signal/amendTPSL | `amendSignalTpSl` | `signal amend-tpsl` ✎ | U D |
| POST /tradingBot/signal/set-instruments | `setSignalInstruments` | `signal set-instruments` ✎ | U D |
| GET /tradingBot/signal/orders-algo-details | `getSignalBotDetails` | `signal get` | U |
| GET /tradingBot/signal/orders-algo-pending | `getSignalBotsPending` | `signal open` | U |
| GET /tradingBot/signal/orders-algo-history | `getSignalBotsHistory` | `signal history` | U |
| GET /tradingBot/signal/positions | `getSignalBotPositions` | `signal positions` | U |
| GET /tradingBot/signal/positions-history | `getSignalBotPositionsHistory` | `signal positions-history` | U |
| POST /tradingBot/signal/close-position | `closeSignalBotPosition` | `signal close-position` ✎ | U D |
| POST /tradingBot/signal/sub-order | `placeSignalSubOrder` | `signal sub-order` ✎ | U D |
| POST /tradingBot/signal/cancel-sub-order | `cancelSignalSubOrder` | `signal cancel-sub-order` ✎ | U D |
| GET /tradingBot/signal/sub-orders | `getSignalSubOrders` | `signal sub-orders` | U |
| GET /tradingBot/signal/event-history | `getSignalEventHistory` | `signal events` | U |

### Order Book Trading / Recurring Buy

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /tradingBot/recurring/order-algo | `placeRecurringBuy` | `recurring place` ✎ | D |
| POST /tradingBot/recurring/amend-order-algo | `amendRecurringBuy` | `recurring rename` ✎ | U D |
| POST /tradingBot/recurring/stop-order-algo | `stopRecurringBuys` | `recurring stop` ✎ | U D |
| GET /tradingBot/recurring/orders-algo-pending | `getRecurringBuysPending` | `recurring open` | U |
| GET /tradingBot/recurring/orders-algo-history | `getRecurringBuysHistory` | `recurring history` | U |
| GET /tradingBot/recurring/orders-algo-details | `getRecurringBuyDetails` | `recurring get` | U |
| GET /tradingBot/recurring/sub-orders | `getRecurringBuySubOrders` | `recurring sub-orders` | U |
| POST /tradingBot/recurring/amend-recurring-time | `amendRecurringBuyTime` | `recurring amend-time` ✎ | U D |
| POST /tradingBot/recurring/amend-recurring-amount | `amendRecurringBuyAmount` | `recurring amend-amount` ✎ | U D |
| POST /tradingBot/recurring/add-investment | `addRecurringBuyInvestment` | `recurring add-investment` ✎ | U D |
| POST /tradingBot/recurring/pause | `pauseRecurringBuy` | `recurring pause` ✎ | U D |
| POST /tradingBot/recurring/restart | `restartRecurringBuy` | `recurring restart` ✎ | U D |
| POST /tradingBot/recurring/amend-price-range | `amendRecurringBuyPriceRange` | `recurring amend-price-range` ✎ | U D |

### Order Book Trading / Market Data

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /market/tickers | `getTickers` | `market tickers` | L |
| GET /market/ticker | `getTicker` | `market ticker` | L |
| GET /market/books | `getOrderBook` | `market orderbook` | L |
| GET /market/books-rpi | `getRpiOrderBook` | `market orderbook --rpi` | L |
| GET /market/books-full | `getFullOrderBook` | `market orderbook --full` | L |
| GET /market/candles | `getCandles`, `getRecentCandles` | `market candles` | L |
| GET /market/history-candles | `getHistoryCandles` | `market candles --history` (`--count` pages candles → history-candles) | L |
| GET /market/trades | `getTrades` | `market trades` | L |
| GET /market/history-trades | `getHistoryTrades` | `market trades --history` | L |
| GET /market/option/instrument-family-trades | `getOptionFamilyTrades` | `market option-family-trades` | L |
| GET /public/option-trades | `getOptionTrades` | `market option-trades` | L |
| GET /market/platform-24-volume | `getPlatform24Volume` | `market volume-24h` | L |
| GET /market/call-auction-details | `getCallAuctionDetails` | `market call-auction` | L |

### Block Trading / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /rfq/counterparties | `getRfqCounterparties` | `rfq counterparties` | U |
| POST /rfq/create-rfq | `createRfq` | `rfq create` ✎ | U D |
| POST /rfq/cancel-rfq | `cancelRfq` | `rfq cancel` ✎ | U D |
| POST /rfq/cancel-batch-rfqs | `cancelBatchRfqs` | `rfq cancel` ✎ | U D |
| POST /rfq/cancel-all-rfqs | `cancelAllRfqs` | `rfq cancel-all` ✎ | U D |
| POST /rfq/execute-quote | `executeQuote` | `rfq execute` ✎ | U D |
| GET /rfq/maker-instrument-settings | `getQuoteProducts` | `rfq quote-products` | U |
| POST /rfq/maker-instrument-settings | `setQuoteProducts` | `rfq set-quote-products` ✎ | U D |
| POST /rfq/mmp-reset | `resetRfqMmp` | `rfq mmp-reset` ✎ | U D |
| POST /rfq/mmp-config | `setRfqMmpConfig` | `rfq mmp-config` ✎ | U D |
| GET /rfq/mmp-config | `getRfqMmpConfig` | `rfq mmp` | U |
| POST /rfq/create-quote | `createQuote` | `rfq quote` ✎ | U D |
| POST /rfq/cancel-quote | `cancelQuote` | `rfq cancel-quote` ✎ | U D |
| POST /rfq/cancel-batch-quotes | `cancelBatchQuotes` | `rfq cancel-quote` ✎ | U D |
| POST /rfq/cancel-all-quotes | `cancelAllQuotes` | `rfq cancel-all-quotes` ✎ | U D |
| POST /rfq/cancel-all-after | `rfqCancelAllAfter` | `rfq cancel-all-after` ✎ | U D |
| GET /rfq/rfqs | `getRfqs` | `rfq list` | U |
| GET /rfq/quotes | `getQuotes` | `rfq quotes` | U |
| GET /rfq/trades | `getRfqTrades` | `rfq trades` | U |
| GET /market/block-tickers | `getBlockTickers` | `rfq tickers` | L U |
| GET /market/block-ticker | `getBlockTicker` | `rfq ticker` | L U |
| GET /rfq/public-trades | `getRfqPublicTrades` | `rfq public-trades` | L U |
| GET /public/block-trades | `getPublicBlockTrades` | `rfq public-block-trades` | L U |

### Spread Trading / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| POST /sprd/order | `placeSpreadOrder` | `spread place` ✎ | U D |
| POST /sprd/cancel-order | `cancelSpreadOrder` | `spread cancel` ✎ | U D |
| POST /sprd/mass-cancel | `massCancelSpreadOrders` | `spread cancel-all` ✎ | U D |
| POST /sprd/amend-order | `amendSpreadOrder` | `spread amend` ✎ | U D |
| GET /sprd/order | `getSpreadOrder` | `spread get` | U |
| GET /sprd/orders-pending | `getSpreadOrdersPending` | `spread open` | U |
| GET /sprd/orders-history | `getSpreadOrdersHistory` | `spread history` | U |
| GET /sprd/orders-history-archive | `getSpreadOrdersHistoryArchive` | `spread history --archive` | U |
| GET /sprd/trades | `getSpreadTrades` | `spread fills` | U |
| GET /sprd/spreads | `getSpreads` | `spread list` | L U |
| GET /sprd/books | `getSpreadOrderBook` | `spread orderbook` | L U |
| GET /market/sprd-ticker | `getSpreadTicker` | `spread ticker` | L U |
| GET /sprd/public-trades | `getSpreadPublicTrades` | `spread trades` | L U |
| GET /market/sprd-candles | `getSpreadCandles` | `spread candles` | L U |
| GET /market/sprd-history-candles | `getSpreadHistoryCandles` | `spread candles --history` | L U |
| POST /sprd/cancel-all-after | `spreadCancelAllAfter` | `spread cancel-all-after` ✎ | U D |

### Public Data / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /public/instruments | `getInstruments`, `findInstrument`, `getInstrument`, `getInstrumentCached`, `assertInstrumentsTradable` | `market instruments`, `algo place` ✎, `order amend` ✎ | L D |
| GET /public/event-contract/series | `getEventContractSeries` | `market event-series` | L U |
| GET /public/event-contract/events | `getEventContractEvents` | `market event-events` | L U |
| GET /public/corporate-actions | `getCorporateActions` | `market corporate-actions` | L |
| GET /public/event-contract/markets | `getEventContractMarkets` | `market event-markets` | L U |
| GET /public/estimated-price | `getEstimatedPrice` | `market estimated-price` | L |
| GET /public/delivery-exercise-history | `getDeliveryExerciseHistory` | `market delivery-history` | L |
| GET /public/estimated-settlement-info | `getEstimatedSettlementInfo` | `market estimated-settlement` | L |
| GET /public/settlement-history | `getSettlementHistory` | `market settlement-history` | L |
| GET /public/funding-rate | `getFundingRate` | `market funding-rate` | L |
| GET /public/funding-rate-history | `getFundingRateHistory` | `market funding-history` | L |
| GET /public/open-interest | `getOpenInterest` | `market open-interest` | L |
| GET /public/price-limit | `getPriceLimit` | `market price-limit` | L |
| GET /public/opt-summary | `getOptionSummary` | `market option-summary` | L |
| GET /public/discount-rate-interest-free-quota | `getDiscountRateInterestFreeQuota` | `market discount-rate` | L |
| GET /public/time | `getSystemTime`, `getServerTime`, `syncServerTime` | `system time` | L |
| GET /public/mark-price | `getMarkPrice` | `market mark-price` | L |
| GET /public/position-tiers | `getPositionTiers` | `market position-tiers` | L |
| GET /public/interest-rate-loan-quota | `getInterestRateLoanQuota` | `market interest-rate-loan-quota` | L |
| GET /public/underlying | `getUnderlying` | `market underlying` | L |
| GET /public/insurance-fund | `getInsuranceFund` | `market insurance-fund` | L |
| GET /public/convert-contract-coin | `convertContractCoin` | `market contract-convert` | L |
| GET /public/instrument-tick-bands | `getInstrumentTickBands` | `market tick-bands` | L |
| GET /public/premium-history | `getPremiumHistory` | `market premium-history` | L |
| GET /market/index-tickers | `getIndexTickers` | `market index-tickers` | L |
| GET /market/index-candles | `getIndexCandles` | `market index-candles` | L |
| GET /market/history-index-candles | `getHistoryIndexCandles` | `market index-candles --history` | L |
| GET /market/mark-price-candles | `getMarkPriceCandles` | `market mark-candles` | L |
| GET /market/history-mark-price-candles | `getHistoryMarkPriceCandles` | `market mark-candles --history` | L |
| GET /market/exchange-rate | `getExchangeRate` | `market exchange-rate` | L |
| GET /market/index-components | `getIndexComponents` | `market index-components` | L |
| GET /public/economic-calendar | `getEconomicCalendar` | `market economic-calendar` | U |
| GET /public/market-data-history | `getMarketDataHistory` | `market history-data` | L |
| GET /public/delta-hedge-currencies | `getDeltaHedgeCurrencies` | `market delta-hedge-currencies` | L |

### Trading Statistics / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /rubik/stat/trading-data/support-coin | `getSupportCoin` | `stats support-coin` | L |
| GET /rubik/stat/contracts/open-interest-history | `getContractOpenInterestHistory` | `stats oi-history` | L |
| GET /rubik/stat/taker-volume | `getTakerVolume` | `stats taker-volume` | L |
| GET /rubik/stat/taker-volume-contract | `getContractTakerVolume` | `stats contract-taker-volume` | L |
| GET /rubik/stat/margin/loan-ratio | `getMarginLoanRatio` | `stats margin-loan-ratio` | L |
| GET /rubik/stat/contracts/long-short-account-ratio-contract-top-trader | `getTopTraderLongShortAccountRatio` | `stats top-trader-account-ratio` | L |
| GET /rubik/stat/contracts/long-short-position-ratio-contract-top-trader | `getTopTraderLongShortPositionRatio` | `stats top-trader-position-ratio` | L |
| GET /rubik/stat/contracts/long-short-account-ratio-contract | `getContractLongShortAccountRatio` | `stats contract-long-short-ratio` | L |
| GET /rubik/stat/contracts/long-short-account-ratio | `getLongShortAccountRatio` | `stats long-short-ratio` | L |
| GET /rubik/stat/contracts/open-interest-volume | `getContractsOpenInterestVolume` | `stats oi-volume` | L |
| GET /rubik/stat/option/open-interest-volume | `getOptionOpenInterestVolume` | `stats option-oi-volume` | L |
| GET /rubik/stat/option/open-interest-volume-ratio | `getOptionPutCallRatio` | `stats put-call-ratio` | L |
| GET /rubik/stat/option/open-interest-volume-expiry | `getOptionOpenInterestVolumeExpiry` | `stats option-oi-expiry` | L |
| GET /rubik/stat/option/open-interest-volume-strike | `getOptionOpenInterestVolumeStrike` | `stats option-oi-strike` | L |
| GET /rubik/stat/option/taker-block-volume | `getOptionTakerBlockVolume` | `stats option-taker-flow` | L |

### Funding Account / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /asset/currencies | `getCurrencies` | `wallet currencies` | U |
| GET /asset/balances | `getAssetBalances` | `wallet balance` | U |
| GET /asset/non-tradable-assets | `getNonTradableAssets` | `wallet non-tradable` | U |
| GET /asset/asset-valuation | `getAssetValuation` | `wallet valuation` | U |
| POST /asset/transfer | `transfer` | `wallet transfer` ✎ | U D |
| GET /asset/transfer-state | `getTransferState` | `wallet transfer-state` | U |
| GET /asset/bills | `getAssetBills` | `wallet bills` | U |
| GET /asset/bills-history | `getAssetBillsHistory` | `wallet bills --history` | U |
| GET /asset/deposit-address | `getDepositAddress` | `wallet deposit-address` | U |
| GET /asset/deposit-history | `getDepositHistory` | `wallet deposits` | U |
| GET /asset/travel-rule/get-locked | `getLockedTravelRuleDeposits` | `wallet travel-rule-locked` | U |
| POST /asset/travel-rule/unlock | `unlockTravelRuleDeposit` | `wallet travel-rule-unlock` ✎ | U D |
| POST /asset/withdrawal | `withdraw` | `wallet withdraw` ✎ | U D |
| POST /asset/cancel-withdrawal | `cancelWithdrawal` | `wallet cancel-withdrawal` ✎ | U D |
| GET /asset/withdrawal-history | `getWithdrawalHistory` | `wallet withdrawals` | U |
| GET /asset/deposit-withdraw-status | `getDepositWithdrawStatus` | `wallet status` | U |
| GET /asset/exchange-list | `getExchangeList` | `wallet exchange-list` | L |
| POST /asset/monthly-statement | `applyMonthlyStatement` | `wallet statement-apply` ✎ | U D |
| GET /asset/monthly-statement | `getMonthlyStatement` | `wallet statement` | U |
| GET /asset/convert/currencies | `getConvertCurrencies` | `convert currencies` | U |
| GET /asset/convert/currency-pair | `getConvertCurrencyPair` | `convert pair` | U |
| POST /asset/convert/estimate-quote | `estimateConvertQuote` | `convert quote` | U |
| POST /asset/convert/trade | `convertTrade` | `convert trade` ✎ | U D |
| GET /asset/convert/history | `getConvertHistory` | `convert history` | U |

### Sub-account / REST API

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /users/subaccount/list | `getSubAccountList` | `subaccount list` | U |
| POST /users/subaccount/create-subaccount | `createSubAccount` | `subaccount create` ✎ | U D |
| POST /users/subaccount/apikey | `createSubAccountApiKey` | `subaccount apikey-create` ✎ | U D |
| GET /users/subaccount/apikey | `getSubAccountApiKey` | `subaccount apikey` | U |
| POST /users/subaccount/modify-apikey | `modifySubAccountApiKey` | `subaccount apikey-modify` ✎ | U D |
| POST /users/subaccount/delete-apikey | `deleteSubAccountApiKey` | `subaccount apikey-delete` ✎ | U D |
| GET /account/subaccount/balances | `getSubAccountTradingBalance` | `subaccount trading-balance` | U |
| GET /asset/subaccount/balances | `getSubAccountFundingBalance` | `subaccount funding-balance` | U |
| GET /account/subaccount/max-withdrawal | `getSubAccountMaxWithdrawal` | `subaccount max-withdrawal` | U |
| GET /asset/subaccount/bills | `getSubAccountBills` | `subaccount transfers` | U |
| GET /asset/subaccount/managed-subaccount-bills | `getManagedSubAccountBills` | `subaccount managed-transfers` | U |
| POST /asset/subaccount/transfer | `subAccountTransfer` | `subaccount transfer` ✎ | U D |
| POST /users/subaccount/set-transfer-out | `setSubAccountTransferOut` | `subaccount set-transfer-out` ✎ | U D |
| GET /users/entrust-subaccount-list | `getCustodySubAccountList` | `subaccount custody-list` | U |

### Status

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /system/status | `getSystemStatus` | `system status` | L |

### Announcement

| Endpoint (/api/v5…) | Client | CLI (✎ = write, dry run unless --yes) | Verified |
|---|---|---|---|
| GET /support/announcements | `getAnnouncements` | `system announcements` | L |
| GET /support/announcement-types | `getAnnouncementTypes` | `system announcement-types` | L |

## WebSocket

Endpoint and login per channel come from each channel's documented `URL Path` (`okxWsRoute`, constants
`OKX_WS_PRIVATE_CHANNELS` / `OKX_WS_BUSINESS_CHANNELS` / `OKX_WS_BUSINESS_LOGIN_CHANNELS`).

| Channel(s) | Endpoint | CLI | Verified |
|---|---|---|---|
| tickers, books, books5, bbo-tbt, books-rpi, bbo-rpi-tbt, books50-l2-tbt / books-l2-tbt (VIP4+, login), trades, option-trades, call-auction-details | public | `stream tickers`, `stream books --channel`, `stream trades`, `stream option-trades`, `stream subscribe` | L (tickers, books5, bbo-tbt, option-trades) |
| instruments, event-contract-markets, open-interest, funding-rate, price-limit, opt-summary, estimated-price, mark-price, index-tickers, liquidation-orders, adl-warning, status | public | `stream instruments`, `stream event-markets`, `stream open-interest`, `stream funding-rate`, `stream price-limit`, `stream mark-price`, `stream index-tickers`, `stream liquidations`, `stream adl-warning`, `stream status`, `stream subscribe` | L (mark-price, funding-rate, opt-summary; event-markets / adl-warning: subscribe accepted, no push in 5 s) |
| candle\*, mark-price-candle\*, index-candle\*, trades-all | business | `stream candles --kind`, `stream trades --all` | L |
| public-struc-block-trades, public-block-trades, block-tickers | business | `stream block-trades [instId]`, `stream block-tickers` | L (public-struc-block-trades, block-tickers) |
| sprd-books5, sprd-bbo-tbt, sprd-books-l2-tbt, sprd-public-trades, sprd-tickers, sprd-candle\* | business | `stream spread <sprdIds> --channel` | L (sprd-books5, sprd-tickers) |
| account, positions, balance_and_position, liquidation-warning, account-greeks, orders, fills | private (login) | `stream private <channel>` (instType defaults to ANY where required) | U (login frame) |
| orders-algo, algo-advance, grid-orders-spot, grid-orders-contract, grid-positions, grid-sub-orders, algo-recurring-buy, rfqs, quotes, struc-block-trades, sprd-orders, sprd-trades, deposit-info, withdrawal-info, economic-calendar | business (login) | `stream private <channel>` | U (routing) |
| WS trading: order, batch-orders, cancel-order, batch-cancel-orders, amend-order, batch-amend-orders, mass-cancel | private (login) | `ws-trade <op> --args` ✎ (args use `instIdCode`) | U, D |
| WS spread trading: sprd-order, sprd-amend-order, sprd-cancel-order, sprd-mass-cancel | business (login) | `ws-trade <op> --args` ✎ | U, D |
| ping/pong keepalive, subscribe ack/error by `id`, `notice` / `channel-conn-count(-error)` events | — | `OkxWebSocket` | U, L |

## Library helpers (`okxUnits` / client methods)

`getContractValue`, `contractsToCoin`, `coinToContracts` (floored to lotSz), `floorSzToLot`, `roundPriceToTick`,
`slippageLimitPrice`, `getQtyStepCoin`, `getMinQtyCoin`, `getMaxMarketQtyCoin`, `getMaxLimitQtyCoin`, `instTypeOf`,
`swapInstId`, `hedgePosSide`, `isOrderFinal`, `takerFeeRateOf`, `convertMinutesToBar`, `countDecimals` — U (fixed vectors).
CLI: `--qty-unit coin|contracts` (default contracts, OKX native) on `order place|amend|precheck` and `algo place`.

## Not in the official docs

Kept on purpose; each item names its source.

- **51001 for an unknown instId** (not an empty list) → `findInstrument` returns null, `getInstrument` throws — production
  observation; reconfirmed live 2026-12-05 (`getTicker NOPE-USDT-SWAP` → 51001).
- **Auto clock re-sync**: 50102/50112 re-reads `/public/time` and resends once. The docs only advise syncing; production
  practice. Such requests are rejected at the auth layer, so the retry cannot double-execute.
- **Client-side slippage cap for market orders** (`placeMarketOrder`, `order place -t market --max-slippage`): IOC at
  best ask/bid × (1 ± %), floored/ceiled to tickSz, `pxAmendType 1`, clamp 0.01–10 % — production practice.
  OKX's own `slippagePct` is SPOT/MARGIN only.
- **Idempotent setters** `ensurePositionMode` / `ensureLeverage` (skip no-op changes; 59107 otherwise) and
  `assertApiKeyTradable` / `assertInstrumentsTradable` — production practice.
- **`getRecentCandles`** pages `/market/candles` then `/market/history-candles` — production practice.
- **10-minute instrument cache** (`getInstrumentCached`) and decimal coin↔contract math — production
  practice (float division drifted off lotSz → 51121 in production).
- **`OKX_DEMO=true`** also selects demo — production practice.
  It is read as a yes/no switch (`true`, `1`, `yes`, `on`); a value that is neither yes nor no is an error rather than
  live. It applies to every account, named ones included: it can only make a request less real.
- **`speedBump` on single `order place`**: the REST Place-order table omits it, while Place-multiple-orders, Amend and
  the WS order op document it as required for non-post-only EVENTS orders; `--speed-bump` is passed through on both.
- **Signal bot `instIds`**: the parameter table says comma-separated String, the request example sends an array; the
  CLI sends an array (`signal place --inst-ids A,B`), the library passes either shape through.
- **Spot DCA `lever`**: the docs mark `lever` required while describing it as contract-only; `dca place -t spot_dca`
  sends `"1"` unless `--lever` is given.
- **DCA `triggerParams` default**: required by the docs; `dca place` / `dca amend` send
  `[{"triggerAction":"start","triggerStrategy":"instant"}]` (the documented default strategy) when `--trigger-params`
  is omitted.
- **Event-contract instId shapes** used by `instTypeOf` (6-part `BTC-ABOVE-DAILY-261211-1600-54000`, 7-part
  `BTC-UPDOWN-5MIN-…`, 5-part `XAU-UPDOWN-DAILY-2612050600-2612080600`; options are 5 parts ending C|P) — live probe
  of `/public/event-contract/markets`, 2026-12-05.

## Exchange-specific semantics

- **The library returns OKX's `data` array**, untouched, for every endpoint — even single-object answers
  (`getTicker`, `getBalance`, `placeOrder`, `getOrder` …). Callers that want the object take `[0]`
  (`(await okx.getBalance())[0].totalEq`). Order-type endpoints answer per row with `sCode`/`sMsg`; a failed single
  order throws `OkxApiError` with the row's `sCode` (+ `subCode`); a batch with mixed results (`code "2"`) returns the
  rows so each `sCode` can be inspected.
- **Quantity units (`sz`)** — FUTURES/SWAP/OPTION/EVENTS: number of contracts (1 contract = `ctVal × ctMult` of
  `ctValCcy`, from `market instruments`); SPOT/MARGIN limit-type orders: base currency; **SPOT market orders follow
  `tgtCcy`** (default `quote_ccy` for buys = amount to spend, `base_ccy` for sells); **MARGIN market buys are in quote
  currency**, MARGIN market sells in base. MARGIN = a SPOT instId (`BTC-USDT`) traded with tdMode cross/isolated.
  `order place` prints the meaning of `sz` in its preview note, rejects `--tgt-ccy` outside SPOT (cash) market orders,
  and `--qty-unit coin` converts a coin amount into contracts (floored to lotSz). Spread orders: USD for inverse
  spreads, base currency for linear/hybrid. Grid contract `sz` = USDT margin; RFQ legs follow the instrument's unit.
- **Trade mode** defaults: SPOT → `cash`, EVENTS → `isolated` (the only supported mode), derivatives/MARGIN → `cross`.
  posSide is required in long_short_mode (51000 otherwise) and must be omitted for SPOT/MARGIN.
- **Order types** carry time-in-force (`ioc`, `fok`, `post_only` are ordTypes); `-t limit --tif ioc` maps to `ioc`.
  `px` is required for limit, post_only, fok, ioc, mmp, mmp_and_post_only (options: or `pxUsd`/`pxVol`). OPTION has no
  market orders; `optimal_limit_ioc` is FUTURES/SWAP only. EVENTS orders need `outcome` yes|no.
- **Symbols**: native instIds — `BTC-USDT` (spot/margin), `BTC-USDT-SWAP`, `BTC-USDT-261225`, `BTC-USD-261225-60000-C`,
  `BTC-USD_UM-SWAP` (USD-margined family), event contracts `BTC-ABOVE-DAILY-…`, spreads `BTC-USDT_BTC-USDT-SWAP`.
  WS order ops use the integer `instIdCode` from Get instruments.
- **Client ids** (`clOrdId`, `algoClOrdId`, `clientId`, `clRfqId` …): 1–32 alphanumerics; tags ≤ 16.
- **Precision**: prices/sizes are decimal strings; `roundPriceToTick`/`floorSzToLot` use decimal.js. 51121 = not a lot
  multiple, 51006 = outside the price limit (`--px-amend-type 1` lets OKX clamp).
- **Timestamps**: REST `OK-ACCESS-TIMESTAMP` ISO-8601 ms UTC, ±30 s (50102); WS login Unix seconds (decimals allowed,
  docs example `'' + Date.now() / 1000`); query times are epoch ms strings (`--start/--end` accept dates).
- **Rate limits** are per endpoint (User ID for private REST, IP for public, per connection for WS login/subscribe;
  480 subscribe/login per hour per connection; 30 connections per private channel per sub-account). Exceeding answers
  50011 (HTTP 200/429) or 50061 (sub-account order rate). No client-side limiter.
- **Ambiguous outcomes**: 50004, 51054, 51149, 50001/50013/50026 may or may not have executed — `isAmbiguous()`;
  reconcile by clOrdId. POSTs are never retried (only the auth-rejected 50102 case).
- **Batch limits**: 20 orders (place/cancel/amend), 10 algo cancels, 10 bot stops (grid/signal/recurring), 100 RFQ /
  quote batch cancels, 15 RFQ legs; dead-man switches (`cancel-all-after`, rfq/spread variants) take 0 or 10–120 s.
- **Environments**: live (`https://openapi.okx.com`, `wss://ws.okx.com/ws/v5/{public|private|business}` on 443) and
  demo (same REST host + `x-simulated-trading: 1`, `wss://wspap.okx.com`, separate demo API keys; 50101 = key/env
  mismatch). Withdraw/deposit are unavailable in demo (50038).

## Excluded

| Item | Tag |
|---|---|
| Copy trading — `/copytrading/*` (26 REST endpoints) and its lead-trading notification WS channel | *out of scope (reachable via raw)* |
| Financial products — on-chain earn, ETH/SOL staking, Stable Rewards, OKUSD, simple earn, flexible loan, dual investment (`/finance/*`, 57 endpoints) | *out of scope (reachable via raw)* |
| Fiat — deposit/withdrawal orders, payment methods, buy/sell (`/fiat/*`, 13 endpoints) | *out of scope (reachable via raw)* |
| Affiliate program (`/affiliate/*`, 6) and broker program | *out of scope (reachable via raw)* |
| Global Liquidity Program / market-maker stats (`/users/glp*`, `/public/mm-instrument-types`, 12) | *out of scope (reachable via raw)* |
| SBE market data — `GET /market/books-sbe` and `/ws/v5/public-sbe` (binary Simple Binary Encoding frames) | *not verifiable* here without an SBE decoder; `raw` would return undecoded bytes |

Note: `set-auto-earn` / `auto-earn-info` (Trading Account section) and one-click repay (Trade section) are implemented
even though they touch earn/loan balances, because the docs place them under account/trade.

## Verification

- **Unit tests** (offline): 296 — `okx.test.ts` 35 (signing vectors, envelopes, conversions, CLI builders, WS),
  `okx-endpoints.test.ts` 236 (122 endpoints added or changed in this audit + array-body signing + client-side
  guards; 110 pre-existing signed endpoints with method, path, query/body, auth headers and a re-computed signature over
  the captured bytes; 2 docs-inventory checks), `okx-cli.test.ts` 25 (flag → payload mapping through the real command tree with a fetch
  that throws: sizing notes, price/tgtCcy/outcome validation, bots, RFQ, spread, ws-trade, transfers).
- **Live** (`LIVE=1`, public only): 13 — 8 in `okx.test.ts`, 5 in `okx-live.test.ts` (event contracts, grid
  calculators incl. the public POST `min-investment`, block-trading data, spreads, business-endpoint WS). Plus a
  one-off smoke over all 65 pre-existing public GET endpoints on 2026-12-05 (all answered; `estimated-settlement-info`
  re-checked with a listed BTC-USD future) and CLI checks of every new public command and stream.
- **Dry-run sweep**: `SWEEP_ONLY=okx LIVE=1` → 105/105 write commands REACHED the preview, 0 skipped, 0 requests of
  any kind (no write command reads before its preview). Offline sweep: no violations. 15 fixture argv
  (`__tests__/dry-run.fixture.ts`) cover inputs the generator cannot guess (JSON legs, ranges, distinct accounts,
  instIdCode, `/api/v5` raw path).
- **Signature probes**: none — OKX is HMAC, so a throwaway key proves nothing; the signing is pinned by the docs
  vector and the per-request re-signing above. No authenticated request was sent.
